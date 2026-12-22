use crate::config;
use crate::fs_tools;
use crate::llm;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use tauri::Manager;

const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_CHECKPOINTS_PER_SESSION: usize = 40;

/// Resolves + creates the app data dir, with `sessions/` inside it.
pub fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(dir.join("sessions")).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn usage_load(dir: &Path) -> serde_json::Value {
    fs::read_to_string(dir.join("usage.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| serde_json::Value::Object(Default::default()))
}

pub fn usage_save(dir: &Path, usage: &serde_json::Value) -> Result<(), String> {
    if !usage.is_object() {
        return Err("usage must be an object".to_string());
    }
    let json = serde_json::to_string_pretty(usage).map_err(|e| e.to_string())?;
    config::write_private(&dir.join("usage.json"), json.as_bytes())
}

/// Keeps only ts/provider/from/status/ok/ms; `reason` is redacted and capped at 80 chars so the
/// log never carries real chat content.
pub fn router_log_append(dir: &Path, entry: &serde_json::Value) -> Result<(), String> {
    let obj = entry
        .as_object()
        .ok_or_else(|| "entry must be an object".to_string())?;
    let mut kept = serde_json::Map::new();
    for key in ["ts", "provider", "from", "status", "ok", "ms"] {
        if let Some(v) = obj.get(key) {
            kept.insert(key.to_string(), v.clone());
        }
    }
    if let Some(reason) = obj.get("reason").and_then(|r| r.as_str()) {
        let (redacted, _) = llm::redact(reason, &[]);
        let cut: String = redacted.chars().take(80).collect();
        kept.insert("reason".to_string(), serde_json::Value::String(cut));
    }
    let line =
        serde_json::to_string(&serde_json::Value::Object(kept)).map_err(|e| e.to_string())?;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(dir.join("router.log"))
        .map_err(|e| e.to_string())?;
    writeln!(file, "{}", line).map_err(|e| e.to_string())
}

/// Keeps only lines whose `ts` (epoch ms) falls within the last 7 days; unparsable lines are dropped.
pub fn prune_log(text: &str, now_ms: i64) -> String {
    let mut kept = String::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Some(ts) = v.get("ts").and_then(|t| t.as_i64()) else {
            continue;
        };
        if now_ms - ts <= WEEK_MS {
            kept.push_str(line);
            kept.push('\n');
        }
    }
    kept
}

/// Rewrites router.log keeping only the last 7 days; missing file is a no-op.
pub fn prune_router_log(dir: &Path, now_ms: i64) -> Result<(), String> {
    let path = dir.join("router.log");
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(());
    };
    config::write_private(&path, prune_log(&text, now_ms).as_bytes())
}

#[derive(Serialize)]
pub struct SessionMeta {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub project_root: Option<String>,
}

pub fn sessions_list(dir: &Path) -> Vec<SessionMeta> {
    let mut metas = Vec::new();
    let Ok(entries) = fs::read_dir(dir.join("sessions")) else {
        return metas;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        let (Some(id), Some(title), Some(updated_at)) = (
            v.get("id").and_then(|x| x.as_str()),
            v.get("title").and_then(|x| x.as_str()),
            v.get("updated_at").and_then(|x| x.as_i64()),
        ) else {
            continue;
        };
        metas.push(SessionMeta {
            id: id.to_string(),
            title: title.to_string(),
            updated_at,
            project_root: v.get("project_root").and_then(|x| x.as_str()).map(str::to_string),
        });
    }
    metas.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    metas
}

/// `^[A-Za-z0-9_-]{1,64}$`, checked by hand to avoid a regex dependency.
fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn session_path(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_valid_id(id) {
        return Err("invalid session id".to_string());
    }
    Ok(dir.join("sessions").join(format!("{}.json", id)))
}

pub fn session_load(dir: &Path, id: &str) -> Result<serde_json::Value, String> {
    let path = session_path(dir, id)?;
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

pub fn session_save(dir: &Path, session: &serde_json::Value) -> Result<(), String> {
    let obj = session
        .as_object()
        .ok_or_else(|| "session must be an object".to_string())?;
    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "session must have an id".to_string())?;
    let path = session_path(dir, id)?;
    let json = serde_json::to_string_pretty(session).map_err(|e| e.to_string())?;
    config::write_private(&path, json.as_bytes())
}

pub fn session_delete(dir: &Path, id: &str) -> Result<(), String> {
    let path = session_path(dir, id)?;
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    match fs::remove_dir_all(dir.join("checkpoints").join(id)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct CheckpointRecord {
    id: u64,
    path: String,
    before: String,
    existed: bool,
    after_hash: String,
    ts: i64,
    reverted: bool,
}

#[derive(Serialize)]
pub struct Checkpoint {
    pub id: u64,
    pub path: String,
    pub ts: i64,
    pub existed: bool,
    pub reverted: bool,
}

#[derive(Serialize)]
pub struct RevertResult {
    pub id: u64,
    pub ok: bool,
    pub error: Option<String>,
}

fn checkpoints_dir(data_dir: &Path, session_id: &str) -> Result<PathBuf, String> {
    if !is_valid_id(session_id) {
        return Err("invalid session id".to_string());
    }
    Ok(data_dir.join("checkpoints").join(session_id))
}

fn checkpoint_path(dir: &Path, id: u64) -> PathBuf {
    dir.join(format!("{}.json", id))
}

fn read_checkpoint(path: &Path) -> Option<CheckpointRecord> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn list_checkpoint_records(dir: &Path) -> Vec<CheckpointRecord> {
    let mut records = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return records;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Some(record) = read_checkpoint(&path) {
            records.push(record);
        }
    }
    records
}

/// Saves the pre-edit state of `path` (relative to the project root) so the edit can be undone later.
pub fn checkpoint_save(
    data_dir: &Path,
    session_id: &str,
    path: &str,
    before: &str,
    existed: bool,
    after_hash: &str,
) -> Result<(), String> {
    let dir = checkpoints_dir(data_dir, session_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let next_id = list_checkpoint_records(&dir)
        .iter()
        .map(|r| r.id)
        .max()
        .unwrap_or(0)
        + 1;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let record = CheckpointRecord {
        id: next_id,
        path: path.to_string(),
        before: before.to_string(),
        existed,
        after_hash: after_hash.to_string(),
        ts,
        reverted: false,
    };
    let json = serde_json::to_string_pretty(&record).map_err(|e| e.to_string())?;
    config::write_private(&checkpoint_path(&dir, next_id), json.as_bytes())?;
    prune_checkpoints(&dir);
    Ok(())
}

fn prune_checkpoints(dir: &Path) {
    let mut records = list_checkpoint_records(dir);
    if records.len() <= MAX_CHECKPOINTS_PER_SESSION {
        return;
    }
    records.sort_by_key(|r| r.id);
    let drop = records.len() - MAX_CHECKPOINTS_PER_SESSION;
    for record in records.into_iter().take(drop) {
        let _ = fs::remove_file(checkpoint_path(dir, record.id));
    }
}

pub fn checkpoint_list(data_dir: &Path, session_id: &str) -> Result<Vec<Checkpoint>, String> {
    let dir = checkpoints_dir(data_dir, session_id)?;
    let mut records = list_checkpoint_records(&dir);
    records.sort_by_key(|r| r.id);
    Ok(records
        .into_iter()
        .map(|r| Checkpoint {
            id: r.id,
            path: r.path,
            ts: r.ts,
            existed: r.existed,
            reverted: r.reverted,
        })
        .collect())
}

fn revert_one(root: &Path, record: &CheckpointRecord) -> Result<(), String> {
    let real = fs_tools::resolve(root, &record.path)?;
    let current = fs::read_to_string(&real).unwrap_or_default();
    if fs_tools::sha(&current) != record.after_hash {
        return Err("file changed since this edit".to_string());
    }
    if record.existed {
        fs::write(&real, &record.before).map_err(|e| e.to_string())
    } else {
        match fs::remove_file(&real) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Reverts `ids` in descending order (latest edit first); already-reverted ids are a no-op.
pub fn checkpoint_revert(
    data_dir: &Path,
    session_id: &str,
    root: &Path,
    ids: Vec<u64>,
) -> Result<Vec<RevertResult>, String> {
    let dir = checkpoints_dir(data_dir, session_id)?;
    let mut sorted = ids;
    sorted.sort_by(|a, b| b.cmp(a));
    let mut results = Vec::new();
    for id in sorted {
        let path = checkpoint_path(&dir, id);
        let Some(mut record) = read_checkpoint(&path) else {
            results.push(RevertResult {
                id,
                ok: false,
                error: Some("checkpoint not found".to_string()),
            });
            continue;
        };
        if record.reverted {
            results.push(RevertResult {
                id,
                ok: true,
                error: None,
            });
            continue;
        }
        match revert_one(root, &record) {
            Ok(()) => {
                record.reverted = true;
                let json = serde_json::to_string_pretty(&record).map_err(|e| e.to_string())?;
                match config::write_private(&path, json.as_bytes()) {
                    Ok(()) => results.push(RevertResult {
                        id,
                        ok: true,
                        error: None,
                    }),
                    Err(e) => results.push(RevertResult {
                        id,
                        ok: false,
                        error: Some(e),
                    }),
                }
            }
            Err(e) => results.push(RevertResult {
                id,
                ok: false,
                error: Some(e),
            }),
        }
    }
    Ok(results)
}

#[derive(Serialize)]
pub struct SessionHit {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub snippet: String,
}

fn first_user_message(v: &serde_json::Value) -> String {
    v.get("messages")
        .and_then(|m| m.as_array())
        .and_then(|msgs| {
            msgs.iter()
                .find(|m| m.get("role").and_then(|r| r.as_str()) == Some("user"))
        })
        .and_then(|m| m.get("content").and_then(|c| c.as_str()))
        .map(|c| c.chars().take(120).collect())
        .unwrap_or_default()
}

/// Char index (case-insensitive) of the first match, or None.
fn find_ci(haystack: &str, needle_lower: &str) -> Option<usize> {
    let lower = haystack.to_lowercase();
    let byte_idx = lower.find(needle_lower)?;
    Some(lower[..byte_idx].chars().count())
}

fn snippet_around(text: &str, char_idx: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    let start = char_idx.saturating_sub(40);
    let end = (start + 120).min(chars.len());
    chars[start..end].iter().collect()
}

fn session_match(v: &serde_json::Value, title: &str, needle_lower: &str) -> Option<String> {
    if title.to_lowercase().contains(needle_lower) {
        return Some(first_user_message(v));
    }
    let messages = v.get("messages")?.as_array()?;
    for m in messages {
        if let Some(content) = m.get("content").and_then(|c| c.as_str()) {
            if let Some(idx) = find_ci(content, needle_lower) {
                return Some(snippet_around(content, idx));
            }
        }
    }
    None
}

/// Case-insensitive substring search over title and every message `content`; newest first, capped at 50.
pub fn sessions_search(dir: &Path, query: &str) -> Vec<SessionHit> {
    if query.is_empty() {
        return Vec::new();
    }
    let needle = query.to_lowercase();
    let mut hits = Vec::new();
    let Ok(entries) = fs::read_dir(dir.join("sessions")) else {
        return hits;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        let (Some(id), Some(title), Some(updated_at)) = (
            v.get("id").and_then(|x| x.as_str()),
            v.get("title").and_then(|x| x.as_str()),
            v.get("updated_at").and_then(|x| x.as_i64()),
        ) else {
            continue;
        };
        if let Some(snippet) = session_match(&v, title, &needle) {
            hits.push(SessionHit {
                id: id.to_string(),
                title: title.to_string(),
                updated_at,
                snippet,
            });
        }
    }
    hits.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    hits.truncate(50);
    hits
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct DayStat {
    pub day: String,
    pub provider: String,
    pub requests: u32,
    pub ok: u32,
    pub failed: u32,
    pub rate_limited: u32,
}

/// "YYYY-MM-DD" in local time, via libc's localtime_r.
fn local_day(ts_ms: i64) -> String {
    let secs: libc::time_t = ts_ms.div_euclid(1000) as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        libc::localtime_r(&secs, &mut tm);
    }
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
}

/// Aggregates already-parsed router.log lines into day+provider buckets over the last `days` local days.
/// Old fallback lines (`from` instead of `provider`) count as failures for `from`.
pub fn aggregate_router_stats(lines: &[serde_json::Value], days: u32, now_ms: i64) -> Vec<DayStat> {
    let day_ms = 24 * 60 * 60 * 1000i64;
    let valid_days: HashSet<String> = (0..days as i64)
        .map(|k| local_day(now_ms - k * day_ms))
        .collect();
    let mut agg: HashMap<(String, String), DayStat> = HashMap::new();
    for v in lines {
        let Some(ts) = v.get("ts").and_then(|t| t.as_i64()) else {
            continue;
        };
        let day = local_day(ts);
        if !valid_days.contains(&day) {
            continue;
        }
        let (provider, ok, status) = if let Some(p) = v.get("provider").and_then(|p| p.as_str()) {
            (
                p.to_string(),
                v.get("ok").and_then(|o| o.as_bool()).unwrap_or(false),
                v.get("status").and_then(|s| s.as_i64()),
            )
        } else if let Some(from) = v.get("from").and_then(|f| f.as_str()) {
            (
                from.to_string(),
                false,
                v.get("status").and_then(|s| s.as_i64()),
            )
        } else {
            continue;
        };
        let entry = agg
            .entry((day.clone(), provider.clone()))
            .or_insert_with(|| DayStat {
                day: day.clone(),
                provider: provider.clone(),
                requests: 0,
                ok: 0,
                failed: 0,
                rate_limited: 0,
            });
        entry.requests += 1;
        if ok {
            entry.ok += 1;
        } else {
            entry.failed += 1;
        }
        if status == Some(429) {
            entry.rate_limited += 1;
        }
    }
    let mut out: Vec<DayStat> = agg.into_values().collect();
    out.sort_by(|a, b| a.day.cmp(&b.day).then_with(|| a.provider.cmp(&b.provider)));
    out
}

pub fn router_stats(dir: &Path, days: u32, now_ms: i64) -> Vec<DayStat> {
    let days = days.clamp(1, 30);
    let text = fs::read_to_string(dir.join("router.log")).unwrap_or_default();
    let lines: Vec<serde_json::Value> = text
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    aggregate_router_stats(&lines, days, now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_validation() {
        assert!(!is_valid_id("../x"));
        assert!(!is_valid_id("a/b"));
        assert!(!is_valid_id(""));
        assert!(!is_valid_id(&"a".repeat(65)));
        assert!(is_valid_id("ok-ID_1"));
    }

    #[test]
    fn prune_log_keeps_recent_drops_old_and_broken() {
        let now = 1_700_000_000_000i64;
        let old = now - WEEK_MS - 1;
        let text = format!(
            "{{\"ts\":{},\"a\":1}}\nnot json\n{{\"ts\":{},\"b\":2}}\n{{\"no_ts\":true}}\n",
            now, old
        );
        let pruned = prune_log(&text, now);
        assert_eq!(pruned, format!("{{\"ts\":{},\"a\":1}}\n", now));
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nexus-test-{}-{}", name, std::process::id()));
        fs::create_dir_all(dir.join("sessions")).unwrap();
        dir
    }

    #[test]
    fn usage_load_missing_returns_empty_object() {
        let dir = temp_dir("usage-missing");
        assert_eq!(usage_load(&dir), serde_json::json!({}));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn usage_save_load_round_trip() {
        let dir = temp_dir("usage-roundtrip");
        let usage = serde_json::json!({"groq": {"daily": 3}});
        usage_save(&dir, &usage).unwrap();
        assert_eq!(usage_load(&dir), usage);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn usage_save_rejects_non_object() {
        let dir = temp_dir("usage-reject");
        assert!(usage_save(&dir, &serde_json::json!([1, 2])).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn router_log_append_drops_unknown_keys_and_redacts_reason() {
        let dir = temp_dir("router-log");
        let entry = serde_json::json!({
            "ts": 1, "provider": "groq", "status": 429, "ok": false, "ms": 12,
            "session_id": "leak-me",
            "reason": format!("sk-{} and more padding text past eighty characters total length for sure yes indeed", "a".repeat(30))
        });
        router_log_append(&dir, &entry).unwrap();
        let text = fs::read_to_string(dir.join("router.log")).unwrap();
        let v: serde_json::Value = serde_json::from_str(text.trim()).unwrap();
        assert!(v.get("session_id").is_none());
        assert_eq!(v["provider"], "groq");
        let reason = v["reason"].as_str().unwrap();
        assert!(reason.contains("[REDACTED:api-key]"));
        assert!(reason.chars().count() <= 80);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn router_log_append_rejects_non_object() {
        let dir = temp_dir("router-log-bad");
        assert!(router_log_append(&dir, &serde_json::json!([1, 2])).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn session_save_load_round_trip() {
        let dir = temp_dir("session-roundtrip");
        let session = serde_json::json!({"id": "ok-ID_1", "title": "t", "updated_at": 5});
        session_save(&dir, &session).unwrap();
        assert_eq!(session_load(&dir, "ok-ID_1").unwrap(), session);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn session_save_rejects_bad_id() {
        let dir = temp_dir("session-bad-id");
        let session = serde_json::json!({"id": "../x", "title": "t", "updated_at": 1});
        assert!(session_save(&dir, &session).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn session_delete_missing_is_ok() {
        let dir = temp_dir("session-delete-missing");
        assert!(session_delete(&dir, "nope").is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sessions_list_sorts_desc_and_skips_broken() {
        let dir = temp_dir("sessions-list");
        let sessions_dir = dir.join("sessions");
        fs::write(
            sessions_dir.join("a.json"),
            serde_json::json!({"id": "a", "title": "A", "updated_at": 1}).to_string(),
        )
        .unwrap();
        fs::write(
            sessions_dir.join("b.json"),
            serde_json::json!({"id": "b", "title": "B", "updated_at": 2, "project_root": "/tmp/proj"}).to_string(),
        )
        .unwrap();
        fs::write(sessions_dir.join("broken.json"), "not json").unwrap();
        fs::write(
            sessions_dir.join("missing-fields.json"),
            serde_json::json!({"id": "c"}).to_string(),
        )
        .unwrap();
        let metas = sessions_list(&dir);
        let ids: Vec<&str> = metas.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["b", "a"]);
        assert_eq!(metas[0].project_root.as_deref(), Some("/tmp/proj"));
        assert_eq!(metas[1].project_root, None);
        fs::remove_dir_all(&dir).unwrap();
    }

    fn temp_project_and_data(name: &str) -> (PathBuf, PathBuf) {
        let base =
            std::env::temp_dir().join(format!("nexus-cp-test-{}-{}", name, std::process::id()));
        let project = base.join("project");
        let data = base.join("data");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&data).unwrap();
        (project.canonicalize().unwrap(), data)
    }

    #[test]
    fn checkpoint_save_assigns_ids_and_list_sorts_asc() {
        let (project, data) = temp_project_and_data("save-list");
        fs::write(project.join("a.txt"), "new").unwrap();
        checkpoint_save(&data, "sess1", "a.txt", "old", true, &fs_tools::sha("new")).unwrap();
        checkpoint_save(
            &data,
            "sess1",
            "b.txt",
            "",
            false,
            &fs_tools::sha("content"),
        )
        .unwrap();
        let list = checkpoint_list(&data, "sess1").unwrap();
        assert_eq!(list.iter().map(|c| c.id).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(list[0].path, "a.txt");
        assert!(!list[0].reverted);
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn checkpoint_save_keeps_only_the_newest_records() {
        let (_project, data) = temp_project_and_data("save-cap");
        for i in 0..45 {
            checkpoint_save(&data, "sess1", "a.txt", &format!("v{i}"), true, "hash").unwrap();
        }
        let list = checkpoint_list(&data, "sess1").unwrap();
        assert_eq!(list.len(), 40);
        assert_eq!(list[0].id, 6);
        assert_eq!(list[39].id, 45);
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn checkpoint_revert_restores_existing_file() {
        let (project, data) = temp_project_and_data("revert-restore");
        fs::write(project.join("a.txt"), "new content").unwrap();
        checkpoint_save(
            &data,
            "sess1",
            "a.txt",
            "old content",
            true,
            &fs_tools::sha("new content"),
        )
        .unwrap();
        let results = checkpoint_revert(&data, "sess1", &project, vec![1]).unwrap();
        assert!(results[0].ok);
        assert_eq!(
            fs::read_to_string(project.join("a.txt")).unwrap(),
            "old content"
        );
        assert!(checkpoint_list(&data, "sess1").unwrap()[0].reverted);
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn checkpoint_revert_deletes_new_file() {
        let (project, data) = temp_project_and_data("revert-delete");
        fs::write(project.join("new.txt"), "created").unwrap();
        checkpoint_save(
            &data,
            "sess1",
            "new.txt",
            "",
            false,
            &fs_tools::sha("created"),
        )
        .unwrap();
        let results = checkpoint_revert(&data, "sess1", &project, vec![1]).unwrap();
        assert!(results[0].ok);
        assert!(!project.join("new.txt").exists());
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn checkpoint_revert_refuses_when_file_changed() {
        let (project, data) = temp_project_and_data("revert-changed");
        fs::write(project.join("a.txt"), "after edit").unwrap();
        checkpoint_save(
            &data,
            "sess1",
            "a.txt",
            "before",
            true,
            &fs_tools::sha("after edit"),
        )
        .unwrap();
        fs::write(project.join("a.txt"), "someone changed it").unwrap();
        let results = checkpoint_revert(&data, "sess1", &project, vec![1]).unwrap();
        assert!(!results[0].ok);
        assert_eq!(
            results[0].error.as_deref(),
            Some("file changed since this edit")
        );
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn checkpoint_revert_processes_descending_order() {
        let (project, data) = temp_project_and_data("revert-desc");
        fs::write(project.join("a.txt"), "v1").unwrap();
        checkpoint_save(&data, "sess1", "a.txt", "", false, &fs_tools::sha("v1")).unwrap();
        fs::write(project.join("a.txt"), "v2").unwrap();
        checkpoint_save(&data, "sess1", "a.txt", "v1", true, &fs_tools::sha("v2")).unwrap();
        let results = checkpoint_revert(&data, "sess1", &project, vec![1, 2]).unwrap();
        assert!(results.iter().all(|r| r.ok));
        assert_eq!(results[0].id, 2);
        // id 2 reverted v2 -> v1 first, then id 1 (which expected v1) deleted the file
        assert!(!project.join("a.txt").exists());
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn checkpoint_functions_reject_bad_session_id() {
        let (project, data) = temp_project_and_data("bad-session");
        assert!(checkpoint_list(&data, "../bad").is_err());
        assert!(checkpoint_revert(&data, "../bad", &project, vec![1]).is_err());
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn session_delete_removes_checkpoints_dir() {
        let (_project, data) = temp_project_and_data("delete-cp");
        checkpoint_save(&data, "ok-ID_1", "a.txt", "", false, &fs_tools::sha("x")).unwrap();
        assert!(data.join("checkpoints/ok-ID_1").exists());
        fs::create_dir_all(data.join("sessions")).unwrap();
        session_delete(&data, "ok-ID_1").unwrap();
        assert!(!data.join("checkpoints/ok-ID_1").exists());
        fs::remove_dir_all(data.parent().unwrap()).unwrap();
    }

    #[test]
    fn sessions_search_matches_title_and_message_content_newest_first() {
        let dir = temp_dir("search");
        let sessions_dir = dir.join("sessions");
        fs::write(
            sessions_dir.join("a.json"),
            serde_json::json!({
                "id": "a", "title": "Fix login bug", "updated_at": 1,
                "messages": [{"role": "user", "content": "please fix the login page"}]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            sessions_dir.join("b.json"),
            serde_json::json!({
                "id": "b", "title": "Parser updates", "updated_at": 2,
                "messages": [
                    {"role": "user", "content": "hello there"},
                    {"role": "assistant", "content": "I will refactor the parser module now"}
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            sessions_dir.join("c.json"),
            serde_json::json!({
                "id": "c", "title": "Unrelated", "updated_at": 3,
                "messages": [{"role": "user", "content": "nothing matches here"}]
            })
            .to_string(),
        )
        .unwrap();

        let hits = sessions_search(&dir, "login");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "a");
        assert_eq!(hits[0].snippet, "please fix the login page");

        let hits = sessions_search(&dir, "refactor");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "b");
        assert!(hits[0].snippet.to_lowercase().contains("refactor"));

        assert!(sessions_search(&dir, "").is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn local_day_formats_yyyy_mm_dd() {
        let d = local_day(1_700_000_000_000);
        assert_eq!(d.len(), 10);
        assert_eq!(&d[4..5], "-");
        assert_eq!(&d[7..8], "-");
    }

    #[test]
    fn aggregate_router_stats_counts_new_and_old_formats() {
        let now = 1_700_000_000_000i64;
        let day = local_day(now);
        let old_day_ts = now - 10 * 24 * 60 * 60 * 1000;
        let lines = vec![
            serde_json::json!({"ts": now, "provider": "groq", "status": 200, "ok": true, "ms": 120}),
            serde_json::json!({"ts": now, "provider": "groq", "status": 429, "ok": false, "ms": 50}),
            serde_json::json!({"ts": now, "from": "gemini", "status": 429, "reason": "rate limit"}),
            serde_json::json!({"ts": old_day_ts, "provider": "groq", "status": 200, "ok": true, "ms": 90}),
        ];
        let stats = aggregate_router_stats(&lines, 7, now);
        let groq = stats.iter().find(|s| s.provider == "groq").unwrap();
        assert_eq!(groq.day, day);
        assert_eq!(groq.requests, 2);
        assert_eq!(groq.ok, 1);
        assert_eq!(groq.failed, 1);
        assert_eq!(groq.rate_limited, 1);
        let gemini = stats.iter().find(|s| s.provider == "gemini").unwrap();
        assert_eq!(gemini.requests, 1);
        assert_eq!(gemini.ok, 0);
        assert_eq!(gemini.failed, 1);
        assert_eq!(gemini.rate_limited, 1);
    }
}
