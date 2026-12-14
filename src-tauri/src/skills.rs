use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_READ_CHARS: usize = 20_000;

#[derive(Serialize, Clone)]
pub struct SkillMeta {
    pub id: String,
    pub kind: String, // "skill" | "command"
    pub name: String,
    pub description: String,
    pub argument_hint: Option<String>,
    pub source: String, // "project" | "nexus" | "claude"
}

#[derive(Serialize)]
pub struct SkillList {
    pub skills: Vec<SkillMeta>,
    pub commands: Vec<SkillMeta>,
}

struct Found {
    meta: SkillMeta,
    path: PathBuf,
}

struct Root {
    skills_dir: PathBuf,
    commands_dir: PathBuf,
    source: &'static str,
}

fn roots(home: &Path, project: Option<&Path>, include_claude: bool) -> Vec<Root> {
    let mut roots = Vec::new();
    if let Some(project) = project {
        roots.push(Root {
            skills_dir: project.join(".claude/skills"),
            commands_dir: project.join(".claude/commands"),
            source: "project",
        });
    }
    roots.push(Root {
        skills_dir: home.join(".nexus/skills"),
        commands_dir: home.join(".nexus/commands"),
        source: "nexus",
    });
    if include_claude {
        roots.push(Root {
            skills_dir: home.join(".claude/skills"),
            commands_dir: home.join(".claude/commands"),
            source: "claude",
        });
    }
    roots
}

fn canonical_root(dir: &Path) -> Option<PathBuf> {
    dir.canonicalize().ok()
}

/// Canonicalizes `path` and refuses it if that lands outside the canonical `root` (no symlink escapes).
fn safe_canonicalize(root: &Path, path: &Path) -> Option<PathBuf> {
    let real = path.canonicalize().ok()?;
    if real.starts_with(root) {
        Some(real)
    } else {
        None
    }
}

fn first_body_line(body: &str) -> String {
    for line in body.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(200).collect();
        }
    }
    String::new()
}

/// Splits `---`-delimited YAML-ish front matter from the body. Only simple `key: value` lines are parsed.
pub fn parse_front_matter(text: &str) -> (HashMap<String, String>, &str) {
    let mut map = HashMap::new();
    let Some(after_open) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    else {
        return (map, text);
    };

    let close = ["\n---\n", "\n---\r\n"]
        .iter()
        .filter_map(|pat| after_open.find(pat).map(|idx| (idx, pat.len())))
        .min_by_key(|(idx, _)| *idx);
    let Some((idx, pat_len)) = close else {
        return (map, text);
    };

    let front = &after_open[..idx];
    let body = &after_open[idx + pat_len..];
    let lines: Vec<&str> = front.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        i += 1;
        // indented lines belong to the previous key (block scalars); skip them here
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        let mut value = value.trim().to_string();
        // YAML block scalar (`key: >` / `key: |`): the text is on the following indented lines
        if matches!(value.as_str(), ">" | "|" | ">-" | "|-" | ">+" | "|+") {
            let mut parts = Vec::new();
            while i < lines.len()
                && (lines[i].starts_with(' ')
                    || lines[i].starts_with('\t')
                    || lines[i].trim().is_empty())
            {
                if !lines[i].trim().is_empty() {
                    parts.push(lines[i].trim());
                }
                i += 1;
            }
            value = parts.join(" ");
        }
        let value = value.as_str();
        let value = if value.len() >= 2 {
            let bytes = value.as_bytes();
            let quoted = (bytes[0] == b'"' && bytes[value.len() - 1] == b'"')
                || (bytes[0] == b'\'' && bytes[value.len() - 1] == b'\'');
            if quoted {
                &value[1..value.len() - 1]
            } else {
                value
            }
        } else {
            value
        };
        map.insert(key.to_string(), value.to_string());
    }
    (map, body)
}

fn scan_skills(dir: &Path, source: &str) -> Vec<(String, Found)> {
    let mut out = Vec::new();
    let Some(root) = canonical_root(dir) else {
        return out;
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return out;
    };
    for entry in entries.flatten() {
        let Some(real) = safe_canonicalize(&root, &entry.path()) else {
            continue;
        };
        if !real.is_dir() {
            continue;
        }
        let skill_md = real.join("SKILL.md");
        let Ok(text) = fs::read_to_string(&skill_md) else {
            continue;
        };
        let (front, body) = parse_front_matter(&text);
        let dir_name = real
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let name = front.get("name").cloned().unwrap_or(dir_name);
        let description = front
            .get("description")
            .cloned()
            .unwrap_or_else(|| first_body_line(body));
        let meta = SkillMeta {
            id: format!("skill:{}:{}", source, name),
            kind: "skill".to_string(),
            name: name.clone(),
            description,
            argument_hint: None,
            source: source.to_string(),
        };
        out.push((
            name,
            Found {
                meta,
                path: skill_md,
            },
        ));
    }
    out
}

fn command_meta(path: &Path, name: &str, source: &str) -> Option<Found> {
    let text = fs::read_to_string(path).ok()?;
    let (front, body) = parse_front_matter(&text);
    let description = front
        .get("description")
        .cloned()
        .unwrap_or_else(|| first_body_line(body));
    let argument_hint = front.get("argument-hint").cloned();
    Some(Found {
        meta: SkillMeta {
            id: format!("command:{}:{}", source, name),
            kind: "command".to_string(),
            name: name.to_string(),
            description,
            argument_hint,
            source: source.to_string(),
        },
        path: path.to_path_buf(),
    })
}

fn scan_commands(dir: &Path, source: &str) -> Vec<(String, Found)> {
    let mut out = Vec::new();
    let Some(root) = canonical_root(dir) else {
        return out;
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return out;
    };
    for entry in entries.flatten() {
        let Some(real) = safe_canonicalize(&root, &entry.path()) else {
            continue;
        };
        let file_name = real
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        if real.is_file() {
            if file_name.starts_with('_') || file_name.starts_with('.') {
                continue;
            }
            let Some(stem) = file_name.strip_suffix(".md") else {
                continue;
            };
            if let Some(found) = command_meta(&real, stem, source) {
                out.push((stem.to_string(), found));
            }
        } else if real.is_dir() {
            let Ok(sub_entries) = fs::read_dir(&real) else {
                continue;
            };
            for sub in sub_entries.flatten() {
                let Some(sub_real) = safe_canonicalize(&root, &sub.path()) else {
                    continue;
                };
                if !sub_real.is_file() {
                    continue;
                }
                let sub_name = sub_real
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                if sub_name.starts_with('_') || sub_name.starts_with('.') {
                    continue;
                }
                let Some(stem) = sub_name.strip_suffix(".md") else {
                    continue;
                };
                let namespaced = format!("{}:{}", file_name, stem);
                if let Some(found) = command_meta(&sub_real, &namespaced, source) {
                    out.push((namespaced, found));
                }
            }
        }
    }
    out
}

fn scan_all(home: &Path, project: Option<&Path>, include_claude: bool) -> (Vec<Found>, Vec<Found>) {
    let mut skills: HashMap<String, Found> = HashMap::new();
    let mut commands: HashMap<String, Found> = HashMap::new();
    for root in roots(home, project, include_claude) {
        for (name, found) in scan_skills(&root.skills_dir, root.source) {
            skills.entry(name).or_insert(found);
        }
        for (name, found) in scan_commands(&root.commands_dir, root.source) {
            commands.entry(name).or_insert(found);
        }
    }
    let mut skills: Vec<Found> = skills.into_values().collect();
    let mut commands: Vec<Found> = commands.into_values().collect();
    skills.sort_by(|a, b| a.meta.name.cmp(&b.meta.name));
    commands.sort_by(|a, b| a.meta.name.cmp(&b.meta.name));
    (skills, commands)
}

pub fn scan(home: &Path, project: Option<&Path>, include_claude: bool) -> SkillList {
    let (skills, commands) = scan_all(home, project, include_claude);
    SkillList {
        skills: skills.into_iter().map(|f| f.meta).collect(),
        commands: commands.into_iter().map(|f| f.meta).collect(),
    }
}

pub fn read(
    home: &Path,
    project: Option<&Path>,
    include_claude: bool,
    id: &str,
) -> Result<String, String> {
    let (skills, commands) = scan_all(home, project, include_claude);
    let found = skills
        .into_iter()
        .chain(commands)
        .find(|f| f.meta.id == id)
        .ok_or_else(|| "unknown skill or command".to_string())?;
    let text =
        fs::read_to_string(&found.path).map_err(|_| "unknown skill or command".to_string())?;
    let (_, body) = parse_front_matter(&text);
    let mut body = body.to_string();
    if body.chars().count() > MAX_READ_CHARS {
        body = body.chars().take(MAX_READ_CHARS).collect();
        body.push_str("\n… (truncated)");
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_block_scalar() {
        let (m, body) = parse_front_matter(
            "---\nname: x\ndescription: >\n  first line\n  second line\nother: y\n---\nbody",
        );
        assert_eq!(m["description"], "first line second line");
        assert_eq!(m["other"], "y");
        assert_eq!(body, "body");
    }
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "nexus-skills-test-{}-{}-{}",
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

    fn write(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    #[test]
    fn precedence_project_beats_nexus_beats_claude() {
        let home = temp_dir();
        let project = temp_dir();
        write(
            &project.join(".claude/skills/alpha/SKILL.md"),
            "---\ndescription: from project\n---\nbody",
        );
        write(
            &home.join(".nexus/skills/alpha/SKILL.md"),
            "---\ndescription: from nexus\n---\nbody",
        );
        write(
            &home.join(".claude/skills/alpha/SKILL.md"),
            "---\ndescription: from claude\n---\nbody",
        );
        let list = scan(&home, Some(&project), true);
        assert_eq!(list.skills.len(), 1);
        assert_eq!(list.skills[0].source, "project");
        assert_eq!(list.skills[0].description, "from project");
    }

    #[test]
    fn include_claude_false_hides_claude_items() {
        let home = temp_dir();
        write(&home.join(".claude/skills/only-claude/SKILL.md"), "body");
        let list = scan(&home, None, false);
        assert!(list.skills.is_empty());
        let list = scan(&home, None, true);
        assert_eq!(list.skills.len(), 1);
    }

    #[test]
    fn namespaced_command_from_subdir() {
        let home = temp_dir();
        write(
            &home.join(".nexus/commands/pr/summary.md"),
            "---\ndescription: summarise a pr\n---\nbody",
        );
        let list = scan(&home, None, false);
        assert_eq!(list.commands.len(), 1);
        assert_eq!(list.commands[0].name, "pr:summary");
        assert_eq!(list.commands[0].id, "command:nexus:pr:summary");
    }

    #[test]
    fn front_matter_parsing_quotes_and_missing() {
        let (map, body) =
            parse_front_matter("---\nname: \"Quoted Name\"\ndescription: plain\n---\nBody text");
        assert_eq!(map.get("name").unwrap(), "Quoted Name");
        assert_eq!(map.get("description").unwrap(), "plain");
        assert_eq!(body, "Body text");

        let (map, body) = parse_front_matter("No front matter here");
        assert!(map.is_empty());
        assert_eq!(body, "No front matter here");
    }

    #[test]
    fn description_fallback_to_first_body_line() {
        let home = temp_dir();
        write(
            &home.join(".nexus/skills/beta/SKILL.md"),
            "---\nname: beta\n---\n\n  First real line  \nSecond line",
        );
        let list = scan(&home, None, false);
        assert_eq!(list.skills[0].description, "First real line");
    }

    #[test]
    fn read_strips_front_matter_and_caps() {
        let home = temp_dir();
        let long_body = "x".repeat(25_000);
        write(
            &home.join(".nexus/commands/big.md"),
            &format!("---\ndescription: d\n---\n{}", long_body),
        );
        let list = scan(&home, None, false);
        let id = list.commands[0].id.clone();
        let text = read(&home, None, false, &id).unwrap();
        assert!(text.ends_with("\n… (truncated)"));
        assert!(text.chars().count() <= MAX_READ_CHARS + "\n… (truncated)".chars().count());
    }

    #[test]
    fn read_unknown_id_errors() {
        let home = temp_dir();
        assert_eq!(
            read(&home, None, false, "skill:nexus:nope").unwrap_err(),
            "unknown skill or command"
        );
    }

    #[test]
    fn symlink_outside_root_skipped() {
        let home = temp_dir();
        let outside = temp_dir();
        write(&outside.join("SKILL.md"), "body");
        fs::create_dir_all(home.join(".nexus/skills")).unwrap();
        std::os::unix::fs::symlink(&outside, home.join(".nexus/skills/linked")).unwrap();
        let list = scan(&home, None, false);
        assert!(list.skills.is_empty());
    }
}

// Opt-in look at the real ~/.claude: cargo test real_home_scan -- --ignored --nocapture
#[cfg(test)]
#[test]
#[ignore]
fn real_home_scan() {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
    let list = scan(&home, None, true);
    println!(
        "skills {} commands {}",
        list.skills.len(),
        list.commands.len()
    );
    for m in list.skills.iter().chain(list.commands.iter()).take(12) {
        println!(
            "  {} [{}] {}",
            m.name,
            m.source,
            m.description.chars().take(70).collect::<String>()
        );
    }
}
