use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Serialize, Deserialize, Clone)]
pub struct ProviderConfig {
    pub id: String,
    pub name: String,
    pub base_url: String, // may contain "{account_id}"
    #[serde(default)]
    pub api_key: String,
    pub enabled: bool,
    pub model: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub rpm: Option<u32>,
    #[serde(default)]
    pub daily: Option<u32>,
    #[serde(default)]
    pub monthly: Option<u32>,
    pub context_tokens: u32,
    pub native_tools: bool,
    #[serde(default)]
    pub vision_model: Option<String>, // model used when a request carries images; None = no image input
    #[serde(default)]
    pub extra_models: Vec<String>, // free models a provider's /models doesn't list
    #[serde(default)]
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Config {
    pub version: u32,
    pub providers: Vec<ProviderConfig>, // vec order = fallback chain order
    #[serde(default)]
    pub permissions: Permissions,
    #[serde(default)]
    pub skills: SkillsConfig,
    // keyed by canonical project root
    #[serde(default)]
    pub project_context: HashMap<String, Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SkillsConfig {
    pub include_claude: bool,
}

impl Default for SkillsConfig {
    fn default() -> Self {
        Self {
            include_claude: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Permissions {
    // exact strings only: `npm run lint && rm -rf ~` must never match `npm run lint`
    pub command_allowlist: Vec<String>,
}

pub fn default_providers() -> Vec<ProviderConfig> {
    vec![
        ProviderConfig {
            id: "groq".to_string(),
            name: "Groq".to_string(),
            base_url: "https://api.groq.com/openai/v1".to_string(),
            api_key: String::new(),
            enabled: true,
            model: "openai/gpt-oss-120b".to_string(),
            account_id: None,
            rpm: Some(10),
            daily: Some(100),
            monthly: None,
            context_tokens: 131072,
            native_tools: true,
            vision_model: None,
            extra_models: vec![],
            note: "Free · per-model limits".to_string(),
        },
        ProviderConfig {
            id: "cloudflare".to_string(),
            name: "Cloudflare".to_string(),
            base_url: "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1"
                .to_string(),
            api_key: String::new(),
            enabled: true,
            model: "@cf/openai/gpt-oss-120b".to_string(),
            account_id: None,
            rpm: None,
            daily: None,
            monthly: None,
            context_tokens: 128000,
            native_tools: true,
            vision_model: None,
            extra_models: vec![],
            note: "Free · 10k neurons/day · needs account ID".to_string(),
        },
        ProviderConfig {
            id: "gemini".to_string(),
            name: "Gemini".to_string(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".to_string(),
            api_key: String::new(),
            enabled: true,
            model: "gemini-3.5-flash".to_string(),
            account_id: None,
            rpm: Some(5),
            daily: Some(20),
            monthly: None,
            context_tokens: 1000000,
            native_tools: true,
            vision_model: None,
            extra_models: vec![],
            note: "AI Studio free tier".to_string(),
        },
        ProviderConfig {
            id: "zai".to_string(),
            name: "Z.ai".to_string(),
            base_url: "https://api.z.ai/api/paas/v4".to_string(),
            api_key: String::new(),
            enabled: true,
            model: "glm-4.7-flash".to_string(),
            account_id: None,
            rpm: None,
            daily: None,
            monthly: None,
            context_tokens: 128000,
            native_tools: true,
            vision_model: None,
            extra_models: vec!["glm-4.7-flash".to_string(), "glm-4.5-flash".to_string()],
            note: "Only *-flash models are free".to_string(),
        },
        ProviderConfig {
            id: "cohere".to_string(),
            name: "Cohere".to_string(),
            base_url: "https://api.cohere.ai/compatibility/v1".to_string(),
            api_key: String::new(),
            enabled: true,
            model: "command-a-03-2025".to_string(),
            account_id: None,
            rpm: Some(20),
            daily: None,
            monthly: Some(1000),
            context_tokens: 128000,
            native_tools: true,
            vision_model: None,
            extra_models: vec![],
            note: "Trial key · 1,000 calls/month".to_string(),
        },
    ]
}

/// Image-capable models checked live on 2026-12-14 (Z.ai's was overloaded then; listed free on its pricing page).
fn default_vision(id: &str) -> Option<String> {
    let m = match id {
        "groq" => "qwen/qwen3.8-27b",
        "cloudflare" => "@cf/meta/llama-4-scout-17b-16e-instruct",
        "gemini" => "gemini-3.5-flash-lite",
        "zai" => "glm-4.6v-flash",
        "cohere" => "command-a-vision-07-2025",
        _ => return None,
    };
    Some(m.to_string())
}

fn with_default_vision(mut providers: Vec<ProviderConfig>) -> Vec<ProviderConfig> {
    for p in providers.iter_mut() {
        p.vision_model = default_vision(&p.id);
    }
    providers
}

pub fn default_config() -> Config {
    Config {
        version: 2,
        providers: with_default_vision(default_providers()),
        permissions: Permissions::default(),
        skills: SkillsConfig::default(),
        project_context: HashMap::new(),
    }
}

/// Resolves + creates the app config dir; `config.json` lives there.
pub fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
}

pub fn load(path: &Path) -> Result<Config, String> {
    if !path.exists() {
        return Ok(default_config());
    }
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut config: Config = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let existing_ids: HashSet<String> = config.providers.iter().map(|p| p.id.clone()).collect();
    for def in with_default_vision(default_providers()) {
        if !existing_ids.contains(&def.id) {
            config.providers.push(def);
        }
    }
    // v1 files predate image models: fill the built-in defaults once
    if config.version < 2 {
        for p in config.providers.iter_mut() {
            if p.vision_model.is_none() {
                p.vision_model = default_vision(&p.id);
            }
        }
        config.version = 2;
    }
    Ok(config)
}

/// Writes `bytes` to `path` via a 0600 tmp file + rename so the file is never readable mid-write.
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp_path = PathBuf::from(format!("{}.tmp", path.display()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp_path)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&tmp_path, path).map_err(|e| e.to_string())?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn save(path: &Path, config: &Config) -> Result<(), String> {
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    write_private(path, json.as_bytes())
}

#[derive(Serialize)]
pub struct ProviderView {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub enabled: bool,
    pub has_key: bool,
    pub key_hint: Option<String>,
    pub model: String,
    pub account_id: Option<String>,
    pub needs_account_id: bool,
    pub rpm: Option<u32>,
    pub daily: Option<u32>,
    pub monthly: Option<u32>,
    pub context_tokens: u32,
    pub native_tools: bool,
    pub vision_model: Option<String>,
    pub note: String,
}

#[derive(Serialize)]
pub struct ConfigView {
    pub providers: Vec<ProviderView>,
}

fn key_hint(key: &str) -> Option<String> {
    if key.is_empty() {
        None
    } else if key.chars().count() > 12 {
        // by chars, not bytes: a non-ASCII character in a pasted key must not panic while the config lock is held
        let c: Vec<char> = key.chars().collect();
        Some(format!(
            "{}…{}",
            c[..4].iter().collect::<String>(),
            c[c.len() - 4..].iter().collect::<String>()
        ))
    } else {
        Some("••••".to_string())
    }
}

impl From<&ProviderConfig> for ProviderView {
    fn from(p: &ProviderConfig) -> Self {
        ProviderView {
            id: p.id.clone(),
            name: p.name.clone(),
            base_url: p.base_url.clone(),
            enabled: p.enabled,
            has_key: !p.api_key.is_empty(),
            key_hint: key_hint(&p.api_key),
            model: p.model.clone(),
            account_id: p.account_id.clone(),
            needs_account_id: p.base_url.contains("{account_id}"),
            rpm: p.rpm,
            daily: p.daily,
            monthly: p.monthly,
            context_tokens: p.context_tokens,
            native_tools: p.native_tools,
            vision_model: p.vision_model.clone(),
            note: p.note.clone(),
        }
    }
}

impl Config {
    pub fn to_view(&self) -> ConfigView {
        ConfigView {
            providers: self.providers.iter().map(ProviderView::from).collect(),
        }
    }
}

#[derive(Deserialize, Default)]
pub struct ProviderPatch {
    pub api_key: Option<String>,
    pub enabled: Option<bool>,
    pub model: Option<String>,
    pub account_id: Option<String>,
    pub rpm: Option<Option<u32>>,
    pub daily: Option<Option<u32>>,
    pub monthly: Option<Option<u32>>,
    pub native_tools: Option<bool>,
    pub vision_model: Option<Option<String>>,
}

pub fn apply_patch(config: &mut Config, id: &str, patch: ProviderPatch) -> Result<(), String> {
    let provider = config
        .providers
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| "unknown provider".to_string())?;
    if let Some(key) = patch.api_key {
        provider.api_key = key.trim().to_string();
    }
    if let Some(enabled) = patch.enabled {
        provider.enabled = enabled;
    }
    if let Some(native_tools) = patch.native_tools {
        provider.native_tools = native_tools;
    }
    if let Some(vision) = patch.vision_model {
        provider.vision_model = vision
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty());
    }
    if let Some(model) = patch.model {
        provider.model = model;
    }
    if let Some(account_id) = patch.account_id {
        let trimmed = account_id.trim();
        provider.account_id = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(rpm) = patch.rpm {
        provider.rpm = rpm;
    }
    if let Some(daily) = patch.daily {
        provider.daily = daily;
    }
    if let Some(monthly) = patch.monthly {
        provider.monthly = monthly;
    }
    Ok(())
}

/// ids not listed in `ids` keep their relative order, appended at the end.
#[derive(Deserialize)]
pub struct NewProvider {
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub native_tools: bool,
    pub context_tokens: u32,
}

/// Adds a custom OpenAI-compatible provider and returns its id.
pub fn add_custom(config: &mut Config, np: NewProvider) -> Result<String, String> {
    let name = np.name.trim();
    if name.is_empty() || name.chars().count() > 40 {
        return Err("name must be 1–40 characters".to_string());
    }
    let base_url = np.base_url.trim().trim_end_matches('/').to_string();
    // plain http would send the key unencrypted, so only local servers (Ollama, LM Studio) may use it
    let local = ["http://localhost", "http://127.0.0.1"].iter().any(|p| {
        base_url == *p
            || base_url.starts_with(&format!("{p}:"))
            || base_url.starts_with(&format!("{p}/"))
    });
    if !(base_url.starts_with("https://") || local) {
        return Err(
            "base URL must start with https:// (or http://localhost for a local server)"
                .to_string(),
        );
    }
    let model = np.model.trim();
    if model.is_empty() {
        return Err("model is required".to_string());
    }
    if !(1024..=2_000_000).contains(&np.context_tokens) {
        return Err("context size must be between 1,024 and 2,000,000 tokens".to_string());
    }
    let mut slug = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let base_id = format!("custom-{}", slug.trim_matches('-'));
    let mut id = base_id.clone();
    let mut n = 2;
    while config.providers.iter().any(|p| p.id == id) {
        id = format!("{base_id}-{n}");
        n += 1;
    }
    config.providers.push(ProviderConfig {
        id: id.clone(),
        name: name.to_string(),
        base_url,
        api_key: String::new(),
        enabled: true,
        model: model.to_string(),
        account_id: None,
        rpm: None,
        daily: None,
        monthly: None,
        context_tokens: np.context_tokens,
        native_tools: np.native_tools,
        vision_model: None,
        extra_models: Vec::new(),
        note: "Custom OpenAI-compatible endpoint".to_string(),
    });
    Ok(id)
}

pub fn remove_custom(config: &mut Config, id: &str) -> Result<(), String> {
    if !id.starts_with("custom-") {
        return Err("built-in providers can't be removed".to_string());
    }
    let before = config.providers.len();
    config.providers.retain(|p| p.id != id);
    if config.providers.len() == before {
        return Err("unknown provider".to_string());
    }
    Ok(())
}

pub fn set_order(config: &mut Config, ids: &[String]) {
    let mut remaining = std::mem::take(&mut config.providers);
    let mut ordered = Vec::with_capacity(remaining.len());
    for id in ids {
        if let Some(pos) = remaining.iter().position(|p| &p.id == id) {
            ordered.push(remaining.remove(pos));
        }
    }
    ordered.extend(remaining);
    config.providers = ordered;
}

/// Test helper for the opt-in live check: lines `KEY=VALUE` (blank/# skipped, "export " and quotes stripped) mapped to known provider fields.
#[cfg(test)]
pub fn parse_env(text: &str) -> (Vec<(String, String, String)>, Vec<String>) {
    let mut applied = Vec::new();
    let mut ignored = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        let name = name.trim();
        let mut value = value.trim();
        if value.len() >= 2 {
            let bytes = value.as_bytes();
            let first = bytes[0];
            let last = bytes[value.len() - 1];
            if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
                value = &value[1..value.len() - 1];
            }
        }
        if value.is_empty() {
            continue;
        }
        match name {
            "GEMINI_API_KEY" => {
                applied.push(("gemini".to_string(), "key".to_string(), value.to_string()))
            }
            "GROQ_API_KEY" => {
                applied.push(("groq".to_string(), "key".to_string(), value.to_string()))
            }
            "Z_API_KEY" | "ZAI_API_KEY" => {
                applied.push(("zai".to_string(), "key".to_string(), value.to_string()))
            }
            "CLOUDFLARE_API_KEY" | "CLOUDFLARE_API_TOKEN" => applied.push((
                "cloudflare".to_string(),
                "key".to_string(),
                value.to_string(),
            )),
            "CLOUDFLARE_ACCOUNT_ID" => applied.push((
                "cloudflare".to_string(),
                "account_id".to_string(),
                value.to_string(),
            )),
            "COHERE_API_KEY" => {
                applied.push(("cohere".to_string(), "key".to_string(), value.to_string()))
            }
            other => ignored.push(other.to_string()),
        }
    }
    (applied, ignored)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v1_config_gets_default_vision_models_once() {
        let dir = std::env::temp_dir().join(format!("nexus-v1-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let mut c = default_config();
        c.version = 1;
        for p in c.providers.iter_mut() {
            p.vision_model = None;
        }
        save(&path, &c).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 2);
        let groq = loaded.providers.iter().find(|p| p.id == "groq").unwrap();
        assert_eq!(groq.vision_model.as_deref(), Some("qwen/qwen3.8-27b"));
    }

    #[test]
    fn key_hint_non_ascii_does_not_panic() {
        assert_eq!(
            key_hint("\u{200b}abcdefghijklmnop").unwrap(),
            "\u{200b}abc…mnop"
        );
    }

    fn np(name: &str, url: &str) -> NewProvider {
        NewProvider {
            name: name.into(),
            base_url: url.into(),
            model: "m".into(),
            native_tools: true,
            context_tokens: 32000,
        }
    }

    #[test]
    fn add_custom_validates_and_makes_unique_ids() {
        let mut c = default_config();
        assert_eq!(
            add_custom(&mut c, np("My LLM", "https://api.example.com/v1/")).unwrap(),
            "custom-my-llm"
        );
        assert_eq!(
            add_custom(&mut c, np("My LLM", "https://x.example.com")).unwrap(),
            "custom-my-llm-2"
        );
        assert_eq!(
            c.providers.last().unwrap().base_url,
            "https://x.example.com"
        );
        assert!(add_custom(&mut c, np("Ollama", "http://localhost:11434/v1")).is_ok());
        assert!(add_custom(&mut c, np("Bad", "http://example.com")).is_err());
        assert!(add_custom(&mut c, np("Sneaky", "http://localhost.evil.com")).is_err());
        assert!(add_custom(&mut c, np("", "https://a.b")).is_err());
    }

    #[test]
    fn remove_custom_refuses_builtins() {
        let mut c = default_config();
        assert!(remove_custom(&mut c, "groq").is_err());
        let id = add_custom(&mut c, np("X", "https://a.b")).unwrap();
        assert!(remove_custom(&mut c, &id).is_ok());
        assert!(c.providers.iter().all(|p| p.id != id));
    }

    #[test]
    fn save_sets_mode_600() {
        let dir = std::env::temp_dir().join(format!("nexus-test-save-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        save(&path, &default_config()).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_appends_missing_default_providers() {
        let dir = std::env::temp_dir().join(format!("nexus-test-load-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let mut providers = default_providers();
        providers.truncate(1);
        save(
            &path,
            &Config {
                version: 1,
                providers,
                permissions: Permissions::default(),
                skills: SkillsConfig::default(),
                project_context: HashMap::new(),
            },
        )
        .unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.providers.len(), 5);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_parse_error_does_not_overwrite() {
        let dir = std::env::temp_dir().join(format!("nexus-test-bad-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        fs::write(&path, "not json").unwrap();
        assert!(load(&path).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn view_never_contains_raw_key() {
        let mut config = default_config();
        config.providers[0].api_key = "gsk_supersecretkey1234567890".to_string();
        let view = config.to_view();
        let json = serde_json::to_string(&view).unwrap();
        assert!(!json.contains("supersecretkey"));
        assert!(json.contains("gsk_…7890"));
    }

    #[test]
    fn key_hint_short_vs_long() {
        assert_eq!(key_hint(""), None);
        assert_eq!(key_hint("short"), Some("••••".to_string()));
        assert_eq!(
            key_hint("gsk_1234567890abcd"),
            Some("gsk_…abcd".to_string())
        );
    }

    #[test]
    fn patch_unknown_provider_errors() {
        let mut config = default_config();
        let err = apply_patch(&mut config, "nope", ProviderPatch::default()).unwrap_err();
        assert_eq!(err, "unknown provider");
    }

    #[test]
    fn patch_clears_key_and_account_id() {
        let mut config = default_config();
        apply_patch(
            &mut config,
            "groq",
            ProviderPatch {
                api_key: Some("  abc  ".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(config.providers[0].api_key, "abc");
        apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                account_id: Some(" acc1 ".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(config.providers[1].account_id, Some("acc1".to_string()));
        apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                account_id: Some("".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(config.providers[1].account_id, None);
    }

    #[test]
    fn set_order_keeps_unlisted_at_end() {
        let mut config = default_config();
        set_order(&mut config, &["cohere".to_string(), "groq".to_string()]);
        let ids: Vec<&str> = config.providers.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["cohere", "groq", "cloudflare", "gemini", "zai"]);
    }

    #[test]
    fn parse_env_maps_known_names_and_ignores_unknown() {
        let (applied, ignored) = parse_env("GROQ_API_KEY=abc\nSAMBANOVE_API_KEY=xyz\n");
        assert_eq!(
            applied,
            vec![("groq".to_string(), "key".to_string(), "abc".to_string())]
        );
        assert_eq!(ignored, vec!["SAMBANOVE_API_KEY".to_string()]);
    }

    #[test]
    fn parse_env_handles_quotes_export_and_comments() {
        let text = "# comment\nexport GEMINI_API_KEY=\"abc123\"\n\nZAI_API_KEY='zzz'\nCLOUDFLARE_ACCOUNT_ID=acc\n";
        let (applied, ignored) = parse_env(text);
        assert_eq!(
            applied,
            vec![
                (
                    "gemini".to_string(),
                    "key".to_string(),
                    "abc123".to_string()
                ),
                ("zai".to_string(), "key".to_string(), "zzz".to_string()),
                (
                    "cloudflare".to_string(),
                    "account_id".to_string(),
                    "acc".to_string()
                ),
            ]
        );
        assert!(ignored.is_empty());
    }
}
