use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::remote;

#[derive(Clone, Debug)]
pub(super) struct CommandOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum DescribeCheck {
    Ok { environment_id: String },
    Unauthorized(u16),
    Unreachable(String),
    Rejected(String),
}

pub(super) trait EngineOps: Send + Sync {
    fn resolve_node(&self, env_override: Option<&str>) -> Result<PathBuf, String>;
    fn run_node(
        &self,
        node: &Path,
        args: &[String],
        timeout: Duration,
    ) -> Result<CommandOutput, String>;
    fn is_pid_alive(&self, pid: u32) -> bool;
    fn is_engine_pid(&self, pid: u32, data_dir: &Path) -> bool;
    fn free_loopback_port(&self) -> Result<u16, String>;
    fn check_describe(&self, data_dir: &Path, port: u16, token: &str) -> DescribeCheck;
    /// SIGTERMs every host `serve` still running for `data_dir`, including
    /// one that came up after its `start` call gave up, before running.json
    /// named it.
    fn stop_strays(&self, data_dir: &Path);
}

pub(super) struct SystemEngineOps;

// The detached host serves future sessions from other projects. Only the
// host's per-session account selection may opt a child into another login.
pub(super) fn apply_engine_env(cmd: &mut Command) {
    for name in [
        "OPENROUTER_API_KEY",
        "CODEX_HOME",
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "CODEX_ACCESS_TOKEN",
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_SECURESTORAGE_CONFIG_DIR",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
    ] {
        cmd.env_remove(name);
    }
}

impl EngineOps for SystemEngineOps {
    fn resolve_node(&self, env_override: Option<&str>) -> Result<PathBuf, String> {
        if let Some(raw) = env_override.map(str::trim).filter(|s| !s.is_empty()) {
            let expanded = crate::fs::expand_home(raw);
            let candidate = if !expanded.is_absolute() && expanded.components().count() == 1 {
                crate::harness::resolve_gui_binary(raw).unwrap_or(expanded)
            } else {
                expanded
            };
            if !candidate.is_file() {
                return Err(format!(
                    "MONOCODE_ENGINE_NODE does not point to a file: {}",
                    candidate.display()
                ));
            }
            return Ok(candidate);
        }
        crate::harness::resolve_gui_binary("node").ok_or_else(|| {
            "Node.js 22.13 or newer was not found on your login PATH. Install Node.js 22.13+ or set MONOCODE_ENGINE_NODE."
                .into()
        })
    }

    fn run_node(
        &self,
        node: &Path,
        args: &[String],
        timeout: Duration,
    ) -> Result<CommandOutput, String> {
        let mut cmd = Command::new(node);
        crate::harness::apply_gui_env(&mut cmd);
        let openrouter_key = if args.get(1).is_some_and(|action| action == "start") {
            crate::harness::openrouter_api_key()
        } else {
            None
        };
        apply_engine_env(&mut cmd);
        // Smoke mode only exists in debug builds; a release build ignores it.
        if cfg!(debug_assertions) && std::env::var_os("MONOCODE_SMOKE").is_some() {
            if let Some(path) = smoke_engine_path(
                std::env::var_os("PATH"),
                crate::harness::gui_search_path().into(),
            ) {
                cmd.env("PATH", path);
            }
        }
        cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
        // Pass the key privately to the OpenCode backend, never via argv or
        // the environment inherited by project commands and other providers.
        if openrouter_key.is_some() {
            cmd.arg("--openrouter-stdin").stdin(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null());
        }
        let mut child = cmd
            .spawn()
            .map_err(|error| format!("Failed to launch {}: {error}", node.display()))?;
        if let (Some(mut pipe), Some(key)) = (child.stdin.take(), openrouter_key) {
            thread::spawn(move || {
                let _ = pipe.write_all(key.as_bytes());
            });
        }
        let stdout_rx = spawn_pipe_reader(child.stdout.take());
        let stderr_rx = spawn_pipe_reader(child.stderr.take());
        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    let stdout = stdout_rx
                        .recv_timeout(Duration::from_millis(250))
                        .unwrap_or_default();
                    let stderr = stderr_rx
                        .recv_timeout(Duration::from_millis(250))
                        .unwrap_or_default();
                    return Ok(CommandOutput {
                        success: status.success(),
                        stdout,
                        stderr,
                    });
                }
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(format!(
                            "Node command timed out after {:.1}s",
                            timeout.as_secs_f32()
                        ));
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("Failed while waiting for Node: {error}"));
                }
            }
        }
    }

    fn is_pid_alive(&self, pid: u32) -> bool {
        system_pid_alive(pid)
    }

    fn is_engine_pid(&self, pid: u32, data_dir: &Path) -> bool {
        if !self.is_pid_alive(pid) {
            return false;
        }
        #[cfg(unix)]
        if let Ok(output) = Command::new("/bin/ps")
            .args(["-ww", "-o", "pid=,command=", "-p", &pid.to_string()])
            .output()
        {
            let listing = String::from_utf8_lossy(&output.stdout);
            if output.status.success() && !listing.trim().is_empty() {
                return host_command_pids_in(&listing, data_dir, "serve").contains(&pid);
            }
        }
        // A failed inspection is not evidence that a live host is stale.
        true
    }

    fn free_loopback_port(&self) -> Result<u16, String> {
        crate::harness::harness_free_port()
    }

    fn check_describe(&self, data_dir: &Path, port: u16, token: &str) -> DescribeCheck {
        let endpoint = format!("http://127.0.0.1:{port}");
        match remote::rpc_status_capped(
            &endpoint, token, None, "environment.describe", json!({}),
            remote::MAX_RESPONSE_BYTES, Some(data_dir),
        ) {
            Ok(result) => {
                if result.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
                    return DescribeCheck::Rejected("Incompatible host protocol version".into());
                }
                match result
                    .get("environmentId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    Some(id) => DescribeCheck::Ok {
                        environment_id: id.to_string(),
                    },
                    None => DescribeCheck::Rejected("Host identity is missing".into()),
                }
            }
            Err(remote::RpcFailure {
                status: Some(code @ (401 | 403)),
                ..
            }) => DescribeCheck::Unauthorized(code),
            Err(failure) if failure.unreachable => DescribeCheck::Unreachable(failure.message),
            Err(failure) => DescribeCheck::Rejected(failure.message),
        }
    }

    fn stop_strays(&self, data_dir: &Path) {
        // A `start` still running could spawn its engine after the sweep, so
        // stop it and let it exit first, then sweep the engines.
        let starting = host_command_pids(data_dir, "start");
        for &pid in &starting {
            terminate_host_pid(pid);
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(1);
        while starting.iter().any(|&pid| self.is_pid_alive(pid))
            && std::time::Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(20));
        }
        for pid in host_command_pids(data_dir, "serve") {
            terminate_host_pid(pid);
        }
    }
}

/// A smoke run hands the app a PATH with its fake agents first. The engine
/// normally searches the login shell's PATH first, which finds the real CLIs
/// and would run real, billed turns, so in a smoke run the inherited PATH leads.
pub(super) fn smoke_engine_path(inherited: Option<OsString>, gui: OsString) -> Option<OsString> {
    let inherited = inherited.filter(|path| !path.is_empty())?;
    let parts: Vec<PathBuf> = std::env::split_paths(&inherited)
        .chain(std::env::split_paths(&gui))
        .collect();
    std::env::join_paths(parts).ok()
}

fn spawn_pipe_reader(pipe: Option<impl Read + Send + 'static>) -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel();
    if let Some(mut reader) = pipe {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = reader.read_to_end(&mut buf);
            let _ = tx.send(String::from_utf8_lossy(&buf).into_owned());
        });
    } else {
        let _ = tx.send(String::new());
    }
    rx
}

fn system_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        if pid > i32::MAX as u32 {
            return false;
        }
        unsafe {
            let mut info: libc::proc_bsdinfo = std::mem::zeroed();
            let size = std::mem::size_of_val(&info) as i32;
            let rc = libc::proc_pidinfo(
                pid as i32,
                libc::PROC_PIDTBSDINFO,
                0,
                &mut info as *mut _ as *mut _,
                size,
            );
            rc == size && info.pbi_status != 5
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        pid <= i32::MAX as u32 && unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        const STILL_ACTIVE_CODE: u32 = 259;
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            ok != 0 && code == STILL_ACTIVE_CODE
        }
    }
}

/// PIDs of host bundle processes running `subcommand` (`start` or `serve`)
/// for exactly `data_dir`, from the process list. Windows: none (the engine
/// there is not started yet).
pub(super) fn host_command_pids(data_dir: &Path, subcommand: &str) -> Vec<u32> {
    #[cfg(unix)]
    {
        let Ok(output) = std::process::Command::new("/bin/ps")
            .args(["-axww", "-o", "pid=,command="])
            .output()
        else {
            return Vec::new();
        };
        host_command_pids_in(&String::from_utf8_lossy(&output.stdout), data_dir, subcommand)
    }
    #[cfg(not(unix))]
    {
        let _ = (data_dir, subcommand);
        Vec::new()
    }
}

/// Parses `ps -o pid=,command=` output. `ps` joins argv with spaces, so a line
/// counts only when it runs the host bundle with `<subcommand> --data-dir
/// <data_dir> --port`, the order both the app and `start` use; a longer
/// directory such as `<data_dir> backup` does not match.
pub(super) fn host_command_pids_in(listing: &str, data_dir: &Path, subcommand: &str) -> Vec<u32> {
    let needle = format!(" {subcommand} --data-dir {} --port ", data_dir.to_string_lossy());
    listing
        .lines()
        .filter_map(|line| {
            let (pid, command) = line.trim_start().split_once(char::is_whitespace)?;
            if !command.contains("monocode-host") || !command.contains(&needle) {
                return None;
            }
            let pid: u32 = pid.parse().ok()?;
            (pid != 0 && pid != std::process::id()).then_some(pid)
        })
        .collect()
}

/// Sends SIGTERM to `pid` when its command line runs the host bundle.
/// Returns whether a signal was sent. Windows: no-op (the engine there is
/// not started yet).
pub(super) fn terminate_host_pid(pid: u32) -> bool {
    #[cfg(unix)]
    {
        if pid == 0 || pid > i32::MAX as u32 {
            return false;
        }
        let Ok(output) = std::process::Command::new("/bin/ps")
            .args(["-ww", "-o", "command=", "-p", &pid.to_string()])
            .output()
        else {
            return false;
        };
        output.status.success() && signal_if_host(pid, &String::from_utf8_lossy(&output.stdout))
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

#[cfg(unix)]
pub(super) fn signal_if_host(pid: u32, command: &str) -> bool {
    if pid == 0 || pid > i32::MAX as u32 || !command.contains("monocode-host") {
        return false;
    }
    unsafe { libc::kill(pid as i32, libc::SIGTERM) == 0 }
}

