use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde::Deserialize;
use serde_json::Value;

use super::{scrub, CliError, Rpc};
use crate::remote;

#[derive(Debug, Deserialize)]
struct HostRunning {
    pid: u32,
    port: u16,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppCredential {
    token: String,
    environment_id: String,
}

struct EngineRpc {
    endpoint: String,
    token: String,
    environment_id: String,
}

impl Rpc for EngineRpc {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, CliError> {
        match remote::rpc_status(
            &self.endpoint,
            &self.token,
            Some(&self.environment_id),
            method,
            params,
        ) {
            Ok(value) => Ok(value),
            Err(failure) => {
                let message = scrub(&format!("{} ({method})", failure.message), &self.token);
                if failure.unreachable {
                    Err(CliError::engine(message))
                } else if failure.status == Some(400) {
                    Err(CliError::failed(message))
                } else {
                    Err(CliError::failed(message))
                }
            }
        }
    }
}

pub fn connect(human_stderr: Rc<Cell<bool>>) -> Box<dyn FnMut() -> Result<Box<dyn Rpc>, CliError>> {
    Box::new(move || {
        let (endpoint, cred) = ensure_engine(&human_stderr)?;
        Ok(Box::new(EngineRpc {
            endpoint,
            token: cred.token,
            environment_id: cred.environment_id,
        }) as Box<dyn Rpc>)
    })
}

fn ensure_engine(human_stderr: &Cell<bool>) -> Result<(String, AppCredential), CliError> {
    let app_data = resolve_app_data_dir()?;
    let engine_dir = app_data.join("engine");
    if let Some((endpoint, cred)) = try_fast_path(&engine_dir) {
        return Ok((endpoint, cred));
    }
    if std::env::var("MONOCODE_CLI_NO_START").ok().as_deref() == Some("1") {
        return Err(CliError::engine(
            "The MonoCode background engine is not running. Open MonoCode or unset MONOCODE_CLI_NO_START=1.",
        ));
    }
    if human_stderr.get() {
        eprintln!("Starting the MonoCode engine...");
    }
    let port = crate::local_engine::boot_for_cli(&app_data).map_err(CliError::engine)?;
    let cred = read_credential(&engine_dir).ok_or_else(|| {
        CliError::engine("The engine started but credentials are missing.")
    })?;
    Ok((format!("http://127.0.0.1:{port}"), cred))
}

fn try_fast_path(engine_dir: &Path) -> Option<(String, AppCredential)> {
    let running = read_json::<HostRunning>(&engine_dir.join("running.json"))?;
    let cred = read_credential(engine_dir)?;
    // A stale running.json can name a port some other program now holds;
    // only send the token when the recorded engine process is still alive.
    if !pid_alive(running.pid) {
        return None;
    }
    let endpoint = format!("http://127.0.0.1:{}", running.port);
    let described = remote::rpc_status(
        &endpoint,
        &cred.token,
        Some(&cred.environment_id),
        "environment.describe",
        serde_json::json!({}),
    )
    .ok()?;
    // An engine from an older build lacks the CLI's methods; booting
    // replaces it with the current one.
    let capabilities = described.get("capabilities").and_then(|c| c.as_array())?;
    let has = |name: &str| capabilities.iter().any(|c| c.as_str() == Some(name));
    if !has("settings") || !has("projects.origin") {
        return None;
    }
    Some((endpoint, cred))
}

fn pid_alive(pid: u32) -> bool
{
    if pid == 0 || pid > i32::MAX as u32 {
        return false;
    }
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only checks that the process exists.
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(not(unix))]
    {
        // No cheap check here; the describe call below still has to succeed.
        true
    }
}

fn read_credential(engine_dir: &Path) -> Option<AppCredential> {
    read_json(&engine_dir.join("app-credential.json"))
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let data = fs::read_to_string(path).ok()?;
    serde_json::from_str(&data).ok()
}

fn resolve_app_data_dir() -> Result<PathBuf, CliError> {
    if let Ok(raw) = std::env::var("MONOCODE_APP_DATA_DIR") {
        return Ok(PathBuf::from(raw));
    }
    let identifier = bundle_identifier().ok_or_else(|| {
        CliError::engine("Could not resolve MonoCode application data directory.")
    })?;
    let base = platform_data_dir()
        .ok_or_else(|| CliError::engine("Could not resolve platform data directory."))?;
    Ok(base.join(identifier))
}

fn bundle_identifier() -> Option<String> {
    if let Some(id) = identifier_from_plist() {
        return Some(id);
    }
    identifier_from_tauri_conf()
}

fn identifier_from_plist() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let exe = exe.canonicalize().ok()?;
    let plist = exe.parent()?.join("../Info.plist");
    let plist = plist.canonicalize().ok()?;
    let text = fs::read_to_string(plist).ok()?;
    parse_plist_bundle_id(&text)
}

fn parse_plist_bundle_id(text: &str) -> Option<String> {
    let key = "CFBundleIdentifier";
    let start = text.find(key)?;
    let after = &text[start + key.len()..];
    let open = after.find("<string>")? + "<string>".len();
    let rest = &after[open..];
    let close = rest.find("</string>")?;
    let id = rest[..close].trim();
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

fn identifier_from_tauri_conf() -> Option<String> {
    let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).ok()?;
    conf.get("identifier")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn platform_data_dir() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else {
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share"))
            })?;
        Some(base)
    }
}