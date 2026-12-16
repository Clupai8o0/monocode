use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;

use super::ops::{CommandOutput, DescribeCheck, EngineOps};
use super::state::{
    app_engine_path, credential_path, decide_reuse, ensure_private_dir, parse_node_version,
    read_json, running_path, sha256_file, upsert_local_engine_machine, write_private_json,
    AppCredential, AppEngineRecord, HostRunning, ReuseDecision,
};
static QUIET: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The `monocode --json` CLI keeps stderr clean; its engine boot logs nothing.
pub(crate) fn set_quiet(quiet: bool) {
    QUIET.store(quiet, std::sync::atomic::Ordering::Relaxed);
}

pub(crate) fn logging_enabled() -> bool {
    !QUIET.load(std::sync::atomic::Ordering::Relaxed)
}

macro_rules! engine_log {
    ($($arg:tt)*) => {
        if logging_enabled() {
            eprintln!($($arg)*);
        }
    };
}

use super::{CLI_TIMEOUT, PAIR_DEVICE_NAME, VERSION_TIMEOUT};

#[derive(Clone, Debug)]
pub(super) struct EnginePaths {
    pub data_dir: PathBuf,
    pub script_path: PathBuf,
    pub cli_path: PathBuf,
    pub operator_policy_path: PathBuf,
    pub machines_store_path: PathBuf,
}

pub(super) struct BootOutcome {
    pub port: u16,
    pub reused: bool,
}

fn command_error(output: &CommandOutput) -> String {
    let err = output.stderr.trim();
    if !err.is_empty() {
        return err.to_string();
    }
    let out = output.stdout.trim();
    if !out.is_empty() {
        return out.to_string();
    }
    "command exited with a non-zero status".into()
}

pub(super) fn pair_once(
    ops: &dyn EngineOps,
    node: &Path,
    script: &Path,
    data_dir: &Path,
) -> Result<AppCredential, String> {
    let args = vec![
        script.to_string_lossy().into_owned(),
        "pair".into(),
        "--name".into(),
        PAIR_DEVICE_NAME.into(),
        "--json".into(),
        "--data-dir".into(),
        data_dir.to_string_lossy().into_owned(),
    ];
    let output = ops.run_node(node, &args, CLI_TIMEOUT)?;
    if !output.success {
        return Err(format!(
            "Local engine pairing failed: {}",
            command_error(&output)
        ));
    }
    let parsed: Value = serde_json::from_str(output.stdout.trim())
        .or_else(|_| {
            output
                .stdout
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .ok_or_else(|| "empty output".to_string())
                .and_then(|line| serde_json::from_str(line).map_err(|e| e.to_string()))
        })
        .map_err(|_| "Local engine pairing returned invalid JSON".to_string())?;
    let field = |key: &str| {
        parsed
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .ok_or_else(|| format!("Local engine pairing omitted {key}"))
    };
    let cred = AppCredential {
        token: field("token")?,
        environment_id: field("environmentId")?,
    };
    write_private_json(&credential_path(data_dir), &cred)?;
    Ok(cred)
}

enum VerifyFailure {
    Unreachable(String),
    Fatal(String),
}

fn ensure_paired_and_verified(
    ops: &dyn EngineOps,
    node: &Path,
    script: &Path,
    data_dir: &Path,
    port: u16,
) -> Result<AppCredential, VerifyFailure> {
    let existing = read_json::<AppCredential>(&credential_path(data_dir))
        .filter(|c| !c.token.trim().is_empty() && !c.environment_id.trim().is_empty());
    let (mut cred, fresh) = match existing {
        Some(saved) => (saved, false),
        None => (
            pair_once(ops, node, script, data_dir).map_err(VerifyFailure::Fatal)?,
            true,
        ),
    };
    let save_env =
        |mut cred: AppCredential, env_id: String| -> Result<AppCredential, VerifyFailure> {
            if cred.environment_id != env_id {
                cred.environment_id = env_id;
                write_private_json(&credential_path(data_dir), &cred)
                    .map_err(VerifyFailure::Fatal)?;
            }
            Ok(cred)
        };
    match ops.check_describe(data_dir, port, &cred.token) {
        DescribeCheck::Ok { environment_id } => save_env(cred, environment_id),
        DescribeCheck::Unauthorized(status) if !fresh => {
            engine_log!("[local-engine] credential rejected with HTTP {status}; pairing again once");
            cred = pair_once(ops, node, script, data_dir).map_err(VerifyFailure::Fatal)?;
            match ops.check_describe(data_dir, port, &cred.token) {
                DescribeCheck::Ok { environment_id } => save_env(cred, environment_id),
                DescribeCheck::Unauthorized(code) => Err(VerifyFailure::Fatal(format!(
                    "Local engine rejected re-paired credential (HTTP {code})"
                ))),
                DescribeCheck::Unreachable(msg) => Err(VerifyFailure::Unreachable(msg)),
                DescribeCheck::Rejected(msg) => Err(VerifyFailure::Fatal(msg)),
            }
        }
        DescribeCheck::Unauthorized(code) => Err(VerifyFailure::Fatal(format!(
            "Local engine rejected paired credential (HTTP {code})"
        ))),
        DescribeCheck::Unreachable(msg) => Err(VerifyFailure::Unreachable(msg)),
        DescribeCheck::Rejected(msg) => Err(VerifyFailure::Fatal(msg)),
    }
}

pub(super) fn stop_engine(
    ops: &dyn EngineOps,
    node: &Path,
    script: &Path,
    data_dir: &Path,
    reason: &str,
    timeout: Duration,
) -> Result<(), String> {
    // Under the boot lock, discard a stale record before the stop CLI can
    // contact the old port or mistake an unrelated live PID for the host.
    let path = running_path(data_dir);
    if let Some(record) = read_json::<HostRunning>(&path) {
        if !ops.is_engine_pid(record.pid, data_dir) {
            return match std::fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("Could not clear stale running.json: {e}")),
            };
        }
    }
    let args = vec![
        script.to_string_lossy().into_owned(),
        "stop".into(),
        "--reason".into(),
        reason.into(),
        "--data-dir".into(),
        data_dir.to_string_lossy().into_owned(),
    ];
    let output = ops.run_node(node, &args, timeout)?;
    if output.success
        || output.stdout.contains("Host is stopped")
        || output.stderr.contains("Host is stopped")
    {
        return Ok(());
    }
    let still_alive = read_json::<HostRunning>(&path)
        .is_some_and(|running| ops.is_engine_pid(running.pid, data_dir));
    if !still_alive {
        engine_log!(
            "[local-engine] stop --reason {reason} reported '{}', old pid gone; clearing stale running.json",
            command_error(&output)
        );
        let _ = std::fs::remove_file(running_path(data_dir));
        return Ok(());
    }
    Err(format!(
        "Could not stop existing local engine: {}",
        command_error(&output)
    ))
}

pub(super) fn boot_or_reuse(
    ops: &dyn EngineOps,
    paths: &EnginePaths,
    remote_store_lock: &Mutex<()>,
    env_node: Option<&str>,
    force_restart: bool,
    on_started: impl FnOnce(&Path),
) -> Result<BootOutcome, String> {
    let bundle_hash = sha256_file(&paths.script_path)?;
    let node_path = ops.resolve_node(env_node)?;
    let ver_out = ops.run_node(&node_path, &["--version".to_string()], VERSION_TIMEOUT)?;
    if !ver_out.success {
        return Err(format!(
            "Could not check Node.js version ({}): {}",
            node_path.display(),
            command_error(&ver_out)
        ));
    }
    let ver_text = if ver_out.stdout.trim().is_empty() {
        &ver_out.stderr
    } else {
        &ver_out.stdout
    };
    parse_node_version(ver_text)?;
    ensure_private_dir(&paths.data_dir)?;

    if !force_restart {
        match decide_reuse(&paths.data_dir, &bundle_hash, |pid| {
            ops.is_engine_pid(pid, &paths.data_dir)
        }) {
            ReuseDecision::Reuse { pid, port } => {
                match ensure_paired_and_verified(
                    ops,
                    &node_path,
                    &paths.script_path,
                    &paths.data_dir,
                    port,
                ) {
                    Ok(cred) => {
                        upsert_local_engine_machine(
                            remote_store_lock,
                            &paths.machines_store_path,
                            port,
                            &cred.environment_id,
                            &cred.token,
                        )?;
                        return Ok(BootOutcome {
                            port,
                            reused: true,
                        });
                    }
                    Err(VerifyFailure::Unreachable(msg)) => {
                        engine_log!(
                            "[local-engine] pid {pid} on port {port} unreachable ({msg}); restarting"
                        );
                    }
                    Err(VerifyFailure::Fatal(msg)) => return Err(msg),
                }
            }
            ReuseDecision::Restart { reason } => {
                engine_log!("[local-engine] restart needed ({reason})")
            }
        }
    }

    stop_engine(
        ops,
        &node_path,
        &paths.script_path,
        &paths.data_dir,
        "update",
        CLI_TIMEOUT,
    )?;
    let port = ops.free_loopback_port()?;
    let start_args = vec![
        paths.script_path.to_string_lossy().into_owned(),
        "start".into(),
        "--data-dir".into(),
        paths.data_dir.to_string_lossy().into_owned(),
        "--port".into(),
        port.to_string(),
        "--cli-path".into(),
        paths.cli_path.to_string_lossy().into_owned(),
        "--operator-policy".into(),
        paths.operator_policy_path.to_string_lossy().into_owned(),
    ];
    // A start that fails or times out may still leave its detached engine
    // coming up; stop it now rather than let it run unrecorded.
    match ops.run_node(&node_path, &start_args, CLI_TIMEOUT) {
        Ok(out) if out.success => on_started(&node_path),
        Ok(out) => {
            ops.stop_strays(&paths.data_dir);
            return Err(format!(
                "Local engine failed to start: {}",
                command_error(&out)
            ));
        }
        Err(err) => {
            ops.stop_strays(&paths.data_dir);
            return Err(err);
        }
    }
    write_private_json(
        &app_engine_path(&paths.data_dir),
        &AppEngineRecord {
            bundle_hash,
            port,
            node_path: node_path.to_string_lossy().into_owned(),
        },
    )?;
    let cred =
        ensure_paired_and_verified(ops, &node_path, &paths.script_path, &paths.data_dir, port)
            .map_err(|err| match err {
                VerifyFailure::Unreachable(msg) | VerifyFailure::Fatal(msg) => msg,
            })?;
    upsert_local_engine_machine(
        remote_store_lock,
        &paths.machines_store_path,
        port,
        &cred.environment_id,
        &cred.token,
    )?;
    Ok(BootOutcome {
        port,
        reused: false,
    })
}
