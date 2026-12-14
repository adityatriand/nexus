mod cmd;
mod config;
mod fs_tools;
mod llm;
mod skills;
mod store;

use std::collections::HashMap;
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
}

fn project_root(state: &AppState) -> Result<std::path::PathBuf, String> {
    state
        .project
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "no project open".to_string())
}

#[tauri::command]
fn project_open(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<fs_tools::ProjectInfo, String> {
    let info = fs_tools::project_open(&path)?;
    *state.project.lock().unwrap() = Some(std::path::PathBuf::from(&info.root));
    Ok(info)
}

#[tauri::command]
fn fs_read(
    path: String,
    start: Option<usize>,
    end: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<fs_tools::ReadResult, String> {
    fs_tools::read(&project_root(&state)?, &path, start, end)
}

#[tauri::command]
fn fs_list(
    path: String,
    depth: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    fs_tools::list(&project_root(&state)?, &path, depth)
}

#[tauri::command]
fn fs_search(
    pattern: String,
    glob: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<fs_tools::Hit>, String> {
    fs_tools::search(&project_root(&state)?, &pattern, glob.as_deref())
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
    path: String,
    content: String,
    expected_hash: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    fs_tools::apply(&project_root(&state)?, &path, &content, &expected_hash)
}

#[tauri::command]
async fn cmd_run(
    request_id: String,
    command: String,
    timeout_s: Option<u64>,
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
    )
    .await;
    state.cancels.lock().unwrap().remove(&request_id);
    result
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
) -> Result<(std::path::PathBuf, Option<std::path::PathBuf>, bool), String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let include = state.config.lock().unwrap().skills.include_claude;
    Ok((home, state.project.lock().unwrap().clone(), include))
}

#[tauri::command]
fn skills_scan(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<skills::SkillList, String> {
    let (home, project, include) = skills_ctx(&app, &state)?;
    Ok(skills::scan(&home, project.as_deref(), include))
}

#[tauri::command]
fn skills_read(
    id: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let (home, project, include) = skills_ctx(&app, &state)?;
    skills::read(&home, project.as_deref(), include, &id)
}

#[tauri::command]
fn skills_config_get(state: tauri::State<'_, AppState>) -> config::SkillsConfig {
    state.config.lock().unwrap().skills.clone()
}

#[tauri::command]
fn skills_config_set(
    include_claude: bool,
    state: tauri::State<'_, AppState>,
) -> Result<config::SkillsConfig, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.skills.include_claude = include_claude;
    config::save(&state.path, &cfg)?;
    Ok(cfg.skills.clone())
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
fn config_import_env(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<config::ImportResult, String> {
    let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if metadata.len() > 64 * 1024 {
        return Err("file too large".to_string());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let (entries, ignored) = config::parse_env(&text);
    let mut cfg = state.config.lock().unwrap();
    let mut imported = Vec::new();
    for (provider_id, field, value) in entries {
        let mut patch = config::ProviderPatch::default();
        match field.as_str() {
            "key" => patch.api_key = Some(value),
            "account_id" => patch.account_id = Some(value),
            _ => continue,
        }
        if config::apply_patch(&mut cfg, &provider_id, patch).is_ok() {
            imported.push(format!("{} {}", provider_id, field));
        }
    }
    config::save(&state.path, &cfg)?;
    Ok(config::ImportResult { imported, ignored })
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
    state: tauri::State<'_, AppState>,
) -> Result<llm::TestResult, String> {
    let provider = {
        let cfg = state.config.lock().unwrap();
        cfg.providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
            .ok_or_else(|| "unknown provider".to_string())?
    };
    llm::test_provider(&provider).await
}

#[tauri::command]
async fn llm_chat(
    request_id: String,
    provider_id: String,
    body: serde_json::Value,
    on_event: tauri::ipc::Channel<llm::LlmEvent>,
    state: tauri::State<'_, AppState>,
) -> Result<llm::ChatResult, String> {
    let provider = {
        let cfg = state.config.lock().unwrap();
        cfg.providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
            .ok_or_else(|| "unknown provider".to_string())?
    };
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancels
        .lock()
        .unwrap()
        .insert(request_id.clone(), cancel.clone());
    let result = llm::chat_stream(provider, body, cancel, on_event).await;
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
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            config_get,
            config_set_provider,
            config_set_order,
            config_add_provider,
            config_remove_provider,
            config_import_env,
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
            cmd_run,
            cmd_cancel,
            perms_get,
            perms_set,
            skills_scan,
            skills_read,
            skills_config_get,
            skills_config_set,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
