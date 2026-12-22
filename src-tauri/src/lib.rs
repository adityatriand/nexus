mod cmd;
mod config;
mod fs_tools;
mod import;
mod llm;
mod skills;
mod store;
mod update;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct AppState {
    path: std::path::PathBuf,
    data_dir: std::path::PathBuf,
    config: Mutex<config::Config>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    // Set only by project_open; tool commands never take a root from the webview
    project: Mutex<Option<std::path::PathBuf>>,
    // Read-only extra roots for the open project; saved per project root in config
    context: Mutex<Vec<PathBuf>>,
}

fn project_root(state: &AppState) -> Result<std::path::PathBuf, String> {
    state
        .project
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "no project open".to_string())
}

fn context_roots(state: &AppState) -> Vec<PathBuf> {
    state.context.lock().unwrap().clone()
}

#[tauri::command]
fn project_open(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<fs_tools::ProjectInfo, String> {
    let mut info = fs_tools::project_open(&path)?;
    *state.project.lock().unwrap() = Some(std::path::PathBuf::from(&info.root));
    let saved = state
        .config
        .lock()
        .unwrap()
        .project_context
        .get(&info.root)
        .cloned()
        .unwrap_or_default();
    let context: Vec<PathBuf> = saved
        .into_iter()
        .filter_map(|p| Path::new(&p).canonicalize().ok())
        .filter(|p| p.is_dir())
        .collect();
    info.context = context
        .iter()
        .map(|p| fs_tools::build_context_folder(p))
        .collect();
    info.suggested_context = fs_tools::suggested_context(Path::new(&info.root))
        .into_iter()
        .filter(|p| !context.iter().any(|c| c.to_string_lossy() == *p))
        .collect();
    *state.context.lock().unwrap() = context;
    Ok(info)
}

#[tauri::command]
fn fs_read(
    path: String,
    start: Option<usize>,
    end: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<fs_tools::ReadResult, String> {
    fs_tools::read(
        &project_root(&state)?,
        &context_roots(&state),
        &path,
        start,
        end,
    )
}

#[tauri::command]
fn fs_list(
    path: String,
    depth: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    fs_tools::list(&project_root(&state)?, &context_roots(&state), &path, depth)
}

#[tauri::command]
fn fs_search(
    pattern: String,
    glob: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<fs_tools::Hit>, String> {
    fs_tools::search(
        &project_root(&state)?,
        &context_roots(&state),
        &pattern,
        glob.as_deref(),
    )
}

#[tauri::command]
fn context_get(state: tauri::State<'_, AppState>) -> Vec<fs_tools::ContextFolder> {
    context_roots(&state)
        .iter()
        .map(|p| fs_tools::build_context_folder(p))
        .collect()
}

#[tauri::command]
fn context_set(
    paths: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<fs_tools::ContextFolder>, String> {
    let root = project_root(&state)?;
    let mut resolved: Vec<PathBuf> = Vec::new();
    for p in paths {
        let real = Path::new(&p).canonicalize().map_err(|e| e.to_string())?;
        if !real.is_dir() {
            return Err(format!("{} is not a directory", p));
        }
        if !resolved.contains(&real) {
            resolved.push(real);
        }
    }
    resolved.truncate(5);
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.project_context.insert(
            root.to_string_lossy().to_string(),
            resolved
                .iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect(),
        );
        config::save(&state.path, &cfg)?;
    }
    *state.context.lock().unwrap() = resolved.clone();
    Ok(resolved
        .iter()
        .map(|p| fs_tools::build_context_folder(p))
        .collect())
}

#[tauri::command]
fn fs_edit_preview(
    path: String,
    old_text: String,
    new_text: String,
    state: tauri::State<'_, AppState>,
) -> Result<fs_tools::Preview, String> {
    fs_tools::edit_preview(&project_root(&state)?, &path, &old_text, &new_text)
}

#[tauri::command]
fn fs_write_preview(
    path: String,
    content: String,
    state: tauri::State<'_, AppState>,
) -> Result<fs_tools::Preview, String> {
    fs_tools::write_preview(&project_root(&state)?, &path, &content)
}

#[tauri::command]
fn fs_apply(
    session_id: String,
    path: String,
    content: String,
    expected_hash: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let root = project_root(&state)?;
    let (real, before, existed) = fs_tools::apply_prepare(&root, &path, &expected_hash)?;
    let rel = real
        .strip_prefix(&root)
        .unwrap_or(&real)
        .to_string_lossy()
        .to_string();
    store::checkpoint_save(
        &state.data_dir,
        &session_id,
        &rel,
        &before,
        existed,
        &fs_tools::sha(&content),
    )?;
    fs_tools::write_checked(&real, &content)
}

#[tauri::command]
fn checkpoint_list(
    session_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<store::Checkpoint>, String> {
    store::checkpoint_list(&state.data_dir, &session_id)
}

#[tauri::command]
fn checkpoint_revert(
    session_id: String,
    ids: Vec<u64>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<store::RevertResult>, String> {
    let root = project_root(&state)?;
    store::checkpoint_revert(&state.data_dir, &session_id, &root, ids)
}

#[tauri::command]
fn verify_get(state: tauri::State<'_, AppState>) -> Option<String> {
    let root = project_root(&state).ok()?;
    state
        .config
        .lock()
        .unwrap()
        .project_verify
        .get(&root.to_string_lossy().to_string())
        .cloned()
}

#[tauri::command]
fn verify_set(
    command: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let root = project_root(&state)?.to_string_lossy().to_string();
    let trimmed = command
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());
    let mut cfg = state.config.lock().unwrap();
    match &trimmed {
        Some(cmd) => {
            cfg.project_verify.insert(root, cmd.clone());
        }
        None => {
            cfg.project_verify.remove(&root);
        }
    }
    config::save(&state.path, &cfg)?;
    Ok(trimmed)
}

#[tauri::command]
fn sessions_search(query: String, state: tauri::State<'_, AppState>) -> Vec<store::SessionHit> {
    store::sessions_search(&state.data_dir, &query)
}

#[tauri::command]
fn export_markdown(path: String, content: String) -> Result<(), String> {
    fs_tools::export_markdown(Path::new(&path), &content)
}

#[tauri::command]
fn router_stats(days: u32, state: tauri::State<'_, AppState>) -> Vec<store::DayStat> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    store::router_stats(&state.data_dir, days, now_ms)
}

#[tauri::command]
async fn cmd_run(
    request_id: String,
    command: String,
    timeout_s: Option<u64>,
    background: Option<bool>,
    on_line: tauri::ipc::Channel<String>,
    state: tauri::State<'_, AppState>,
) -> Result<cmd::CmdResult, String> {
    let root = project_root(&state)?;
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancels
        .lock()
        .unwrap()
        .insert(request_id.clone(), cancel.clone());
    let result = cmd::run(
        &root,
        &command,
        timeout_s.unwrap_or(120),
        cancel,
        move |line| {
            let _ = on_line.send(line);
        },
        // a server keeps its output open forever: hand back the first 10 s and leave it running
        background.unwrap_or(false).then_some(10),
    )
    .await;
    state.cancels.lock().unwrap().remove(&request_id);
    result
}

/// Plays one of the bundled Nexus sounds (src-tauri/sounds, made by scripts/make-sounds.mjs) without blocking.
#[tauri::command]
fn sound_play(name: String, app: tauri::AppHandle) -> Result<(), String> {
    // fixed names only: the name becomes part of a file path
    if !["splash", "done", "attention"].contains(&name.as_str()) {
        return Err("unknown sound".to_string());
    }
    let path = app
        .path()
        .resolve(format!("sounds/{name}.wav"), tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    let mut child = std::process::Command::new("/usr/bin/afplay")
        .arg(path)
        .spawn()
        .map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
fn cmd_cancel(request_id: String, state: tauri::State<'_, AppState>) {
    if let Some(flag) = state.cancels.lock().unwrap().get(&request_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

fn skills_ctx(
    app: &tauri::AppHandle,
    state: &AppState,
) -> Result<
    (
        std::path::PathBuf,
        Option<std::path::PathBuf>,
        Vec<std::path::PathBuf>,
        Vec<String>,
    ),
    String,
> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let (extras, disabled) = {
        let cfg = state.config.lock().unwrap();
        let extras = config::imported_skill_dirs(&home, &cfg.skills)
            .into_iter()
            .map(std::path::PathBuf::from)
            .collect();
        (extras, disabled_skills(&cfg.skills))
    };
    Ok((
        home,
        state.project.lock().unwrap().clone(),
        extras,
        disabled,
    ))
}

/// Turned-off ids; a config from the old all-or-nothing switch (builtin = false) still has every built-in off.
fn disabled_skills(skills: &config::SkillsConfig) -> Vec<String> {
    let mut disabled = skills.disabled.clone();
    if !skills.builtin {
        disabled.extend(skills::builtin_ids());
    }
    disabled
}

#[tauri::command]
fn skills_toggle(id: String, enabled: bool, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.skills.disabled = disabled_skills(&cfg.skills);
    cfg.skills.builtin = true;
    cfg.skills.disabled.retain(|d| d != &id);
    if !enabled {
        cfg.skills.disabled.push(id);
    }
    cfg.skills.disabled.sort();
    cfg.skills.disabled.dedup();
    config::save(&state.path, &cfg)
}

#[tauri::command]
async fn skills_scan(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<skills::SkillList, String> {
    let (home, project, extras, disabled) = skills_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        skills::scan(&home, project.as_deref(), &extras, &disabled)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn skills_read(
    id: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let (home, project, extras, disabled) = skills_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        skills::read(&home, project.as_deref(), &extras, &disabled, &id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn skills_config_get(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<config::SkillsDirs, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let cfg = state.config.lock().unwrap();
    Ok(config::SkillsDirs {
        dirs: config::imported_skill_dirs(&home, &cfg.skills),
        builtin: cfg.skills.builtin,
    })
}

#[tauri::command]
fn skills_config_set(
    dirs: Vec<String>,
    builtin: Option<bool>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<config::SkillsDirs, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let mut cfg = state.config.lock().unwrap();
    let saved = config::set_imported_skill_dirs(&home, &mut cfg.skills, &dirs)?;
    if let Some(builtin) = builtin {
        cfg.skills.builtin = builtin;
    }
    config::save(&state.path, &cfg)?;
    Ok(config::SkillsDirs {
        dirs: saved,
        builtin: cfg.skills.builtin,
    })
}

#[tauri::command]
async fn import_list(
    source: String,
    app: tauri::AppHandle,
) -> Result<Vec<import::ChatMeta>, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || match source.as_str() {
        "claude" => Ok(import::claude_list(&home)),
        "cursor" => Ok(import::cursor_list(&home)),
        _ => Err("unknown source".to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_read(
    source: String,
    id: String,
    app: tauri::AppHandle,
) -> Result<Vec<import::ImportedMessage>, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    // Cursor's state.vscdb can be large; runs off the async runtime's own thread
    tauri::async_runtime::spawn_blocking(move || match source.as_str() {
        "claude" => import::claude_read(&home, &id),
        "cursor" => import::cursor_read(&home, &id),
        _ => Err("unknown source".to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn perms_get(state: tauri::State<'_, AppState>) -> config::Permissions {
    state.config.lock().unwrap().permissions.clone()
}

#[tauri::command]
fn perms_set(
    command_allowlist: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<config::Permissions, String> {
    let mut cfg = state.config.lock().unwrap();
    let mut list: Vec<String> = command_allowlist
        .into_iter()
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty())
        .collect();
    list.dedup();
    cfg.permissions.command_allowlist = list;
    config::save(&state.path, &cfg)?;
    Ok(cfg.permissions.clone())
}

#[tauri::command]
fn config_get(state: tauri::State<'_, AppState>) -> config::ConfigView {
    state.config.lock().unwrap().to_view()
}

fn project_key(state: &AppState) -> Option<String> {
    state
        .project
        .lock()
        .unwrap()
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn privacy_get(state: tauri::State<'_, AppState>) -> config::PrivacySettings {
    let root = project_key(&state);
    state.config.lock().unwrap().privacy_for(root.as_deref())
}

/// `guard: None` = the open project follows the global setting again
#[tauri::command]
fn privacy_project_set(
    guard: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<config::PrivacySettings, String> {
    let root = project_key(&state).ok_or("no project open")?;
    let mut cfg = state.config.lock().unwrap();
    match guard {
        Some(g) => {
            cfg.project_privacy.insert(root.clone(), g);
        }
        None => {
            cfg.project_privacy.remove(&root);
        }
    }
    config::save(&state.path, &cfg)?;
    Ok(cfg.privacy_for(Some(&root)))
}

#[tauri::command]
fn privacy_set(
    guard: bool,
    state: tauri::State<'_, AppState>,
) -> Result<config::PrivacySettings, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.privacy_guard = guard;
    config::save(&state.path, &cfg)?;
    let root = project_key(&state);
    Ok(cfg.privacy_for(root.as_deref()))
}

#[tauri::command]
fn config_set_provider(
    id: String,
    patch: config::ProviderPatch,
    state: tauri::State<'_, AppState>,
) -> Result<config::ConfigView, String> {
    let mut cfg = state.config.lock().unwrap();
    config::apply_patch(&mut cfg, &id, patch)?;
    config::save(&state.path, &cfg)?;
    Ok(cfg.to_view())
}

#[tauri::command]
fn config_add_provider(
    provider: config::NewProvider,
    state: tauri::State<'_, AppState>,
) -> Result<config::ConfigView, String> {
    let mut cfg = state.config.lock().unwrap();
    config::add_custom(&mut cfg, provider)?;
    config::save(&state.path, &cfg)?;
    Ok(cfg.to_view())
}

#[tauri::command]
fn config_remove_provider(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<config::ConfigView, String> {
    let mut cfg = state.config.lock().unwrap();
    config::remove_custom(&mut cfg, &id)?;
    config::save(&state.path, &cfg)?;
    Ok(cfg.to_view())
}

#[tauri::command]
fn config_set_order(
    ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<config::ConfigView, String> {
    let mut cfg = state.config.lock().unwrap();
    config::set_order(&mut cfg, &ids);
    config::save(&state.path, &cfg)?;
    Ok(cfg.to_view())
}

#[tauri::command]
async fn llm_models(
    provider_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let provider = {
        let cfg = state.config.lock().unwrap();
        cfg.providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
            .ok_or_else(|| "unknown provider".to_string())?
    };
    llm::fetch_models(&provider).await
}

#[tauri::command]
async fn llm_test(
    provider_id: String,
    key_index: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<llm::TestResult, String> {
    let mut provider = {
        let cfg = state.config.lock().unwrap();
        cfg.providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
            .ok_or_else(|| "unknown provider".to_string())?
    };
    use_key(&mut provider, key_index.unwrap_or(0))?;
    llm::test_provider(&provider).await
}

/// Points the provider at its key number `index` (and that key's account id), as the router picks it.
fn use_key(provider: &mut config::ProviderConfig, index: usize) -> Result<(), String> {
    let keys = config::provider_keys(provider);
    provider.api_key = keys
        .get(index)
        .cloned()
        .ok_or_else(|| format!("No API key for {}", provider.name))?;
    if let Some(account) = config::account_for_key(provider, index) {
        provider.account_id = Some(account);
    }
    Ok(())
}

#[tauri::command]
async fn llm_chat(
    request_id: String,
    provider_id: String,
    body: serde_json::Value,
    key_index: Option<usize>,
    on_event: tauri::ipc::Channel<llm::LlmEvent>,
    state: tauri::State<'_, AppState>,
) -> Result<llm::ChatResult, String> {
    let (provider, guard, extra_keys) = {
        let cfg = state.config.lock().unwrap();
        let mut provider = cfg
            .providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
            .ok_or_else(|| "unknown provider".to_string())?;
        use_key(&mut provider, key_index.unwrap_or(0))?;
        let extra_keys = cfg
            .providers
            .iter()
            .flat_map(config::provider_keys)
            .collect();
        // the open project's override wins over the global switch
        let root = project_key(&state);
        (
            provider,
            cfg.privacy_for(root.as_deref()).effective,
            extra_keys,
        )
    };
    if let Some(blocked) = llm::privacy_block(guard, &provider) {
        return Ok(blocked);
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancels
        .lock()
        .unwrap()
        .insert(request_id.clone(), cancel.clone());
    let result = llm::chat_stream(provider, body, extra_keys, cancel, on_event).await;
    state.cancels.lock().unwrap().remove(&request_id);
    Ok(result)
}

#[tauri::command]
fn llm_cancel(request_id: String, state: tauri::State<'_, AppState>) {
    if let Some(flag) = state.cancels.lock().unwrap().get(&request_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
fn usage_load(state: tauri::State<'_, AppState>) -> serde_json::Value {
    store::usage_load(&state.data_dir)
}

#[tauri::command]
fn usage_save(usage: serde_json::Value, state: tauri::State<'_, AppState>) -> Result<(), String> {
    store::usage_save(&state.data_dir, &usage)
}

#[tauri::command]
fn router_log(entry: serde_json::Value, state: tauri::State<'_, AppState>) -> Result<(), String> {
    store::router_log_append(&state.data_dir, &entry)
}

#[tauri::command]
fn sessions_list(state: tauri::State<'_, AppState>) -> Vec<store::SessionMeta> {
    store::sessions_list(&state.data_dir)
}

#[tauri::command]
fn session_load(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    store::session_load(&state.data_dir, &id)
}

#[tauri::command]
fn session_save(
    session: serde_json::Value,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    store::session_save(&state.data_dir, &session)
}

#[tauri::command]
fn session_delete(id: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    store::session_delete(&state.data_dir, &id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let path = config::config_path(app.handle())?;
            let cfg = config::load(&path)?;
            let data_dir = store::data_dir(app.handle())?;
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            store::prune_router_log(&data_dir, now_ms)?;
            app.manage(AppState {
                path,
                data_dir,
                config: Mutex::new(cfg),
                cancels: Mutex::new(HashMap::new()),
                project: Mutex::new(None),
                context: Mutex::new(Vec::new()),
            });
            Ok(())
        })
        // Every name here must also be in permissions/app.toml. Once that file
        // exists, a release build rejects any command it does not allow.
        .invoke_handler(tauri::generate_handler![
            config_get,
            privacy_get,
            privacy_set,
            privacy_project_set,
            config_set_provider,
            config_set_order,
            config_add_provider,
            config_remove_provider,
            llm_models,
            llm_test,
            llm_chat,
            llm_cancel,
            usage_load,
            usage_save,
            router_log,
            sessions_list,
            session_load,
            session_save,
            session_delete,
            project_open,
            fs_read,
            fs_list,
            fs_search,
            fs_edit_preview,
            fs_write_preview,
            fs_apply,
            checkpoint_list,
            checkpoint_revert,
            verify_get,
            verify_set,
            sessions_search,
            export_markdown,
            router_stats,
            cmd_run,
            cmd_cancel,
            sound_play,
            perms_get,
            perms_set,
            skills_scan,
            skills_read,
            skills_config_get,
            skills_config_set,
            skills_toggle,
            import_list,
            import_read,
            update::check_update,
            update::install_update,
            context_get,
            context_set,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                cmd::kill_background();
            }
        });
}
