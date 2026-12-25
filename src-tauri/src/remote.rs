//! Remote host connections. The renderer receives machine metadata, never the
//! saved bearer credential. Workspace requests never fall back to local calls.
use crate::remote_ssh::{self, Job, JobView, SshTarget, Tunnel, Tunnels};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct RemoteConnections {
    pub(crate) store: Mutex<()>,
    tunnels: Tunnels,
    ssh_setup: Mutex<()>,
    quiet_setup: Mutex<()>,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
}

impl RemoteConnections {
    fn machine(&self, app: &AppHandle, id: &str) -> Result<StoredMachine, String> {
        let _guard = self
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        read(&store_path(app)?)?
            .into_iter()
            .find(|m| m.id == id)
            .ok_or_else(|| "Machine is no longer connected".into())
    }

    // A grant holds the slot through Touch ID and SSH, even if Settings closes.
    // A background setup hands the slot to its job before dropping this guard.
    fn setup_slot(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.slot(false)
    }

    /// One setup at a time, and a person's goes first. The app's own work never starts beside
    /// theirs, and theirs stops the app's (see `start_ssh_job`): a person is never told to
    /// finish or cancel work they did not start and cannot see.
    fn slot(&self, quiet: bool) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        let (lock, busy) = if quiet {
            (&self.quiet_setup, UPKEEP_BUSY)
        } else {
            (
                &self.ssh_setup,
                "Another SSH connection is being set up. Finish or cancel it first.",
            )
        };
        let slot = match lock.try_lock() {
            Ok(slot) => slot,
            // The look below, by upkeep about to start, holds a person's lock for an instant.
            Err(_) if !quiet => {
                std::thread::sleep(std::time::Duration::from_millis(20));
                lock.try_lock().map_err(|_| busy)?
            }
            Err(_) => return Err(busy.into()),
        };
        // Someone is in the middle of starting their own setup, or of a grant.
        if quiet && self.ssh_setup.try_lock().is_err() {
            return Err(busy.into());
        }
        let jobs = self
            .jobs
            .lock()
            .map_err(|_| "Connection setup is unavailable")?;
        if jobs
            .values()
            .any(|job| (quiet || !job.quiet) && !job.view().done)
        {
            return Err(busy.into());
        }
        Ok(slot)
    }

    /// Stops the work the app began by itself, for a person's setup that is about to start.
    fn stop_upkeep(jobs: &HashMap<String, Arc<Job>>) -> Vec<Arc<Job>> {
        let upkeep: Vec<_> = jobs
            .values()
            .filter(|job| job.quiet && !job.view().done)
            .cloned()
            .collect();
        for job in &upkeep {
            job.cancel();
        }
        upkeep
    }

    /// Puts `job` among the running ones and returns the upkeep it stopped. One hold of the
    /// lock covers the look and the entry, so a person's setup and the app's own never both
    /// get in: theirs stops the app's, and the app's gives way to theirs.
    fn admit(
        jobs: &mut HashMap<String, Arc<Job>>,
        job: &Arc<Job>,
    ) -> Result<Vec<Arc<Job>>, String> {
        // The other kind's last result may not have been read yet.
        jobs.retain(|_, other| other.quiet != job.quiet || !other.view().done);
        let upkeep = if job.quiet {
            // A person's setup may have got in since the slot was looked at.
            if jobs.values().any(|other| !other.view().done) {
                return Err(UPKEEP_BUSY.into());
            }
            Vec::new()
        } else {
            Self::stop_upkeep(jobs)
        };
        jobs.insert(job.view().id, job.clone());
        Ok(upkeep)
    }

    pub fn shutdown(&self) {
        if let Ok(jobs) = self.jobs.lock() {
            for job in jobs.values() {
                job.cancel();
            }
        }
        self.tunnels.clear();
    }
    fn job(&self, id: &str) -> Result<Arc<Job>, String> {
        self.jobs
            .lock()
            .map_err(|_| "Connection setup is unavailable")?
            .get(id)
            .cloned()
            .ok_or_else(|| "Connection setup has expired".into())
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredMachine {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) endpoint: String,
    pub(crate) environment_id: String,
    pub(crate) token: String,
    #[serde(default)]
    pub(crate) ssh: Option<SshTarget>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    id: String,
    name: String,
    endpoint: String,
    environment_id: String,
    ssh: Option<SshTarget>,
}

impl StoredMachine {
    fn public(&self) -> Machine {
        Machine {
            id: self.id.clone(),
            name: self.name.clone(),
            endpoint: self.endpoint.clone(),
            environment_id: self.environment_id.clone(),
            ssh: self.ssh.clone(),
        }
    }
}

fn endpoint(value: &str) -> Result<String, String> {
    let url = url::Url::parse(value.trim()).map_err(|_| "Enter a valid host URL")?;
    let host = url.host_str().ok_or("Host URL has no hostname")?;
    let loopback = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback)) {
        return Err("Use HTTPS, or an HTTP loopback address forwarded through SSH".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err("Host URL must contain only the scheme, hostname, and port".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

pub(crate) fn read(path: &Path) -> Result<Vec<StoredMachine>, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Remote connection store is invalid".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

/// A cross-process lock for a read, merge, write of the store. The app and the
/// `monocode` CLI both rewrite `remote-machines.json`, and the in-process
/// mutex cannot see the other process. Hold it across the whole cycle.
pub(crate) struct StoreFileLock(#[allow(dead_code)] crate::file_lock::FileLock);

pub(crate) fn lock_store_file(path: &Path) -> Result<StoreFileLock, String> {
    let lock_path = path
        .parent()
        .map(|parent| parent.join("remote-machines.lock"))
        .unwrap_or_else(|| "remote-machines.lock".into());
    crate::file_lock::FileLock::acquire(&lock_path).map(StoreFileLock)
}

pub(crate) fn write(path: &Path, machines: &[StoredMachine]) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing connection directory")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = parent.join(format!("remote-machines-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(&serde_json::to_vec(machines).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&temporary, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

/// Hosts split large session syncs into pieces below this cap
/// (`host/sync-transfer.ts`), so it bounds memory without limiting transcripts.
pub(crate) const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug)]
pub(crate) struct RpcFailure {
    pub(crate) status: Option<u16>,
    pub(crate) unreachable: bool,
    pub(crate) message: String,
}

pub(crate) fn rpc_status(
    endpoint: &str,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
) -> Result<Value, RpcFailure> {
    rpc_status_capped(endpoint, token, environment_id, method, params, MAX_RESPONSE_BYTES, None)
}

/// The CLI talks to its own local engine and reads whole transcripts, which
/// can pass the remote-machine cap. This bounds memory without cutting them.
pub(crate) const LOCAL_MAX_RESPONSE_BYTES: u64 = 512 * 1024 * 1024;

/// Model discovery can run a cold harness CLI (Pi has taken 45 s).
/// Secrets checks may need several batches of 15-second 1Password reads.
pub(crate) fn rpc_timeout(method: &str) -> std::time::Duration {
    match method {
        "models.list" | "secrets.check" => std::time::Duration::from_secs(120),
        _ => std::time::Duration::from_secs(30),
    }
}

#[derive(Deserialize)]
struct EngineIdentity {
    pid: u32,
    port: u16,
    #[serde(rename = "enginePublicKey")]
    public_key: String,
}

fn agent_builder(method: &str) -> ureq::AgentBuilder {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(std::time::Duration::from_secs(5))
        .timeout(rpc_timeout(method))
}

// A PID can be reused. Authenticate the listener and allow only one connection
// so a reconnect cannot send the bearer to a new owner.
fn engine_agent(
    endpoint: &str,
    method: &str,
    identity: &EngineIdentity,
    challenge: impl FnOnce(ureq::Request) -> Option<ureq::Response>,
) -> Option<ureq::Agent> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use ring::signature;
    use std::sync::atomic::{AtomicBool, Ordering};
    let port = identity.port;
    if port == 0
        || endpoint != format!("http://127.0.0.1:{port}")
        || identity.public_key.len() != 43
        || !crate::local_engine::engine_pid_alive(identity.pid)
    {
        return None;
    }
    let connected = AtomicBool::new(false);
    let agent = agent_builder(method)
        .resolver(move |_: &str| {
            if connected.swap(true, Ordering::Relaxed) {
                return Err(std::io::ErrorKind::ConnectionAborted.into());
            }
            Ok(vec![std::net::SocketAddr::from(([127, 0, 0, 1], port))])
        })
        .build();
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let request = agent
        .get(&format!("{endpoint}/lifecycle"))
        .set("X-MonoCode-Challenge", &nonce)
        .timeout(std::time::Duration::from_secs(2));
    let response = challenge(request)?;
    if response.status() != 200 {
        return None;
    }
    let mut proof = Vec::new();
    // A 64-byte Ed25519 signature is 86 base64url characters without padding.
    response.into_reader().take(87).read_to_end(&mut proof).ok()?;
    let public_key = URL_SAFE_NO_PAD.decode(&identity.public_key).ok()?;
    let proof = URL_SAFE_NO_PAD.decode(proof).ok()?;
    signature::UnparsedPublicKey::new(&signature::ED25519, public_key)
        .verify(nonce.as_bytes(), &proof)
        .ok()?;
    Some(agent)
}

pub(crate) fn rpc_status_capped(
    endpoint: &str,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
    max_bytes: u64,
    engine_dir: Option<&Path>,
) -> Result<Value, RpcFailure> {
    let agent = match engine_dir {
        Some(dir) => std::fs::read(dir.join("running.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .and_then(|identity| engine_agent(endpoint, method, &identity, |req| req.call().ok()))
            .ok_or_else(|| RpcFailure {
                status: None,
                // An unverified or slow response must not trigger a restart.
                unreachable: false,
                message: "Could not verify the local engine. Restart it and try again.".into(),
            })?,
        None => agent_builder(method).build(),
    };
    let payload = json!({ "version": 1, "environmentId": environment_id, "method": method, "params": params });
    let response = agent
        .post(&format!("{endpoint}/rpc"))
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .send_string(&payload.to_string());
    let response = match response {
        Ok(response) => response,
        Err(ureq::Error::Status(_, response)) => response,
        Err(ureq::Error::Transport(error)) if connection_refused(&error) => {
            return Err(RpcFailure {
                status: None,
                unreachable: true,
                message: "Machine is unreachable. Check the host and SSH tunnel, then reconnect."
                    .into(),
            })
        }
        Err(_) => {
            return Err(RpcFailure {
                status: None,
                unreachable: false,
                message: "The host request did not complete. Retry to confirm its result.".into(),
            })
        }
    };
    let status = response.status();
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| RpcFailure {
            status: Some(status),
            unreachable: false,
            message: e.to_string(),
        })?;
    if bytes.len() as u64 > max_bytes {
        return Err(RpcFailure {
            status: Some(status),
            unreachable: false,
            message: "Host response is too large".into(),
        });
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| RpcFailure {
        status: Some(status),
        unreachable: false,
        message: "Invalid host response".into(),
    })?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        return Err(RpcFailure {
            status: Some(status),
            unreachable: false,
            message: format!("Host rejected request: {error}"),
        });
    }
    if status != 200 {
        return Err(RpcFailure {
            status: Some(status),
            unreachable: false,
            message: format!("Host returned HTTP {status}"),
        });
    }
    value.get("result").cloned().ok_or_else(|| RpcFailure {
        status: Some(status),
        unreachable: false,
        message: "Invalid host response".into(),
    })
}

fn rpc(
    endpoint: &str,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    rpc_status(endpoint, token, environment_id, method, params).map_err(|error| error.message)
}

// Only a refused connection proves the local forwarding listener is gone.
// A slow request or an interrupted response says nothing about SSH health.
fn connection_refused(error: &ureq::Transport) -> bool {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(error) = source {
        if error
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::ConnectionRefused)
        {
            return true;
        }
        source = error.source();
    }
    false
}

pub(crate) fn store_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("remote-machines.json"))
}

#[tauri::command(async)]
pub fn remote_host_build(
    app: AppHandle,
    platform: Option<String>,
) -> Result<remote_ssh::HostBuild, String> {
    if platform.as_deref().is_some_and(|name| name != "unix") {
        return Err("Only Unix hosts use the bundled engine.".into());
    }
    static BUILD: OnceLock<remote_ssh::HostBuild> = OnceLock::new();
    Ok(BUILD
        .get_or_init(|| remote_ssh::unix_host_build(app.path().resource_dir().ok().as_deref()))
        .clone())
}

#[tauri::command(async)]
pub fn remote_machines(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
) -> Result<Vec<Machine>, String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    Ok(read(&store_path(&app)?)?
        .iter()
        .map(StoredMachine::public)
        .collect())
}

#[tauri::command(async)]
pub fn remote_connect(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    name: String,
    url: String,
    token: String,
) -> Result<Machine, String> {
    let endpoint = endpoint(&url)?;
    let token = token.trim().to_string();
    if token.len() != 43
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Enter the device token issued by monocode-host pair".into());
    }
    let descriptor = rpc(&endpoint, &token, None, "environment.describe", json!({}))?;
    if descriptor.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
        return Err("This host uses an incompatible protocol version".into());
    }
    let environment_id = descriptor
        .get("environmentId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("Host identity is missing")?
        .to_string();
    let name = if name.trim().is_empty() {
        descriptor
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Remote machine")
            .to_string()
    } else {
        name.trim().chars().take(100).collect()
    };
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(&app)?;
    let _file_lock = lock_store_file(&path)?;
    let mut machines = read(&path)?;
    let existing = machines.iter().find(|m| m.environment_id == environment_id);
    let id = existing
        .map(|m| m.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let machine = StoredMachine {
        id: id.clone(),
        name,
        endpoint,
        environment_id,
        token,
        ssh: existing.and_then(|m| m.ssh.clone()),
    };
    machines.retain(|m| m.id != id);
    machines.push(machine.clone());
    write(&path, &machines)?;
    Ok(machine.public())
}

/// Forget every saved machine `drop` matches and close its tunnel.
/// Returns the removed machine ids. Used when a cloud server is deleted.
pub(crate) fn forget_machines(
    app: &AppHandle,
    drop: impl Fn(&SshTarget) -> bool,
) -> Result<Vec<String>, String> {
    let state = app.state::<RemoteConnections>();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(app)?;
    let _file_lock = lock_store_file(&path)?;
    let mut machines = read(&path)?;
    let removed: Vec<String> = machines
        .iter()
        .filter(|m| m.ssh.as_ref().is_some_and(&drop))
        .map(|m| m.id.clone())
        .collect();
    if removed.is_empty() {
        return Ok(removed);
    }
    machines.retain(|m| !removed.contains(&m.id));
    write(&path, &machines)?;
    for id in &removed {
        state.tunnels.remove(id);
    }
    Ok(removed)
}

/// Saved SSH targets by machine id, for the cloud list.
pub(crate) fn ssh_targets(app: &AppHandle) -> Result<Vec<(String, SshTarget)>, String> {
    let state = app.state::<RemoteConnections>();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    Ok(read(&store_path(app)?)?
        .into_iter()
        .filter_map(|m| m.ssh.map(|ssh| (m.id, ssh)))
        .collect())
}

#[tauri::command(async)]
pub fn remote_disconnect(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    machine_id: String,
) -> Result<(), String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(&app)?;
    let _file_lock = lock_store_file(&path)?;
    let mut machines = read(&path)?;
    machines.retain(|m| m.id != machine_id);
    write(&path, &machines)?;
    state.tunnels.remove(&machine_id);
    Ok(())
}

#[tauri::command(async)]
pub fn remote_request(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    machine_id: String,
    method: String,
    params: Value,
) -> Result<Value, String> {
    if !supported_remote_method(&method) {
        return Err("Unsupported remote operation".into());
    }
    let machine = state.machine(&app, &machine_id)?;
    let tunnel_lease = if let Some(target) = &machine.ssh {
        if predates_own_identity(target) {
            return Err(remote_ssh::MOVE_TO_NEXT_ENGINE.into());
        }
        Some(state.tunnels.endpoint(&machine.id, target)?)
    } else {
        None
    };
    let mut active_machine = machine;
    let first_endpoint = tunnel_lease
        .as_ref()
        .map(|lease| lease.endpoint.as_str())
        .unwrap_or(&active_machine.endpoint);
    let engine_dir = if active_machine.id == crate::local_engine::LOCAL_ENGINE_MACHINE_ID {
        Some(app.path().app_data_dir().map_err(|e| e.to_string())?.join("engine"))
    } else {
        None
    };
    let mut response = rpc_status_capped(
        first_endpoint,
        &active_machine.token,
        Some(&active_machine.environment_id),
        &method,
        params.clone(),
        MAX_RESPONSE_BYTES,
        engine_dir.as_deref(),
    );
    if active_machine.id == crate::local_engine::LOCAL_ENGINE_MACHINE_ID
        && tunnel_lease.is_none()
        && response
            .as_ref()
            .err()
            .is_some_and(|error| matches!(error.status, Some(401 | 403)))
    {
        if let Ok(repaired) = crate::local_engine::repair_credential(&app, &state, first_endpoint) {
            active_machine = repaired;
            response = rpc_status_capped(
                &active_machine.endpoint,
                &active_machine.token,
                Some(&active_machine.environment_id),
                &method,
                params,
                MAX_RESPONSE_BYTES,
                engine_dir.as_deref(),
            );
        }
    }
    if response.as_ref().err().is_some_and(|error| error.unreachable) {
        if let Some(lease) = &tunnel_lease {
            state.tunnels.invalidate(&active_machine.id, lease);
        }
    }
    let result = response.map_err(|error| error.message)?;
    if method == "environment.describe"
        && result.get("environmentId").and_then(Value::as_str)
            != Some(active_machine.environment_id.as_str())
    {
        return Err("Host identity changed. Add this machine again before continuing.".into());
    }
    Ok(result)
}

fn supported_remote_method(method: &str) -> bool {
    matches!(
        method,
        "environment.describe"
            | "secrets.list"
            | "secrets.check"
            | "secrets.set"
            | "secrets.remove"
            | "projects.list"
            | "projects.browse"
            | "projects.open"
            | "models.list"
            | "sessions.list"
            | "sessions.update"
            | "sessions.delete"
            | "sync.get"
            | "sync.put"
            | "sessions.sync"
            | "sessions.syncChunk"
            | "sessions.watch"
            | "node.publish"
            | "node.commands"
            | "node.ack"
            | "phones.get"
            | "phones.setup"
            | "phones.code"
            | "phones.used"
            | "phones.cancel"
            | "phones.remove"
            | "phones.allow"
            | "phones.offer"
            | "phones.checked"
            | "phones.removed"
            | "accounts.list"
            | "commands.dispatch"
            | "attachments.upload"
            | "attachments.read"
            | "devices.revokeSelf"
            | "git.diff"
            | "git.branches"
            | "git.switch"
            | "git.createBranch"
            | "git.worktrees"
            | "git.worktreeCreate"
            | "files.read"
            | "files.list"
            | "files.index"
            | "workspace.run"
            | "files.search"
            | "files.searchContent"
            | "files.create"
            | "files.write"
            | "git.index"
            | "git.fileDiff"
            | "git.action"
    )
}

/// Connections saved before Next had its own folder and port point at the old engine.
fn predates_own_identity(target: &SshTarget) -> bool {
    !target.uses_next_engine()
}

const OP_TOKEN_EXISTS: &str =
    "This machine already has a 1Password token. Choose Replace to swap it.";
const OP_CLI_MISSING: &str =
    "This machine has no 1Password CLI (op). Install it there first, then try again.";
const OP_SSH_FAILED: &str =
    "Could not install 1Password access over SSH. Check the connection and try again.";

fn op_grant_target(ssh: Option<&SshTarget>, days: u8) -> Result<&SshTarget, String> {
    if !matches!(days, 1 | 7 | 30) {
        return Err("Choose 1, 7 or 30 days for 1Password access.".into());
    }
    let target = ssh.ok_or("This connection does not use SSH")?;
    if predates_own_identity(target) || target.remote_port == 3774 {
        return Err(remote_ssh::MOVE_TO_NEXT_ENGINE.into());
    }
    remote_ssh::validate_target(&target.target, target.port)?;
    Ok(target)
}

fn op_account_name(machine: &str, date: time::Date) -> String {
    let mut slug = machine
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .to_ascii_lowercase();
    slug.truncate(40);
    if slug.is_empty() {
        slug.push_str("machine");
    }
    let date = date.to_string().replace('-', "");
    format!("monocode-{}-{date}", slug.trim_end_matches('-'))
}

fn op_token<'a>(success: bool, stdout: &'a [u8], stderr: &[u8]) -> Result<&'a str, String> {
    if !success {
        let error = String::from_utf8_lossy(stderr);
        let line = error.lines().next().unwrap_or_default();
        // Even an unexpected diagnostic echoing a token must be safe for the UI.
        let message = line.split_once("ops_").map_or(line, |(prefix, _)| prefix);
        return Err(format!(
            "1Password: {}",
            message.chars().take(200).collect::<String>()
        ));
    }
    std::str::from_utf8(stdout)
        .ok()
        .map(str::trim)
        .filter(|token| {
            token.starts_with("ops_")
                && !token.contains('\0')
                && !token.contains(char::is_whitespace)
        })
        .ok_or_else(|| "1Password did not return a service account token".into())
}

fn install_op_token(mut op: Command, mut ssh: Command) -> Result<(), String> {
    let mut output = op
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Could not start the 1Password CLI: {e}"))?;
    let transfer =
        op_token(output.status.success(), &output.stdout, &output.stderr).and_then(|token| {
            let mut child = ssh
                .spawn()
                .map_err(|e| format!("Could not start OpenSSH: {e}"))?;
            // Drop the pipe before waiting. An early exit (17) can break the write.
            let written = child.stdin.take().unwrap().write_all(token.as_bytes());
            Ok((child, written))
        });
    // The token was borrowed directly from stdout. Wipe it on every result path.
    output.stdout.fill(0);
    output.stderr.fill(0);
    std::hint::black_box(&output);
    let (mut child, written) = transfer?;
    match child.wait().ok().and_then(|status| status.code()) {
        Some(0) if written.is_ok() => Ok(()),
        Some(17) => Err(OP_TOKEN_EXISTS.into()),
        _ => Err(OP_SSH_FAILED.into()),
    }
}

#[tauri::command(async)]
pub fn remote_op_grant(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    machine_id: String,
    days: u8,
    replace: bool,
) -> Result<Value, String> {
    let _slot = state.setup_slot()?;
    let machine = state.machine(&app, &machine_id)?;
    let target = op_grant_target(machine.ssh.as_ref(), days)?;
    let name = op_account_name(&machine.name, time::OffsetDateTime::now_utc().date());
    let binary = if cfg!(debug_assertions) {
        std::env::var_os("MONOCODE_OP_BIN").map(std::path::PathBuf::from)
    } else {
        None
    }
    .or_else(|| crate::harness::resolve_gui_binary("op"))
    .unwrap_or_else(|| "op".into());
    let mut op = Command::new(binary);
    op.env_remove("OP_SERVICE_ACCOUNT_TOKEN").args([
        "service-account",
        "create",
        &name,
        "--expires-in",
        &format!("{days}d"),
        "--vault",
        "Agents:read_items",
        "--raw",
    ]);
    // Ask first, so a machine that already has a token does not get an
    // account created for nothing. The 1Password CLI cannot delete one.
    let code = remote_ssh::op_precheck(target, replace)
        .status()
        .ok()
        .and_then(|status| status.code());
    match code {
        Some(0) => {}
        Some(17) => return Err(OP_TOKEN_EXISTS.into()),
        Some(18) => return Err(OP_CLI_MISSING.into()),
        _ => return Err(OP_SSH_FAILED.into()),
    }
    install_op_token(op, remote_ssh::op_install(target, replace)).map_err(|error| {
        if error.starts_with("1Password") {
            error
        } else {
            format!(
                "{error} The 1Password service account {name} was created but not installed; it expires on its own in {days} days, or delete it in 1Password."
            )
        }
    })?;
    Ok(json!({ "name": name, "expiresInDays": days }))
}

fn reported_port(output: &str, what: &str) -> Result<u16, String> {
    let info: Value = serde_json::from_str(output.lines().last().unwrap_or(""))
        .map_err(|_| format!("{what} returned an invalid response"))?;
    info.get("port")
        .and_then(Value::as_u64)
        .and_then(|v| u16::try_from(v).ok())
        .filter(|p| *p > 0)
        .ok_or_else(|| "Host did not report a valid port".to_string())
}

fn paired_credentials(output: &str) -> Result<(String, String), String> {
    let pair: Value = serde_json::from_str(output.lines().last().unwrap_or(""))
        .map_err(|_| "Host pairing returned an invalid response")?;
    let token = pair
        .get("token")
        .and_then(Value::as_str)
        .filter(|s| {
            s.len() == 43
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
        .ok_or("Host returned an invalid device credential")?
        .to_string();
    let environment_id = pair
        .get("environmentId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("Host identity is missing")?
        .to_string();
    Ok((environment_id, token))
}

/// Runs an install script for the Next engine on the machine, then pairs this desktop with it.
/// Returns the host's environment id and this desktop's new credential.
fn install_and_pair(
    target: &mut SshTarget,
    platform: remote_ssh::HostPlatform,
    script: String,
    job: &Arc<Job>,
    askpass: &crate::ssh_askpass::Askpass,
) -> Result<(String, String), String> {
    let output = remote_ssh::run_script(target, platform, script, job, askpass)?;
    target.remote_port = reported_port(&output, "Host setup")?;
    target.engine = Some(remote_ssh::NEXT_ENGINE.into());
    job.message("Pairing this desktop with the host…");
    let pair = remote_ssh::run_script(
        target,
        platform,
        remote_ssh::pairing_script(platform, &remote_ssh::device_name()),
        job,
        askpass,
    )?;
    paired_credentials(&pair)
}

/// Saves a machine that just connected. A machine already saved for the same engine keeps its id
/// and entry. The entry this connection came from is replaced, so a machine moved to the new
/// engine leaves no entry pointing at the old one. Returns the saved machine and any dropped id.
fn save_connected(
    machines: &mut Vec<StoredMachine>,
    mut machine: StoredMachine,
) -> (StoredMachine, Option<String>) {
    let original = machine.id.clone();
    if let Some(old) = machines
        .iter()
        .find(|m| m.environment_id == machine.environment_id)
    {
        machine.id = old.id.clone();
    }
    machines.retain(|m| m.id != machine.id && m.id != original);
    machines.push(machine.clone());
    let dropped = (original != machine.id).then_some(original);
    (machine, dropped)
}

/// A job that began from a saved machine must not bring it back, credential and all, after
/// someone removed it while the job ran. `known` is that machine's id; a new machine has none.
fn still_saved(machines: &[StoredMachine], known: Option<&str>) -> Result<(), String> {
    match known {
        Some(id) if !machines.iter().any(|machine| machine.id == id) => Err(
            "This machine was removed while it was being set up, so it was not saved again.".into(),
        ),
        _ => Ok(()),
    }
}

/// What the app's own work is told when it has to give way.
const UPKEEP_BUSY: &str = "Another machine is being looked after. Try again shortly.";

/// How long a person's setup lets the app's own stopped work tidy up before going ahead.
const UPKEEP_STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Waits until the stopped `upkeep` has let go on this desktop. Its script on the machine is not
/// stopped with it and runs to the end; the setup that follows waits its turn there, behind the
/// machine's own lock (`LOCK_WAIT` in the installer).
fn wait_for_upkeep(job: &Job, upkeep: &[Arc<Job>], limit: std::time::Duration) {
    if upkeep.iter().all(|other| other.view().done) {
        return;
    }
    job.message("Stopping the automatic upkeep first…");
    let deadline = std::time::Instant::now() + limit;
    while upkeep.iter().any(|other| !other.view().done)
        && std::time::Instant::now() < deadline
        && !job.cancelled.load(std::sync::atomic::Ordering::Relaxed)
    {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    job.message("Connecting to SSH and setting up MonoCode Host…");
}

/// Runs on the setup thread and returns the SSH target to connect to.
pub(crate) type PrepareRun = Box<dyn FnOnce(&Arc<Job>) -> Result<SshTarget, String> + Send>;

/// Gets the setup error; an error it returns is shown after it.
pub(crate) type PrepareCleanup = Box<dyn FnOnce(&str) -> Result<(), String> + Send>;

/// Work that runs inside an SSH setup job before it connects, such as
/// creating a cloud server. It returns the target to connect to. When the
/// rest of the setup fails, `on_failure` gets the error and may clean up;
/// an error it returns is added to the job's error, so the user sees it.
pub(crate) struct PrepareTarget {
    pub(crate) run: PrepareRun,
    pub(crate) on_failure: PrepareCleanup,
}

/// `start_ssh_job` with an optional `PrepareTarget` step first.
pub(crate) fn start_ssh_job_prepared(
    app: AppHandle,
    target: SshTarget,
    name: String,
    existing: Option<StoredMachine>,
    upgrade: bool,
    prepare: Option<PrepareTarget>,
) -> Result<String, String> {
    start_ssh_job(app, target, name, existing, upgrade, Job::new(), prepare)
}

/// Whether a failed step says the installer left the machine's engine running: turns were
/// running on it, or it could not say whether any were.
fn left_busy(error: String) -> String {
    // Without the login banner and whatever else the machine printed around it.
    if error.contains(&format!("{}:", remote_ssh::HOST_BUSY)) {
        format!(
            "{}: chats are running on this machine, so it was not updated.",
            remote_ssh::HOST_BUSY
        )
    } else if error.contains(&format!("{}:", remote_ssh::HOST_UNSURE)) {
        format!(
            "{}: this machine could not say whether chats are running, so it was not updated.",
            remote_ssh::HOST_UNSURE
        )
    } else {
        error
    }
}

/// Connects over SSH on a thread of its own and returns the id to poll. A quiet `job` asks
/// nothing: it uses the keys this desktop already has, and an update it runs waits for turns.
fn start_ssh_job(
    app: AppHandle,
    target: SshTarget,
    name: String,
    existing: Option<StoredMachine>,
    upgrade: bool,
    job: Arc<Job>,
    prepare: Option<PrepareTarget>,
) -> Result<String, String> {
    let id = job.view().id;
    let upkeep = {
        let state = app.state::<RemoteConnections>();
        let _slot = state.slot(job.quiet)?;
        let mut jobs = state
            .jobs
            .lock()
            .map_err(|_| "Connection setup is unavailable")?;
        RemoteConnections::admit(&mut jobs, &job)?
    };
    // An engine that was set up before and is only being reached again may have stopped.
    let restartable = existing.is_some() && !upgrade;
    let known = existing.as_ref().map(|machine| machine.id.clone());
    std::thread::spawn(move || {
        let (run, on_failure) = match prepare {
            Some(prepare) => (Some(prepare.run), Some(prepare.on_failure)),
            None => (None, None),
        };
        let prepared = (|| -> Result<(StoredMachine, Tunnel), String> {
            wait_for_upkeep(&job, &upkeep, UPKEEP_STOP_WAIT);
            let mut target = match run {
                Some(run) => run(&job)?,
                None => target,
            };
            let askpass = job.askpass()?;
            let mut machine = if let Some(mut existing) = existing {
                if upgrade && predates_own_identity(&target) {
                    // Saved before Next had its own folder and port: the host it points at is
                    // the old engine, and this credential is from its database. Install Next
                    // beside it (forcing any older Next install up to this build) and pair again.
                    let platform = remote_ssh::detect_platform(&target, &job, &askpass)?;
                    job.message("Installing the new MonoCode engine beside the old one…");
                    target.remote_port = remote_ssh::DEFAULT_PORT;
                    let script = remote_ssh::upgrade_script(
                        platform,
                        remote_ssh::DEFAULT_PORT,
                        app.path().resource_dir().ok().as_deref(),
                        false,
                    )?;
                    let (environment_id, token) =
                        install_and_pair(&mut target, platform, script, &job, &askpass)?;
                    existing.environment_id = environment_id;
                    existing.token = token;
                    existing.ssh = Some(target.clone());
                } else if upgrade {
                    let platform = remote_ssh::detect_platform(&target, &job, &askpass)?;
                    job.message("Updating MonoCode Host on the machine…");
                    let output = remote_ssh::run_script(
                        &target,
                        platform,
                        remote_ssh::upgrade_script(
                            platform,
                            target.remote_port,
                            app.path().resource_dir().ok().as_deref(),
                            job.quiet,
                        )?,
                        &job,
                        &askpass,
                    )
                    .map_err(left_busy)?;
                    target.remote_port = reported_port(&output, "Host update")?;
                    existing.ssh = Some(target.clone());
                } else {
                    job.message("Reconnecting to the machine…");
                }
                existing
            } else {
                let platform = remote_ssh::detect_platform(&target, &job, &askpass)?;
                job.message("Installing or starting MonoCode Host…");
                let script = remote_ssh::bootstrap_script(
                    platform,
                    app.path().resource_dir().ok().as_deref(),
                )?;
                let (environment_id, token) =
                    install_and_pair(&mut target, platform, script, &job, &askpass)?;
                StoredMachine {
                    id: uuid::Uuid::new_v4().to_string(),
                    name,
                    endpoint: format!("ssh://{}", target.target),
                    environment_id,
                    token,
                    ssh: Some(target.clone()),
                }
            };
            job.message("Opening the secure connection…");
            // Without the helper SSH runs in batch mode: it gets in with its keys or fails.
            let ask = (!job.quiet).then_some(&askpass);
            let describe = |tunnel: &Tunnel, machine: &StoredMachine| {
                rpc_status(
                    &format!("http://127.0.0.1:{}", tunnel.port),
                    &machine.token,
                    Some(&machine.environment_id),
                    "environment.describe",
                    json!({}),
                )
            };
            let mut tunnel = Tunnel::start(&target, Some(&job), ask)?;
            let descriptor = match describe(&tunnel, &machine) {
                Ok(descriptor) => descriptor,
                // SSH got in and nothing answered behind it: the engine is not running, as
                // after a restart of a machine that does not start it by itself.
                Err(failure) if restartable && failure.status.is_none() => {
                    drop(tunnel);
                    let platform = remote_ssh::detect_platform(&target, &job, &askpass)?;
                    job.message("Starting MonoCode Host on the machine…");
                    let output = remote_ssh::run_script(
                        &target,
                        platform,
                        remote_ssh::start_script(platform, target.remote_port, job.quiet),
                        &job,
                        &askpass,
                    )?;
                    target.remote_port = reported_port(&output, "Host start")?;
                    machine.ssh = Some(target.clone());
                    job.message("Opening the secure connection…");
                    tunnel = Tunnel::start(&target, Some(&job), ask)?;
                    describe(&tunnel, &machine).map_err(|failure| failure.message)?
                }
                Err(failure) => return Err(failure.message),
            };
            if descriptor.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
                return Err("This host uses an incompatible protocol version".into());
            }
            if descriptor.get("environmentId").and_then(Value::as_str)
                != Some(&machine.environment_id)
            {
                return Err(
                    "Host identity changed. Remove this connection and add the machine again."
                        .into(),
                );
            }
            if upgrade {
                let capabilities = descriptor.get("capabilities").and_then(Value::as_array);
                let supports = |name: &str| {
                    capabilities.is_some_and(|entries| {
                        entries.iter().any(|entry| entry.as_str() == Some(name))
                    })
                };
                if !supports("git.index")
                    || !supports("files.list")
                    || !supports("files.create")
                    || !supports("files.searchContent")
                {
                    return Err("The installed host package still lacks Explorer and Changes. Install a newer MonoCode release with updated host packages.".into());
                }
            }
            if machine.name.trim().is_empty() {
                machine.name = descriptor
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(&target.target)
                    .chars()
                    .take(100)
                    .collect();
            }
            Ok((machine, tunnel))
        })();
        // A cancel up to the moment the machine is saved still rolls back, and
        // the job reports done only after the rollback (deleting a cloud
        // server) has finished.
        let result = prepared.and_then(|(machine, tunnel)| {
            job.try_complete(|| {
                let state = app.state::<RemoteConnections>();
                let _guard = state
                    .store
                    .lock()
                    .map_err(|_| "Connection store is locked")?;
                let path = store_path(&app)?;
                let _file_lock = lock_store_file(&path)?;
                let mut machines = read(&path)?;
                still_saved(&machines, known.as_deref())?;
                let (machine, dropped) = save_connected(&mut machines, machine);
                write(&path, &machines)?;
                if let Some(id) = dropped {
                    state.tunnels.remove(&id);
                }
                state.tunnels.insert(machine.id.clone(), tunnel);
                Ok(machine.public())
            })
        });
        if let Err(mut error) = result {
            if let Some(cleanup) = on_failure {
                job.message("Setup failed. Cleaning up…");
                if let Err(cleanup_error) = cleanup(&error) {
                    error = format!("{error} {cleanup_error}");
                }
            }
            job.fail(error);
        }
    });
    Ok(id)
}

#[tauri::command(async)]
pub fn remote_ssh_begin(
    app: AppHandle,
    target: String,
    name: String,
    port: Option<u16>,
) -> Result<String, String> {
    let target = remote_ssh::validate_target(&target, port)?;
    start_ssh_job(
        app,
        SshTarget {
            target,
            port,
            remote_port: remote_ssh::DEFAULT_PORT,
            engine: None,
            identity: None,
        },
        name.trim().chars().take(100).collect(),
        None,
        false,
        Job::new(),
        None,
    )
}

#[tauri::command(async)]
pub fn remote_ssh_reconnect(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    machine_id: String,
    upgrade: Option<bool>,
    quiet: Option<bool>,
) -> Result<String, String> {
    let machine = state.machine(&app, &machine_id)?;
    let target = machine
        .ssh
        .clone()
        .ok_or("This connection does not use SSH")?;
    let (upgrade, quiet) = (upgrade.unwrap_or(false), quiet.unwrap_or(false));
    // Moving to the new engine pairs the machine again, which a person has to choose.
    if (quiet || !upgrade) && predates_own_identity(&target) {
        return Err(remote_ssh::MOVE_TO_NEXT_ENGINE.into());
    }
    let job = if quiet { Job::quiet() } else { Job::new() };
    start_ssh_job(
        app,
        target,
        machine.name.clone(),
        Some(machine),
        upgrade,
        job,
        None,
    )
}

#[tauri::command]
pub fn remote_ssh_poll(
    state: State<'_, RemoteConnections>,
    job_id: String,
) -> Result<JobView, String> {
    Ok(state.job(&job_id)?.view())
}

#[tauri::command]
pub fn remote_ssh_answer(
    state: State<'_, RemoteConnections>,
    job_id: String,
    prompt_id: String,
    answer: String,
) -> Result<(), String> {
    state.job(&job_id)?.answer(&prompt_id, answer)
}

#[tauri::command]
pub fn remote_ssh_cancel(
    state: State<'_, RemoteConnections>,
    job_id: String,
) -> Result<(), String> {
    state.job(&job_id)?.cancel();
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_setup_someone_started_goes_before_the_apps_own_upkeep() {
        let state = super::RemoteConnections::default();
        let add = |job: std::sync::Arc<super::Job>| {
            state
                .jobs
                .lock()
                .unwrap()
                .insert(job.view().id, job.clone());
            job
        };
        let upkeep = add(super::Job::quiet());
        // Upkeep never keeps a person from starting, and they are not told about it.
        assert!(state.slot(false).is_ok());
        assert!(state.slot(true).unwrap_err().contains("looked after"));
        // Their setup stops it, and waits until it has cleaned up.
        let stopped = super::RemoteConnections::stop_upkeep(&state.jobs.lock().unwrap());
        assert_eq!(stopped.len(), 1);
        assert!(upkeep.cancelled.load(std::sync::atomic::Ordering::Relaxed));
        let own = add(super::Job::new());
        let started = std::time::Instant::now();
        let ending = upkeep.clone();
        let cleanup = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            ending.fail("Connection cancelled".into());
        });
        super::wait_for_upkeep(&own, &stopped, std::time::Duration::from_secs(10));
        assert!(upkeep.view().done);
        assert!(started.elapsed() >= std::time::Duration::from_millis(100));
        cleanup.join().unwrap();
        // One that never ends does not hold the person up for good.
        let hung = [super::Job::quiet()];
        super::wait_for_upkeep(&own, &hung, std::time::Duration::from_millis(100));
        assert!(!hung[0].view().done);
        // While theirs runs, upkeep does not start, and neither does a second setup.
        assert!(state.slot(false).unwrap_err().contains("Finish or cancel"));
        assert!(state.slot(true).unwrap_err().contains("looked after"));
        // Nor while they are in the middle of starting one, or of a grant.
        own.fail("over".into());
        let starting = state.setup_slot().unwrap();
        assert!(state.slot(true).unwrap_err().contains("looked after"));
        drop(starting);
        assert!(state.slot(true).is_ok());
        assert!(state.setup_slot().is_ok());
        // Nothing left to stop: finished upkeep is not touched.
        assert!(super::RemoteConnections::stop_upkeep(&state.jobs.lock().unwrap()).is_empty());
    }

    #[test]
    fn a_persons_setup_and_upkeep_never_both_get_in() {
        let state = super::RemoteConnections::default();
        let mut jobs = state.jobs.lock().unwrap();
        let admit = super::RemoteConnections::admit;
        // Upkeep that found the slot free just before a person's setup got in still gives way.
        let theirs = super::Job::new();
        assert!(admit(&mut jobs, &theirs).unwrap().is_empty());
        let late = super::Job::quiet();
        let refused = admit(&mut jobs, &late).err().unwrap();
        assert!(refused.contains("looked after"));
        assert!(!jobs.contains_key(&late.view().id));
        // And upkeep that got in first is stopped by the setup that follows it.
        theirs.fail("over".into());
        let first = super::Job::quiet();
        assert!(admit(&mut jobs, &first).unwrap().is_empty());
        let next = super::Job::new();
        assert_eq!(admit(&mut jobs, &next).unwrap().len(), 1);
        assert!(first.cancelled.load(std::sync::atomic::Ordering::Relaxed));
        assert!(jobs.contains_key(&next.view().id));
    }

    #[test]
    fn a_busy_machine_is_reported_without_what_else_it_printed() {
        let busy = super::left_busy(
            "SSH setup failed: Welcome to Ubuntu\nMONOCODE_HOST_BUSY: chats are running".into(),
        );
        assert!(busy.starts_with(super::remote_ssh::HOST_BUSY));
        assert!(!busy.contains("Ubuntu"));
        let unsure = super::left_busy(
            "SSH setup failed: Welcome to Ubuntu\nMONOCODE_HOST_UNSURE: this machine could not say"
                .into(),
        );
        assert!(unsure.starts_with(super::remote_ssh::HOST_UNSURE));
        assert!(!unsure.contains("Ubuntu") && !unsure.contains(super::remote_ssh::HOST_BUSY));
        let other = "SSH setup failed: no route to host";
        assert_eq!(super::left_busy(other.into()), other);
    }

    #[test]
    fn only_connections_paired_with_next_skip_the_move() {
        let target = |remote_port, engine: Option<&str>| super::SshTarget {
            target: "pi".into(),
            port: None,
            remote_port,
            engine: engine.map(Into::into),
            identity: None,
        };
        assert!(super::predates_own_identity(&target(3774, None)));
        // Saved before the marker existed, even on the Next port.
        assert!(super::predates_own_identity(&target(3775, None)));
        // A custom port is still Next.
        assert!(!super::predates_own_identity(&target(4321, Some("next"))));
        let saved: super::SshTarget =
            serde_json::from_str(r#"{"target":"pi","port":null,"remotePort":3774}"#).unwrap();
        assert!(super::predates_own_identity(&saved));
        let json = serde_json::to_string(&target(3775, Some("next"))).unwrap();
        assert!(json.contains(r#""engine":"next""#));
    }

    #[test]
    fn moving_a_machine_replaces_its_old_entry() {
        let machine = |id: &str, env: &str| super::StoredMachine {
            id: id.into(),
            name: id.into(),
            endpoint: "ssh://pi".into(),
            environment_id: env.into(),
            token: "t".into(),
            ssh: None,
        };
        let ids = |machines: &[super::StoredMachine]| {
            machines.iter().map(|m| m.id.clone()).collect::<Vec<_>>()
        };

        // Moved to a fresh engine: same id, new identity, one entry.
        let mut machines = vec![machine("legacy", "old-env"), machine("mac", "mac-env")];
        let (saved, dropped) = super::save_connected(&mut machines, machine("legacy", "next-env"));
        assert_eq!((saved.id.as_str(), dropped), ("legacy", None));
        assert_eq!(ids(&machines), ["mac", "legacy"]);
        assert_eq!(machines[1].environment_id, "next-env");

        // Moved onto an engine already saved separately: keep that entry, drop the old one.
        let mut machines = vec![machine("legacy", "old-env"), machine("next", "next-env")];
        let (saved, dropped) = super::save_connected(&mut machines, machine("legacy", "next-env"));
        assert_eq!(
            (saved.id.as_str(), dropped.as_deref()),
            ("next", Some("legacy"))
        );
        assert_eq!(ids(&machines), ["next"]);

        // Adding a machine that is already saved updates it in place.
        let mut machines = vec![machine("next", "next-env")];
        let (saved, _) = super::save_connected(&mut machines, machine("fresh-id", "next-env"));
        assert_eq!(saved.id, "next");
        assert_eq!(ids(&machines), ["next"]);

        // A job that began from a saved machine stops at one removed while it ran.
        let machines = vec![machine("mac", "mac-env")];
        assert_eq!(super::still_saved(&machines, Some("mac")), Ok(()));
        assert_eq!(super::still_saved(&machines, None), Ok(()));
        let gone = super::still_saved(&machines, Some("legacy")).unwrap_err();
        assert!(gone.contains("removed while it was being set up"), "{gone}");
    }

    #[test]
    fn host_setup_output_must_end_with_a_usable_port() {
        assert_eq!(
            super::reported_port("log line\n{\"port\":3775,\"pid\":9}", "Host setup"),
            Ok(3775)
        );
        assert_eq!(
            super::reported_port("{\"port\":0}", "Host setup"),
            Err("Host did not report a valid port".into())
        );
        assert_eq!(
            super::reported_port("not json", "Host update"),
            Err("Host update returned an invalid response".into())
        );
    }

    #[test]
    fn pairing_output_must_carry_a_well_formed_credential_and_identity() {
        let token = "a".repeat(43);
        let ok = format!("{{\"token\":\"{token}\",\"environmentId\":\"env-1\"}}");
        assert_eq!(
            super::paired_credentials(&ok),
            Ok(("env-1".to_string(), token.clone()))
        );
        let short = "{\"token\":\"abc\",\"environmentId\":\"env-1\"}";
        assert_eq!(
            super::paired_credentials(short),
            Err("Host returned an invalid device credential".into())
        );
        let no_id = format!("{{\"token\":\"{token}\",\"environmentId\":\"\"}}");
        assert_eq!(
            super::paired_credentials(&no_id),
            Err("Host identity is missing".into())
        );
    }

    #[test]
    fn local_engine_rejects_an_unrelated_listener_before_authorization() {
        let endpoint = "http://127.0.0.1:3210";
        let identity = EngineIdentity {
            port: 3210,
            pid: std::process::id(),
            public_key: "A".repeat(43),
        };
        for status in [401, 403, 200] {
            let mut challenged = false;
            let agent = engine_agent(endpoint, "sessions.list", &identity, |request| {
                challenged = true;
                assert!(request.header("Authorization").is_none());
                assert_eq!(request.header("X-MonoCode-Challenge").unwrap().len(), 32);
                ureq::Response::new(status, "test", &"0".repeat(32)).ok()
            });
            assert!(challenged);
            assert!(agent.is_none());
        }
    }

    #[test]
    fn local_engine_requires_a_fresh_signature_even_for_a_live_pid() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        use ring::signature::{Ed25519KeyPair, KeyPair};
        let key = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(key.as_ref()).unwrap();
        let endpoint = "http://127.0.0.1:3210";
        let identity = EngineIdentity {
            port: 3210,
            pid: std::process::id(),
            public_key: URL_SAFE_NO_PAD.encode(key.public_key().as_ref()),
        };
        let mut proof = String::new();
        let agent = engine_agent(endpoint, "environment.describe", &identity, |request| {
            let nonce = request.header("X-MonoCode-Challenge").unwrap();
            proof = URL_SAFE_NO_PAD.encode(key.sign(nonce.as_bytes()).as_ref());
            ureq::Response::new(200, "OK", &proof).ok()
        });
        assert!(agent.is_some());
        let replay = engine_agent(endpoint, "environment.describe", &identity, |_| {
            ureq::Response::new(200, "OK", &proof).ok()
        });
        assert!(replay.is_none());
    }

    #[test]
    fn the_response_cap_is_a_parameter() {
        use std::io::{Read, Write};
        let serve = |body: String| {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                // Closing with part of the request unread would reset the connection and lose the answer.
                let _ = stream.shutdown(std::net::Shutdown::Write);
                while stream.read(&mut buffer).is_ok_and(|read| read > 0) {}
            });
            url
        };
        let body = json!({ "result": { "pad": "x".repeat(2000) } }).to_string();
        let small = rpc_status_capped(&serve(body.clone()), "t", None, "m", json!({}), 1000, None);
        assert!(small.unwrap_err().message.contains("too large"));
        let big = rpc_status_capped(&serve(body), "t", None, "m", json!({}), 10_000, None).unwrap();
        assert_eq!(big["pad"].as_str().unwrap().len(), 2000);
    }
    #[test]
    fn model_discovery_gets_a_longer_timeout_than_other_calls() {
        assert!(rpc_timeout("models.list") >= std::time::Duration::from_secs(90));
        assert_eq!(rpc_timeout("projects.list"), std::time::Duration::from_secs(30));
    }
    #[test]
    fn two_writers_do_not_lose_each_others_machines() {
        let dir = std::env::temp_dir().join(format!("mc-store-{}", uuid::Uuid::new_v4()));
        let path = dir.join("remote-machines.json");
        let make = |id: String| StoredMachine {
            id: id.clone(),
            name: id.clone(),
            endpoint: "http://127.0.0.1:1".into(),
            environment_id: id,
            token: "t".into(),
            ssh: None,
        };
        let handles: Vec<_> = (0..4)
            .map(|worker| {
                let path = path.clone();
                std::thread::spawn(move || {
                    for n in 0..25 {
                        let _lock = lock_store_file(&path).unwrap();
                        let mut machines = read(&path).unwrap();
                        machines.push(make(format!("w{worker}-{n}")));
                        write(&path, &machines).unwrap();
                    }
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(read(&path).unwrap().len(), 100);
        let _ = std::fs::remove_dir_all(dir);
    }

    use super::*;
    #[test]
    fn op_grants_require_next_ssh_and_a_supported_expiry() {
        let mut target = SshTarget {
            target: "pi".into(),
            port: None,
            remote_port: 3775,
            engine: Some("next".into()),
            identity: None,
        };
        for days in [1, 7, 30] {
            assert!(op_grant_target(Some(&target), days).is_ok());
        }
        for days in [0, 2, 31] {
            assert!(op_grant_target(Some(&target), days).is_err());
        }
        assert!(op_grant_target(None, 7).is_err());
        target.remote_port = 3774;
        assert!(op_grant_target(Some(&target), 7).is_err());
        target.remote_port = 3775;
        target.engine = None;
        assert!(op_grant_target(Some(&target), 7).is_err());
    }

    #[test]
    fn op_account_names_use_a_bounded_slug_and_date() {
        let date = time::Date::from_calendar_date(2026, time::Month::March, 2).unwrap();
        assert_eq!(
            op_account_name("  Home Mac / PI-1 ", date),
            "monocode-home-mac-pi-1-20260302"
        );
        assert_eq!(op_account_name("🎛", date), "monocode-machine-20260302");
        assert_eq!(
            op_account_name(&"A".repeat(45), date),
            format!("monocode-{}-20260302", "a".repeat(40))
        );
    }

    #[test]
    fn op_only_accepts_one_token_and_never_reports_stdout() {
        assert_eq!(
            op_token(true, b"  ops_example\r\n", b"").unwrap(),
            "ops_example"
        );
        for invalid in ["", "oops_example", "ops_a b", "ops_a\nops_b", "ops_a\0b"] {
            assert_eq!(
                op_token(true, invalid.as_bytes(), b"").unwrap_err(),
                "1Password did not return a service account token"
            );
        }
        assert_eq!(
            op_token(false, b"ops_private", b"cancelled\r\nmore").unwrap_err(),
            "1Password: cancelled"
        );
        assert!(!op_token(false, b"ops_private", b"failed: ops_private")
            .unwrap_err()
            .contains("ops_private"));
        assert_eq!(
            op_token(false, b"", "é".repeat(210).as_bytes()).unwrap_err(),
            format!("1Password: {}", "é".repeat(200))
        );
    }

    #[test]
    fn op_checks_have_time_for_multiple_batches_of_reads() {
        assert!(rpc_timeout("secrets.check") > std::time::Duration::from_secs(30));
    }

    #[cfg(unix)]
    #[test]
    fn op_transfer_closes_stdin_and_preserves_the_conflict_error() {
        let transfer = |script: &str| {
            let mut op = Command::new("sh");
            op.args(["-c", r#"printf "  ops_%s\n" sample"#]);
            let mut ssh = Command::new("sh");
            ssh.args(["-c", script]).stdin(Stdio::piped());
            install_op_token(op, ssh)
        };
        transfer(r#"test "$(cat)" = "ops_"sample"#).unwrap();
        assert_eq!(
            transfer("exit 17").unwrap_err(),
            "This machine already has a 1Password token. Choose Replace to swap it."
        );
        assert!(transfer("exit 1").is_err());
    }

    #[test]
    fn a_slow_host_does_not_look_like_a_dead_tunnel() {
        use std::{net::TcpListener, thread, time::Duration};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (_stream, _) = listener.accept().unwrap();
            thread::sleep(Duration::from_millis(200));
        });
        let error = ureq::get(&url)
            .timeout(Duration::from_millis(50))
            .call()
            .unwrap_err();
        let ureq::Error::Transport(error) = error else {
            panic!("Expected a timeout")
        };
        assert!(!connection_refused(&error));
        server.join().unwrap();
        // A freed ephemeral port can be claimed by another parallel fixture.
        // Exercise ureq's actual wrapped I/O source without that port race.
        let error = ureq::Error::from(std::io::Error::from(std::io::ErrorKind::ConnectionRefused));
        let ureq::Error::Transport(error) = error else {
            panic!("Expected a refused connection")
        };
        assert!(connection_refused(&error));
    }

    #[test]
    fn desktop_forwards_supported_host_operations() {
        for method in [
            "secrets.list",
            "secrets.check",
            "secrets.set",
            "secrets.remove",
            "node.publish",
            "node.commands",
            "node.ack",
            "phones.get",
            "phones.setup",
            "phones.code",
            "phones.used",
            "phones.cancel",
            "phones.remove",
            "phones.allow",
            "phones.offer",
            "phones.checked",
            "phones.removed",
            "sync.get",
            "sync.put",
            "git.branches",
            "git.switch",
            "git.createBranch",
            "git.worktrees",
            "git.worktreeCreate",
            "attachments.upload",
            "attachments.read",
        ] {
            assert!(supported_remote_method(method), "{method}");
        }
        assert!(!supported_remote_method("git.arbitrary"));
        assert!(!supported_remote_method("secrets.read"));
    }
    #[test]
    fn endpoints_require_an_encrypted_route_and_no_embedded_secrets() {
        assert_eq!(
            endpoint("http://127.0.0.1:3774/").unwrap(),
            "http://127.0.0.1:3774"
        );
        assert!(endpoint("http://[::1]:3774").is_ok());
        assert!(endpoint("https://host.example").is_ok());
        for url in [
            "http://192.168.1.5:3774",
            "file:///tmp/socket",
            "https://user:secret@host.example",
            "https://host.example/rpc",
            "https://host.example?token=secret",
            "https://host.example#secret",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
    }
    #[test]
    fn public_machine_metadata_never_contains_the_token() {
        let stored = StoredMachine {
            id: "id".into(),
            name: "server".into(),
            endpoint: "https://host.example".into(),
            environment_id: "env".into(),
            token: "secret".into(),
            ssh: None,
        };
        let value = serde_json::to_string(&stored.public()).unwrap();
        assert!(!value.contains("secret"));
        assert!(!value.contains("token"));
    }
}
