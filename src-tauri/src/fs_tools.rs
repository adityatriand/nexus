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

/// Read-only reach: `root` first, then — only for an absolute `rel` — each context root in turn.
/// Returns the resolved path and, if a context root served it, that root (for absolute-path output).
fn resolve_with_context<'a>(
    root: &Path,
    context: &'a [PathBuf],
    rel: &str,
) -> Result<(PathBuf, Option<&'a Path>), String> {
    if let Ok(real) = resolve(root, rel) {
        return Ok((real, None));
    }
    if Path::new(rel).is_absolute() {
        for c in context {
            if let Ok(real) = resolve(c, rel) {
                return Ok((real, Some(c.as_path())));
            }
        }
    }
    Err("path outside project".to_string())
}

#[derive(Serialize)]
pub struct ProjectInfo {
    pub root: String,
    pub name: String,
    pub repo_map: String,
    pub rules: Option<String>,
    pub context: Vec<ContextFolder>,
    pub suggested_context: Vec<String>,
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
        context: Vec::new(),
        suggested_context: Vec::new(),
    })
}

/// Team docs for this repo at `<ancestor>/others/docs/grill-me/<project dir name>/`, up to 6 ancestors up;
/// the branch subfolder comes from `.git/HEAD`, else the first existing of uat/staging/master.
pub fn suggested_context(root: &Path) -> Vec<String> {
    let Some(name) = root.file_name().and_then(|n| n.to_str()) else {
        return Vec::new();
    };
    let mut ancestor = root.parent();
    for _ in 0..6 {
        let Some(dir) = ancestor else { break };
        let base = dir.join("others/docs/grill-me").join(name);
        if base.is_dir() {
            let branch =
                git_branch(root).map(|b| if b == "main" { "master".to_string() } else { b });
            let order: Vec<String> = match branch {
                Some(b) if base.join(&b).is_dir() => vec![b],
                _ => vec![
                    "uat".to_string(),
                    "staging".to_string(),
                    "master".to_string(),
                ],
            };
            for candidate in order {
                let folder = base.join(&candidate);
                if let Ok(canon) = folder.canonicalize() {
                    return vec![canon.to_string_lossy().to_string()];
                }
            }
            return Vec::new();
        }
        ancestor = dir.parent();
    }
    Vec::new()
}

fn git_branch(root: &Path) -> Option<String> {
    let head = fs::read_to_string(root.join(".git").join("HEAD")).ok()?;
    head.trim()
        .strip_prefix("ref: refs/heads/")
        .map(|b| b.to_string())
}

#[derive(Serialize)]
pub struct ContextFolder {
    pub path: String,
    pub tree: String,
    pub readme: Option<String>,
}

pub fn build_context_folder(root: &Path) -> ContextFolder {
    ContextFolder {
        path: root.to_string_lossy().to_string(),
        tree: build_context_tree(root),
        readme: build_context_readme(root),
    }
}

/// Depth 2, gitignore-aware, dirs first, capped at 60 entries / 1,500 chars.
fn build_context_tree(root: &Path) -> String {
    let mut entries: Vec<(String, bool)> = Vec::new();
    let walker = ignore::WalkBuilder::new(root).max_depth(Some(2)).build();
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
    entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let mut lines: Vec<String> = Vec::new();
    let mut chars = 0;
    for (p, is_dir) in entries {
        let line = if is_dir { format!("{}/", p) } else { p };
        if lines.len() >= 60 || chars + line.len() + 1 > 1500 {
            break;
        }
        chars += line.len() + 1;
        lines.push(line);
    }
    lines.join("\n")
}

fn build_context_readme(root: &Path) -> Option<String> {
    for file in ["README.md", "OVERVIEW.md", "index.md"] {
        if let Ok(mut text) = fs::read_to_string(root.join(file)) {
            if text.chars().count() > 3000 {
                text = text.chars().take(3000).collect();
                text.push_str("\n… (truncated)");
            }
            return Some(text);
        }
    }
    None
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

/// `.env`, `.env.local`, `prod.env`… (but not `.example` / `.sample` / `.template`), plus keys,
/// certs and credential files that must never reach a model.
fn is_secret_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();

    let is_env = name == ".env" || name.starts_with(".env.") || name.ends_with(".env");
    if is_env {
        return ![".example", ".sample", ".template"]
            .iter()
            .any(|s| name.ends_with(s));
    }

    let secret_ext = [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]
        .iter()
        .any(|s| name.ends_with(s));
    if secret_ext {
        return true;
    }

    // ssh private keys, but not their public half
    let ssh_key = ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]
        .iter()
        .any(|p| name.starts_with(p));
    if ssh_key && !name.ends_with(".pub") {
        return true;
    }

    if (name.starts_with("credentials") || name.contains("service-account"))
        && name.ends_with(".json")
    {
        return true;
    }

    let exact = [
        ".npmrc",
        ".pypirc",
        ".netrc",
        ".git-credentials",
        ".htpasswd",
        "kubeconfig",
        "secrets.yml",
        "secrets.yaml",
        "secret.yml",
        "secret.yaml",
    ];
    if exact.contains(&name.as_str()) {
        return true;
    }

    name.contains(".tfstate")
}

pub fn read(
    root: &Path,
    context: &[PathBuf],
    path: &str,
    start: Option<usize>,
    end: Option<usize>,
) -> Result<ReadResult, String> {
    let (real, _) = resolve_with_context(root, context, path)?;
    if is_secret_file(&real) {
        return Err(format!(
            "refused: {} may hold secrets and is never sent to a model",
            path
        ));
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

pub fn list(
    root: &Path,
    context: &[PathBuf],
    path: &str,
    depth: Option<usize>,
) -> Result<Vec<String>, String> {
    let (real, context_root) = resolve_with_context(root, context, path)?;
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
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        // a context-root hit has no useful path relative to the project root, so it stays absolute
        let s = match context_root {
            Some(_) => entry.path().to_string_lossy().to_string(),
            None => {
                let Ok(rel) = entry.path().strip_prefix(root) else {
                    continue;
                };
                rel.to_string_lossy().to_string()
            }
        };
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

/// Searches one directory; `strip_root` turns a hit path relative (project root), `None` keeps it absolute (context root).
fn search_dir(
    dir: &Path,
    strip_root: Option<&Path>,
    re: &regex::Regex,
    glob: Option<&str>,
    hits: &mut Vec<Hit>,
) -> Result<(), String> {
    let mut builder = ignore::WalkBuilder::new(dir);
    if let Some(g) = glob {
        let mut overrides = ignore::overrides::OverrideBuilder::new(dir);
        overrides.add(g).map_err(|e| e.to_string())?;
        let overrides = overrides.build().map_err(|e| e.to_string())?;
        builder.overrides(overrides);
    }

    'outer: for result in builder.build() {
        let Ok(entry) = result else { continue };
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        if is_secret_file(entry.path()) {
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
        let path = match strip_root {
            Some(root) => entry
                .path()
                .strip_prefix(root)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .to_string(),
            None => entry.path().to_string_lossy().to_string(),
        };
        for (i, line) in text.lines().enumerate() {
            if re.is_match(line) {
                let trimmed: String = line.trim().chars().take(200).collect();
                hits.push(Hit {
                    path: path.clone(),
                    line: i + 1,
                    text: trimmed,
                });
                if hits.len() >= 50 {
                    break 'outer;
                }
            }
        }
    }
    Ok(())
}

pub fn search(
    root: &Path,
    context: &[PathBuf],
    pattern: &str,
    glob: Option<&str>,
) -> Result<Vec<Hit>, String> {
    let re = regex::Regex::new(pattern).map_err(|e| format!("invalid regex: {}", e))?;
    let mut hits = Vec::new();
    search_dir(root, Some(root), &re, glob, &mut hits)?;
    for c in context {
        if hits.len() >= 50 {
            break;
        }
        search_dir(c, None, &re, glob, &mut hits)?;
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
    if new.contains("[REDACTED:") {
        return Err(
            "can't write a redacted placeholder; ask the user for the real value".to_string(),
        );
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
    if content.contains("[REDACTED:") {
        return Err(
            "can't write a redacted placeholder; ask the user for the real value".to_string(),
        );
    }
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

/// Resolves `path` and checks `expected_hash` against the current content, without writing yet.
/// Returns the resolved path, the current content (used as a checkpoint's "before"), and whether the file existed.
pub fn apply_prepare(
    root: &Path,
    path: &str,
    expected_hash: &str,
) -> Result<(PathBuf, String, bool), String> {
    let real = resolve(root, path)?;
    // only a missing file counts as empty; an unreadable or binary file must not match sha("") and get overwritten
    let (current, existed) = match fs::read_to_string(&real) {
        Ok(t) => (t, true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (String::new(), false),
        Err(e) => return Err(e.to_string()),
    };
    if sha(&current) != expected_hash {
        return Err("file changed since the preview; preview again".to_string());
    }
    Ok((real, current, existed))
}

pub fn write_checked(real: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = real.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(real, content).map_err(|e| e.to_string())
}

/// `path` must end with ".md" and its parent dir must already exist; `content` comes from the save dialog.
pub fn export_markdown(path: &Path, content: &str) -> Result<(), String> {
    let name = path.to_string_lossy().to_lowercase();
    if !name.ends_with(".md") {
        return Err("path must end with .md".to_string());
    }
    if content.len() > 5 * 1024 * 1024 {
        return Err("content too large".to_string());
    }
    match path.parent() {
        Some(parent) if parent.is_dir() => fs::write(path, content).map_err(|e| e.to_string()),
        _ => Err("parent directory does not exist".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // apply_prepare + write_checked in one call, the same path fs_apply's command uses
    fn apply(root: &Path, path: &str, content: &str, expected_hash: &str) -> Result<(), String> {
        let (real, _, _) = apply_prepare(root, path, expected_hash)?;
        write_checked(&real, content)
    }

    #[test]
    fn secret_files_refused_examples_allowed() {
        assert!(is_secret_file(Path::new("/p/.env")));
        assert!(is_secret_file(Path::new("/p/.env.local")));
        assert!(is_secret_file(Path::new("/p/.llm.env")));
        assert!(!is_secret_file(Path::new("/p/.env.example")));
        assert!(!is_secret_file(Path::new("/p/env.ts")));
        assert!(is_secret_file(Path::new("/p/server.pem")));
        assert!(is_secret_file(Path::new("/p/id_rsa")));
        assert!(is_secret_file(Path::new("/p/id_ed25519_backup")));
        assert!(!is_secret_file(Path::new("/p/id_rsa.pub")));
        assert!(is_secret_file(Path::new("/p/credentials.json")));
        assert!(is_secret_file(Path::new("/p/my-service-account.json")));
        assert!(is_secret_file(Path::new("/p/.npmrc")));
        assert!(is_secret_file(Path::new("/p/.netrc")));
        assert!(is_secret_file(Path::new("/p/kubeconfig")));
        assert!(is_secret_file(Path::new("/p/secrets.yaml")));
        assert!(is_secret_file(Path::new("/p/terraform.tfstate.backup")));
        assert!(!is_secret_file(Path::new("/p/config.json")));
    }

    #[test]
    fn search_skips_secret_files() {
        let root = temp_root();
        fs::write(root.join(".env"), "API_KEY=hello").unwrap();
        fs::write(root.join("a.txt"), "hello world").unwrap();
        let hits = search(&root, &[], "hello", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "a.txt");
    }

    #[test]
    fn edit_and_write_preview_reject_redacted_placeholder() {
        let root = temp_root();
        fs::write(root.join("f.txt"), "old value").unwrap();
        let Err(e) = edit_preview(&root, "f.txt", "old value", "[REDACTED:api-key] here") else {
            panic!("expected error");
        };
        assert_eq!(
            e,
            "can't write a redacted placeholder; ask the user for the real value"
        );
        let Err(e) = write_preview(&root, "new.txt", "[REDACTED:secret-assignment]") else {
            panic!("expected error");
        };
        assert_eq!(
            e,
            "can't write a redacted placeholder; ask the user for the real value"
        );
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
        let result = read(&root, &[], "f.txt", None, None).unwrap();
        assert_eq!(result.total_lines, 450);
        assert_eq!(result.end, 400);
        assert!(result.text.starts_with("    1| line1"));
        assert!(result.text.contains("lines 1–400 of 450"));

        fs::write(root.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
        assert_eq!(
            read(&root, &[], "bin.dat", None, None).unwrap_err(),
            "binary file"
        );
    }

    #[test]
    fn search_finds_hits_respects_glob_and_caps() {
        let root = temp_root();
        fs::write(root.join("a.txt"), "hello world\nfoo").unwrap();
        fs::write(root.join("a.rs"), "hello rust").unwrap();
        let hits = search(&root, &[], "hello", None).unwrap();
        assert_eq!(hits.len(), 2);

        let hits = search(&root, &[], "hello", Some("*.rs")).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "a.rs");

        let many: String = (0..60).map(|_| "match\n").collect();
        fs::write(root.join("many.txt"), many).unwrap();
        let hits = search(&root, &[], "match", None).unwrap();
        assert_eq!(hits.len(), 50);

        assert!(
            search(&root, &[], "(", None)
                .unwrap_err()
                .starts_with("invalid regex:")
        );
    }

    #[test]
    fn read_list_search_reach_context_root_but_not_outside_it() {
        let root = temp_root();
        let context_root = temp_root();
        fs::write(context_root.join("notes.md"), "hello from context").unwrap();
        fs::create_dir_all(context_root.join("sub")).unwrap();
        fs::write(context_root.join("sub/more.md"), "hello again").unwrap();
        let context = vec![context_root.clone()];
        let outside = temp_root();
        fs::write(outside.join("nope.md"), "hello elsewhere").unwrap();

        let abs = context_root.join("notes.md").to_string_lossy().to_string();
        let result = read(&root, &context, &abs, None, None).unwrap();
        assert!(result.text.contains("hello from context"));
        assert!(read(&root, &[], &abs, None, None).is_err()); // no context configured: outside root

        let outside_abs = outside.join("nope.md").to_string_lossy().to_string();
        assert!(read(&root, &context, &outside_abs, None, None).is_err());

        let entries = list(&root, &context, &context_root.to_string_lossy(), Some(2)).unwrap();
        assert!(entries.contains(&context_root.join("notes.md").to_string_lossy().to_string()));

        let hits = search(&root, &context, "hello", None).unwrap();
        assert_eq!(hits.len(), 2);
        assert!(hits.iter().any(|h| h.path == abs));
    }

    #[test]
    fn apply_refuses_context_path() {
        let root = temp_root();
        let context_root = temp_root();
        fs::write(context_root.join("f.txt"), "x").unwrap();
        let abs = context_root.join("f.txt").to_string_lossy().to_string();
        assert!(apply(&root, &abs, "y", &sha("x")).is_err());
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

    #[test]
    fn suggested_context_picks_branch_from_git_head() {
        let base = temp_root();
        let project = base.join("sub").join("proj");
        fs::create_dir_all(project.join(".git")).unwrap();
        fs::write(project.join(".git/HEAD"), "ref: refs/heads/staging\n").unwrap();
        let grill = base.join("others/docs/grill-me/proj/staging");
        fs::create_dir_all(&grill).unwrap();
        assert_eq!(
            suggested_context(&project),
            vec![grill.canonicalize().unwrap().to_string_lossy().to_string()]
        );
    }

    #[test]
    fn suggested_context_without_git_head_falls_back_to_uat_staging_master() {
        let base = temp_root();
        let project = base.join("sub").join("proj2");
        fs::create_dir_all(&project).unwrap();
        let grill = base.join("others/docs/grill-me/proj2/staging");
        fs::create_dir_all(&grill).unwrap();
        assert_eq!(
            suggested_context(&project),
            vec![grill.canonicalize().unwrap().to_string_lossy().to_string()]
        );
    }

    #[test]
    fn suggested_context_empty_when_no_grill_me_folder() {
        let base = temp_root();
        let project = base.join("sub").join("proj3");
        fs::create_dir_all(&project).unwrap();
        assert!(suggested_context(&project).is_empty());
    }

    #[test]
    fn export_markdown_requires_md_extension_and_existing_parent() {
        let root = temp_root();
        assert!(export_markdown(&root.join("notes.txt"), "x").is_err());
        assert!(export_markdown(&root.join("missing/notes.md"), "x").is_err());
        export_markdown(&root.join("notes.md"), "hello").unwrap();
        assert_eq!(fs::read_to_string(root.join("notes.md")).unwrap(), "hello");
    }

    #[test]
    fn context_folder_lists_dirs_first_and_reads_readme() {
        let root = temp_root();
        fs::write(root.join("b.txt"), "x").unwrap();
        fs::create_dir_all(root.join("a_dir")).unwrap();
        fs::write(root.join("README.md"), "about this folder").unwrap();
        let folder = build_context_folder(&root);
        assert_eq!(folder.path, root.to_string_lossy().to_string());
        assert!(folder.tree.starts_with("a_dir/"));
        assert_eq!(folder.readme, Some("about this folder".to_string()));
    }
}
