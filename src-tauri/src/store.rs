use crate::config;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use tauri::Manager;

const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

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

pub fn router_log_append(dir: &Path, entry: &serde_json::Value) -> Result<(), String> {
    if !entry.is_object() {
        return Err("entry must be an object".to_string());
    }
    let line = serde_json::to_string(entry).map_err(|e| e.to_string())?;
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
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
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
            serde_json::json!({"id": "b", "title": "B", "updated_at": 2}).to_string(),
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
        fs::remove_dir_all(&dir).unwrap();
    }
}
