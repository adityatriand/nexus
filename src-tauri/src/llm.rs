use crate::config::ProviderConfig;
use futures_util::StreamExt;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn client() -> &'static reqwest::Client {
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // Groq returns 403 code 1010 for some default UAs.
            .user_agent(concat!("Nexus/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build http client")
    })
}

pub fn resolve_base_url(base_url: &str, account_id: &Option<String>) -> Result<String, String> {
    if !base_url.contains("{account_id}") {
        return Ok(base_url.to_string());
    }
    match account_id {
        Some(id) if !id.is_empty() => Ok(base_url.replace("{account_id}", id)),
        _ => Err("Cloudflare needs an account ID".to_string()),
    }
}

pub fn strip_models_prefix(id: &str) -> &str {
    id.strip_prefix("models/").unwrap_or(id)
}

fn snippet(text: &str, max: usize) -> String {
    if text.chars().count() > max {
        let truncated: String = text.chars().take(max).collect();
        format!("{}…", truncated)
    } else {
        text.to_string()
    }
}

async fn get_json(url: &str, key: &str) -> Result<serde_json::Value, String> {
    let resp = client()
        .get(url)
        .bearer_auth(key)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() {
        let text: String = resp
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(160)
            .collect();
        return Err(format!("HTTP {}: {}", status.as_u16(), text));
    }
    resp.json().await.map_err(|e| e.to_string())
}

pub async fn fetch_models(provider: &ProviderConfig) -> Result<Vec<String>, String> {
    if provider.api_key.is_empty() {
        return Err(format!("No API key for {}", provider.name));
    }
    let mut models: Vec<String> = if provider.id == "cloudflare" {
        let account_id = provider
            .account_id
            .clone()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "Cloudflare needs an account ID".to_string())?;
        let url = format!(
            "https://api.cloudflare.com/client/v4/accounts/{}/ai/models/search?task=Text%20Generation&per_page=200",
            account_id
        );
        let body = get_json(&url, &provider.api_key).await?;
        body["result"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m["name"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    } else {
        let base = resolve_base_url(&provider.base_url, &provider.account_id)?;
        let url = format!("{}/models", base);
        let body = get_json(&url, &provider.api_key).await?;
        body["data"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m["id"].as_str().map(|s| strip_models_prefix(s).to_string()))
                    .collect()
            })
            .unwrap_or_default()
    };
    for extra in &provider.extra_models {
        if !models.contains(extra) {
            models.push(extra.clone());
        }
    }
    models.sort();
    models.dedup();
    Ok(models)
}

#[derive(Serialize)]
pub struct TestResult {
    pub ok: bool,
    pub status: u16,
    pub latency_ms: u64,
    pub message: String,
}

pub async fn test_provider(provider: &ProviderConfig) -> Result<TestResult, String> {
    if provider.api_key.is_empty() {
        return Err(format!("No API key for {}", provider.name));
    }
    let base = resolve_base_url(&provider.base_url, &provider.account_id)?;
    let url = format!("{}/chat/completions", base);
    let body = serde_json::json!({
        "model": provider.model,
        "max_tokens": 64,
        "messages": [{"role": "user", "content": "Reply with exactly the word: pong"}],
    });
    let start = std::time::Instant::now();
    let result = client()
        .post(&url)
        .bearer_auth(&provider.api_key)
        .json(&body)
        .send()
        .await;
    let latency_ms = start.elapsed().as_millis() as u64;
    match result {
        Ok(resp) => {
            let status = resp.status();
            let code = status.as_u16();
            let ok = status.is_success();
            let message = if ok {
                format!("Connected · {}", provider.model)
            } else if code == 401 || code == 403 {
                "Invalid key".to_string()
            } else if code == 402 {
                "Payment required".to_string()
            } else if code == 429 {
                let text = resp.text().await.unwrap_or_default();
                format!("Rate limited: {}", snippet(&text, 160))
            } else {
                let text = resp.text().await.unwrap_or_default();
                format!("HTTP {}: {}", code, snippet(&text, 160))
            };
            Ok(TestResult {
                ok,
                status: code,
                latency_ms,
                message,
            })
        }
        Err(e) => Ok(TestResult {
            ok: false,
            status: 0,
            latency_ms,
            message: e.to_string(),
        }),
    }
}

#[derive(Serialize)]
pub struct ChatResult {
    pub status: u16,
    pub retry_after_s: Option<u64>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum LlmEvent {
    Chunk { data: serde_json::Value },
    Done,
}

pub enum SseLine {
    Data(serde_json::Value),
    Done,
    Skip,
}

pub fn parse_sse_line(line: &str) -> SseLine {
    let line = line.trim_end_matches('\r');
    let rest = match line.strip_prefix("data: ") {
        Some(r) => r,
        None => match line.strip_prefix("data:") {
            Some(r) => r.trim_start(),
            None => return SseLine::Skip,
        },
    };
    if rest == "[DONE]" {
        return SseLine::Done;
    }
    match serde_json::from_str::<serde_json::Value>(rest) {
        Ok(v) => SseLine::Data(v),
        Err(_) => SseLine::Skip,
    }
}

pub async fn chat_stream(
    provider: ProviderConfig,
    mut body: serde_json::Value,
    cancel: Arc<AtomicBool>,
    on_event: tauri::ipc::Channel<LlmEvent>,
) -> ChatResult {
    if provider.api_key.is_empty() {
        return ChatResult {
            status: 0,
            retry_after_s: None,
            error: Some(format!("No API key for {}", provider.name)),
        };
    }
    let base = match resolve_base_url(&provider.base_url, &provider.account_id) {
        Ok(b) => b,
        Err(e) => {
            return ChatResult {
                status: 0,
                retry_after_s: None,
                error: Some(e),
            };
        }
    };
    let url = format!("{}/chat/completions", base);
    if let Some(obj) = body.as_object_mut() {
        obj.insert("stream".to_string(), serde_json::Value::Bool(true));
        obj.entry("model")
            .or_insert_with(|| serde_json::Value::String(provider.model.clone()));
    }
    let resp = match client()
        .post(&url)
        .bearer_auth(&provider.api_key)
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return ChatResult {
                status: 0,
                retry_after_s: None,
                error: Some(e.to_string()),
            };
        }
    };
    let status = resp.status();
    if !status.is_success() {
        let retry_after_s = resp
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok());
        let text: String = resp
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(500)
            .collect();
        return ChatResult {
            status: status.as_u16(),
            retry_after_s,
            error: Some(text),
        };
    }

    let mut stream = resp.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();
    let mut got_first = false;
    let mut waited = Duration::ZERO;
    let result = |status: u16, error: Option<String>| ChatResult {
        status,
        retry_after_s: None,
        error,
    };

    loop {
        for line in take_lines(&mut buffer) {
            match parse_sse_line(&line) {
                SseLine::Data(data) => {
                    let _ = on_event.send(LlmEvent::Chunk { data });
                }
                SseLine::Done => {
                    let _ = on_event.send(LlmEvent::Done);
                    return result(200, None);
                }
                SseLine::Skip => {}
            }
        }
        if cancel.load(Ordering::Relaxed) {
            let _ = on_event.send(LlmEvent::Done);
            return result(499, Some("cancelled".to_string()));
        }
        // Wait in short slices so Stop and the idle limits are checked even while the provider sends nothing
        match tokio::time::timeout(POLL, stream.next()).await {
            Ok(Some(Ok(bytes))) => {
                got_first = true;
                waited = Duration::ZERO;
                buffer.extend_from_slice(&bytes);
            }
            Ok(Some(Err(e))) => return result(0, Some(e.to_string())),
            Ok(None) => {
                let _ = on_event.send(LlmEvent::Done);
                return result(200, None);
            }
            Err(_) => {
                waited += POLL;
                if !got_first && waited >= FIRST_TOKEN_TIMEOUT {
                    return result(0, Some("timeout: no first token in 30 s".to_string()));
                }
                if got_first && waited >= IDLE_TIMEOUT {
                    return result(0, Some("timeout: stream idle for 60 s".to_string()));
                }
            }
        }
    }
}

const POLL: Duration = Duration::from_millis(250);
const FIRST_TOKEN_TIMEOUT: Duration = Duration::from_secs(30);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Removes every complete line from `buf`; decoding whole lines keeps multi-byte UTF-8 split across chunks intact.
pub fn take_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
        let line: Vec<u8> = buf.drain(..=pos).collect();
        lines.push(String::from_utf8_lossy(&line[..line.len() - 1]).into_owned());
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn take_lines_keeps_utf8_split_across_chunks() {
        let text = "data: {\"t\":\"a — 字\"}\n".as_bytes();
        let (a, b) = text.split_at(15); // inside the 3-byte "—"
        let mut buf = a.to_vec();
        assert!(take_lines(&mut buf).is_empty());
        buf.extend_from_slice(b);
        assert_eq!(
            take_lines(&mut buf),
            vec!["data: {\"t\":\"a — 字\"}".to_string()]
        );
        assert!(buf.is_empty());
    }

    #[test]
    fn parse_sse_line_data_json() {
        match parse_sse_line("data: {\"a\":1}") {
            SseLine::Data(v) => assert_eq!(v["a"], 1),
            _ => panic!("expected Data"),
        }
    }

    #[test]
    fn parse_sse_line_done() {
        assert!(matches!(parse_sse_line("data: [DONE]"), SseLine::Done));
    }

    #[test]
    fn parse_sse_line_no_space_and_crlf() {
        match parse_sse_line("data:{\"a\":2}\r") {
            SseLine::Data(v) => assert_eq!(v["a"], 2),
            _ => panic!("expected Data"),
        }
    }

    #[test]
    fn parse_sse_line_skip_non_data() {
        assert!(matches!(parse_sse_line(": comment"), SseLine::Skip));
        assert!(matches!(parse_sse_line(""), SseLine::Skip));
        assert!(matches!(parse_sse_line("data: not json"), SseLine::Skip));
    }

    #[test]
    fn resolve_base_url_templates_account_id() {
        assert_eq!(
            resolve_base_url(
                "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
                &Some("abc123".to_string())
            )
            .unwrap(),
            "https://api.cloudflare.com/client/v4/accounts/abc123/ai/v1"
        );
    }

    #[test]
    fn resolve_base_url_missing_account_id_errors() {
        assert!(
            resolve_base_url(
                "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
                &None
            )
            .is_err()
        );
    }

    #[test]
    fn resolve_base_url_passthrough_when_no_placeholder() {
        assert_eq!(
            resolve_base_url("https://api.groq.com/openai/v1", &None).unwrap(),
            "https://api.groq.com/openai/v1"
        );
    }

    #[test]
    fn strip_models_prefix_strips_only_when_present() {
        assert_eq!(
            strip_models_prefix("models/gemini-3.5-flash"),
            "gemini-3.5-flash"
        );
        assert_eq!(
            strip_models_prefix("openai/gpt-oss-120b"),
            "openai/gpt-oss-120b"
        );
    }
}

// Live check against real providers (PLAN 1.6). Opt-in: NEXUS_ENV=/path/to/.env cargo test live_providers -- --ignored --nocapture
#[cfg(test)]
mod live {
    use super::*;
    use crate::config::{ProviderPatch, apply_patch, default_config, parse_env};
    use std::sync::atomic::AtomicUsize;

    #[tokio::test]
    #[ignore]
    async fn live_providers() {
        let path = std::env::var("NEXUS_ENV").expect("set NEXUS_ENV");
        let (entries, _) = parse_env(&std::fs::read_to_string(path).unwrap());
        let mut cfg = default_config();
        for (id, field, value) in entries {
            let mut patch = ProviderPatch::default();
            if field == "key" {
                patch.api_key = Some(value)
            } else {
                patch.account_id = Some(value)
            }
            let _ = apply_patch(&mut cfg, &id, patch);
        }
        if let Ok(acc) = std::env::var("NEXUS_CF_ACCOUNT") {
            let _ = apply_patch(
                &mut cfg,
                "cloudflare",
                ProviderPatch {
                    account_id: Some(acc),
                    ..Default::default()
                },
            );
        }
        for p in cfg.providers.iter().filter(|p| !p.api_key.is_empty()) {
            let t = test_provider(p).await.unwrap();
            let models = fetch_models(p)
                .await
                .map(|m| m.len().to_string())
                .unwrap_or_else(|e| format!("err {e}"));
            let chunks = Arc::new(AtomicUsize::new(0));
            let c = chunks.clone();
            let channel = tauri::ipc::Channel::new(move |_| {
                c.fetch_add(1, Ordering::Relaxed);
                Ok(())
            });
            let body = serde_json::json!({ "messages": [{ "role": "user", "content": "Count from 1 to 5 — one per line." }], "max_tokens": 200 });
            let started = std::time::Instant::now();
            let r = chat_stream(p.clone(), body, Arc::new(AtomicBool::new(false)), channel).await;
            println!(
                "{:<10} test {} {} {}ms | models {} | stream {} chunks={} {}ms {}",
                p.id,
                t.status,
                t.message,
                t.latency_ms,
                models,
                r.status,
                chunks.load(Ordering::Relaxed),
                started.elapsed().as_millis(),
                r.error
                    .unwrap_or_default()
                    .chars()
                    .take(80)
                    .collect::<String>()
            );
        }
    }
}
