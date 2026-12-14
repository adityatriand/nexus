use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_MESSAGE_CHARS: usize = 8_000;
const MAX_MESSAGES: usize = 60;
const MAX_SESSION_BYTES: u64 = 50 * 1024 * 1024;
const MAX_SESSIONS: usize = 300;

#[derive(Serialize)]
pub struct ChatMeta {
    pub id: String,
    pub source: String, // "claude" | "cursor"
    pub title: String,
    pub project_path: Option<String>,
    pub updated_at: i64, // epoch ms
    pub messages: usize,
}

#[derive(Serialize)]
pub struct ImportedMessage {
    pub role: String, // "user" | "assistant"
    pub text: String,
}

/// Merges consecutive same-role messages, caps each text, keeps only the last `MAX_MESSAGES`.
fn finalize_messages(messages: Vec<(String, String)>) -> Vec<ImportedMessage> {
    let mut merged: Vec<(String, String)> = Vec::new();
    for (role, text) in messages {
        match merged.last_mut() {
            Some(last) if last.0 == role => {
                last.1.push_str("\n\n");
                last.1.push_str(&text);
            }
            _ => merged.push((role, text)),
        }
    }
    let dropped = merged.len().saturating_sub(MAX_MESSAGES);
    let mut out = Vec::new();
    if dropped > 0 {
        out.push(ImportedMessage {
            role: "user".to_string(),
            text: format!(
                "[{} earlier messages from the imported chat omitted]",
                dropped
            ),
        });
    }
    for (role, mut text) in merged.into_iter().skip(dropped) {
        if text.chars().count() > MAX_MESSAGE_CHARS {
            text = text.chars().take(MAX_MESSAGE_CHARS).collect();
            text.push_str("… (truncated)");
        }
        out.push(ImportedMessage { role, text });
    }
    out
}

/// First non-empty line, capped at `max` chars; mirrors skills.rs's single-line title rule.
fn single_line_cap(text: &str, max: usize) -> String {
    text.lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .chars()
        .take(max)
        .collect()
}

// ---------- Claude Code ----------

/// Text = string content, or the `text` of blocks with type "text"; tool/thinking/image blocks are ignored.
fn extract_text(content: &serde_json::Value) -> Option<String> {
    match content {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Array(blocks) => {
            let parts: Vec<&str> = blocks
                .iter()
                .filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("text"))
                .filter_map(|b| b.get("text").and_then(|v| v.as_str()))
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n\n"))
            }
        }
        _ => None,
    }
}

/// Removes `<system-reminder>…</system-reminder>` spans (unterminated: drop the rest of the string).
fn strip_system_reminders(text: &str) -> String {
    let open = "<system-reminder>";
    let close = "</system-reminder>";
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(open) {
        out.push_str(&rest[..start]);
        match rest[start..].find(close) {
            Some(end) => rest = &rest[start + end + close.len()..],
            None => return out,
        }
    }
    out.push_str(rest);
    out
}

/// Harness noise a human never typed: slash-command/system scaffolding or a reminder-only message.
fn is_user_noise(text: &str) -> bool {
    let trimmed = text.trim_start();
    if trimmed.starts_with("<command-")
        || trimmed.starts_with("<local-command")
        || trimmed.starts_with("<system-reminder>")
        || trimmed.starts_with("Caveat:")
    {
        return true;
    }
    strip_system_reminders(text).trim().is_empty()
}

/// Days since 1970-01-01, Howard Hinnant's public-domain civil calendar algorithm.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Parses "YYYY-MM-DDTHH:MM:SS[.sss]Z", the only timestamp format Claude Code writes; no chrono needed.
fn parse_iso8601_ms(s: &str) -> Option<i64> {
    if s.len() < 20 {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: i64 = s.get(5..7)?.parse().ok()?;
    let day: i64 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    let millis: i64 = if s.as_bytes().get(19) == Some(&b'.') {
        let end = s[20..].find('Z').map(|i| 20 + i).unwrap_or(s.len());
        let mut frac = s.get(20..end)?.to_string();
        frac.truncate(3);
        while frac.len() < 3 {
            frac.push('0');
        }
        frac.parse().unwrap_or(0)
    } else {
        0
    };
    let days = days_from_civil(year, month, day);
    Some((days * 86_400 + hour * 3_600 + min * 60 + sec) * 1_000 + millis)
}

struct ParsedSession {
    messages: Vec<(String, String)>,
    summary_title: Option<String>,
    first_user_text: Option<String>,
    project_path: Option<String>,
    last_ts: Option<i64>,
}

fn parse_session_lines(text: &str) -> ParsedSession {
    let mut session = ParsedSession {
        messages: Vec::new(),
        summary_title: None,
        first_user_text: None,
        project_path: None,
        last_ts: None,
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let entry_type = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if entry_type == "summary" {
            if session.summary_title.is_none() {
                if let Some(s) = entry.get("summary").and_then(|v| v.as_str()) {
                    session.summary_title = Some(single_line_cap(s, 70));
                }
            }
            continue;
        }
        if entry_type != "user" && entry_type != "assistant" {
            continue;
        }
        if entry.get("isMeta").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        if entry.get("isSidechain").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        if session.project_path.is_none() {
            if let Some(cwd) = entry.get("cwd").and_then(|v| v.as_str()) {
                session.project_path = Some(cwd.to_string());
            }
        }
        if let Some(ts) = entry
            .get("timestamp")
            .and_then(|v| v.as_str())
            .and_then(parse_iso8601_ms)
        {
            session.last_ts = Some(ts);
        }
        let Some(content) = entry.get("message").and_then(|m| m.get("content")) else {
            continue;
        };
        let Some(text) = extract_text(content) else {
            continue;
        };
        if entry_type == "user" && is_user_noise(&text) {
            continue;
        }
        if text.trim().is_empty() {
            continue;
        }
        if entry_type == "user" && session.first_user_text.is_none() {
            session.first_user_text = Some(single_line_cap(&text, 70));
        }
        session.messages.push((entry_type.to_string(), text));
    }
    session
}

pub fn claude_list(home: &Path) -> Vec<ChatMeta> {
    let projects_dir = home.join(".claude/projects");
    let mut out = Vec::new();
    let Ok(dirs) = fs::read_dir(&projects_dir) else {
        return out;
    };
    for dir_entry in dirs.flatten() {
        let dir_path = dir_entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let Some(dir_name) = dir_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Ok(files) = fs::read_dir(&dir_path) else {
            continue;
        };
        for file_entry in files.flatten() {
            let path = file_entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(meta) = file_entry.metadata() else {
                continue;
            };
            if meta.len() > MAX_SESSION_BYTES {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            let parsed = parse_session_lines(&text);
            if parsed.messages.is_empty() {
                continue;
            }
            let title = parsed
                .summary_title
                .or(parsed.first_user_text)
                .unwrap_or_default();
            out.push(ChatMeta {
                id: format!("{}/{}", dir_name, stem),
                source: "claude".to_string(),
                title,
                project_path: parsed.project_path,
                updated_at: parsed.last_ts.unwrap_or(0),
                messages: parsed.messages.len(),
            });
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out.truncate(MAX_SESSIONS);
    out
}

/// Only `[A-Za-z0-9._-]+`, never "." or ".." — a single safe path component.
fn valid_id_segment(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub fn claude_read(home: &Path, id: &str) -> Result<Vec<ImportedMessage>, String> {
    let (dir, stem) = id.split_once('/').ok_or_else(|| "invalid id".to_string())?;
    if !valid_id_segment(dir) || !valid_id_segment(stem) {
        return Err("invalid id".to_string());
    }
    let projects_root = home
        .join(".claude/projects")
        .canonicalize()
        .map_err(|_| "invalid id".to_string())?;
    let path = projects_root.join(dir).join(format!("{}.jsonl", stem));
    let real = path.canonicalize().map_err(|_| "invalid id".to_string())?;
    if !real.starts_with(&projects_root) {
        return Err("invalid id".to_string());
    }
    let text = fs::read_to_string(&real).map_err(|e| e.to_string())?;
    Ok(finalize_messages(parse_session_lines(&text).messages))
}

// ---------- Cursor ----------

fn cursor_db_path(home: &Path) -> PathBuf {
    home.join("Library/Application Support/Cursor/User/globalStorage/state.vscdb")
}

/// Read-only, WAL-safe open: Cursor may have the file open at the same time, we never write to it.
fn open_cursor_db(home: &Path) -> Result<Connection, String> {
    let path = cursor_db_path(home);
    if !path.exists() {
        return Err("Cursor history not found".to_string());
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(2))
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

/// project_path + message count from `composerData:<id>`; missing/bad data -> (None, 0), never panics.
fn cursor_composer_summary(conn: &Connection, id: &str) -> (Option<String>, usize) {
    let key = format!("composerData:{}", id);
    let Ok(value) = conn.query_row::<String, _, _>(
        "SELECT value FROM cursorDiskKV WHERE key = ?1",
        [&key],
        |row| row.get(0),
    ) else {
        return (None, 0);
    };
    let Ok(data) = serde_json::from_str::<serde_json::Value>(&value) else {
        return (None, 0);
    };
    let project_path = data
        .get("workspaceIdentifier")
        .and_then(|w| w.get("uri"))
        .and_then(|u| u.get("fsPath"))
        .and_then(|p| p.as_str())
        .map(|s| s.to_string());
    let messages = data
        .get("fullConversationHeadersOnly")
        .and_then(|v| v.as_array())
        .map(|headers| {
            headers
                .iter()
                .filter(|h| matches!(h.get("type").and_then(|t| t.as_i64()), Some(1) | Some(2)))
                .count()
        })
        .unwrap_or(0);
    (project_path, messages)
}

pub fn cursor_list(home: &Path) -> Vec<ChatMeta> {
    let mut out = Vec::new();
    let Ok(conn) = open_cursor_db(home) else {
        return out;
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT composerId, lastUpdatedAt, value FROM composerHeaders \
         WHERE isArchived = 0 AND isSubagent = 0 ORDER BY lastUpdatedAt DESC LIMIT 300",
    ) else {
        return out;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let updated_at: Option<i64> = row.get(1)?;
        let value: String = row.get(2)?;
        Ok((id, updated_at.unwrap_or(0), value))
    }) else {
        return out;
    };
    for (id, updated_at, value) in rows.flatten() {
        let name = serde_json::from_str::<serde_json::Value>(&value)
            .ok()
            .and_then(|v| {
                v.get("name")
                    .and_then(|n| n.as_str())
                    .map(|s| s.to_string())
            });
        let (project_path, messages) = cursor_composer_summary(&conn, &id);
        if messages == 0 {
            continue;
        }
        out.push(ChatMeta {
            id,
            source: "cursor".to_string(),
            title: name.unwrap_or_else(|| "Untitled chat".to_string()),
            project_path,
            updated_at,
            messages,
        });
    }
    out
}

fn valid_cursor_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

pub fn cursor_read(home: &Path, id: &str) -> Result<Vec<ImportedMessage>, String> {
    if !valid_cursor_id(id) {
        return Err("invalid id".to_string());
    }
    let conn = open_cursor_db(home)?;
    let key = format!("composerData:{}", id);
    let value: String = conn
        .query_row(
            "SELECT value FROM cursorDiskKV WHERE key = ?1",
            [&key],
            |row| row.get(0),
        )
        .map_err(|_| "unknown chat".to_string())?;
    let data: serde_json::Value =
        serde_json::from_str(&value).map_err(|_| "unknown chat".to_string())?;
    let headers = data
        .get("fullConversationHeadersOnly")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let prefix = format!("bubbleId:{}:", id);
    let like = format!("{}%", prefix);
    let mut bubbles: HashMap<String, String> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE ?1") {
        if let Ok(rows) = stmt.query_map([&like], |row| {
            let key: String = row.get(0)?;
            let value: String = row.get(1)?;
            Ok((key, value))
        }) {
            for (key, value) in rows.flatten() {
                let Some(bubble_id) = key.strip_prefix(&prefix) else {
                    continue;
                };
                let Ok(bubble) = serde_json::from_str::<serde_json::Value>(&value) else {
                    continue;
                };
                if let Some(t) = bubble.get("text").and_then(|t| t.as_str()) {
                    if !t.is_empty() {
                        bubbles.insert(bubble_id.to_string(), t.to_string());
                    }
                }
            }
        }
    }

    let mut messages: Vec<(String, String)> = Vec::new();
    for header in &headers {
        let Some(bubble_id) = header.get("bubbleId").and_then(|v| v.as_str()) else {
            continue;
        };
        let role = match header.get("type").and_then(|v| v.as_i64()) {
            Some(1) => "user",
            Some(2) => "assistant",
            _ => continue,
        };
        if let Some(text) = bubbles.get(bubble_id) {
            messages.push((role.to_string(), text.clone()));
        }
    }
    Ok(finalize_messages(messages))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "nexus-import-test-{}-{}-{}",
            std::process::id(),
            n,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    fn write_session(home: &Path, dir: &str, stem: &str, content: &str) {
        let project_dir = home.join(".claude/projects").join(dir);
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(project_dir.join(format!("{}.jsonl", stem)), content).unwrap();
    }

    #[test]
    fn parse_iso8601_known_dates() {
        assert_eq!(parse_iso8601_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(
            parse_iso8601_ms("2026-09-25T16:12:18.337Z"),
            Some(1790352738337)
        );
    }

    #[test]
    fn claude_list_filters_noise_meta_sidechain_and_titles_from_summary() {
        let home = temp_dir();
        let lines = [
            r#"{"type":"summary","summary":"A real conversation title"}"#,
            r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"meta skip"},"timestamp":"2026-01-01T00:00:00.000Z"}"#,
            r#"{"type":"user","isSidechain":true,"message":{"role":"user","content":"sidechain skip"},"timestamp":"2026-01-01T00:00:01.000Z"}"#,
            r#"{"type":"user","message":{"role":"user","content":"<command-name>stuff</command-name>"},"cwd":"/proj","timestamp":"2026-01-01T00:00:02.000Z"}"#,
            r#"{"type":"user","message":{"role":"user","content":"hello there"},"cwd":"/proj","timestamp":"2026-01-01T00:00:03.000Z"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","text":"ignored"},{"type":"text","text":"hi back"}]},"timestamp":"2026-01-01T00:00:04.000Z"}"#,
        ];
        write_session(&home, "proj-dir", "sess1", &lines.join("\n"));
        let list = claude_list(&home);
        assert_eq!(list.len(), 1);
        let meta = &list[0];
        assert_eq!(meta.id, "proj-dir/sess1");
        assert_eq!(meta.title, "A real conversation title");
        assert_eq!(meta.project_path, Some("/proj".to_string()));
        assert_eq!(meta.messages, 2); // meta/sidechain/noise lines dropped
        assert_eq!(
            meta.updated_at,
            parse_iso8601_ms("2026-01-01T00:00:04.000Z").unwrap()
        );

        let messages = claude_read(&home, "proj-dir/sess1").unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "hello there");
        assert_eq!(messages[1].text, "hi back");
    }

    #[test]
    fn claude_read_rejects_bad_ids() {
        let home = temp_dir();
        write_session(
            &home,
            "proj-dir",
            "sess1",
            r#"{"type":"user","message":{"role":"user","content":"hi"},"timestamp":"2026-01-01T00:00:00.000Z"}"#,
        );
        assert!(claude_read(&home, "../x").is_err());
        assert!(claude_read(&home, "a/b/c").is_err());
        assert!(claude_read(&home, "proj-dir/../../etc").is_err());
    }

    #[test]
    fn finalize_messages_merges_caps_and_marks_omitted() {
        let mut messages: Vec<(String, String)> = Vec::new();
        for i in 0..65 {
            messages.push(("user".to_string(), format!("u{}", i)));
            messages.push(("assistant".to_string(), format!("a{}", i)));
        }
        messages.push(("user".to_string(), "x".repeat(9_000)));
        let out = finalize_messages(messages);
        assert_eq!(out.len(), 61); // omitted note + last 60
        assert!(out[0].text.starts_with("[71 earlier messages"));
        let last = out.last().unwrap();
        assert!(last.text.ends_with("… (truncated)"));
        assert_eq!(
            last.text.chars().count(),
            MAX_MESSAGE_CHARS + "… (truncated)".chars().count()
        );
    }

    fn make_cursor_db(path: &Path) -> Connection {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, workspaceId TEXT, \
             createdAt INTEGER, lastUpdatedAt INTEGER, isArchived INTEGER, isSubagent INTEGER, value TEXT); \
             CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
        )
        .unwrap();
        conn
    }

    fn insert_composer(
        conn: &Connection,
        id: &str,
        archived: i32,
        subagent: i32,
        updated_at: i64,
        name: &str,
        fs_path: Option<&str>,
        bubbles: &[(&str, i64)], // (bubbleId, type)
    ) {
        conn.execute(
            "INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt, isArchived, isSubagent, value) \
             VALUES (?1, 'ws', 0, ?2, ?3, ?4, ?5)",
            rusqlite::params![id, updated_at, archived, subagent, format!(r#"{{"name":"{}"}}"#, name)],
        )
        .unwrap();
        let headers: Vec<serde_json::Value> = bubbles
            .iter()
            .map(|(bid, t)| serde_json::json!({"bubbleId": bid, "type": t}))
            .collect();
        let workspace_identifier = fs_path
            .map(|p| serde_json::json!({"uri": {"fsPath": p}}))
            .unwrap_or(serde_json::Value::Null);
        let data = serde_json::json!({
            "fullConversationHeadersOnly": headers,
            "workspaceIdentifier": workspace_identifier,
        });
        conn.execute(
            "INSERT INTO cursorDiskKV (key, value) VALUES (?1, ?2)",
            rusqlite::params![format!("composerData:{}", id), data.to_string()],
        )
        .unwrap();
        for (bid, t) in bubbles {
            let role_text = if *t == 1 {
                "user text"
            } else {
                "assistant text"
            };
            conn.execute(
                "INSERT INTO cursorDiskKV (key, value) VALUES (?1, ?2)",
                rusqlite::params![
                    format!("bubbleId:{}:{}", id, bid),
                    serde_json::json!({"type": t, "text": format!("{} {}", role_text, bid)})
                        .to_string()
                ],
            )
            .unwrap();
        }
    }

    #[test]
    fn cursor_list_orders_skips_archived_and_subagent_and_empty() {
        let home = temp_dir();
        let db_path = cursor_db_path(&home);
        let conn = make_cursor_db(&db_path);
        let id_a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
        let id_b = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
        let id_archived = "cccccccc-cccc-cccc-cccc-cccccccccccc";
        let id_subagent = "dddddddd-dddd-dddd-dddd-dddddddddddd";
        let id_empty = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
        insert_composer(
            &conn,
            id_a,
            0,
            0,
            200,
            "B chat",
            Some("/proj"),
            &[("b1", 1), ("b2", 2)],
        );
        insert_composer(
            &conn,
            id_b,
            0,
            0,
            100,
            "A chat",
            Some("/proj"),
            &[("b1", 1)],
        );
        insert_composer(
            &conn,
            id_archived,
            1,
            0,
            300,
            "archived",
            Some("/proj"),
            &[("b1", 1)],
        );
        insert_composer(
            &conn,
            id_subagent,
            0,
            1,
            300,
            "subagent",
            Some("/proj"),
            &[("b1", 1)],
        );
        insert_composer(&conn, id_empty, 0, 0, 300, "empty", Some("/proj"), &[]);
        drop(conn);

        let list = cursor_list(&home);
        let ids: Vec<&str> = list.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec![id_a, id_b]);
        assert_eq!(list[0].title, "B chat");
        assert_eq!(list[0].project_path, Some("/proj".to_string()));
        assert_eq!(list[0].messages, 2);
    }

    #[test]
    fn cursor_read_follows_header_order_and_rejects_bad_id() {
        let home = temp_dir();
        let db_path = cursor_db_path(&home);
        let conn = make_cursor_db(&db_path);
        let id = "11111111-1111-1111-1111-111111111111";
        insert_composer(
            &conn,
            id,
            0,
            0,
            1,
            "chat",
            Some("/proj"),
            &[("b1", 1), ("b2", 2)],
        );
        drop(conn);

        let messages = cursor_read(&home, id).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].text, "user text b1");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].text, "assistant text b2");

        assert!(cursor_read(&home, "not-a-uuid").is_err());
        assert!(cursor_read(&home, "ffffffff-ffff-ffff-ffff-ffffffffffff").is_err());
    }
}

// Opt-in look at the real history: cargo test real_import_counts -- --ignored --nocapture
#[cfg(test)]
#[test]
#[ignore]
fn real_import_counts() {
    let home = PathBuf::from(std::env::var("HOME").unwrap());
    let claude = claude_list(&home);
    let cursor = cursor_list(&home);
    let claude_newest_messages = claude.first().map(|m| m.messages).unwrap_or(0);
    let cursor_newest_messages = cursor.first().map(|m| m.messages).unwrap_or(0);
    println!(
        "claude sessions {} (newest messages {}), cursor chats {} (newest messages {})",
        claude.len(),
        claude_newest_messages,
        cursor.len(),
        cursor_newest_messages
    );
}
