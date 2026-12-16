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
    port: u16,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppCredential {
    token: String,
    environment_id: String,
}

struct EngineRpc {
    engine_dir: PathBuf,
    endpoint: String,
    token: String,
    environment_id: String,
}

impl Rpc for EngineRpc {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, CliError> {
        match remote::rpc_status_capped(
            &self.endpoint,
            &self.token,
            Some(&self.environment_id),
            method,
            params,
            remote::LOCAL_MAX_RESPONSE_BYTES,
            Some(&self.engine_dir),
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
        let app_data = resolve_app_data_dir()?;
        let (endpoint, cred) = ensure_engine(&app_data, &human_stderr)?;
        Ok(Box::new(EngineRpc {
            engine_dir: app_data.join("engine"),
            endpoint,
            token: cred.token,
            environment_id: cred.environment_id,
        }) as Box<dyn Rpc>)
    })
}

fn ensure_engine(app_data: &Path, human_stderr: &Cell<bool>) -> Result<(String, AppCredential), CliError> {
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
    let port = crate::local_engine::boot_for_cli(app_data, !human_stderr.get()).map_err(CliError::engine)?;
    let cred = read_credential(&engine_dir).ok_or_else(|| {
        CliError::engine("The engine started but credentials are missing.")
    })?;
    Ok((format!("http://127.0.0.1:{port}"), cred))
}

fn try_fast_path(engine_dir: &Path) -> Option<(String, AppCredential)> {
    let running = read_json::<HostRunning>(&engine_dir.join("running.json"))?;
    let cred = read_credential(engine_dir)?;
    let endpoint = format!("http://127.0.0.1:{}", running.port);
    let described = remote::rpc_status_capped(
        &endpoint,
        &cred.token,
        Some(&cred.environment_id),
        "environment.describe",
        serde_json::json!({}),
        remote::MAX_RESPONSE_BYTES,
        Some(engine_dir),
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Os {
    Mac,
    Windows,
    Linux,
}

impl Os {
    pub(crate) fn current() -> Os
    {
        if cfg!(target_os = "macos") {
            Os::Mac
        } else if cfg!(target_os = "windows") {
            Os::Windows
        } else {
            Os::Linux
        }
    }
}

/// Where Tauri's `app_data_dir` parent sits on each OS: Application Support,
/// `%APPDATA%` (Roaming), or `$XDG_DATA_HOME` / `~/.local/share`. Like the
/// `dirs` crate Tauri uses, an empty or relative XDG path is ignored.
pub(crate) fn data_dir_base(
    os: Os,
    home: Option<PathBuf>,
    appdata: Option<PathBuf>,
    xdg_data_home: Option<PathBuf>,
) -> Option<PathBuf> {
    match os {
        Os::Mac => home.map(|h| h.join("Library/Application Support")),
        Os::Windows => appdata,
        Os::Linux => xdg_data_home
            .filter(|path| path.is_absolute())
            .or_else(|| home.map(|h| h.join(".local/share"))),
    }
}

fn platform_data_dir() -> Option<PathBuf> {
    data_dir_base(
        Os::current(),
        std::env::var_os("HOME").map(PathBuf::from),
        std::env::var_os("APPDATA").map(PathBuf::from),
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from),
    )
}

/// Folders where the packaged app keeps its resources (the bundled host
/// script), matching Tauri's `resource_dir` per OS: the app bundle's
/// `Contents/Resources` on macOS, `../lib/<product>` beside the binary on
/// Linux packages, and the binary's own folder on Windows.
pub(crate) fn resource_dir_candidates(os: Os, exe_dir: &Path, product_name: &str) -> Vec<PathBuf> {
    match os {
        Os::Mac => vec![exe_dir.join("../Resources")],
        Os::Windows => vec![exe_dir.to_path_buf(), exe_dir.join("resources")],
        Os::Linux => vec![
            exe_dir.join("../lib").join(product_name),
            exe_dir.join("../lib").join(product_name.to_lowercase().replace(' ', "-")),
            exe_dir.join("../lib/monocode"),
        ],
    }
}

pub(super) fn product_name() -> String {
    serde_json::from_str::<Value>(include_str!("../../tauri.conf.json"))
        .ok()
        .and_then(|conf| conf.get("productName").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| "monocode".to_string())
}

/// The first resource folder that holds the bundled host, if any.
pub(crate) fn find_resource_dir(exe: &Path) -> Option<PathBuf> {
    let product = product_name();
    let exe_dir = exe.parent()?;
    resource_dir_candidates(Os::current(), exe_dir, &product)
        .into_iter()
        .filter_map(|dir| dir.canonicalize().ok())
        .find(|dir| dir.join("host").join("monocode-host.mjs").is_file())
}

#[cfg(test)]
mod os_tests {
    use super::*;

    #[test]
    fn cli_rpc_requires_the_running_engine_identity() {
        let mut rpc = EngineRpc {
            engine_dir: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
            endpoint: "http://127.0.0.1:0".into(),
            token: String::new(),
            environment_id: "fixture".into(),
        };
        let error = rpc.call("environment.describe", serde_json::json!({})).unwrap_err();
        assert!(error.message.contains("Could not verify the local engine"));
    }

    fn p(text: &str) -> Option<PathBuf> {
        Some(PathBuf::from(text))
    }

    #[test]
    fn data_dir_follows_each_os() {
        assert_eq!(data_dir_base(Os::Mac, p("/Users/a"), None, None), p("/Users/a/Library/Application Support"));
        assert_eq!(data_dir_base(Os::Windows, p("C:/Users/a"), p("C:/Users/a/AppData/Roaming"), None), p("C:/Users/a/AppData/Roaming"));
        assert_eq!(data_dir_base(Os::Linux, p("/home/a"), None, None), p("/home/a/.local/share"));
        assert_eq!(data_dir_base(Os::Linux, p("/home/a"), None, p("/data")), p("/data"));
        assert_eq!(data_dir_base(Os::Linux, p("/home/a"), None, p("rel")), p("/home/a/.local/share"), "relative XDG is ignored");
        assert_eq!(data_dir_base(Os::Linux, p("/home/a"), None, p("")), p("/home/a/.local/share"));
    }

    #[test]
    fn resources_are_looked_up_per_os() {
        let mac = resource_dir_candidates(Os::Mac, Path::new("/A.app/Contents/MacOS"), "MonoCode Next");
        assert_eq!(mac, [PathBuf::from("/A.app/Contents/MacOS/../Resources")]);
        let linux = resource_dir_candidates(Os::Linux, Path::new("/usr/bin"), "MonoCode Next");
        assert_eq!(linux[0], PathBuf::from("/usr/bin/../lib/MonoCode Next"));
        assert!(linux.iter().all(|dir| !dir.to_string_lossy().contains("Resources")));
        let windows = resource_dir_candidates(Os::Windows, Path::new("C:/Apps/MonoCode"), "MonoCode Next");
        assert_eq!(windows[0], PathBuf::from("C:/Apps/MonoCode"));
        assert!(windows.iter().all(|dir| !dir.to_string_lossy().contains("Resources")));
    }
}
