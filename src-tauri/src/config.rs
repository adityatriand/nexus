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
    // more keys for the same provider; the router tries these after api_key
    #[serde(default)]
    pub extra_keys: Vec<String>,
    // account id for each extra key, same order as extra_keys. Empty means the provider account id.
    #[serde(default)]
    pub extra_account_ids: Vec<String>,
    // extra model ids to try when the selected model is rate-limited
    #[serde(default)]
    pub fallback_models: Vec<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub trains_on_data: bool,
    #[serde(default)]
    pub privacy_note: String,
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
    // keyed by canonical project root
    #[serde(default)]
    pub project_verify: HashMap<String, String>,
    #[serde(default = "default_privacy_guard")]
    pub privacy_guard: bool,
    // per-project override of privacy_guard, keyed by canonical project root
    #[serde(default)]
    pub project_privacy: HashMap<String, bool>,
}

fn default_privacy_guard() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SkillsConfig {
    /// When true, ~/.claude is one of the imported folders. Old configs only had this flag.
    #[serde(default = "default_include_claude")]
    pub include_claude: bool,
    /// Other folders to read. Each may contain skills/ and commands/, or be that folder itself.
    #[serde(default)]
    pub extra_dirs: Vec<String>,
    /// When true, built-in skills are part of every action. Turn off to use only your own skills.
    #[serde(default = "default_include_claude")]
    pub builtin: bool,
    /// Skill and command ids turned off one by one in Settings (e.g. "skill:builtin:ui-design").
    #[serde(default)]
    pub disabled: Vec<String>,
}

fn default_include_claude() -> bool {
    true
}

impl Default for SkillsConfig {
    fn default() -> Self {
        Self {
            include_claude: true,
            extra_dirs: Vec::new(),
            builtin: true,
            disabled: Vec::new(),
        }
    }
}

#[derive(Serialize, Clone)]
pub struct SkillsDirs {
    pub dirs: Vec<String>,
    pub builtin: bool,
}

const MAX_SKILL_DIRS: usize = 8;

/// Folders the scanner should read, in the order the user sees them.
pub fn imported_skill_dirs(home: &Path, skills: &SkillsConfig) -> Vec<String> {
    let mut dirs = Vec::new();
    if skills.include_claude {
        dirs.push(home.join(".claude").to_string_lossy().to_string());
    }
    for dir in &skills.extra_dirs {
        if !dirs.iter().any(|d| d == dir) {
            dirs.push(dir.clone());
        }
        if dirs.len() >= MAX_SKILL_DIRS {
            break;
        }
    }
    dirs
}

/// Saves a folder list. ~/.claude stays on the old flag so an existing config keeps its meaning.
pub fn set_imported_skill_dirs(
    home: &Path,
    skills: &mut SkillsConfig,
    dirs: &[String],
) -> Result<Vec<String>, String> {
    if dirs.len() > MAX_SKILL_DIRS {
        return Err(format!("{MAX_SKILL_DIRS} folders is the maximum"));
    }
    let claude = home.join(".claude");
    let claude_real = claude.canonicalize().unwrap_or_else(|_| claude.clone());
    let mut include_claude = false;
    let mut extra = Vec::new();
    for raw in dirs {
        let path = PathBuf::from(raw.trim());
        if path.as_os_str().is_empty() {
            continue;
        }
        let resolved = if path.exists() {
            let canon = path.canonicalize().map_err(|e| e.to_string())?;
            if !canon.is_dir() {
                return Err(format!("{} is not a folder", canon.display()));
            }
            canon
        } else if path == claude || path == claude_real {
            claude.clone()
        } else {
            return Err(format!("{} is not a folder", path.display()));
        };
        if resolved == claude || resolved == claude_real {
            include_claude = true;
            continue;
        }
        let text = resolved.to_string_lossy().to_string();
        if !extra.contains(&text) {
            extra.push(text);
        }
    }
    skills.include_claude = include_claude;
    skills.extra_dirs = extra;
    Ok(imported_skill_dirs(home, skills))
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Permissions {
    // exact strings only: `npm run lint && rm -rf ~` must never match `npm run lint`
    pub command_allowlist: Vec<String>,
}

#[derive(Serialize)]
pub struct PrivacySettings {
    pub guard: bool,
    /// override for the open project (None = follows `guard`)
    pub project: Option<bool>,
    /// what is enforced right now
    pub effective: bool,
}

impl Config {
    pub fn privacy_for(&self, root: Option<&str>) -> PrivacySettings {
        let project = root.and_then(|r| self.project_privacy.get(r).copied());
        PrivacySettings {
            guard: self.privacy_guard,
            project,
            effective: project.unwrap_or(self.privacy_guard),
        }
    }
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
            extra_keys: vec![],
            extra_account_ids: vec![],
            fallback_models: vec![],
            note: "Free · per-model limits".to_string(),
            trains_on_data: false, // overwritten by with_default_privacy
            privacy_note: String::new(),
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
            extra_keys: vec![],
            extra_account_ids: vec![],
            fallback_models: vec![],
            note: "Free · 10k neurons/day · needs account ID".to_string(),
            trains_on_data: false,
            privacy_note: String::new(),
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
            extra_keys: vec![],
            extra_account_ids: vec![],
            fallback_models: vec![],
            note: "AI Studio free tier".to_string(),
            trains_on_data: false,
            privacy_note: String::new(),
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
            extra_keys: vec![],
            extra_account_ids: vec![],
            fallback_models: vec![],
            note: "Only *-flash models are free".to_string(),
            trains_on_data: false,
            privacy_note: String::new(),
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
            extra_keys: vec![],
            extra_account_ids: vec![],
            fallback_models: vec![],
            note: "Trial key · 1,000 calls/month".to_string(),
            trains_on_data: false,
            privacy_note: String::new(),
        },
    ]
}

/// Official terms checked 2026-12-15; unknown/custom providers default to "assume it trains".
fn default_privacy(id: &str) -> (bool, String) {
    match id {
        "gemini" => (
            true,
            "Unpaid Services: Google uses the content you submit… to improve; human reviewers may read it"
                .to_string(),
        ),
        "cohere" => (
            true,
            "trial: input/output may be used for research and development, de-identified".to_string(),
        ),
        "groq" => (
            false,
            "not permitted to use Inputs or Outputs for training".to_string(),
        ),
        "cloudflare" => (
            false,
            "does not use Customer Content… to train AI models".to_string(),
        ),
        "zai" => (
            false,
            "will not train models on End User Content except for abuse/safety".to_string(),
        ),
        _ => (
            true,
            "Unknown terms — marked as training until you change it".to_string(),
        ),
    }
}

fn with_default_privacy(mut providers: Vec<ProviderConfig>) -> Vec<ProviderConfig> {
    for p in providers.iter_mut() {
        let (trains_on_data, privacy_note) = default_privacy(&p.id);
        p.trains_on_data = trains_on_data;
        p.privacy_note = privacy_note;
    }
    providers
}

/// A plain http endpoint would send the key unencrypted, so only local servers (Ollama, LM Studio) may use it.
fn is_local_base_url(base_url: &str) -> bool {
    ["http://localhost", "http://127.0.0.1"].iter().any(|p| {
        base_url == *p
            || base_url.starts_with(&format!("{p}:"))
            || base_url.starts_with(&format!("{p}/"))
    })
}

fn custom_privacy(local: bool) -> (bool, String) {
    if local {
        (false, "Local model — data stays on this Mac".to_string())
    } else {
        (
            true,
            "Unknown terms — marked as training until you change it".to_string(),
        )
    }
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
        version: 3,
        providers: with_default_privacy(with_default_vision(default_providers())),
        permissions: Permissions::default(),
        skills: SkillsConfig::default(),
        project_context: HashMap::new(),
        project_verify: HashMap::new(),
        privacy_guard: true,
        project_privacy: HashMap::new(),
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
    for def in with_default_privacy(with_default_vision(default_providers())) {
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
    // v2 files predate the privacy guard: fill trains_on_data/privacy_note once
    if config.version < 3 {
        for p in config.providers.iter_mut() {
            let (trains_on_data, privacy_note) = if p.id.starts_with("custom-") {
                custom_privacy(is_local_base_url(&p.base_url))
            } else {
                default_privacy(&p.id)
            };
            p.trains_on_data = trains_on_data;
            p.privacy_note = privacy_note;
        }
        config.version = 3;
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
    pub key_count: usize,
    pub key_hints: Vec<String>,
    pub key_accounts: Vec<String>,
    pub model: String,
    pub free_models: Vec<String>,
    pub fallback_models: Vec<String>,
    pub account_id: Option<String>,
    pub needs_account_id: bool,
    pub rpm: Option<u32>,
    pub daily: Option<u32>,
    pub monthly: Option<u32>,
    pub context_tokens: u32,
    pub native_tools: bool,
    pub vision_model: Option<String>,
    pub note: String,
    pub trains_on_data: bool,
    pub privacy_note: String,
    pub key_guide: Option<String>,
}

#[derive(Serialize)]
pub struct ConfigView {
    pub providers: Vec<ProviderView>,
}

/// Non-empty keys in try order: the primary key, then extras, duplicates dropped.
pub fn provider_keys(p: &ProviderConfig) -> Vec<String> {
    let mut keys = Vec::new();
    for key in std::iter::once(p.api_key.as_str()).chain(p.extra_keys.iter().map(String::as_str)) {
        let trimmed = key.trim();
        if !trimmed.is_empty() && !keys.iter().any(|k: &String| k == trimmed) {
            keys.push(trimmed.to_string());
        }
    }
    keys
}

fn set_keys(p: &mut ProviderConfig, keys: Vec<String>) {
    let previous: Vec<(String, String)> = p
        .extra_keys
        .iter()
        .cloned()
        .zip(
            p.extra_account_ids
                .iter()
                .cloned()
                .chain(std::iter::repeat(String::new())),
        )
        .collect();
    let mut unique = Vec::new();
    for key in keys {
        let trimmed = key.trim().to_string();
        if !trimmed.is_empty() && !unique.contains(&trimmed) {
            unique.push(trimmed);
        }
    }
    let new_primary = unique.first().cloned().unwrap_or_default();
    if new_primary != p.api_key.trim() {
        if let Some((_, account)) = previous.iter().find(|(key, _)| key.trim() == new_primary) {
            let account = account.trim();
            if !account.is_empty() {
                p.account_id = Some(account.to_string());
            }
        }
    }
    p.api_key = new_primary;
    p.extra_keys = unique.into_iter().skip(1).collect();
    p.extra_account_ids = p
        .extra_keys
        .iter()
        .map(|key| {
            previous
                .iter()
                .find(|(prev, _)| prev.trim() == key.trim())
                .map(|(_, account)| account.clone())
                .unwrap_or_default()
        })
        .collect();
}

/// Account id the request URL should use for this key. Extra keys saved before per-key
/// account ids existed keep using the provider's account id.
pub fn account_for_key(p: &ProviderConfig, index: usize) -> Option<String> {
    let own = if index == 0 {
        p.account_id.clone().unwrap_or_default()
    } else {
        p.extra_account_ids
            .get(index - 1)
            .cloned()
            .unwrap_or_default()
    };
    let own = own.trim();
    if !own.is_empty() {
        return Some(own.to_string());
    }
    p.account_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

/// Free chat models the router may try after the selected one is rate-limited.
/// Only ids already verified in this app; add more with fallback_models.
fn default_free_models(id: &str) -> Vec<String> {
    match id {
        "groq" => vec!["openai/gpt-oss-120b".to_string()],
        "cloudflare" => vec!["@cf/openai/gpt-oss-120b".to_string()],
        "gemini" => vec![
            "gemini-3.5-flash".to_string(),
            "gemini-3.5-flash-lite".to_string(),
        ],
        "zai" => vec!["glm-4.7-flash".to_string(), "glm-4.5-flash".to_string()],
        "cohere" => vec!["command-a-03-2025".to_string()],
        _ => vec![],
    }
}

pub fn routable_models(p: &ProviderConfig) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |model: &str| {
        let model = model.trim();
        if !model.is_empty() && !out.iter().any(|m: &String| m == model) {
            out.push(model.to_string());
        }
    };
    push(&p.model);
    for model in default_free_models(&p.id) {
        push(&model);
    }
    for model in &p.extra_models {
        push(model);
    }
    for model in &p.fallback_models {
        push(model);
    }
    out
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
        let keys = provider_keys(p);
        ProviderView {
            id: p.id.clone(),
            name: p.name.clone(),
            base_url: p.base_url.clone(),
            enabled: p.enabled,
            has_key: !keys.is_empty(),
            key_hint: keys.first().and_then(|k| key_hint(k)),
            key_count: keys.len(),
            key_hints: keys.iter().filter_map(|k| key_hint(k)).collect(),
            key_accounts: (0..keys.len())
                .map(|index| account_for_key(p, index).unwrap_or_default())
                .collect(),
            model: p.model.clone(),
            free_models: routable_models(p),
            fallback_models: p.fallback_models.clone(),
            account_id: p.account_id.clone(),
            needs_account_id: p.base_url.contains("{account_id}"),
            rpm: p.rpm,
            daily: p.daily,
            monthly: p.monthly,
            context_tokens: p.context_tokens,
            native_tools: p.native_tools,
            vision_model: p.vision_model.clone(),
            note: p.note.clone(),
            trains_on_data: p.trains_on_data,
            privacy_note: p.privacy_note.clone(),
            key_guide: key_guide(&p.id),
        }
    }
}

fn key_guide(id: &str) -> Option<String> {
    let (steps, url) = match id {
        "groq" => (
            "Sign in, create a key, and paste it. It is shown once and starts with gsk_.",
            "https://console.groq.com/keys",
        ),
        "cloudflare" => (
            "Create a Workers AI API token and paste it with the account ID it belongs to. A key from another account needs that account's ID. The token is shown once.",
            "https://developers.cloudflare.com/workers-ai/get-started/rest-api/",
        ),
        "gemini" => (
            "Sign in with Google, create a key, and paste it. Free-tier text may be used to train Google's models.",
            "https://aistudio.google.com/apikey",
        ),
        "zai" => (
            "Sign in, create an API key, and paste it. The flash models are the free ones.",
            "https://z.ai/manage-apikey/apikey-list",
        ),
        "cohere" => (
            "Sign up and copy the trial key. It allows about 1,000 calls a month.",
            "https://dashboard.cohere.com/api-keys",
        ),
        _ => return None,
    };
    Some(format!("{steps} {url}"))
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
    pub add_key: Option<String>,
    pub add_account_id: Option<String>,
    pub remove_key: Option<usize>,
    pub clear_keys: Option<bool>,
    pub add_model: Option<String>,
    pub remove_model: Option<String>,
    pub enabled: Option<bool>,
    pub model: Option<String>,
    pub account_id: Option<String>,
    pub rpm: Option<Option<u32>>,
    pub daily: Option<Option<u32>>,
    pub monthly: Option<Option<u32>>,
    pub native_tools: Option<bool>,
    pub vision_model: Option<Option<String>>,
    pub trains_on_data: Option<bool>,
}

pub fn apply_patch(config: &mut Config, id: &str, patch: ProviderPatch) -> Result<(), String> {
    let provider = config
        .providers
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| "unknown provider".to_string())?;
    if let Some(true) = patch.clear_keys {
        set_keys(provider, Vec::new());
    }
    if let Some(key) = patch.api_key {
        let trimmed = key.trim().to_string();
        let mut keys = provider_keys(provider);
        if trimmed.is_empty() {
            if !keys.is_empty() {
                keys.remove(0);
            }
        } else if keys.is_empty() {
            keys.push(trimmed);
        } else {
            keys[0] = trimmed;
        }
        set_keys(provider, keys);
    }
    if let Some(key) = patch.add_key {
        let trimmed = key.trim().to_string();
        if trimmed.is_empty() {
            return Err("key is empty".to_string());
        }
        let account = patch
            .add_account_id
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_string();
        if provider.base_url.contains("{account_id}") && account.is_empty() {
            return Err("this key needs the account ID it belongs to".to_string());
        }
        let mut keys = provider_keys(provider);
        if keys.iter().any(|k| k == &trimmed) {
            return Err("that key is already saved".to_string());
        }
        if keys.len() >= 8 {
            return Err("8 keys is the maximum for one provider".to_string());
        }
        keys.push(trimmed.clone());
        set_keys(provider, keys);
        if provider.api_key == trimmed {
            if !account.is_empty() {
                provider.account_id = Some(account);
            }
        } else if let Some(pos) = provider.extra_keys.iter().position(|k| k == &trimmed) {
            if provider.extra_account_ids.len() < provider.extra_keys.len() {
                provider
                    .extra_account_ids
                    .resize(provider.extra_keys.len(), String::new());
            }
            provider.extra_account_ids[pos] = account;
        }
    }
    if let Some(index) = patch.remove_key {
        let mut keys = provider_keys(provider);
        if index >= keys.len() {
            return Err("unknown key".to_string());
        }
        keys.remove(index);
        set_keys(provider, keys);
    }
    if let Some(model) = patch.add_model {
        let trimmed = model.trim().to_string();
        if trimmed.is_empty() {
            return Err("model is empty".to_string());
        }
        if !provider.fallback_models.iter().any(|m| m == &trimmed) && trimmed != provider.model {
            provider.fallback_models.push(trimmed);
        }
    }
    if let Some(model) = patch.remove_model {
        provider.fallback_models.retain(|m| m != &model);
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
    if let Some(trains_on_data) = patch.trains_on_data {
        provider.trains_on_data = trains_on_data;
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
    let local = is_local_base_url(&base_url);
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
    let (trains_on_data, privacy_note) = custom_privacy(local);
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
        extra_keys: Vec::new(),
        extra_account_ids: Vec::new(),
        fallback_models: Vec::new(),
        note: "Custom OpenAI-compatible endpoint".to_string(),
        trains_on_data,
        privacy_note,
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
    fn project_privacy_overrides_global() {
        let mut c = default_config();
        assert!(c.privacy_for(Some("/p")).effective);
        c.project_privacy.insert("/p".into(), false);
        let s = c.privacy_for(Some("/p"));
        assert_eq!(
            (s.guard, s.project, s.effective),
            (true, Some(false), false)
        );
        assert!(c.privacy_for(Some("/other")).effective);
        assert!(c.privacy_for(None).effective);
    }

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
        assert_eq!(loaded.version, 3); // v1 -> v2 (vision) -> v3 (privacy), in one load
        let groq = loaded.providers.iter().find(|p| p.id == "groq").unwrap();
        assert_eq!(groq.vision_model.as_deref(), Some("qwen/qwen3.8-27b"));
    }

    #[test]
    fn v2_config_migrates_privacy_fields() {
        let dir = std::env::temp_dir().join(format!("nexus-v2-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let mut c = default_config();
        c.version = 2;
        for p in c.providers.iter_mut() {
            p.trains_on_data = false;
            p.privacy_note = String::new();
        }
        save(&path, &c).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 3);
        let gemini = loaded.providers.iter().find(|p| p.id == "gemini").unwrap();
        assert!(gemini.trains_on_data);
        let groq = loaded.providers.iter().find(|p| p.id == "groq").unwrap();
        assert!(!groq.trains_on_data);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn default_providers_have_expected_trains_on_data() {
        let cfg = default_config();
        let get = |id: &str| {
            cfg.providers
                .iter()
                .find(|p| p.id == id)
                .unwrap()
                .trains_on_data
        };
        assert!(get("gemini"));
        assert!(get("cohere"));
        assert!(!get("groq"));
        assert!(!get("cloudflare"));
        assert!(!get("zai"));
    }

    #[test]
    fn default_providers_tell_you_where_the_key_comes_from() {
        let cfg = default_config();
        let guide = |id: &str| {
            ProviderView::from(cfg.providers.iter().find(|p| p.id == id).unwrap())
                .key_guide
                .unwrap()
        };
        assert!(guide("groq").contains("console.groq.com/keys"));
        assert!(guide("cloudflare").contains("developers.cloudflare.com/workers-ai"));
        assert!(guide("gemini").contains("aistudio.google.com/apikey"));
        assert!(guide("zai").contains("z.ai/manage-apikey"));
        assert!(guide("cohere").contains("dashboard.cohere.com/api-keys"));
    }

    #[test]
    fn imported_dirs_keep_claude_on_the_old_flag() {
        let home = PathBuf::from("/tmp/nexus-home");
        let mut skills = SkillsConfig::default();
        let dirs = imported_skill_dirs(&home, &skills);
        assert_eq!(
            dirs,
            vec![home.join(".claude").to_string_lossy().to_string()]
        );
        let saved = set_imported_skill_dirs(&home, &mut skills, &dirs).unwrap();
        assert!(skills.include_claude);
        assert!(skills.extra_dirs.is_empty());
        assert_eq!(saved, dirs);
        let without = set_imported_skill_dirs(&home, &mut skills, &[]).unwrap();
        assert!(!skills.include_claude);
        assert!(without.is_empty());
    }

    #[test]
    fn privacy_guard_defaults_true_when_missing_from_json() {
        let mut v = serde_json::to_value(default_config()).unwrap();
        v.as_object_mut().unwrap().remove("privacy_guard");
        let cfg: Config = serde_json::from_value(v).unwrap();
        assert!(cfg.privacy_guard);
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
    fn add_custom_sets_trains_on_data_by_locality() {
        let mut c = default_config();
        let id = add_custom(&mut c, np("Remote", "https://api.example.com")).unwrap();
        let p = c.providers.iter().find(|p| p.id == id).unwrap();
        assert!(p.trains_on_data);
        assert_eq!(
            p.privacy_note,
            "Unknown terms — marked as training until you change it"
        );

        let id2 = add_custom(&mut c, np("Local", "http://localhost:11434/v1")).unwrap();
        let p2 = c.providers.iter().find(|p| p.id == id2).unwrap();
        assert!(!p2.trains_on_data);
        assert_eq!(p2.privacy_note, "Local model — data stays on this Mac");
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
                project_verify: HashMap::new(),
                privacy_guard: true,
                project_privacy: HashMap::new(),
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
        config.providers[0].extra_keys = vec!["gsk_anotherextrakey1234567890".to_string()];
        let view = config.to_view();
        let json = serde_json::to_string(&view).unwrap();
        assert!(!json.contains("supersecretkey"));
        assert!(!json.contains("anotherextrakey"));
        assert!(json.contains("gsk_…7890"));
        assert_eq!(view.providers[0].key_count, 2);
    }

    #[test]
    fn add_key_appends_and_remove_promotes() {
        let mut config = default_config();
        apply_patch(
            &mut config,
            "groq",
            ProviderPatch {
                api_key: Some("primary-key-1111".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        apply_patch(
            &mut config,
            "groq",
            ProviderPatch {
                add_key: Some(" second-key-2222 ".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            provider_keys(&config.providers[0]),
            vec![
                "primary-key-1111".to_string(),
                "second-key-2222".to_string()
            ]
        );
        apply_patch(
            &mut config,
            "groq",
            ProviderPatch {
                remove_key: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(config.providers[0].api_key, "second-key-2222");
        assert!(config.providers[0].extra_keys.is_empty());
    }

    #[test]
    fn cloudflare_key_from_another_account_keeps_that_account_id() {
        let mut config = default_config();
        apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                api_key: Some("cf-key-a".to_string()),
                account_id: Some("account-a".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                add_key: Some("cf-key-b".to_string()),
                add_account_id: Some(" account-b ".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        let cf = config.providers.iter().find(|p| p.id == "cloudflare").unwrap();
        assert_eq!(account_for_key(cf, 0).as_deref(), Some("account-a"));
        assert_eq!(account_for_key(cf, 1).as_deref(), Some("account-b"));
        apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                remove_key: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
        let cf = config.providers.iter().find(|p| p.id == "cloudflare").unwrap();
        assert_eq!(cf.api_key, "cf-key-b");
        assert_eq!(cf.account_id.as_deref(), Some("account-b"));
        assert!(cf.extra_keys.is_empty());
    }

    #[test]
    fn cloudflare_extra_key_without_account_id_is_rejected() {
        let mut config = default_config();
        apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                api_key: Some("cf-key-a".to_string()),
                account_id: Some("account-a".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        let err = apply_patch(
            &mut config,
            "cloudflare",
            ProviderPatch {
                add_key: Some("cf-key-b".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("account ID"));
        let cf = config.providers.iter().find(|p| p.id == "cloudflare").unwrap();
        assert_eq!(provider_keys(cf).len(), 1);
    }

    #[test]
    fn older_extra_key_still_uses_the_provider_account() {
        let mut config = default_config();
        let cf = config.providers.iter_mut().find(|p| p.id == "cloudflare").unwrap();
        cf.api_key = "cf-key-a".to_string();
        cf.extra_keys = vec!["cf-key-b".to_string()];
        cf.account_id = Some("account-a".to_string());
        assert_eq!(account_for_key(cf, 1).as_deref(), Some("account-a"));
    }

    #[test]
    fn routable_models_keep_the_selected_model_first() {
        let config = default_config();
        let gemini = config.providers.iter().find(|p| p.id == "gemini").unwrap();
        let models = routable_models(gemini);
        assert_eq!(models[0], "gemini-3.5-flash");
        assert!(models.contains(&"gemini-3.5-flash-lite".to_string()));
        let zai = config.providers.iter().find(|p| p.id == "zai").unwrap();
        let zai_models = routable_models(zai);
        assert_eq!(zai_models[0], "glm-4.7-flash");
        assert!(zai_models.contains(&"glm-4.5-flash".to_string()));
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
