//! Supervises the headless Node host engine on this machine as a persistent
//! background daemon ("This Mac · background"). Window reloads and closes keep
//! it alive; only app exit stops it.
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::remote::{self, RemoteConnections, StoredMachine};
use boot::{boot_or_reuse, pair_once, stop_engine, EnginePaths};
use ops::{EngineOps, SystemEngineOps};
use state::{
    app_engine_path, is_disabled_by_env, read_json, resolve_host_script, running_path,
    upsert_local_engine_machine, AppEngineRecord, HostRunning,
};

mod boot;
mod ops;
mod state;
#[cfg(test)]
mod tests;

pub const LOCAL_ENGINE_MACHINE_ID: &str = "local-engine";
pub const LOCAL_ENGINE_MACHINE_NAME: &str = "This Mac · background";
/// Sent to the window when a start or restart settles, so a machine list read
/// before the engine registered itself is read again.
pub const LOCAL_ENGINE_STATUS_EVENT: &str = "monocode:local-engine-status";
const PAIR_DEVICE_NAME: &str = "MonoCode app";
const MIN_NODE_VERSION: (u32, u32) = (22, 13);
const CLI_TIMEOUT: Duration = Duration::from_secs(30);
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const EXIT_STOP_TIMEOUT: Duration = Duration::from_secs(3);
/// App exit waits this long in all: a start in flight finishes first (it
/// stops what it started once it sees the exit), then the stop command runs
/// with its own bound. Past it, the recorded engine pid is sent SIGTERM.
const EXIT_WAIT: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineState {
    Off,
    Starting,
    Running,
    Failed,
}

impl EngineState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Starting => "starting",
            Self::Running => "running",
            Self::Failed => "failed",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEngineStatus {
    pub state: EngineState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub machine_id: String,
}

impl LocalEngineStatus {
    fn new(state: EngineState, port: Option<u16>, error: Option<String>) -> Self {
        Self {
            state,
            port,
            error,
            machine_id: LOCAL_ENGINE_MACHINE_ID.to_string(),
        }
    }
    fn off() -> Self {
        Self::new(EngineState::Off, None, None)
    }
    fn starting() -> Self {
        Self::new(EngineState::Starting, None, None)
    }
    fn running(port: u16) -> Self {
        Self::new(EngineState::Running, Some(port), None)
    }
    fn failed(error: String) -> Self {
        Self::new(EngineState::Failed, None, Some(error))
    }
}

pub struct LocalEngineHost {
    disabled: bool,
    shutting_down: AtomicBool,
    lifecycle_lock: Mutex<()>,
    status: Mutex<LocalEngineStatus>,
    last_node: Mutex<Option<PathBuf>>,
}

impl LocalEngineHost {
    pub fn from_env() -> Self {
        let env_val = std::env::var("MONOCODE_LOCAL_ENGINE").ok();
        let disabled = is_disabled_by_env(env_val.as_deref());
        let (initial, reason) = if disabled {
            (LocalEngineStatus::off(), "MONOCODE_LOCAL_ENGINE=0")
        } else {
            (LocalEngineStatus::starting(), "app startup")
        };
        log_transition(&initial, reason);
        Self {
            disabled,
            shutting_down: AtomicBool::new(false),
            lifecycle_lock: Mutex::new(()),
            status: Mutex::new(initial),
            last_node: Mutex::new(None),
        }
    }

    fn lock_lifecycle(&self) -> MutexGuard<'_, ()> {
        self.lifecycle_lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn current_status(&self) -> LocalEngineStatus {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_status(&self, next: LocalEngineStatus, reason: &str) {
        *self.status.lock().unwrap_or_else(|e| e.into_inner()) = next.clone();
        log_transition(&next, reason);
        if next.state == EngineState::Failed {
            crate::error_log::report_rust("local_engine", reason);
        }
    }
}

fn log_transition(status: &LocalEngineStatus, reason: &str) {
    match (status.port, status.error.as_deref()) {
        (Some(port), _) => {
            eprintln!(
                "[local-engine] state={} port={port} ({reason})",
                status.state.as_str()
            )
        }
        (_, Some(err)) => {
            eprintln!(
                "[local-engine] state={} error={err} ({reason})",
                status.state.as_str()
            )
        }
        _ => eprintln!("[local-engine] state={} ({reason})", status.state.as_str()),
    }
}

fn app_paths(app: &AppHandle) -> Result<EnginePaths, String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let resource_dir = app.path().resource_dir().ok();
    Ok(EnginePaths {
        data_dir: app_data.join("engine"),
        script_path: resolve_host_script(resource_dir.as_deref(), cfg!(debug_assertions))?,
        cli_path: std::env::current_exe()
            .map_err(|e| format!("Could not resolve app executable: {e}"))?,
        operator_policy_path: crate::operator_policy::operator_policy_path(app)?,
        machines_store_path: remote::store_path(app)?,
    })
}

fn run_lifecycle(app: &AppHandle, force_restart: bool, trigger: &str) -> LocalEngineStatus {
    let host = app.state::<LocalEngineHost>();
    if host.disabled || host.shutting_down.load(Ordering::SeqCst) {
        return host.current_status();
    }
    let _guard = host.lock_lifecycle();
    if host.shutting_down.load(Ordering::SeqCst) {
        return host.current_status();
    }
    if force_restart || host.current_status().state != EngineState::Starting {
        host.set_status(LocalEngineStatus::starting(), trigger);
    }
    let paths = match app_paths(app) {
        Ok(paths) => paths,
        Err(error) => {
            host.set_status(LocalEngineStatus::failed(error), &format!("{trigger} failed"));
            return host.current_status();
        }
    };
    let remote = app.state::<RemoteConnections>();
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let ops = SystemEngineOps;
    let booted = {
        let _boot = BootLock::acquire(&paths.data_dir);
        boot_or_reuse(&ops, &paths, &remote.store, env_node.as_deref(), force_restart)
    };
    match booted {
        Ok(outcome) => {
            *host.last_node.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(outcome.node_path.clone());
            if host.shutting_down.load(Ordering::SeqCst) {
                let _ = stop_engine(
                    &ops,
                    &outcome.node_path,
                    &paths.script_path,
                    &paths.data_dir,
                    "stopped",
                    EXIT_STOP_TIMEOUT,
                );
                host.set_status(LocalEngineStatus::off(), "stopped during app exit");
            } else {
                let reason = if outcome.reused {
                    format!("{trigger}: reused running engine")
                } else {
                    format!("{trigger}: started new engine")
                };
                host.set_status(LocalEngineStatus::running(outcome.port), &reason);
            }
        }
        Err(error) => {
            host.set_status(LocalEngineStatus::failed(error), &format!("{trigger} failed"))
        }
    }
    let status = host.current_status();
    if let Err(error) = app.emit(LOCAL_ENGINE_STATUS_EVENT, &status) {
        eprintln!("[local-engine] could not tell the window the engine state: {error}");
    }
    status
}

pub fn start_background(app: &AppHandle) {
    let host = app.state::<LocalEngineHost>();
    if host.disabled {
        return;
    }
    let handle = app.clone();
    if let Err(error) = thread::Builder::new()
        .name("local-engine-start".into())
        .spawn(move || {
            let _ = run_lifecycle(&handle, false, "app startup");
        })
    {
        host.set_status(
            LocalEngineStatus::failed(format!("Could not spawn local engine thread: {error}")),
            "thread spawn failed",
        );
    }
}

pub(crate) fn repair_credential(
    app: &AppHandle,
    remote: &RemoteConnections,
) -> Result<StoredMachine, String> {
    let host = app.state::<LocalEngineHost>();
    if host.disabled || host.shutting_down.load(Ordering::SeqCst) {
        return Err("Local engine is not running".into());
    }
    let _guard = host.lock_lifecycle();
    let paths = app_paths(app)?;
    let port = host
        .current_status()
        .port
        .or_else(|| read_json::<HostRunning>(&running_path(&paths.data_dir)).map(|r| r.port))
        .filter(|p| *p > 0)
        .ok_or("Local engine port is unavailable")?;
    let ops = SystemEngineOps;
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let node = ops.resolve_node(env_node.as_deref())?;
    eprintln!("[local-engine] remote request rejected credential; pairing again once");
    let cred = pair_once(&ops, &node, &paths.script_path, &paths.data_dir)?;
    upsert_local_engine_machine(
        &remote.store,
        &paths.machines_store_path,
        port,
        &cred.environment_id,
        &cred.token,
    )
}

pub fn shutdown(app: &AppHandle) {
    let Some(host) = app.try_state::<LocalEngineHost>() else {
        return;
    };
    if host.disabled {
        return;
    }
    host.shutting_down.store(true, Ordering::SeqCst);
    let Ok(app_data) = app.path().app_data_dir() else {
        return;
    };
    let data_dir = app_data.join("engine");
    if !running_path(&data_dir).exists()
        && !matches!(
            host.current_status().state,
            EngineState::Starting | EngineState::Running
        )
    {
        SystemEngineOps.stop_strays(&data_dir);
        host.set_status(LocalEngineStatus::off(), "app exit (already stopped)");
        return;
    }
    let resource_dir = app.path().resource_dir().ok();
    let script_path = resolve_host_script(resource_dir.as_deref(), cfg!(debug_assertions));
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let handle = app.clone();
    let stop_dir = data_dir.clone();
    let (tx, rx) = mpsc::channel();
    let _ = thread::Builder::new()
        .name("local-engine-stop".into())
        .spawn(move || {
            let host = handle.state::<LocalEngineHost>();
            // Wait out a start in flight, so the engine it launches is
            // stopped too instead of outliving the app.
            let _guard = host.lock_lifecycle();
            let cached_node = host
                .last_node
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
                .or_else(|| {
                    read_json::<AppEngineRecord>(&app_engine_path(&stop_dir))
                        .map(|record| PathBuf::from(record.node_path))
                        .filter(|path| path.is_file())
                });
            let ops = SystemEngineOps;
            let result = script_path.and_then(|script| {
                match cached_node {
                    Some(node) => Ok(node),
                    None => ops.resolve_node(env_node.as_deref()),
                }
                .and_then(|node| {
                    stop_engine(
                        &ops,
                        &node,
                        &script,
                        &stop_dir,
                        "stopped",
                        EXIT_STOP_TIMEOUT,
                    )
                })
            });
            let _ = tx.send(result);
        });
    let outcome = rx.recv_timeout(EXIT_WAIT);
    // Whatever stop reported, nothing for this data dir outlives the app:
    // the recorded engine, or one whose start gave up before recording it.
    if !matches!(outcome, Ok(Ok(()))) {
        terminate_recorded_engine(&data_dir);
    }
    SystemEngineOps.stop_strays(&data_dir);
    match outcome {
        Ok(Ok(())) => host.set_status(LocalEngineStatus::off(), "app exit"),
        Ok(Err(err)) => host.set_status(
            LocalEngineStatus::off(),
            &format!("app exit (stop reported: {err}; sent SIGTERM)"),
        ),
        Err(_) => host.set_status(
            LocalEngineStatus::off(),
            "app exit (stop timed out; sent SIGTERM)",
        ),
    }
}

/// Last resort at exit: SIGTERM the pid in running.json, only while it is
/// alive and still runs the host bundle (a reused pid is left alone).
fn terminate_recorded_engine(data_dir: &std::path::Path) {
    let Some(running) = read_json::<HostRunning>(&running_path(data_dir)) else {
        return;
    };
    if running.pid > 0 && SystemEngineOps.is_pid_alive(running.pid) {
        ops::terminate_host_pid(running.pid);
    }
}

/// Start or reuse the background engine for the headless CLI (no AppHandle).
pub(crate) fn boot_for_cli(app_data: &std::path::Path) -> Result<u16, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Could not resolve app executable: {e}"))?;
    let exe = exe
        .canonicalize()
        .map_err(|e| format!("Could not resolve app executable: {e}"))?;
    let resource_dir = exe
        .parent()
        .map(|dir| dir.join("../Resources"))
        .and_then(|dir| dir.canonicalize().ok());
    let paths = EnginePaths {
        data_dir: app_data.join("engine"),
        script_path: resolve_host_script(resource_dir.as_deref(), cfg!(debug_assertions))?,
        cli_path: exe,
        operator_policy_path: app_data.join("operator-policy.json"),
        machines_store_path: app_data.join("remote-machines.json"),
    };
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let store = Mutex::new(());
    // Two cold CLI calls (or a CLI call and the app) must not both boot: the
    // second would stop the engine the first just started.
    let _boot = BootLock::acquire(&paths.data_dir);
    let outcome = boot_or_reuse(&SystemEngineOps, &paths, &store, env_node.as_deref(), false)?;
    Ok(outcome.port)
}

/// An exclusive `flock` on `<engine>/boot.lock`, shared by every process that
/// boots the engine (the app and the `monocode` CLI). Released on drop. If the
/// lock file can't be opened the boot goes ahead unlocked, as before.
struct BootLock(Option<std::fs::File>);

impl BootLock {
    fn acquire(data_dir: &std::path::Path) -> Self
    {
        let _ = std::fs::create_dir_all(data_dir);
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(data_dir.join("boot.lock"))
            .ok();
        #[cfg(unix)]
        if let Some(file) = &file {
            use std::os::unix::io::AsRawFd;
            // SAFETY: flock on an fd we own; it blocks until the lock is free.
            unsafe {
                libc::flock(file.as_raw_fd(), libc::LOCK_EX);
            }
        }
        BootLock(file)
    }
}

impl Drop for BootLock {
    fn drop(&mut self)
    {
        #[cfg(unix)]
        if let Some(file) = &self.0 {
            use std::os::unix::io::AsRawFd;
            // SAFETY: unlocking the fd we locked in acquire.
            unsafe {
                libc::flock(file.as_raw_fd(), libc::LOCK_UN);
            }
        }
    }
}

#[tauri::command]
pub fn local_engine_status(host: State<'_, LocalEngineHost>) -> LocalEngineStatus {
    host.current_status()
}

#[tauri::command(async)]
pub fn local_engine_restart(app: AppHandle) -> Result<LocalEngineStatus, String> {
    Ok(run_lifecycle(&app, true, "manual restart"))
}
