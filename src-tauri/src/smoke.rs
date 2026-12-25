use serde::Serialize;
use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

#[cfg(all(debug_assertions, target_os = "macos"))]
mod snapshot;

const MAX_WRITE_BYTES: usize = 5 * 1024 * 1024;
const BINARY_PATHS_KEY: &str = "monocode.providerBinaryPaths.v1";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmokeConfig {
    script: serde_json::Value,
    out_dir: PathBuf,
    launched_at_ms: u64,
}

pub struct SmokeState(Result<Option<SmokeConfig>, String>);

impl SmokeState {
    /// Called before constructing the Tauri context, plugins or windows.
    pub fn capture() -> Self {
        if !cfg!(debug_assertions) {
            return Self(Ok(None));
        }
        let config = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| format!("smoke launch clock: {error}"))
            .and_then(|time| {
                u64::try_from(time.as_millis())
                    .map_err(|error| format!("smoke launch timestamp: {error}"))
            })
            .and_then(|time| config_from_env(|key| std::env::var_os(key), time));
        Self(config)
    }

    /// CLI paths the script seeds under `monocode.providerBinaryPaths.v1`.
    pub fn seeded_binary_paths(&self) -> Option<HashMap<String, String>> {
        let config = self.active().ok()?;
        let raw = config
            .script
            .get("seed")?
            .get("localStorage")?
            .get(BINARY_PATHS_KEY)?
            .as_str()?;
        serde_json::from_str(raw).ok()
    }

    fn config(&self) -> Result<Option<SmokeConfig>, String> {
        if !cfg!(debug_assertions) {
            return Ok(None);
        }
        self.0.clone()
    }

    fn active(&self) -> Result<&SmokeConfig, String> {
        if !cfg!(debug_assertions) {
            return Err("smoke commands need a debug build".into());
        }
        self.0
            .as_ref()
            .map_err(Clone::clone)?
            .as_ref()
            .ok_or_else(|| "smoke mode is not enabled".into())
    }
}

pub fn is_enabled(app: &tauri::AppHandle) -> bool {
    app.try_state::<SmokeState>()
        .is_some_and(|state| state.active().is_ok())
}

/// Smoke runs share the Mac with whoever is using it, so they stay behind other
/// apps. `MONOCODE_SMOKE_FRONT=1` is for a check that needs the real front.
#[cfg(all(debug_assertions, target_os = "macos"))]
pub fn stays_in_background(app: &tauri::AppHandle) -> bool {
    is_enabled(app) && std::env::var_os("MONOCODE_SMOKE_FRONT").is_none_or(|value| value != "1")
}

/// A covered window counts as hidden to WebKit, which stops its frames. Smoke
/// windows are normally covered, so they keep drawing as if they were in view.
#[cfg(target_os = "macos")]
pub fn keep_drawing_when_covered(webview: &tauri::Webview) {
    #[cfg(debug_assertions)]
    if stays_in_background(webview.app_handle()) {
        if let Err(error) = webview.with_webview(|platform| snapshot::ignore_occlusion(&platform)) {
            eprintln!("[monocode] keep the smoke window drawing: {error}");
        }
    }
    #[cfg(not(debug_assertions))]
    let _ = webview;
}

fn validate_name(name: &str, allow_dots: bool) -> Result<(), String> {
    let valid = !name.is_empty()
        && name.len() <= 64
        && (name.as_bytes()[0].is_ascii_lowercase() || name.as_bytes()[0].is_ascii_digit())
        && name.bytes().all(|byte| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || byte == b'-'
                || (allow_dots && byte == b'.')
        })
        && !name.contains("..");
    if !valid {
        return Err("invalid smoke filename".into());
    }
    Ok(())
}

fn config_from_env(
    read_env: impl Fn(&str) -> Option<OsString>,
    launched_at_ms: u64,
) -> Result<Option<SmokeConfig>, String> {
    let (Some(script_path), Some(out_dir)) =
        (read_env("MONOCODE_SMOKE"), read_env("MONOCODE_SMOKE_OUT"))
    else {
        return Ok(None);
    };
    let script_path = PathBuf::from(script_path);
    let out_dir = PathBuf::from(out_dir);
    if !script_path.is_absolute() || !out_dir.is_absolute() {
        return Err("smoke script and output paths must be absolute".into());
    }
    if out_dir.to_str().is_none() {
        return Err("smoke output path must be UTF-8".into());
    }
    let contents = fs::read(&script_path).map_err(|error| format!("read smoke script: {error}"))?;
    let script = serde_json::from_slice(&contents)
        .map_err(|error| format!("parse smoke script: {error}"))?;
    Ok(Some(SmokeConfig {
        script,
        out_dir,
        launched_at_ms,
    }))
}

fn write_bytes(out_dir: &Path, name: &str, contents: &[u8]) -> Result<PathBuf, String> {
    // Callers validate the requested name before adding the snapshot extension.
    fs::create_dir_all(out_dir)
        .map_err(|error| format!("create smoke output directory: {error}"))?;
    let path = out_dir.join(name);
    let is_symlink = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata.file_type().is_symlink(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(format!("inspect smoke output: {error}")),
    };
    if is_symlink {
        return Err("smoke output cannot be a symlink".into());
    }
    // Never open an existing output inode: it could be a hard link or FIFO.
    let temporary = out_dir.join(format!(".smoke-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(contents)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, &path)
    })();
    if let Err(error) = result {
        if let Err(cleanup_error) = fs::remove_file(&temporary) {
            if cleanup_error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[monocode] remove smoke temporary output: {cleanup_error}");
            }
        }
        return Err(format!("write smoke output: {error}"));
    }
    Ok(path)
}

fn write_contents(config: &SmokeConfig, name: &str, contents: &str) -> Result<(), String> {
    validate_name(name, true)?;
    if contents.len() > MAX_WRITE_BYTES {
        return Err("smoke contents exceed 5 MB".into());
    }
    write_bytes(&config.out_dir, name, contents.as_bytes()).map(|_| ())
}

#[cfg(target_os = "macos")]
fn resident_bytes() -> Result<u64, String> {
    let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_taskinfo>() as i32;
    // SAFETY: proc_pidinfo receives a writable buffer of exactly `size` bytes.
    let written = unsafe {
        libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDTASKINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if written != size {
        return Err(format!(
            "smoke RSS query failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    // SAFETY: the successful full-size call initialized every field above.
    Ok(unsafe { info.assume_init() }.pti_resident_size)
}

#[cfg(not(target_os = "macos"))]
fn resident_bytes() -> Result<u64, String> {
    Err("smoke RSS needs macOS".into())
}

#[tauri::command]
pub fn smoke_config(state: tauri::State<'_, SmokeState>) -> Result<Option<SmokeConfig>, String> {
    state.config()
}

#[tauri::command]
pub async fn smoke_snapshot(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SmokeState>,
    name: String,
) -> Result<String, String> {
    let config = state.active()?;
    validate_name(&name, false)?;
    #[cfg(all(debug_assertions, target_os = "macos"))]
    {
        let bytes = snapshot::capture(&window).await?;
        let path = write_bytes(&config.out_dir, &format!("{name}.png"), &bytes)?;
        path.into_os_string()
            .into_string()
            .map_err(|_| "smoke snapshot path must be UTF-8".into())
    }
    #[cfg(not(all(debug_assertions, target_os = "macos")))]
    {
        let _ = (window, config);
        Err("smoke snapshots need macOS".into())
    }
}

/// A file the smoke runner left in the output folder (host step replies).
fn read_contents(config: &SmokeConfig, name: &str) -> Result<Option<String>, String> {
    validate_name(name, true)?;
    match fs::read_to_string(config.out_dir.join(name)) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("read smoke output: {error}")),
    }
}

#[tauri::command]
pub fn smoke_read(
    state: tauri::State<'_, SmokeState>,
    name: String,
) -> Result<Option<String>, String> {
    read_contents(state.active()?, &name)
}

#[tauri::command]
pub fn smoke_write(
    state: tauri::State<'_, SmokeState>,
    name: String,
    contents: String,
) -> Result<(), String> {
    write_contents(state.active()?, &name, &contents)
}

#[tauri::command]
pub fn smoke_exit(
    app: tauri::AppHandle,
    state: tauri::State<'_, SmokeState>,
    code: i32,
) -> Result<(), String> {
    state.active()?;
    finish_exit(code, || {
        // process::exit skips RunEvent::Exit, so stop the background engine
        // here too; otherwise every smoke run leaves one running.
        crate::local_engine::shutdown(&app);
        app.state::<crate::remote::RemoteConnections>().shutdown();
        crate::reap_harness_children(&app);
        app.cleanup_before_exit();
    })
}

fn finish_exit(code: i32, cleanup: impl FnOnce()) -> ! {
    let flushes = [
        ("stdout", std::io::stdout().flush()),
        ("stderr", std::io::stderr().flush()),
    ];
    cleanup();
    for (stream, result) in flushes {
        if let Err(error) = result {
            let message = format!("[monocode] flush smoke {stream}: {error}\n");
            if std::io::stderr().write_all(message.as_bytes()).is_err() {
                // Broken output pipes must never prevent termination.
                std::process::exit(code);
            }
        }
    }
    // The pinned Tauri runtime replaces request_exit's code with zero.
    std::process::exit(code)
}

#[tauri::command]
pub fn smoke_rss(state: tauri::State<'_, SmokeState>) -> Result<u64, String> {
    state.active()?;
    resident_bytes()
}

#[cfg(test)]
mod tests;
