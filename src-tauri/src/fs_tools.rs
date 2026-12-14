use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8192;

/// Joins `rel` under `root`, resolving symlinks, and refuses anything that lands outside `root`.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let outside = || Err("path outside project".to_string());
    let p = Path::new(rel);
    let candidate = if p.is_absolute() {
        p.to_path_buf()
    } else {
        root.join(p)
    };

    // symlink_metadata sees a dangling symlink too; canonicalize then fails, so it can't be used to write outside root
    if candidate.symlink_metadata().is_ok() {
        let real = candidate
            .canonicalize()
            .map_err(|_| "path outside project".to_string())?;
        return if real.starts_with(root) {
            Ok(real)
        } else {
            outside()
        };
    }

    // Walk up to the nearest existing ancestor, keeping the missing tail; a `..` in the tail is refused.
    let mut remaining: Vec<Component> = Vec::new();
    let mut cur: &Path = candidate.as_path();
    loop {
        if cur.symlink_metadata().is_ok() {
            break;
        }
        let Some(last) = cur.components().next_back() else {
            return outside();
        };
        if matches!(last, Component::ParentDir) {
            return outside();
        }
        remaining.push(last);
        cur = match cur.parent() {
            Some(parent) => parent,
            None => return outside(),
        };
    }

    let mut real = cur
        .canonicalize()
        .map_err(|_| "path outside project".to_string())?;
    if !real.starts_with(root) {
        return outside();
    }
    for part in remaining.into_iter().rev() {
        real.push(part.as_os_str());
    }
    if real.starts_with(root) {
        Ok(real)
    } else {
        outside()
    }
}

#[derive(Serialize)]
pub struct ProjectInfo {
    pub root: String,
    pub name: String,
    pub repo_map: String,
    pub rules: Option<String>,
}

pub fn project_open(path: &str) -> Result<ProjectInfo, String> {
    let root = Path::new(path).canonicalize().map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("not a directory".to_string());
    }
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    Ok(ProjectInfo {
        repo_map: build_repo_map(&root),
        rules: build_rules(&root),
        root: root.to_string_lossy().to_string(),
        name,
    })
}

fn build_repo_map(root: &Path) -> String {
    let mut entries: Vec<(String, bool)> = Vec::new();
    let walker = ignore::WalkBuilder::new(root).max_depth(Some(3)).build();
    for result in walker {
        let Ok(entry) = result else { continue };
        if entry.depth() == 0 {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        entries.push((rel.to_string_lossy().to_string(), is_dir));
    }
    // Shallow entries first so a capped map still shows the whole top-level layout
    entries.sort_by(|a, b| (a.0.matches('/').count(), &a.0).cmp(&(b.0.matches('/').count(), &b.0)));
    let total = entries.len();
    let mut lines: Vec<String> = Vec::new();
    let mut chars = 0;
    // ~600 tokens keeps the map affordable on small free-model contexts
    for (p, is_dir) in entries {
        let line = if is_dir { format!("{}/", p) } else { p };
        if lines.len() >= 150 || chars + line.len() + 1 > 2400 {
            break;
        }
        chars += line.len() + 1;
        lines.push(line);
    }
    if total > lines.len() {
        lines.push(format!("… ({} more)", total - lines.len()));
    }
    lines.join("\n")
}

fn build_rules(root: &Path) -> Option<String> {
    let mut parts = Vec::new();
    for file in ["AGENTS.md", "CLAUDE.md"] {
        if let Ok(text) = fs::read_to_string(root.join(file)) {
            parts.push(format!("# {}\n{}", file, text));
        }
    }
    if parts.is_empty() {
        return None;
    }
    let mut joined = parts.join("\n");
    if joined.chars().count() > 6000 {
        joined = joined.chars().take(6000).collect();
        joined.push_str("\n… (truncated)");
    }
    Some(joined)
}

fn is_binary(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(BINARY_SNIFF_BYTES)];
    head.contains(&0u8)
}

#[derive(Serialize, Debug)]
pub struct ReadResult {
    pub path: String,
    pub text: String,
    pub start: usize,
    pub end: usize,
    pub total_lines: usize,
}

/// `.env`, `.env.local`, `prod.env`… but not `.env.example` / `.sample` / `.template`.
fn is_secret_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();
    let is_env = name == ".env" || name.starts_with(".env.") || name.ends_with(".env");
    is_env
        && ![".example", ".sample", ".template"]
            .iter()
            .any(|s| name.ends_with(s))
}

pub fn read(
    root: &Path,
    path: &str,
    start: Option<usize>,
    end: Option<usize>,
) -> Result<ReadResult, String> {
    let real = resolve(root, path)?;
    if is_secret_file(&real) {
        return Err("refused: .env files hold secrets and are never sent to a model".to_string());
    }
    let meta = fs::metadata(&real).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE_BYTES {
        return Err("file too large".to_string());
    }
    let bytes = fs::read(&real).map_err(|e| e.to_string())?;
    if is_binary(&bytes) {
        return Err("binary file".to_string());
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let total_lines = lines.len();

    let start = start.unwrap_or(1).max(1);
    let cap_end = start.saturating_add(399).min(total_lines);
    let end = end.unwrap_or(total_lines).min(cap_end);

    let body = if start <= total_lines && end >= start {
        lines[start - 1..end]
            .iter()
            .enumerate()
            .map(|(i, line)| format!("{:>5}| {}", start + i, line))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        String::new()
    };

    let mut out = body;
    if end < total_lines {
        out.push_str(&format!(
            "\n… (lines {}–{} of {}; read again with start)",
            start, end, total_lines
        ));
    }

    Ok(ReadResult {
        path: path.to_string(),
        text: out,
        start,
        end,
        total_lines,
    })
}

pub fn list(root: &Path, path: &str, depth: Option<usize>) -> Result<Vec<String>, String> {
    let real = resolve(root, path)?;
    let depth = depth.unwrap_or(1).clamp(1, 3);
    let mut entries: Vec<String> = Vec::new();
    let walker = ignore::WalkBuilder::new(&real)
        .max_depth(Some(depth))
        .build();
    for result in walker {
        let Ok(entry) = result else { continue };
        if entry.depth() == 0 {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let s = rel.to_string_lossy().to_string();
        entries.push(if is_dir { format!("{}/", s) } else { s });
    }
    entries.sort();
    entries.truncate(300);
    Ok(entries)
}

#[derive(Serialize, Debug)]
pub struct Hit {
    pub path: String,
    pub line: usize,
    pub text: String,
}

pub fn search(root: &Path, pattern: &str, glob: Option<&str>) -> Result<Vec<Hit>, String> {
    let re = regex::Regex::new(pattern).map_err(|e| format!("invalid regex: {}", e))?;

    let mut builder = ignore::WalkBuilder::new(root);
    if let Some(g) = glob {
        let mut overrides = ignore::overrides::OverrideBuilder::new(root);
        overrides.add(g).map_err(|e| e.to_string())?;
        let overrides = overrides.build().map_err(|e| e.to_string())?;
        builder.overrides(overrides);
    }

    let mut hits = Vec::new();
    'outer: for result in builder.build() {
        let Ok(entry) = result else { continue };
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        if is_binary(&bytes) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let rel = entry
            .path()
            .strip_prefix(root)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .to_string();
        for (i, line) in text.lines().enumerate() {
            if re.is_match(line) {
                let trimmed: String = line.trim().chars().take(200).collect();
                hits.push(Hit {
                    path: rel.clone(),
                    line: i + 1,
                    text: trimmed,
                });
                if hits.len() >= 50 {
                    break 'outer;
                }
            }
        }
    }
    Ok(hits)
}

pub fn sha(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

#[derive(Serialize)]
pub struct Preview {
    pub path: String, // relative
    pub before: String,
    pub after: String,
    pub before_hash: String,
}

pub fn edit_preview(root: &Path, path: &str, old: &str, new: &str) -> Result<Preview, String> {
    if old.is_empty() {
        return Err("old_text must not be empty".to_string());
    }
    let real = resolve(root, path)?;
    if !real.is_file() {
        return Err(format!("{} not found", path));
    }
    let meta = fs::metadata(&real).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE_BYTES {
        return Err("file too large".to_string());
    }
    let bytes = fs::read(&real).map_err(|e| e.to_string())?;
    if is_binary(&bytes) {
        return Err("binary file".to_string());
    }
    let before = String::from_utf8_lossy(&bytes).to_string();

    let count = before.matches(old).count();
    if count == 0 {
        return Err(format!("old_text not found in {}", path));
    }
    if count > 1 {
        return Err(format!(
            "old_text matches {} times in {}; include more surrounding lines",
            count, path
        ));
    }
    let after = before.replacen(old, new, 1);
    let before_hash = sha(&before);
    Ok(Preview {
        path: path.to_string(),
        before,
        after,
        before_hash,
    })
}

pub fn write_preview(root: &Path, path: &str, content: &str) -> Result<Preview, String> {
    let real = resolve(root, path)?;
    if real.exists() {
        return Err("file exists; use edit_file".to_string());
    }
    Ok(Preview {
        path: path.to_string(),
        before: String::new(),
        after: content.to_string(),
        before_hash: sha(""),
    })
}

pub fn apply(root: &Path, path: &str, content: &str, expected_hash: &str) -> Result<(), String> {
    let real = resolve(root, path)?;
    // only a missing file counts as empty; an unreadable or binary file must not match sha("") and get overwritten
    let current = match fs::read_to_string(&real) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    if sha(&current) != expected_hash {
        return Err("file changed since the preview; preview again".to_string());
    }
    if let Some(parent) = real.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&real, content).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_files_refused_examples_allowed() {
        assert!(is_secret_file(Path::new("/p/.env")));
        assert!(is_secret_file(Path::new("/p/.env.local")));
        assert!(is_secret_file(Path::new("/p/.llm.env")));
        assert!(!is_secret_file(Path::new("/p/.env.example")));
        assert!(!is_secret_file(Path::new("/p/env.ts")));
    }

    #[test]
    fn apply_refuses_to_overwrite_binary_file() {
        let root = std::env::temp_dir().join(format!("nexus-bin-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        fs::write(root.join("b.bin"), [0xffu8, 0xfe]).unwrap();
        assert!(apply(&root, "b.bin", "x", &sha("")).is_err());
        assert_eq!(fs::read(root.join("b.bin")).unwrap(), vec![0xffu8, 0xfe]);
    }
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_root() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "nexus-fs-test-{}-{}-{}",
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

    #[test]
    fn resolve_rejects_dangling_symlink_to_outside() {
        let root = temp_root().canonicalize().unwrap();
        let outside = std::env::temp_dir().join(format!("nexus-outside-{}", std::process::id()));
        let _ = fs::remove_file(&outside);
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        assert!(resolve(&root, "link").is_err());
        assert!(resolve(&root, "link/child").is_err());
        assert!(apply(&root, "link", "x", &sha("")).is_err());
        assert!(!outside.exists());
    }

    #[test]
    fn resolve_rejects_dotdot() {
        let root = temp_root();
        assert!(resolve(&root, "../x").is_err());
    }

    #[test]
    fn resolve_rejects_absolute_outside() {
        let root = temp_root();
        assert!(resolve(&root, "/etc/passwd").is_err());
    }

    #[test]
    fn resolve_rejects_symlink_escaping_root() {
        let root = temp_root();
        let outside = temp_root();
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        assert!(resolve(&root, "link").is_err());
    }

    #[test]
    fn resolve_allows_new_file_in_existing_subdir() {
        let root = temp_root();
        fs::create_dir_all(root.join("sub")).unwrap();
        let resolved = resolve(&root, "sub/new.txt").unwrap();
        assert_eq!(resolved, root.join("sub").join("new.txt"));
    }

    #[test]
    fn resolve_rejects_dotdot_after_missing_dir() {
        let root = temp_root();
        assert!(resolve(&root, "missing/../escape").is_err());
    }

    #[test]
    fn read_returns_line_numbers_caps_400_and_rejects_binary() {
        let root = temp_root();
        let text: String = (1..=450)
            .map(|n| format!("line{}", n))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(root.join("f.txt"), &text).unwrap();
        let result = read(&root, "f.txt", None, None).unwrap();
        assert_eq!(result.total_lines, 450);
        assert_eq!(result.end, 400);
        assert!(result.text.starts_with("    1| line1"));
        assert!(result.text.contains("lines 1–400 of 450"));

        fs::write(root.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
        assert_eq!(
            read(&root, "bin.dat", None, None).unwrap_err(),
            "binary file"
        );
    }

    #[test]
    fn search_finds_hits_respects_glob_and_caps() {
        let root = temp_root();
        fs::write(root.join("a.txt"), "hello world\nfoo").unwrap();
        fs::write(root.join("a.rs"), "hello rust").unwrap();
        let hits = search(&root, "hello", None).unwrap();
        assert_eq!(hits.len(), 2);

        let hits = search(&root, "hello", Some("*.rs")).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "a.rs");

        let many: String = (0..60).map(|_| "match\n").collect();
        fs::write(root.join("many.txt"), many).unwrap();
        let hits = search(&root, "match", None).unwrap();
        assert_eq!(hits.len(), 50);

        assert!(
            search(&root, "(", None)
                .unwrap_err()
                .starts_with("invalid regex:")
        );
    }

    #[test]
    fn edit_preview_not_found_multiple_ok() {
        let root = temp_root();
        fs::write(root.join("f.txt"), "abc abc def").unwrap();
        assert!(edit_preview(&root, "f.txt", "zzz", "y").is_err());
        assert!(edit_preview(&root, "f.txt", "abc", "y").is_err());
        let preview = edit_preview(&root, "f.txt", "def", "xyz").unwrap();
        assert_eq!(preview.after, "abc abc xyz");
    }

    #[test]
    fn write_preview_errors_when_file_exists() {
        let root = temp_root();
        fs::write(root.join("f.txt"), "hi").unwrap();
        assert!(write_preview(&root, "f.txt", "new").is_err());
        let preview = write_preview(&root, "new.txt", "new content").unwrap();
        assert_eq!(preview.before, "");
        assert_eq!(preview.before_hash, sha(""));
    }

    #[test]
    fn apply_rejects_stale_hash_and_writes_with_parent_dirs() {
        let root = temp_root();
        let preview = write_preview(&root, "sub/new.txt", "content").unwrap();
        assert!(apply(&root, "sub/new.txt", "content", "deadbeef").is_err());
        apply(&root, "sub/new.txt", "content", &preview.before_hash).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("sub/new.txt")).unwrap(),
            "content"
        );
    }

    #[test]
    fn project_open_respects_gitignore_and_caps() {
        let root = temp_root();
        fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
        fs::write(root.join("ignored.txt"), "x").unwrap();
        fs::write(root.join("kept.txt"), "x").unwrap();
        for i in 0..160 {
            fs::write(root.join(format!("f{:03}.txt", i)), "x").unwrap();
        }
        fs::write(root.join("AGENTS.md"), "rules").unwrap();
        let info = project_open(root.to_str().unwrap()).unwrap();
        assert!(!info.repo_map.contains("ignored.txt"));
        assert!(info.repo_map.contains("… (") && info.repo_map.contains(" more)"));
        assert_eq!(info.rules, Some("# AGENTS.md\nrules".to_string()));
    }
}
