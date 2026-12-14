mod config;
mod llm;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct AppState {
    path: std::path::PathBuf,
    config: Mutex<config::Config>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let path = config::config_path(app.handle())?;
            let cfg = config::load(&path)?;
            app.manage(AppState {
                path,
                config: Mutex::new(cfg),
                cancels: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            config_get,
            config_set_provider,
            config_set_order,
            config_import_env,
            llm_models,
            llm_test,
            llm_chat,
            llm_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
