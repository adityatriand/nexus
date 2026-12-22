use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_READ_CHARS: usize = 20_000;
// Scan only needs the name and description. Reading a short prefix keeps large docs cheap.
const SCAN_PREFIX_BYTES: usize = 4_096;

#[derive(Serialize, Clone)]
pub struct SkillMeta {
    pub id: String,
    pub kind: String, // "skill" | "command"
    pub name: String,
    pub description: String,
    pub argument_hint: Option<String>,
    pub source: String, // "project" | "nexus" | "import" | "builtin"
    /// Already in the system prompt on every action, so not offered to use_skill.
    pub applied: bool,
    /// Turned off in Settings › Skills: listed there, hidden from the agent and the / menu.
    pub enabled: bool,
}

#[derive(Serialize)]
pub struct SkillList {
    pub skills: Vec<SkillMeta>,
    pub commands: Vec<SkillMeta>,
    /// Built-in skill text already in force. Empty when built-in skills are off, or a same-named skill replaced each one.
    pub applied: String,
}

struct Found {
    meta: SkillMeta,
    path: PathBuf,
    /// Set for commands shipped with the app. Disk items leave this empty and read `path`.
    body: Option<String>,
}

struct Builtin {
    name: &'static str,
    description: &'static str,
    argument_hint: Option<&'static str>,
    body: &'static str,
    /// true: the body goes in the system prompt on every action. false: the model loads it with use_skill when it fits.
    always: bool,
}

/// Built-in skills: short rules applied on every action, and longer guides loaded with use_skill.
const BUILTIN_SKILLS: &[Builtin] = &[
    Builtin {
        name: "small-edits",
        description: "Smallest change, no extra refactor",
        argument_hint: None,
        body: include_str!("../skills/small-edits.md"),
        always: true,
    },
    Builtin {
        name: "short-replies",
        description: "No preamble, no recap",
        argument_hint: None,
        body: include_str!("../skills/short-replies.md"),
        always: true,
    },
    Builtin {
        name: "ui-design",
        description: "Load before creating or changing any UI: layout, spacing, type, color, states",
        argument_hint: None,
        body: include_str!("../skills/ui-design.md"),
        always: false,
    },
];

/// Short slash commands. They are not in the system prompt; typing one replaces a long request.
const BUILTINS: &[Builtin] = &[
    Builtin {
        name: "brief",
        description: "Short answer, so the turn stays small",
        argument_hint: Some("[question]"),
        body: include_str!("../skills/commands/brief.md"),
        always: false,
    },
    Builtin {
        name: "ask",
        description: "Read-only answer. No edits, no commands",
        argument_hint: Some("[question]"),
        body: include_str!("../skills/commands/ask.md"),
        always: false,
    },
    Builtin {
        name: "fix",
        description: "Smallest change that fixes this",
        argument_hint: Some("[bug]"),
        body: include_str!("../skills/commands/fix.md"),
        always: false,
    },
    Builtin {
        name: "review",
        description: "At most 5 review bullets, no edits",
        argument_hint: Some("[what to review]"),
        body: include_str!("../skills/commands/review.md"),
        always: false,
    },
    Builtin {
        name: "locate",
        description: "File paths and line numbers only",
        argument_hint: Some("[what to find]"),
        body: include_str!("../skills/commands/locate.md"),
        always: false,
    },
];

struct Root {
    skills_dir: PathBuf,
    commands_dir: PathBuf,
    source: &'static str,
}

fn roots(home: &Path, project: Option<&Path>, extra_dirs: &[PathBuf]) -> Vec<Root> {
    let mut roots = Vec::new();
    if let Some(project) = project {
        // The project's own folder wins over a copied Claude layout in the same project.
        roots.push(Root {
            skills_dir: project.join(".nexus/skills"),
            commands_dir: project.join(".nexus/commands"),
            source: "project",
        });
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
    for dir in extra_dirs {
        let skills_child = dir.join("skills");
        let commands_child = dir.join("commands");
        if skills_child.is_dir() || commands_child.is_dir() {
            roots.push(Root {
                skills_dir: skills_child,
                commands_dir: commands_child,
                source: "import",
            });
        }
        // A folder of SKILL.md packages, or of command .md files, with no skills/ or commands/ child.
        roots.push(Root {
            skills_dir: dir.to_path_buf(),
            commands_dir: dir.to_path_buf(),
            source: "import",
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

fn read_prefix(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = vec![0u8; SCAN_PREFIX_BYTES];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(String::from_utf8_lossy(&buf).into_owned())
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
        let Some(text) = read_prefix(&skill_md) else {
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
            applied: false,
            enabled: true,
        };
        out.push((
            name,
            Found {
                meta,
                path: skill_md,
                body: None,
            },
        ));
    }
    out
}

fn command_meta(path: &Path, name: &str, source: &str) -> Option<Found> {
    let text = read_prefix(path)?;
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
            applied: false,
            enabled: true,
        },
        path: path.to_path_buf(),
        body: None,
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
            if stem.eq_ignore_ascii_case("SKILL") {
                continue;
            }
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
                if stem.eq_ignore_ascii_case("SKILL") {
                    continue;
                }
                let namespaced = format!("{}:{}", file_name, stem);
                if let Some(found) = command_meta(&sub_real, &namespaced, source) {
                    out.push((namespaced, found));
                }
            }
        }
    }
    out
}

fn builtin_found(kind: &str, item: &Builtin) -> Found {
    Found {
        meta: SkillMeta {
            id: format!("{kind}:builtin:{}", item.name),
            kind: kind.to_string(),
            name: item.name.to_string(),
            description: item.description.to_string(),
            argument_hint: item.argument_hint.map(str::to_string),
            source: "builtin".to_string(),
            applied: item.always,
            enabled: true,
        },
        path: PathBuf::new(),
        body: Some(item.body.to_string()),
    }
}

/// Ids of every built-in skill and command, as they appear in SkillMeta.id.
pub fn builtin_ids() -> Vec<String> {
    BUILTIN_SKILLS
        .iter()
        .map(|item| format!("skill:builtin:{}", item.name))
        .chain(BUILTINS.iter().map(|item| format!("command:builtin:{}", item.name)))
        .collect()
}

fn applied_text(skills: &HashMap<String, Found>) -> String {
    let lines: Vec<String> = BUILTIN_SKILLS
        .iter()
        .filter(|item| item.always)
        .filter(|item| {
            skills
                .get(item.name)
                .is_some_and(|found| found.meta.source == "builtin" && found.meta.enabled)
        })
        .map(|item| format!("- {}: {}", item.name, item.body))
        .collect();
    if lines.is_empty() {
        String::new()
    } else {
        format!(
            "Built-in skills are on. Follow them on every action:\n{}",
            lines.join("\n")
        )
    }
}

fn scan_all(
    home: &Path,
    project: Option<&Path>,
    extra_dirs: &[PathBuf],
    disabled: &[String],
) -> (Vec<Found>, Vec<Found>, String) {
    let mut skills: HashMap<String, Found> = HashMap::new();
    let mut commands: HashMap<String, Found> = HashMap::new();
    for root in roots(home, project, extra_dirs) {
        for (name, found) in scan_skills(&root.skills_dir, root.source) {
            skills.entry(name).or_insert(found);
        }
        for (name, found) in scan_commands(&root.commands_dir, root.source) {
            commands.entry(name).or_insert(found);
        }
    }
    // A file on disk with the same name wins, so people can replace a built-in.
    for item in BUILTIN_SKILLS {
        skills
            .entry(item.name.to_string())
            .or_insert_with(|| builtin_found("skill", item));
    }
    for item in BUILTINS {
        commands
            .entry(item.name.to_string())
            .or_insert_with(|| builtin_found("command", item));
    }
    for found in skills.values_mut().chain(commands.values_mut()) {
        found.meta.enabled = !disabled.contains(&found.meta.id);
    }
    let applied = applied_text(&skills);
    let mut skills: Vec<Found> = skills.into_values().collect();
    let mut commands: Vec<Found> = commands.into_values().collect();
    skills.sort_by(|a, b| a.meta.name.cmp(&b.meta.name));
    commands.sort_by(|a, b| a.meta.name.cmp(&b.meta.name));
    (skills, commands, applied)
}

pub fn scan(
    home: &Path,
    project: Option<&Path>,
    extra_dirs: &[PathBuf],
    disabled: &[String],
) -> SkillList {
    let (skills, commands, applied) = scan_all(home, project, extra_dirs, disabled);
    SkillList {
        skills: skills.into_iter().map(|f| f.meta).collect(),
        commands: commands.into_iter().map(|f| f.meta).collect(),
        applied,
    }
}

pub fn read(
    home: &Path,
    project: Option<&Path>,
    extra_dirs: &[PathBuf],
    disabled: &[String],
    id: &str,
) -> Result<String, String> {
    let (skills, commands, _) = scan_all(home, project, extra_dirs, disabled);
    let found = skills
        .into_iter()
        .chain(commands)
        .find(|f| f.meta.id == id && f.meta.enabled)
        .ok_or_else(|| "unknown skill or command".to_string())?;
    let text = match found.body {
        Some(text) => text,
        None => {
            fs::read_to_string(&found.path).map_err(|_| "unknown skill or command".to_string())?
        }
    };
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
        let extra = [home.join(".claude")];
        let list = scan(&home, Some(&project), &extra, &[]);
        let alpha = list.skills.iter().find(|s| s.name == "alpha").unwrap();
        assert_eq!(alpha.source, "project");
        assert_eq!(alpha.description, "from project");
    }

    #[test]
    fn extra_dir_is_opt_in_and_labeled_import() {
        let home = temp_dir();
        write(&home.join(".claude/skills/only-claude/SKILL.md"), "body");
        let list = scan(&home, None, &[], &[]);
        assert!(list.skills.iter().all(|s| s.source == "builtin"));
        let extra = [home.join(".claude")];
        let list = scan(&home, None, &extra, &[]);
        let imported = list.skills.iter().find(|s| s.name == "only-claude").unwrap();
        assert_eq!(imported.source, "import");
    }

    #[test]
    fn folder_of_skill_packages_needs_no_skills_subdirectory() {
        let home = temp_dir();
        let folder = temp_dir();
        write(
            &folder.join("mine/SKILL.md"),
            "---\ndescription: mine\n---\nbody",
        );
        let extra = [folder];
        let list = scan(&home, None, &extra, &[]);
        let mine = list.skills.iter().find(|s| s.name == "mine").unwrap();
        assert_eq!(mine.source, "import");
    }

    #[test]
    fn project_nexus_beats_project_claude() {
        let home = temp_dir();
        let project = temp_dir();
        write(
            &project.join(".nexus/skills/alpha/SKILL.md"),
            "---\ndescription: from nexus layout\n---\nbody",
        );
        write(
            &project.join(".claude/skills/alpha/SKILL.md"),
            "---\ndescription: from claude layout\n---\nbody",
        );
        let list = scan(&home, Some(&project), &[], &[]);
        let alpha = list.skills.iter().find(|s| s.name == "alpha").unwrap();
        assert_eq!(alpha.description, "from nexus layout");
    }

    #[test]
    fn namespaced_command_from_subdir() {
        let home = temp_dir();
        write(
            &home.join(".nexus/commands/pr/summary.md"),
            "---\ndescription: summarise a pr\n---\nbody",
        );
        let list = scan(&home, None, &[], &[]);
        let found = list
            .commands
            .iter()
            .find(|c| c.name == "pr:summary")
            .expect("namespaced command");
        assert_eq!(found.id, "command:nexus:pr:summary");
        assert!(
            list.commands
                .iter()
                .any(|c| c.name == "brief" && c.source == "builtin")
        );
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
        let list = scan(&home, None, &[], &[]);
        assert_eq!(list.skills[0].description, "First real line");
    }

    #[test]
    fn scan_reads_only_a_prefix_of_a_large_command() {
        let home = temp_dir();
        let body = "x".repeat(80_000);
        write(
            &home.join(".nexus/commands/huge.md"),
            &format!("---\ndescription: short hint\n---\n{body}"),
        );
        let list = scan(&home, None, &[], &[]);
        let huge = list.commands.iter().find(|c| c.name == "huge").expect("huge");
        assert_eq!(huge.description, "short hint");
    }

    #[test]
    fn read_strips_front_matter_and_caps() {
        let home = temp_dir();
        let long_body = "x".repeat(25_000);
        write(
            &home.join(".nexus/commands/big.md"),
            &format!("---\ndescription: d\n---\n{}", long_body),
        );
        let list = scan(&home, None, &[], &[]);
        let id = list
            .commands
            .iter()
            .find(|c| c.name == "big")
            .expect("big command")
            .id
            .clone();
        let text = read(&home, None, &[], &[], &id).unwrap();
        assert!(text.ends_with("\n… (truncated)"));
        assert!(text.chars().count() <= MAX_READ_CHARS + "\n… (truncated)".chars().count());
    }

    #[test]
    fn builtin_skills_apply_until_turned_off() {
        let home = temp_dir();
        let on = scan(&home, None, &[], &[]);
        assert!(on.applied.contains("small-edits"));
        assert!(on.applied.contains("short-replies"));
        assert!(on.skills.iter().any(|s| s.name == "small-edits" && s.source == "builtin"));
        // the UI guide is long: loaded on demand with use_skill, never pasted into every prompt
        let ui = on.skills.iter().find(|s| s.name == "ui-design").unwrap();
        assert!(!ui.applied);
        assert!(!on.applied.contains("ui-design"));
        let ui_body = read(&home, None, &[], &[], &ui.id).unwrap();
        assert!(ui_body.contains("Start from the project"));
        let off = scan(&home, None, &[], &builtin_ids());
        assert!(off.applied.is_empty());
        // still listed so Settings can turn them back on, but disabled and unreadable
        assert!(off.skills.iter().chain(&off.commands).filter(|s| s.source == "builtin").all(|s| !s.enabled));
        assert!(read(&home, None, &[], &builtin_ids(), &ui.id).is_err());
    }

    #[test]
    fn one_skill_turns_off_alone() {
        let home = temp_dir();
        let list = scan(&home, None, &[], &["skill:builtin:short-replies".to_string()]);
        assert!(list.applied.contains("small-edits"));
        assert!(!list.applied.contains("short-replies"));
        let short = list.skills.iter().find(|s| s.name == "short-replies").unwrap();
        assert!(!short.enabled);
        assert!(list.commands.iter().all(|c| c.enabled));
    }

    #[test]
    fn user_skill_replaces_the_builtin_one() {
        let home = temp_dir();
        write(
            &home.join(".nexus/skills/small-edits/SKILL.md"),
            "---\ndescription: my edits\n---\nUse my skill.\n",
        );
        let list = scan(&home, None, &[], &[]);
        let skill = list.skills.iter().find(|s| s.name == "small-edits").unwrap();
        assert_eq!(skill.source, "nexus");
        assert!(!list.applied.contains("Change only what was asked"));
        assert!(list.applied.contains("short-replies"));
    }

    #[test]
    fn builtin_commands_are_always_listed_and_readable() {
        let home = temp_dir();
        let list = scan(&home, None, &[], &[]);
        let brief = list
            .commands
            .iter()
            .find(|c| c.name == "brief")
            .expect("brief");
        assert_eq!(brief.source, "builtin");
        assert_eq!(brief.kind, "command");
        let text = read(&home, None, &[], &[], &brief.id).unwrap();
        assert!(text.contains("$ARGUMENTS") || text.contains("6 lines"));
        assert!(!text.starts_with("---"));
    }

    #[test]
    fn user_command_overrides_builtin() {
        let home = temp_dir();
        write(
            &home.join(".nexus/commands/brief.md"),
            "---\ndescription: my brief\n---\nUse my version.\n",
        );
        let list = scan(&home, None, &[], &[]);
        let briefs: Vec<_> = list.commands.iter().filter(|c| c.name == "brief").collect();
        assert_eq!(briefs.len(), 1);
        assert_eq!(briefs[0].source, "nexus");
        let text = read(&home, None, &[], &[], &briefs[0].id).unwrap();
        assert!(text.contains("Use my version."));
    }

    #[test]
    fn read_unknown_id_errors() {
        let home = temp_dir();
        assert_eq!(
            read(&home, None, &[], &[], "skill:nexus:nope").unwrap_err(),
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
        let list = scan(&home, None, &[], &[]);
        assert!(list.skills.iter().all(|s| s.source == "builtin"));
    }
}

// Opt-in look at the real ~/.claude: cargo test real_home_scan -- --ignored --nocapture
#[cfg(test)]
#[test]
#[ignore]
fn real_home_scan() {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
    let extra = [home.join(".claude")];
    let list = scan(&home, None, &extra, &[]);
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
