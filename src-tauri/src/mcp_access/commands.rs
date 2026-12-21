use super::*;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn connection(dir: &Path) -> Result<Value, String> {
    Ok(json!({
        "command": std::env::current_exe().map_err(|e| e.to_string())?,
        "endpointFile": dir.join(ENDPOINT_FILE),
    }))
}

#[tauri::command]
pub fn mcp_access_state(app: AppHandle) -> Result<Value, String> {
    let dir = data_dir(&app)?;
    let access = load_access(&dir)?;
    let mut state = connection(&dir)?;
    state["enabled"] = json!(access.enabled);
    state["clients"] = json!(access.clients.iter().map(public_client).collect::<Vec<_>>());
    Ok(state)
}

#[tauri::command]
pub fn mcp_access_set_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    set_enabled(&data_dir(&app)?, enabled)
}

#[tauri::command]
pub fn mcp_client_create(
    app: AppHandle,
    name: String,
    level: Level,
    projects: Vec<String>,
    learn: Option<Learn>,
) -> Result<Value, String> {
    let dir = data_dir(&app)?;
    let mut created = connection(&dir)?;
    let (client, token) = create_client(&dir, &name, level, projects, learn.unwrap_or_default())?;
    created["client"] = public_client(&client);
    created["token"] = json!(token);
    Ok(created)
}

#[tauri::command]
pub fn mcp_client_revoke(app: AppHandle, id: String) -> Result<(), String> {
    revoke_client(&data_dir(&app)?, &id)
}

#[tauri::command]
pub fn mcp_access_log(app: AppHandle, limit: usize) -> Result<Vec<LogEntry>, String> {
    Ok(read_log(&data_dir(&app)?, limit))
}
