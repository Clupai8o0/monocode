//! Supervises the headless Node host engine on this machine as a persistent
//! background daemon ("This Mac · background"). Window reloads and closes keep
//! it alive; only app exit stops it.
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
pub const LOCAL_ENGINE_DIED_EVENT: &str = "monocode:local-engine-died";
const PAIR_DEVICE_NAME: &str = "MonoCode app";
const WATCH_INTERVAL: Duration = Duration::from_secs(1);
const WATCH_BACKOFF_INITIAL_SECS: u64 = 2;
const WATCH_BACKOFF_MAX_SECS: u64 = 30;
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEngineDiedPayload {
    pub pid: u32,
    pub at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum WatchAction {
    #[default]
    Idle,
    Restart,
    Wait,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
struct WatchBackoff {
    pub retry_after_ms: u64,
    pub step_secs: u64,
}

impl WatchBackoff {
    fn after_failure(self, now_ms: u64) -> Self {
        let step = if self.step_secs == 0 {
            WATCH_BACKOFF_INITIAL_SECS
        } else {
            (self.step_secs * 2).min(WATCH_BACKOFF_MAX_SECS)
        };
        Self {
            retry_after_ms: now_ms.saturating_add(step.saturating_mul(1000)),
            step_secs: step,
        }
    }
}

fn watch_step(
    state: EngineState,
    running: Option<&HostRunning>,
    alive: impl Fn(u32) -> bool,
    now_ms: u64,
    lifecycle_busy: bool,
    backoff: &WatchBackoff,
) -> WatchAction {
    if lifecycle_busy || state == EngineState::Starting {
        return WatchAction::Idle;
    }
    match state {
        EngineState::Off | EngineState::Starting => WatchAction::Idle,
        EngineState::Running => {
            let dead = match running {
                None => true,
                Some(record) => record.pid == 0 || !alive(record.pid),
            };
            if dead {
                WatchAction::Restart
            } else {
                WatchAction::Idle
            }
        }
        EngineState::Failed => {
            if backoff.retry_after_ms == 0 || now_ms >= backoff.retry_after_ms {
                WatchAction::Restart
            } else {
                WatchAction::Wait
            }
        }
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
        self.lifecycle_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    fn current_status(&self) -> LocalEngineStatus {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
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
    run_lifecycle_if(app, trigger, move || Some(force_restart))
}

/// What the watchdog does once it holds both the lifecycle lock and the boot
/// file lock, for an engine it saw dead (`seen_pid`) in state `observed`.
/// `None` skips (someone else already restarted it); `Some(false)` reuses a
/// live engine another process (a CLI call) started meanwhile; `Some(true)`
/// forces a fresh start.
/// True when the window shows a running engine on a port the live record
/// no longer uses.
fn engine_moved(state: EngineState, port: Option<u16>, running: Option<&HostRunning>) -> bool {
    state == EngineState::Running
        && matches!(running, Some(record) if record.pid != 0 && Some(record.port) != port)
}

fn died_recheck(
    observed: EngineState,
    now: EngineState,
    seen_pid: Option<u32>,
    current: Option<&HostRunning>,
    alive: impl Fn(u32) -> bool,
) -> Option<bool> {
    if now != observed {
        return None;
    }
    match current {
        Some(record) if record.pid != 0 && alive(record.pid) => {
            if Some(record.pid) == seen_pid && observed == EngineState::Running {
                // The engine we saw is alive after all.
                None
            } else {
                Some(false)
            }
        }
        _ => Some(true),
    }
}

/// `run_lifecycle`, but only when `still_needed` holds once the lifecycle
/// lock is held, so a restart someone else just finished is not redone.
fn run_lifecycle_if(
    app: &AppHandle,
    trigger: &str,
    decide: impl FnOnce() -> Option<bool>,
) -> LocalEngineStatus {
    let host = app.state::<LocalEngineHost>();
    if host.disabled || host.shutting_down.load(Ordering::SeqCst) {
        return host.current_status();
    }
    let _guard = host.lock_lifecycle();
    if host.shutting_down.load(Ordering::SeqCst) {
        return host.current_status();
    }
    let paths = match app_paths(app) {
        Ok(paths) => paths,
        Err(error) => {
            host.set_status(
                LocalEngineStatus::failed(error),
                &format!("{trigger} failed"),
            );
            return emit_status(app, host.current_status());
        }
    };
    // Decide under the boot file lock too: a CLI call may have booted a fresh
    // engine while we waited, and a forced restart would kill it.
    let boot = match BootLock::acquire(&paths.data_dir) {
        Ok(lock) => lock,
        Err(error) => {
            host.set_status(
                LocalEngineStatus::failed(error),
                &format!("{trigger} failed"),
            );
            return emit_status(app, host.current_status());
        }
    };
    let Some(force_restart) = decide() else {
        return host.current_status();
    };
    if host.shutting_down.load(Ordering::SeqCst) {
        return host.current_status();
    }
    if force_restart || host.current_status().state != EngineState::Starting {
        host.set_status(LocalEngineStatus::starting(), trigger);
    }
    let remote = app.state::<RemoteConnections>();
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let ops = SystemEngineOps;
    let booted = boot_or_reuse(
        &ops,
        &paths,
        &remote.store,
        env_node.as_deref(),
        force_restart,
    );
    drop(boot);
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
        Err(error) => host.set_status(
            LocalEngineStatus::failed(error),
            &format!("{trigger} failed"),
        ),
    }
    emit_status(app, host.current_status())
}

/// Tells the window the engine state, failures included, and returns it.
fn emit_status(app: &AppHandle, status: LocalEngineStatus) -> LocalEngineStatus {
    if let Err(error) = app.emit(LOCAL_ENGINE_STATUS_EVENT, &status) {
        eprintln!("[local-engine] could not tell the window the engine state: {error}");
    }
    status
}

fn epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn emit_engine_died(app: &AppHandle, pid: u32) {
    let payload = LocalEngineDiedPayload {
        pid,
        at: epoch_ms(),
    };
    if let Err(error) = app.emit(LOCAL_ENGINE_DIED_EVENT, &payload) {
        eprintln!("[local-engine] could not tell the window the engine died: {error}");
    }
}

fn run_watchdog(app: AppHandle) {
    let mut backoff = WatchBackoff::default();
    loop {
        thread::sleep(WATCH_INTERVAL);
        let host = app.state::<LocalEngineHost>();
        if host.disabled || host.shutting_down.load(Ordering::SeqCst) {
            break;
        }
        let lifecycle_busy = host.lifecycle_lock.try_lock().is_err();
        let status = host.current_status();
        if status.state == EngineState::Failed && backoff.retry_after_ms == 0 {
            backoff = backoff.after_failure(epoch_ms());
        }
        let running = match app_paths(&app) {
            Ok(paths) => read_json::<HostRunning>(&running_path(&paths.data_dir)),
            Err(_) => None,
        };
        let now_ms = epoch_ms();
        let action = watch_step(
            status.state,
            running.as_ref(),
            |pid| SystemEngineOps.is_pid_alive(pid),
            now_ms,
            lifecycle_busy,
            &backoff,
        );
        // A CLI call replaced the engine between polls: it is alive, but on
        // another port. Reuse it under the locks so the window follows it.
        if action == WatchAction::Idle
            && !lifecycle_busy
            && engine_moved(status.state, status.port, running.as_ref())
        {
            let recheck = app.clone();
            run_lifecycle_if(&app, "engine moved", move || {
                let host = recheck.state::<LocalEngineHost>();
                let current = app_paths(&recheck)
                    .ok()
                    .and_then(|paths| read_json::<HostRunning>(&running_path(&paths.data_dir)));
                let status = host.current_status();
                engine_moved(status.state, status.port, current.as_ref()).then_some(false)
            });
            continue;
        }
        match action {
            WatchAction::Idle | WatchAction::Wait => {}
            WatchAction::Restart => {
                let observed = status.state;
                let seen_pid = running.as_ref().map(|record| record.pid);
                let recheck = app.clone();
                // Forced when the record is still dead (a reuse attempt on a dead
                // record left the engine down in the engine-kill smoke); decided
                // under both locks, so a manual restart or a CLI boot that got
                // there first is kept.
                let next = run_lifecycle_if(&app, "engine died", move || {
                    let host = recheck.state::<LocalEngineHost>();
                    let current = app_paths(&recheck)
                        .ok()
                        .and_then(|paths| read_json::<HostRunning>(&running_path(&paths.data_dir)));
                    let decision = died_recheck(
                        observed,
                        host.current_status().state,
                        seen_pid,
                        current.as_ref(),
                        |pid| SystemEngineOps.is_pid_alive(pid),
                    );
                    // Told only once the death is confirmed under both
                    // locks: a restart that got there first is no crash.
                    if decision.is_some() && observed == EngineState::Running {
                        let pid = seen_pid.unwrap_or(0);
                        eprintln!("[local-engine] engine process is gone (pid={pid}); restarting");
                        emit_engine_died(&recheck, pid);
                    }
                    decision
                });
                if next.state == EngineState::Running {
                    backoff = WatchBackoff::default();
                } else if next.state == EngineState::Failed {
                    backoff = backoff.after_failure(epoch_ms());
                }
            }
        }
    }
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
            if handle
                .try_state::<LocalEngineHost>()
                .is_some_and(|h| !h.shutting_down.load(Ordering::SeqCst) && !h.disabled)
            {
                let watch_app = handle.clone();
                if let Err(watch_err) = thread::Builder::new()
                    .name("local-engine-watch".into())
                    .spawn(move || run_watchdog(watch_app))
                {
                    eprintln!("[local-engine] could not spawn watchdog thread: {watch_err}");
                }
            }
        })
    {
        host.set_status(
            LocalEngineStatus::failed(format!("Could not spawn local engine thread: {error}")),
            "thread spawn failed",
        );
    }
}

pub(crate) fn engine_pid_alive(pid: u32) -> bool {
    SystemEngineOps.is_pid_alive(pid)
}

pub(crate) fn repair_credential(
    app: &AppHandle,
    remote: &RemoteConnections,
    endpoint: &str,
) -> Result<StoredMachine, String> {
    let host = app.state::<LocalEngineHost>();
    if host.disabled || host.shutting_down.load(Ordering::SeqCst) {
        return Err("Local engine is not running".into());
    }
    let _guard = host.lock_lifecycle();
    let paths = app_paths(app)?;
    let _boot = BootLock::acquire(&paths.data_dir)?;
    let running = read_json::<HostRunning>(&running_path(&paths.data_dir))
        .filter(|r| endpoint == format!("http://127.0.0.1:{}", r.port) && engine_pid_alive(r.pid))
        .ok_or("The local engine changed during credential repair")?;
    let ops = SystemEngineOps;
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let node = ops.resolve_node(env_node.as_deref())?;
    eprintln!("[local-engine] remote request rejected credential; pairing again once");
    let cred = pair_once(&ops, &node, &paths.script_path, &paths.data_dir)?;
    upsert_local_engine_machine(
        &remote.store,
        &paths.machines_store_path,
        running.port,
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
pub(crate) fn boot_for_cli(app_data: &std::path::Path, quiet: bool) -> Result<u16, String> {
    boot::set_quiet(quiet);
    let exe =
        std::env::current_exe().map_err(|e| format!("Could not resolve app executable: {e}"))?;
    let exe = exe
        .canonicalize()
        .map_err(|e| format!("Could not resolve app executable: {e}"))?;
    let resource_dir = crate::monocode_cli::engine::find_resource_dir(&exe);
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
    let _boot = BootLock::acquire(&paths.data_dir)?;
    let outcome = boot_or_reuse(&SystemEngineOps, &paths, &store, env_node.as_deref(), false)?;
    Ok(outcome.port)
}

/// An exclusive lock on `<engine>/boot.lock`, shared by every process that
/// boots the engine (the app and the `monocode` CLI). Released on drop. If the
/// lock file can't be opened the boot goes ahead unlocked, as before.
struct BootLock(#[allow(dead_code)] crate::file_lock::FileLock);

impl BootLock {
    fn acquire(data_dir: &std::path::Path) -> Result<Self, String> {
        crate::file_lock::FileLock::acquire(&data_dir.join("boot.lock")).map(BootLock)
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
