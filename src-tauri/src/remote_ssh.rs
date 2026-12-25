use crate::ssh_askpass::Askpass;
use base64::Engine as _;
use flate2::{write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, PoisonError,
};
use std::time::{Duration, Instant};

const HOST_DIR_NAME: &str = ".monocode-next-host";
pub const DEFAULT_PORT: u16 = 3775;
const MAX_PAYLOAD_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTarget {
    pub target: String,
    pub port: Option<u16>,
    pub remote_port: u16,
    /// The engine this desktop paired with. Connections saved before Next had its own folder and
    /// port have none: they point at the old engine and must be moved before use.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    /// Machines MonoCode created itself (cloud servers) carry their own
    /// key and pinned host key, and ignore the user's SSH config.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<SshIdentity>,
}

/// A private key and a known_hosts file owned by MonoCode.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshIdentity {
    pub key_file: String,
    pub known_hosts_file: String,
}

pub const NEXT_ENGINE: &str = "next";

pub const MOVE_TO_NEXT_ENGINE: &str = "This machine was added by an older version of MonoCode and still points at the old engine. In Settings › Connections, choose Move to new engine.";

impl SshTarget {
    pub fn uses_next_engine(&self) -> bool {
        self.engine.as_deref() == Some(NEXT_ENGINE)
    }
}

pub fn validate_target(target: &str, port: Option<u16>) -> Result<String, String> {
    let target = target.trim();
    if target.is_empty()
        || target.len() > 255
        || target.starts_with('-')
        || port == Some(0)
        || !target
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-@:[ ]".contains(&b) && b != b' ')
        || target.matches('@').count() > 1
        || target.starts_with('@')
        || target.ends_with('@')
    {
        return Err(
            "Enter an SSH hostname or alias, such as user@my-mac-mini, and a valid port.".into(),
        );
    }
    Ok(target.into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub id: String,
    pub message: String,
    pub confirm: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub id: String,
    pub message: String,
    pub prompt: Option<Prompt>,
    pub done: bool,
    pub error: Option<String>,
    pub machine: Option<crate::remote::Machine>,
}
struct JobData {
    view: JobView,
    answer: Option<String>,
}
pub struct Job {
    inner: Mutex<JobData>,
    pub cancelled: AtomicBool,
    /// Started by the app, not by a person: nobody is there to answer a
    /// question, so SSH must get in with what it has or give up at once.
    pub quiet: bool,
}
impl Job {
    pub fn new() -> Arc<Self> {
        Self::with(false)
    }
    pub fn quiet() -> Arc<Self> {
        Self::with(true)
    }
    fn with(quiet: bool) -> Arc<Self> {
        Arc::new(Self {
            quiet,
            inner: Mutex::new(JobData {
                view: JobView {
                    id: uuid::Uuid::new_v4().to_string(),
                    message: "Connecting to SSH and setting up MonoCode Host…".into(),
                    prompt: None,
                    done: false,
                    error: None,
                    machine: None,
                },
                answer: None,
            }),
            cancelled: AtomicBool::new(false),
        })
    }
    pub fn view(&self) -> JobView {
        self.inner.lock().unwrap().view.clone()
    }
    pub fn message(&self, text: &str) {
        self.inner.lock().unwrap().view.message = text.into();
    }
    /// Runs the final step and, if it works, marks the job connected. A cancel
    /// takes the same lock, so it lands either before (and the step is
    /// skipped) or after (and is ignored). On failure the job is left
    /// running so the caller can clean up first, then call `fail`.
    pub fn try_complete(
        &self,
        action: impl FnOnce() -> Result<crate::remote::Machine, String>,
    ) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if self.cancelled.load(Ordering::Relaxed) {
            return Err("Connection cancelled".into());
        }
        let machine = action()?;
        inner.view.done = true;
        inner.view.prompt = None;
        inner.answer = None;
        inner.view.message = "Connected".into();
        inner.view.machine = Some(machine);
        Ok(())
    }
    pub fn fail(&self, error: String) {
        let mut inner = self.inner.lock().unwrap();
        inner.view.done = true;
        inner.view.prompt = None;
        inner.answer = None;
        inner.view.error = Some(error);
    }
    pub fn cancel(&self) {
        let inner = self.inner.lock().unwrap();
        if !inner.view.done {
            self.cancelled.store(true, Ordering::Relaxed);
        }
    }
    pub fn answer(&self, id: &str, answer: String) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "SSH prompt is unavailable")?;
        let prompt = inner
            .view
            .prompt
            .as_ref()
            .filter(|p| p.id == id)
            .ok_or("This SSH prompt has expired")?;
        if answer.len() > 8192
            || answer.contains(['\n', '\r', '\0'])
            || (prompt.confirm && answer != "yes" && answer != "no")
        {
            return Err("Invalid SSH prompt response".into());
        }
        inner.answer = Some(answer);
        Ok(())
    }
    fn prompt(&self, message: String, confirm: bool) -> Option<String> {
        if self.quiet {
            return None;
        }
        let deadline = Instant::now() + Duration::from_secs(120);
        {
            let mut inner = self.inner.lock().unwrap();
            inner.answer = None;
            inner.view.prompt = Some(Prompt {
                id: uuid::Uuid::new_v4().to_string(),
                message,
                confirm,
            });
        }
        loop {
            let mut inner = self.inner.lock().unwrap();
            if self.cancelled.load(Ordering::Relaxed)
                || Instant::now() >= deadline
                || inner.view.done
            {
                inner.view.prompt = None;
                inner.answer = None;
                return None;
            }
            if let Some(answer) = inner.answer.take() {
                inner.view.prompt = None;
                return Some(answer);
            }
            drop(inner);
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    pub fn askpass(self: &Arc<Self>) -> Result<Askpass, String> {
        let job = self.clone();
        Askpass::start(move |message, confirm| job.prompt(message, confirm))
    }
}

/// A path as an ssh `-o` value: quoted, because ssh splits on spaces
/// ("Application Support"), and with `%` doubled, because ssh expands tokens.
fn ssh_config_path(path: &str) -> String {
    format!(
        "\"{}\"",
        path.replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('%', "%%")
    )
}

fn command(target: &SshTarget, interactive: bool) -> Command {
    let mut command = Command::new("ssh");
    // OpenSSH keeps the first value of each option, so these come first.
    if let Some(identity) = &target.identity {
        command.args([
            "-F",
            "none",
            "-o",
            // Not `-i`: that checks the path before expanding % tokens.
            &format!("IdentityFile={}", ssh_config_path(&identity.key_file)),
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            "IdentityAgent=none",
            "-o",
            "PasswordAuthentication=no",
            "-o",
            "KbdInteractiveAuthentication=no",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "HostKeyAlgorithms=ssh-ed25519",
            "-o",
            &format!(
                "UserKnownHostsFile={}",
                ssh_config_path(&identity.known_hosts_file)
            ),
            "-o",
            "GlobalKnownHostsFile=none",
            "-o",
            "UpdateHostKeys=no",
        ]);
    }
    command.args([
        "-T",
        "-o",
        "ConnectTimeout=15",
        "-o",
        "ConnectionAttempts=1",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ForwardAgent=no",
        "-o",
        "ForwardX11=no",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
        "-o",
        "PermitLocalCommand=no",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "StrictHostKeyChecking=ask",
        "-o",
        "NumberOfPasswordPrompts=3",
        "-o",
        "ForkAfterAuthentication=no",
    ]);
    command.args([
        "-o",
        if interactive {
            "BatchMode=no"
        } else {
            "BatchMode=yes"
        },
    ]);
    if let Some(port) = target.port {
        command.args(["-p", &port.to_string()]);
    }
    command
        .env("LC_ALL", "C")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

// A private temporary file per run; without "replace" a hard link installs
// it only if no token exists yet, so two desktops cannot both win. "check"
// reports a missing 1Password CLI (exit 18) and an existing token (exit 17);
// "check-op" only the CLI.
const OP_INSTALL_SCRIPT: &str = r#"umask 077; d="$HOME/.config/op"; f="$d/agents.token"; mkdir -p "$d" && chmod 700 "$d" || exit 1; case "$1" in check*) command -v op >/dev/null 2>&1 || [ -x /usr/bin/op ] || [ -x /usr/local/bin/op ] || exit 18; [ "$1" = check-op ] || [ ! -e "$f" ] || exit 17; exit 0;; esac; t=$(mktemp "$d/agents.token.XXXXXX") || exit 1; if ! cat > "$t"; then rm -f "$t"; exit 1; fi; if [ "$1" = replace ]; then mv -f "$t" "$f" || { rm -f "$t"; exit 1; }; else ln "$t" "$f" 2>/dev/null; r=$?; rm -f "$t"; [ "$r" = 0 ] || exit 17; fi"#;

fn op_command(mode: &str) -> String {
    format!("sh -c {} sh {mode}", shell_quote(OP_INSTALL_SCRIPT))
}

fn op_install_command(replace: bool) -> String {
    op_command(if replace { "replace" } else { "keep" })
}

/// Run before creating an account: exit 18 without the 1Password CLI, 17 when
/// a token exists and `replace` is false.
pub fn op_precheck(target: &SshTarget, replace: bool) -> Command {
    let mut ssh = command(target, false);
    ssh.args(["--", &target.target])
        .arg(op_command(if replace { "check-op" } else { "check" }))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    ssh
}

pub fn op_install(target: &SshTarget, replace: bool) -> Command {
    let mut ssh = command(target, false);
    // Only stdin carries the token. Never forward output from the remote shell.
    ssh.args(["-o", "StdinNull=no", "--", &target.target])
        .arg(op_install_command(replace))
        .env_remove("OP_SERVICE_ACCOUNT_TOKEN")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    ssh
}

/// What a helper thread came to, if it ends by `deadline`. One that does not is left to itself.
fn finished<T>(thread: std::thread::JoinHandle<T>, deadline: Instant) -> Option<T> {
    while !thread.is_finished() {
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    thread.join().ok()
}

/// A thread reading something to its end, and what it has read so far.
type Capture = (std::thread::JoinHandle<()>, Arc<Mutex<Vec<u8>>>);

fn capture(mut reader: impl Read + Send + 'static) -> Capture {
    let output = Arc::new(Mutex::new(Vec::new()));
    let shared = output.clone();
    let thread = std::thread::spawn(move || {
        let mut buffer = [0; 4096];
        while let Ok(count) = reader.read(&mut buffer) {
            if count == 0 {
                break;
            }
            let Ok(mut output) = shared.lock() else { break };
            let remaining = (64 * 1024usize).saturating_sub(output.len());
            output.extend_from_slice(&buffer[..count.min(remaining)]);
        }
    });
    (thread, output)
}

/// What was read by `deadline`. A reader whose pipe is still open then is left to itself, and
/// what it had read counts: a machine's last line says why an update did not happen.
fn captured((thread, output): Capture, deadline: Instant) -> String {
    let _ = finished(thread, deadline);
    let bytes = output.lock().map(|bytes| bytes.clone()).unwrap_or_default();
    String::from_utf8_lossy(&bytes).to_string()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostPlatform {
    Unix,
    Windows,
}

const PLATFORM_PROBE: &[&str] = &["echo", "MONOCODE_PLATFORM", "$env:OS", "%OS%", "$OS"];

fn parse_platform(output: &str) -> Result<HostPlatform, String> {
    let marker = output
        .rsplit_once("MONOCODE_PLATFORM")
        .ok_or("Could not identify the remote shell. Use cmd.exe, PowerShell, or a Unix shell.")?
        .1;
    Ok(
        if marker
            .split_whitespace()
            .any(|word| word.eq_ignore_ascii_case("Windows_NT"))
        {
            HostPlatform::Windows
        } else {
            HostPlatform::Unix
        },
    )
}

pub fn detect_platform(
    target: &SshTarget,
    job: &Arc<Job>,
    askpass: &Askpass,
) -> Result<HostPlatform, String> {
    job.message("Checking the remote machine…");
    let output = run_remote_command(
        target,
        String::new(),
        job,
        askpass,
        command(target, !job.quiet),
        PLATFORM_PROBE,
    )?;
    parse_platform(&output)
}

fn powershell_encoded(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Keep the remote command below cmd.exe's length limit. The actual script is
/// read from UTF-8 stdin as a single block, rather than evaluated line by line.
fn powershell_reader() -> String {
    // Prefer this shell's built-in modules if the SSH environment inherited
    // PowerShell 7 module paths through an intermediate process.
    powershell_encoded("$env:PSModulePath = $PSHOME + '\\Modules;' + $env:PSModulePath; $ErrorActionPreference = 'Stop'; [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); try { & ([ScriptBlock]::Create([Console]::In.ReadToEnd())) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }")
}

pub fn run_script(
    target: &SshTarget,
    platform: HostPlatform,
    script: String,
    job: &Arc<Job>,
    askpass: &Askpass,
) -> Result<String, String> {
    if platform == HostPlatform::Windows {
        let encoded = powershell_reader();
        run_remote_command(
            target,
            script,
            job,
            askpass,
            command(target, !job.quiet),
            &[
                "powershell.exe",
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                &encoded,
            ],
        )
    } else {
        run_script_with_command(target, script, job, askpass, command(target, !job.quiet))
    }
}

fn run_script_with_command(
    target: &SshTarget,
    script: String,
    job: &Arc<Job>,
    askpass: &Askpass,
    command: Command,
) -> Result<String, String> {
    run_remote_command(target, script, job, askpass, command, &["sh", "-l", "-s"])
}

fn run_remote_command(
    target: &SshTarget,
    script: String,
    job: &Arc<Job>,
    askpass: &Askpass,
    mut command: Command,
    remote: &[&str],
) -> Result<String, String> {
    if job.cancelled.load(Ordering::Relaxed) {
        return Err("Connection cancelled".into());
    }
    askpass.configure(&mut command)?;
    command.args(["--", &target.target]).args(remote);
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start OpenSSH: {e}"))?;
    let stdout = capture(child.stdout.take().unwrap());
    let stderr = capture(child.stderr.take().unwrap());
    let mut stdin = child.stdin.take().unwrap();
    let writer = std::thread::spawn(move || stdin.write_all(script.as_bytes()));
    let deadline = Instant::now() + Duration::from_secs(300);
    let result = loop {
        if job.cancelled.load(Ordering::Relaxed) || Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            break Err(if job.cancelled.load(Ordering::Relaxed) {
                "Connection cancelled"
            } else {
                "SSH setup timed out. Check the host's network connection and try again."
            }
            .to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status.success()),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(error.to_string());
            }
        }
    };
    // `ssh` is gone. Something it started (a ProxyCommand, say) can outlive it and keep these
    // pipes open, so they get a moment and are then left behind.
    let patience = Instant::now() + Duration::from_secs(3);
    let _ = finished(writer, patience);
    let output = captured(stdout, patience);
    let errors = captured(stderr, patience);
    if !result? {
        return Err(format!(
            "SSH setup failed: {}",
            errors.trim().chars().take(4000).collect::<String>()
        ));
    }
    Ok(output)
}

pub fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}
fn powershell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn host_payload(script: &Path) -> Result<Vec<u8>, String> {
    // Use fixed metadata so rebuilding or copying identical files doesn't change
    // the runtime directory, even when the desktop OS is different.
    let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    for (path, name) in [
        (script.to_owned(), "host.mjs"),
        (
            script.with_file_name("provider-guard.mjs"),
            "provider-guard.mjs",
        ),
    ] {
        let data = std::fs::read(&path)
            .map_err(|e| format!("Could not read bundled host file {}: {e}", path.display()))?;
        let mut header = tar::Header::new_ustar();
        header.set_size(data.len() as u64);
        header.set_mode(0o600);
        archive
            .append_data(&mut header, name, &data[..])
            .map_err(|e| format!("Could not package {name}: {e}"))?;
    }
    let payload = archive
        .into_inner()
        .and_then(GzEncoder::finish)
        .map_err(|e| format!("Could not compress the bundled host: {e}"))?;
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err("The compressed MonoCode Next host exceeds the 2 MB SSH payload limit.".into());
    }
    Ok(payload)
}

fn unix_payload(resource_dir: Option<&Path>) -> Result<(Vec<u8>, String), String> {
    let script = crate::local_engine::resolve_host_script(resource_dir, cfg!(debug_assertions))?;
    let payload = host_payload(&script)?;
    let hash = format!("{:x}", Sha256::digest(&payload));
    Ok((payload, hash))
}

#[derive(Clone, Serialize)]
pub struct HostBuild {
    version: &'static str,
    id: Option<String>,
}

pub fn unix_host_build(resource_dir: Option<&Path>) -> HostBuild {
    let version = env!("CARGO_PKG_VERSION");
    let id = unix_payload(resource_dir)
        .ok()
        .map(|(_, hash)| format!("{version}-{}", &hash[..12]));
    HostBuild { version, id }
}

pub fn bootstrap_script(
    platform: HostPlatform,
    resource_dir: Option<&Path>,
) -> Result<String, String> {
    let template = match platform {
        HostPlatform::Unix => include_str!("remote_bootstrap.sh"),
        HostPlatform::Windows => include_str!("remote_bootstrap.ps1"),
    };
    bootstrap_script_from_template(platform, template, resource_dir)
}

fn bootstrap_script_from_template(
    platform: HostPlatform,
    template: &str,
    resource_dir: Option<&Path>,
) -> Result<String, String> {
    let version = env!("CARGO_PKG_VERSION");
    let template = template
        .replace("@@HOST_DIR_NAME@@", HOST_DIR_NAME)
        .replace("@@DEFAULT_PORT@@", &DEFAULT_PORT.to_string());
    match platform {
        HostPlatform::Unix => {
            let (payload, hash) = unix_payload(resource_dir)?;
            let encoded = base64::engine::general_purpose::STANDARD.encode(payload);
            // include_str! preserves checkout line endings, including Windows CRLF.
            Ok(template
                .replace("\r\n", "\n")
                .replace("@@VERSION@@", &shell_quote(version))
                .replace("@@PAYLOAD_SHA256@@", &hash)
                .replace("@@PAYLOAD@@", &encoded))
        }
        HostPlatform::Windows => {
            let url =
                format!("https://github.com/hardbeat920/monocode/releases/download/v{version}");
            Ok(template
                .replace("@@VERSION@@", &powershell_quote(version))
                .replace("@@RELEASE@@", &powershell_quote(&url))
                .replace("@@ACL@@", include_str!("../../host/windows-acl.ps1")))
        }
    }
}

/// The installer prints this when `only_if_idle` kept it from updating.
pub const HOST_BUSY: &str = "MONOCODE_HOST_BUSY";
/// And this when the engine could not say whether turns are running: it is too old to know
/// the question or too loaded to answer, so it was left running too.
pub const HOST_UNSURE: &str = "MONOCODE_HOST_UNSURE";

/// With `only_if_idle` the engine itself decides: while turns are running there, or when it
/// cannot say, the machine is left as it is and the script fails with `HOST_BUSY` or
/// `HOST_UNSURE`. Only the Unix installer can do that.
pub fn upgrade_script(
    platform: HostPlatform,
    port: u16,
    resource_dir: Option<&Path>,
    only_if_idle: bool,
) -> Result<String, String> {
    if only_if_idle && platform == HostPlatform::Windows {
        return Err("Windows machines are not updated automatically yet. In Settings › Connections, choose Update.".into());
    }
    let script = bootstrap_script(platform, resource_dir)?;
    Ok(match platform {
        HostPlatform::Unix => {
            let idle = if only_if_idle {
                "MONOCODE_HOST_ONLY_IF_IDLE=1\n"
            } else {
                ""
            };
            format!("MONOCODE_HOST_FORCE_UPGRADE=1\n{idle}MONOCODE_HOST_PORT={port}\n{script}")
        }
        HostPlatform::Windows => format!(
            "$env:MONOCODE_HOST_FORCE_UPGRADE = '1'\n$env:MONOCODE_HOST_PORT = '{port}'\n{script}"
        ),
    })
}

/// The part of the Unix installer that takes the machine's setup lock, between its two marks.
fn lock_block() -> String {
    let script = include_str!("remote_bootstrap.sh");
    let from = script.find("# lock:begin").unwrap_or(0);
    let to = script.find("# lock:end").unwrap_or(from);
    script[from..to].replace("\r\n", "\n")
}

/// Starts the installed engine if it is not running and prints its port, as the installer does.
/// The service is registered again where it was lost, so the engine is back after a restart too.
/// It takes the installer's lock, so an engine is never started under an update still switching
/// runtimes. A person's start waits for that update; a `quiet` one gives way at once.
pub fn start_script(platform: HostPlatform, port: u16, quiet: bool) -> String {
    match platform {
        HostPlatform::Unix => {
            let wait = if quiet { 0 } else { 90 };
            let lock = lock_block();
            format!("set -eu\nBASE=\"$HOME/{HOST_DIR_NAME}\"\nENTRY=\"$BASE/bin/monocode-host\"\nif [ ! -x \"$ENTRY\" ]; then echo 'MonoCode Host is not installed on this machine.' >&2; exit 1; fi\nLOCK_WAIT={wait}\n{lock}trap drop_lock EXIT\ntrap 'exit 130' HUP INT TERM\n\"$ENTRY\" service install --port {port} >/dev/null\n\"$ENTRY\" connection-info\n")
        }
        HostPlatform::Windows => format!("$ErrorActionPreference = 'Stop'\n$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '{HOST_DIR_NAME}'\n$runtime = [IO.File]::ReadAllText((Join-Path $base 'runtime-path')).Trim()\n$node = Join-Path $runtime 'node.exe'\n$entry = Join-Path $runtime 'host.mjs'\n& $node $entry service install --port {port} | Out-Null\nif ($LASTEXITCODE -ne 0) {{ throw 'The host could not be started.' }}\n& $node $entry connection-info\nif ($LASTEXITCODE -ne 0) {{ throw 'The host did not start.' }}\n"),
    }
}

pub fn pairing_script(platform: HostPlatform, name: &str) -> String {
    match platform {
        HostPlatform::Unix => format!("set -eu\n\"$HOME/{HOST_DIR_NAME}/bin/monocode-host\" pair --name {} --json\n", shell_quote(name)),
        HostPlatform::Windows => format!("$ErrorActionPreference = 'Stop'\n$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '{HOST_DIR_NAME}'\n$runtime = [IO.File]::ReadAllText((Join-Path $base 'runtime-path')).Trim()\n& (Join-Path $runtime 'node.exe') (Join-Path $runtime 'host.mjs') pair --name {} --json\nif ($LASTEXITCODE -ne 0) {{ throw 'Host pairing failed.' }}\n", powershell_quote(name)),
    }
}

pub struct Tunnel {
    child: Child,
    pub port: u16,
    stderr: Arc<Mutex<String>>,
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Tunnel {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
    pub fn start(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        askpass: Option<&Askpass>,
    ) -> Result<Self, String> {
        Self::start_with_command(target, job, askpass, command(target, askpass.is_some()))
    }

    fn start_with_command(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        askpass: Option<&Askpass>,
        mut command: Command,
    ) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        if let Some(askpass) = askpass {
            askpass.configure(&mut command)?;
        }
        command.args([
            "-N",
            "-L",
            &format!("127.0.0.1:{port}:127.0.0.1:{}", target.remote_port),
            "--",
            &target.target,
        ]);
        command.stdin(Stdio::null()).stdout(Stdio::null());
        drop(listener);
        let mut child = command
            .spawn()
            .map_err(|e| format!("Could not start OpenSSH: {e}"))?;
        let mut reader = child.stderr.take().unwrap();
        let stderr = Arc::new(Mutex::new(String::new()));
        let errors = stderr.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 2048];
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                let mut errors = errors.lock().unwrap();
                if errors.len() < 8192 {
                    errors.push_str(&String::from_utf8_lossy(&buffer[..count]));
                }
            }
        });
        let mut tunnel = Self {
            child,
            port,
            stderr,
        };
        let deadline = Instant::now() + Duration::from_secs(if job.is_some() { 150 } else { 20 });
        loop {
            if job.is_some_and(|j| j.cancelled.load(Ordering::Relaxed)) {
                return Err("Connection cancelled".into());
            }
            if !tunnel.alive() {
                return Err(format!(
                    "SSH connection failed: {}. Open Settings → Connections and reconnect to check access.",
                    tunnel.stderr.lock().unwrap().trim()
                ));
            }
            if TcpStream::connect_timeout(
                &([127, 0, 0, 1], port).into(),
                Duration::from_millis(100),
            )
            .is_ok()
            {
                return Ok(tunnel);
            }
            if Instant::now() >= deadline {
                return Err(
                    "SSH timed out. Open Settings → Connections and reconnect to authenticate."
                        .into(),
                );
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

#[derive(Default)]
struct Slot {
    tunnel: Option<Tunnel>,
    failure: Option<(Instant, String)>,
    generation: u64,
}

pub struct TunnelLease {
    pub endpoint: String,
    slot: Arc<Mutex<Slot>>,
    generation: u64,
}

/// Each machine has its own lock: restarting one machine's tunnel (up to
/// 20 seconds) must not block requests to other machines.
#[derive(Default)]
pub struct Tunnels {
    slots: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
}
impl Tunnels {
    fn slots(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Mutex<Slot>>>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }
    pub fn insert(&self, id: String, tunnel: Tunnel) {
        // A fresh slot never waits for a reconnect in progress; that attempt's
        // tunnel is dropped with the replaced slot.
        let slot = Slot {
            tunnel: Some(tunnel),
            failure: None,
            generation: 1,
        };
        let old = self.slots().insert(id, Arc::new(Mutex::new(slot)));
        drop(old);
    }
    pub fn remove(&self, id: &str) {
        let old = self.slots().remove(id);
        drop(old);
    }
    pub fn endpoint(&self, id: &str, target: &SshTarget) -> Result<TunnelLease, String> {
        let slot = self.slots().entry(id.into()).or_default().clone();
        let mut current = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(tunnel) = current.tunnel.as_mut() {
            if tunnel.alive() {
                return Ok(TunnelLease {
                    endpoint: format!("http://127.0.0.1:{}", tunnel.port),
                    slot: slot.clone(),
                    generation: current.generation,
                });
            }
        }
        current.tunnel = None;
        if let Some((when, error)) = &current.failure {
            if when.elapsed() < Duration::from_secs(10) {
                return Err(error.clone());
            }
        }
        match Tunnel::start(target, None, None) {
            Ok(tunnel) => {
                let endpoint = format!("http://127.0.0.1:{}", tunnel.port);
                current.failure = None;
                current.generation = current.generation.wrapping_add(1);
                current.tunnel = Some(tunnel);
                Ok(TunnelLease {
                    endpoint,
                    slot: slot.clone(),
                    generation: current.generation,
                })
            }
            Err(error) => {
                current.failure = Some((Instant::now(), error.clone()));
                Err(error)
            }
        }
    }
    pub fn invalidate(&self, id: &str, lease: &TunnelLease) {
        let Some(slot) = self.slots().get(id).cloned() else {
            return;
        };
        if !Arc::ptr_eq(&slot, &lease.slot) {
            return;
        }
        let mut current = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if current.generation == lease.generation {
            current.tunnel = None;
            current.failure = None;
        }
    }
    pub fn clear(&self) {
        let old = std::mem::take(&mut *self.slots());
        drop(old);
    }
}

/// How this desktop appears in the host's device list.
pub fn device_name() -> String {
    #[cfg(not(windows))]
    let run = |program: &str, args: &[&str]| {
        Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    #[cfg(target_os = "macos")]
    let name = run("scutil", &["--get", "ComputerName"]).or_else(|| run("hostname", &[]));
    #[cfg(windows)]
    let name = std::env::var("COMPUTERNAME").ok();
    #[cfg(not(any(target_os = "macos", windows)))]
    let name = std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| run("hostname", &[]));
    let name: String = name
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if name.is_empty() {
        "MonoCode desktop".into()
    } else {
        format!("MonoCode on {name}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_setup_stays_pending_until_cleanup_finishes() {
        let job = Job::new();
        job.cancel();
        let error = job
            .try_complete(|| panic!("cancelled setup must not save a machine"))
            .unwrap_err();
        assert_eq!(error, "Connection cancelled");
        assert!(!job.view().done);
        job.fail(error);
        assert!(job.view().done);
        assert_eq!(job.view().error.as_deref(), Some("Connection cancelled"));
    }

    #[test]
    fn owned_identity_pins_key_and_host_before_user_defaults() {
        let target = SshTarget {
            target: "monocode@203.0.113.7".into(),
            port: None,
            remote_port: DEFAULT_PORT,
            engine: None,
            identity: Some(SshIdentity {
                key_file: "/data/cloud/a/id_ed25519".into(),
                known_hosts_file: "/data/cloud/a/known_hosts".into(),
            }),
        };
        let args: Vec<String> = command(&target, true)
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let at = |value: &str| args.iter().position(|a| a == value).unwrap();
        assert_eq!(&args[..2], ["-F", "none"]);
        assert!(at("IdentityFile=\"/data/cloud/a/id_ed25519\"") < at("IdentitiesOnly=yes"));
        assert!(!args.contains(&"-i".to_string()));
        // OpenSSH uses the first value given, so the pinned ones must win.
        assert!(at("StrictHostKeyChecking=yes") < at("StrictHostKeyChecking=ask"));
        assert!(args.contains(&"UserKnownHostsFile=\"/data/cloud/a/known_hosts\"".to_string()));
        assert!(args.contains(&"PasswordAuthentication=no".to_string()));
        let spaced = SshTarget {
            identity: Some(SshIdentity {
                key_file: "/Users/me/Library/Application Support/x/id_ed25519".into(),
                known_hosts_file: "/Users/me/Library/Application Support/x/known_hosts".into(),
            }),
            ..target.clone()
        };
        let spaced_args: Vec<String> = command(&spaced, true)
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(spaced_args.contains(
            &"UserKnownHostsFile=\"/Users/me/Library/Application Support/x/known_hosts\""
                .to_string()
        ));
        assert!(spaced_args.contains(
            &"IdentityFile=\"/Users/me/Library/Application Support/x/id_ed25519\"".to_string()
        ));
        assert_eq!(ssh_config_path("/a%b/\"c\""), "\"/a%%b/\\\"c\\\"\"");
        let plain = SshTarget {
            identity: None,
            ..target
        };
        assert!(!command(&plain, true)
            .get_args()
            .any(|a| a == "-F" || a.to_string_lossy().starts_with("IdentityFile=")));
        let stored: SshTarget =
            serde_json::from_str(r#"{"target":"me@box","port":null,"remotePort":3774}"#).unwrap();
        assert!(stored.identity.is_none());
        let mut paired = spaced;
        paired.engine = Some(NEXT_ENGINE.into());
        let saved = serde_json::to_value(&paired).unwrap();
        assert_eq!(
            saved["identity"]["keyFile"],
            paired.identity.as_ref().unwrap().key_file
        );
        let restored: SshTarget = serde_json::from_value(saved).unwrap();
        assert!(restored.uses_next_engine());
        assert_eq!(restored.identity, paired.identity);
    }

    #[test]
    fn op_install_uses_a_noninteractive_stdin_pipe_even_for_ssh_aliases() {
        let target = SshTarget {
            target: "pi".into(),
            port: Some(2222),
            remote_port: DEFAULT_PORT,
            engine: Some(NEXT_ENGINE.into()),
            identity: None,
        };
        let ssh = op_install(&target, false);
        let args: Vec<_> = ssh.get_args().collect();
        assert!(args.iter().any(|arg| *arg == "BatchMode=yes"));
        assert!(args.iter().any(|arg| *arg == "StdinNull=no"));
        assert_eq!(args[args.len() - 2], "pi");
        assert_eq!(
            args.last().unwrap().to_str(),
            Some(op_install_command(false).as_str())
        );
    }

    #[test]
    fn op_install_passes_replace_as_a_positional_parameter() {
        let keep = op_install_command(false);
        assert!(keep.starts_with("sh -c 'umask 077; "));
        assert!(keep.contains(
            r#"ln "$t" "$f""#
        ));
        assert!(keep.ends_with("' sh keep"));
        assert_eq!(
            op_install_command(true),
            keep.replace("sh keep", "sh replace")
        );
    }

    #[cfg(unix)]
    #[test]
    fn op_install_script_keeps_existing_files_until_explicit_replacement() {
        use std::os::unix::fs::PermissionsExt;

        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".config/op");
        let file = dir.join("agents.token");
        let run = |replace: bool, marker: &[u8]| {
            let mut child = Command::new("sh")
                .env("HOME", home.path())
                .arg("-c")
                .arg(op_install_command(replace))
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            let _ = child.stdin.take().unwrap().write_all(marker);
            child.wait().unwrap().code()
        };
        assert_eq!(run(false, b"first"), Some(0));
        assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(run(false, b"second"), Some(17));
        assert_eq!(std::fs::read(&file).unwrap(), b"first");
        assert_eq!(run(true, b"second"), Some(0));
        assert_eq!(std::fs::read(&file).unwrap(), b"second");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temporary files left");
        // The test machine may lack op; put a stand-in first on PATH.
        let bin = tempfile::tempdir().unwrap();
        let op = bin.path().join("op");
        std::fs::write(&op, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = format!("{}:/usr/bin:/bin", bin.path().display());
        let check = |home: &std::path::Path, mode: &str, path: &str| {
            Command::new("/bin/sh")
                .env("HOME", home)
                .env("PATH", path)
                .arg("-c")
                .arg(op_command(mode))
                .status()
                .unwrap()
                .code()
        };
        let fresh = tempfile::tempdir().unwrap();
        assert_eq!(check(home.path(), "check", &path), Some(17));
        assert_eq!(check(home.path(), "check-op", &path), Some(0));
        assert_eq!(check(fresh.path(), "check", &path), Some(0));
        let system_op = ["/usr/bin/op", "/usr/local/bin/op"]
            .iter()
            .any(|path| std::path::Path::new(path).exists());
        if !system_op {
            assert_eq!(check(home.path(), "check", "/usr/bin:/bin"), Some(18));
        }
    }

    #[test]
    fn stale_requests_cannot_invalidate_a_newer_tunnel() {
        let tunnels = Tunnels::default();
        let slot = |generation| {
            Arc::new(Mutex::new(Slot {
                tunnel: None,
                failure: Some((Instant::now(), "keep".into())),
                generation,
            }))
        };
        let old = slot(1);
        tunnels.slots().insert("host".into(), old.clone());
        let old_lease = TunnelLease {
            endpoint: String::new(),
            slot: old,
            generation: 1,
        };
        let newer = slot(2);
        tunnels.slots().insert("host".into(), newer.clone());
        tunnels.invalidate("host", &old_lease);
        assert!(newer.lock().unwrap().failure.is_some());
        let stale_lease = TunnelLease {
            endpoint: String::new(),
            slot: newer.clone(),
            generation: 1,
        };
        tunnels.invalidate("host", &stale_lease);
        assert!(newer.lock().unwrap().failure.is_some());
        tunnels.invalidate(
            "host",
            &TunnelLease {
                generation: 2,
                ..stale_lease
            },
        );
        assert!(newer.lock().unwrap().failure.is_none());
    }
    // scripts/test-remote-ssh.py creates an isolated sshd, host and keypair.
    // This test uses the production tunnel lifecycle and shell transport.
    #[test]
    #[ignore = "requires the isolated loopback SSH fixture"]
    fn loopback_transport_preserves_host_and_reconnects() {
        let required = |key| std::env::var(key).expect("Run scripts/test-remote-ssh.py");
        let target = SshTarget {
            target: required("MONOCODE_TEST_SSH_TARGET"),
            port: Some(required("MONOCODE_TEST_SSH_PORT").parse().unwrap()),
            remote_port: required("MONOCODE_TEST_HOST_PORT").parse().unwrap(),
            engine: Some(NEXT_ENGINE.into()),
            identity: None,
        };
        let make_command = || {
            let mut command = command(&target, false);
            command.args([
                "-F",
                "/dev/null",
                "-i",
                &required("MONOCODE_TEST_SSH_KEY"),
                "-o",
                "IdentitiesOnly=yes",
                "-o",
                &format!(
                    "UserKnownHostsFile={}",
                    required("MONOCODE_TEST_KNOWN_HOSTS")
                ),
            ]);
            command
        };
        let job = Job::new();
        let askpass = job.askpass().unwrap();
        let detected = run_remote_command(
            &target,
            String::new(),
            &job,
            &askpass,
            make_command(),
            PLATFORM_PROBE,
        )
        .unwrap();
        assert_eq!(parse_platform(&detected).unwrap(), HostPlatform::Unix);
        let output = run_script_with_command(
            &target,
            "printf 'remote-script-ok\\n'\n".into(),
            &job,
            &askpass,
            make_command(),
        )
        .unwrap();
        assert_eq!(output.trim(), "remote-script-ok");
        let environment = required("MONOCODE_TEST_ENVIRONMENT");
        for _ in 0..2 {
            let tunnel = Tunnel::start_with_command(&target, None, None, make_command()).unwrap();
            let response = ureq::post(&format!("http://127.0.0.1:{}/rpc", tunnel.port))
                .set(
                    "Authorization",
                    &format!("Bearer {}", required("MONOCODE_TEST_TOKEN")),
                )
                .send_string(r#"{"version":1,"method":"environment.describe"}"#)
                .unwrap();
            let value: serde_json::Value = serde_json::from_reader(response.into_reader()).unwrap();
            assert_eq!(value["result"]["environmentId"], environment);
            drop(tunnel);
            // A client disappearing must not kill the independently owned host.
            assert!(TcpStream::connect(("127.0.0.1", target.remote_port)).is_ok());
        }
    }
    // scripts/machine-setup-e2e-local.sh makes a throwaway Linux machine and runs the two tests
    // below against it, with the scripts the app itself sends.
    fn e2e_env(key: &str) -> String {
        std::env::var(key).expect("Run scripts/machine-setup-e2e-local.sh")
    }

    fn e2e_target(remote_port: u16) -> SshTarget {
        SshTarget {
            target: e2e_env("MONOCODE_SETUP_E2E_TARGET"),
            port: None,
            remote_port,
            engine: Some(NEXT_ENGINE.into()),
            identity: Some(SshIdentity {
                key_file: e2e_env("MONOCODE_SETUP_E2E_KEY"),
                known_hosts_file: e2e_env("MONOCODE_SETUP_E2E_KNOWN_HOSTS"),
            }),
        }
    }

    fn e2e_port(output: &str) -> u16 {
        let info: serde_json::Value =
            serde_json::from_str(output.lines().last().unwrap_or("")).unwrap();
        u16::try_from(info["port"].as_u64().expect("host port")).unwrap()
    }

    // Only `environment.describe` is answered without the machine's own id.
    fn e2e_rpc(
        target: &SshTarget,
        token: &str,
        environment: Option<&str>,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let tunnel = Tunnel::start(target, None, None)?;
        let mut body = serde_json::json!({ "version": 1, "method": method, "params": params });
        if let Some(environment) = environment {
            body["environmentId"] = serde_json::json!(environment);
        }
        let response = ureq::post(&format!("http://127.0.0.1:{}/rpc", tunnel.port))
            .set("Authorization", &format!("Bearer {token}"))
            .send_string(&body.to_string());
        let response = match response {
            Ok(response) => response,
            // The engine says why in the body.
            Err(ureq::Error::Status(code, refused)) => {
                let why = refused.into_string().unwrap_or_default();
                return Err(format!("{method}: {code} {why}"));
            }
            Err(error) => return Err(format!("{method}: {error}")),
        };
        let value: serde_json::Value =
            serde_json::from_reader(response.into_reader()).map_err(|error| error.to_string())?;
        Ok(value["result"].clone())
    }

    fn e2e_describe(target: &SshTarget, token: &str) -> Result<serde_json::Value, String> {
        let nothing = serde_json::json!({});
        e2e_rpc(target, token, None, "environment.describe", nothing)
    }

    fn e2e_wait(what: &str, seconds: u64, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(seconds);
        while !done() {
            assert!(Instant::now() < deadline, "Waited {seconds}s for {what}");
            std::thread::sleep(Duration::from_secs(2));
        }
    }

    #[test]
    #[ignore = "requires the throwaway machine from scripts/machine-setup-e2e-local.sh"]
    fn e2e_machine_is_set_up_updated_only_when_idle_and_started_again() {
        let unix = HostPlatform::Unix;
        // Nobody is there to answer a prompt, as when the app looks after a machine by itself.
        let job = Job::quiet();
        let askpass = job.askpass().unwrap();
        let fresh = e2e_target(DEFAULT_PORT);
        let run = |script: String| run_script(&fresh, unix, script, &job, &askpass);
        assert!(detect_platform(&fresh, &job, &askpass).unwrap() == unix);

        // A machine with nothing on it gets Node, the engine and a service that outlives the login.
        let started = Instant::now();
        let port = e2e_port(&run(bootstrap_script(unix, None).unwrap()).unwrap());
        eprintln!("set up in {:?}, port {port}", started.elapsed());
        let service = run(format!(
            "set -eu\n\
export XDG_RUNTIME_DIR=\"${{XDG_RUNTIME_DIR:-/run/user/$(id -u)}}\"\n\
printf 'service=%s\\n' \"$(systemctl --user is-active {unit} || :)\"\n\
printf 'boot=%s\\n' \"$(systemctl --user is-enabled {unit} || :)\"\n\
loginctl show-user \"$(id -un)\" -p Linger\n",
            unit = "monocode-next-host.service"
        ))
        .unwrap();
        for line in ["service=active", "boot=enabled", "Linger=yes"] {
            assert!(service.lines().any(|found| found == line), "{service}");
        }

        let target = e2e_target(port);
        let pair = run(pairing_script(unix, "setup e2e")).unwrap();
        let pair: serde_json::Value =
            serde_json::from_str(pair.lines().last().unwrap_or("")).unwrap();
        let token = pair["token"].as_str().expect("pairing token").to_string();
        let saved = format!("{port} {token}");
        std::fs::write(e2e_env("MONOCODE_SETUP_E2E_PAIRING"), saved).unwrap();
        let describe = || e2e_describe(&target, &token).unwrap();
        let first = describe();
        let environment = first["environmentId"].as_str().expect("machine id");
        let rpc = |method: &str, params: serde_json::Value| {
            e2e_rpc(&target, &token, Some(environment), method, params).unwrap()
        };
        // A phone can only be paired with a machine that says it takes phones.
        let has = |list: &serde_json::Value, name: &str| {
            list.as_array()
                .is_some_and(|all| all.iter().any(|entry| entry == name))
        };
        assert!(has(&first["capabilities"], "phones"), "{first}");
        assert!(has(&first["providers"], "claude"), "{first}");
        assert_eq!(
            first["build"]["id"],
            serde_json::json!(unix_host_build(None).id)
        );

        // A chat is running: an update nobody asked for leaves the machine as it is.
        let project = rpc(
            "projects.open",
            serde_json::json!({ "cwd": e2e_env("MONOCODE_SETUP_E2E_PROJECT") }),
        );
        let session = rpc(
            "commands.dispatch",
            serde_json::json!({
                "type": "create", "commandId": "e2e-create", "projectId": project["id"],
                "harness": "claude", "model": "claude:sonnet-5", "runtimeMode": "full-access",
            }),
        );
        rpc(
            "commands.dispatch",
            serde_json::json!({
                "type": "send", "commandId": "e2e-send", "sessionId": session["sessionId"],
                "text": "[[fake:tool secs=75]]",
            }),
        );
        let ask = format!("\"$HOME/{HOST_DIR_NAME}/bin/monocode-host\" busy\n");
        let busy = || run(ask.clone()).unwrap();
        e2e_wait("the chat to start", 30, || busy().contains("\"busy\":1"));
        let newer = e2e_env("MONOCODE_SETUP_E2E_NEWER");
        let newer = Path::new(&newer);
        let update = || run(upgrade_script(unix, port, Some(newer), true).unwrap());
        let refused = update().unwrap_err();
        assert!(refused.contains(HOST_BUSY), "{refused}");
        assert_eq!(describe()["build"], first["build"]);
        assert!(
            busy().contains("\"busy\":1"),
            "the refused update cut the chat off"
        );

        // The chat is over: now the same update goes in, on the same port, with the pairing kept.
        e2e_wait("the chat to end", 150, || busy().contains("\"busy\":0"));
        assert_eq!(e2e_port(&update().unwrap()), port);
        let second = describe();
        assert_eq!(
            second["build"]["id"],
            serde_json::json!(unix_host_build(Some(newer)).id)
        );
        assert_ne!(second["build"]["id"], first["build"]["id"]);
        assert_eq!(second["environmentId"], first["environmentId"]);

        // The engine has stopped: starting it again installs nothing and changes nothing.
        let stop = "set -eu\n\
export XDG_RUNTIME_DIR=\"${XDG_RUNTIME_DIR:-/run/user/$(id -u)}\"\n\
systemctl --user stop monocode-next-host.service\n";
        run(stop.into()).unwrap();
        assert!(e2e_describe(&target, &token).is_err());
        assert_eq!(
            e2e_port(&run(start_script(unix, port, false)).unwrap()),
            port
        );
        assert_eq!(describe()["build"], second["build"]);
    }

    #[test]
    #[ignore = "requires the throwaway machine from scripts/machine-setup-e2e-local.sh"]
    fn e2e_machine_answers_again_after_a_restart() {
        let saved = std::fs::read_to_string(e2e_env("MONOCODE_SETUP_E2E_PAIRING")).unwrap();
        let (port, token) = saved.split_once(' ').unwrap();
        let target = e2e_target(port.parse().unwrap());
        // Nothing is run on the machine first: the engine has to be up by itself.
        let described = e2e_describe(&target, token);
        let newer = e2e_env("MONOCODE_SETUP_E2E_NEWER");
        assert_eq!(
            described.unwrap()["build"]["id"],
            serde_json::json!(unix_host_build(Some(Path::new(&newer))).id)
        );
    }

    #[test]
    fn ssh_targets_cannot_inject_options_or_shell_commands() {
        for target in [
            "home",
            "me@mac-mini.local",
            "user@192.168.1.4",
            "user@[::1]",
        ] {
            assert!(validate_target(target, None).is_ok());
        }
        for target in [
            "",
            "-oProxyCommand=bad",
            "host;touch /tmp/x",
            "host\nname",
            "$(whoami)",
            "user@host command",
            "host/../../x",
            "ssh://user@host",
            "a@b@c",
        ] {
            assert!(validate_target(target, None).is_err(), "{target}");
        }
        assert!(validate_target("host", Some(0)).is_err());
        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
    }
    fn bundled_host() -> tempfile::TempDir {
        let resources = tempfile::tempdir().unwrap();
        let host = resources.path().join("host");
        std::fs::create_dir(&host).unwrap();
        std::fs::write(host.join("monocode-host.mjs"), "desktop host").unwrap();
        std::fs::write(host.join("provider-guard.mjs"), "desktop guard").unwrap();
        resources
    }

    #[test]
    fn remote_host_build_matches_the_unix_bootstrap_runtime() {
        let resources = bundled_host();
        let dir = Some(resources.path());
        let build = unix_host_build(dir);
        let id = build.id.unwrap();
        assert!(regex::Regex::new(r"^\d+\.\d+\.\d+.*-[0-9a-f]{12}$")
            .unwrap()
            .is_match(&id));
        let bootstrap = bootstrap_script(HostPlatform::Unix, dir).unwrap();
        let hash = bootstrap
            .lines()
            .find_map(|line| line.strip_prefix("PAYLOAD_SHA256="))
            .unwrap();
        assert!(bootstrap.contains(&format!("VERSION='{}'", build.version)));
        assert_eq!(id, format!("{}-{}", env!("CARGO_PKG_VERSION"), &hash[..12]));

        std::fs::remove_file(resources.path().join("host/provider-guard.mjs")).unwrap();
        let missing = serde_json::to_value(unix_host_build(dir)).unwrap();
        assert_eq!(missing["version"], env!("CARGO_PKG_VERSION"));
        assert!(missing.get("id").unwrap().is_null());
    }

    #[test]
    fn unix_bootstrap_accepts_windows_checkout_line_endings() {
        let resources = bundled_host();
        let dir = Some(resources.path());
        let lf_template = include_str!("remote_bootstrap.sh").replace("\r\n", "\n");
        let crlf_template = lf_template.replace('\n', "\r\n");
        let script =
            bootstrap_script_from_template(HostPlatform::Unix, &crlf_template, dir).unwrap();
        assert!(script.starts_with("set -eu\n"));
        assert!(!script.contains('\r'));
        assert_eq!(
            script,
            bootstrap_script_from_template(HostPlatform::Unix, &lf_template, dir).unwrap()
        );
    }

    #[test]
    fn unix_payload_is_stable_and_contains_only_the_two_desktop_files() {
        let resources = bundled_host();
        let script = resources.path().join("host/monocode-host.mjs");
        let payload = host_payload(&script).unwrap();
        let bootstrap = bootstrap_script(HostPlatform::Unix, Some(resources.path())).unwrap();
        assert!(bootstrap.contains(&format!("{:x}", Sha256::digest(&payload))));
        assert!(bootstrap.contains(&base64::engine::general_purpose::STANDARD.encode(&payload)));
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(&payload[..]));
        let files: Vec<_> = archive
            .entries()
            .unwrap()
            .map(|entry| {
                let mut entry = entry.unwrap();
                let path = entry.path().unwrap().display().to_string();
                let mut data = String::new();
                entry.read_to_string(&mut data).unwrap();
                (path, data)
            })
            .collect();
        assert_eq!(
            files,
            [
                ("host.mjs".into(), "desktop host".into()),
                ("provider-guard.mjs".into(), "desktop guard".into()),
            ]
        );
        std::fs::remove_file(script.with_file_name("provider-guard.mjs")).unwrap();
        assert!(host_payload(&script)
            .unwrap_err()
            .contains("provider-guard.mjs"));
    }

    #[test]
    fn unix_payload_limit_applies_after_compression() {
        use ring::rand::{SecureRandom, SystemRandom};
        let resources = bundled_host();
        let script = resources.path().join("host/monocode-host.mjs");
        let mut data = vec![0; MAX_PAYLOAD_BYTES + 1024];
        std::fs::write(&script, &data).unwrap();
        assert!(host_payload(&script).is_ok());
        SystemRandom::new().fill(&mut data).unwrap();
        std::fs::write(&script, &data).unwrap();
        assert!(host_payload(&script).unwrap_err().contains("2 MB"));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn generated_unix_script_installs_over_stdin_with_a_cached_node() {
        use ring::rand::{SecureRandom, SystemRandom};
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        let resources = bundled_host();
        let home = resources.path();
        let base = home.join(HOST_DIR_NAME);
        let bin = base.join("runtime/cache/bin");
        fs::create_dir_all(&bin).unwrap();
        let node_version = include_str!("remote_bootstrap.sh")
            .lines()
            .find_map(|line| line.strip_prefix("NODE_VERSION="))
            .unwrap();
        // A fake cached Node runs the fixture host as shell. Block all downloads.
        let node = bin.join("node");
        fs::write(&node, format!("#!/bin/sh\nif [ \"$1\" = --version ]; then echo v{node_version}; exit; fi\nexec sh \"$@\"\n")).unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::symlink("/usr/bin/false", bin.join("curl")).unwrap();
        fs::write(
            home.join("host/monocode-host.mjs"),
            r#"case "$1" in
  --help) echo 'default ~/.monocode-next-host' ;;
  --version) echo "$APP_VERSION" ;;
  service) [ "$2" = install ] && [ "$4" = 3775 ] ;;
  connection-info) echo '{"port":3775,"pid":123}' ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        // Exercise a payload larger than a pipe buffer or a shell argument.
        let mut guard = vec![0; 256 * 1024];
        SystemRandom::new().fill(&mut guard).unwrap();
        fs::write(home.join("host/provider-guard.mjs"), &guard).unwrap();
        let script = bootstrap_script(HostPlatform::Unix, Some(home)).unwrap();
        let mut child = Command::new("/bin/sh")
            .arg("-s")
            .env_clear()
            .env("HOME", home)
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("APP_VERSION", env!("CARGO_PKG_VERSION"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(script.as_bytes())
            .unwrap();
        let result = child.wait_with_output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(result.stdout, b"{\"port\":3775,\"pid\":123}\n");
        let pointer = fs::read_to_string(base.join("runtime-path")).unwrap();
        assert_eq!(
            fs::read(Path::new(pointer.trim()).join("provider-guard.mjs")).unwrap(),
            guard
        );
    }

    /// Lays out a fake machine for the Unix installer: a cached Node that runs host
    /// scripts as shell, no downloads, and the given payload as the new host.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn fake_unix_machine(new_host: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let resources = bundled_host();
        let home = resources.path();
        let bin = home.join(HOST_DIR_NAME).join("runtime/cache/bin");
        fs::create_dir_all(&bin).unwrap();
        let node_version = include_str!("remote_bootstrap.sh")
            .lines()
            .find_map(|line| line.strip_prefix("NODE_VERSION="))
            .unwrap();
        let node = bin.join("node");
        fs::write(&node, format!("#!/bin/sh\nif [ \"$1\" = --version ]; then echo v{node_version}; exit; fi\nexec sh \"$@\"\n")).unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::symlink("/usr/bin/false", bin.join("curl")).unwrap();
        fs::write(home.join("host/monocode-host.mjs"), new_host).unwrap();
        (resources, bin)
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn run_unix_script(
        home: &Path,
        bin: &Path,
        script: &str,
        health_timeout: &str,
    ) -> std::process::Output {
        let mut child = Command::new("/bin/sh")
            .arg("-s")
            .env_clear()
            .env("HOME", home)
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("APP_VERSION", env!("CARGO_PKG_VERSION"))
            .env("MONOCODE_HOST_HEALTH_TIMEOUT", health_timeout)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(script.as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    }

    // The database restore after a failed update needs a real Node, so it is
    // tested in host/bootstrap.test.ts.

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn forced_update_replaces_a_damaged_runtime() {
        use std::fs;
        let (resources, bin) = fake_unix_machine(
            r#"case "$1" in
  --help) echo 'default ~/.monocode-next-host' ;;
  --version) echo "$APP_VERSION" ;;
  service) [ "$2" = install ] && [ "$4" = 3775 ] ;;
  connection-info) echo '{"port":3775,"pid":123}' ;;
  *) exit 1 ;;
esac
"#,
        );
        let home = resources.path();
        let base = home.join(HOST_DIR_NAME);
        // Its launcher and Node are gone, so its CLI cannot run.
        let damaged = base.join("runtime/0.15.0-bbbbbbbbbbbb");
        fs::create_dir_all(&damaged).unwrap();
        fs::write(
            base.join("runtime-path"),
            format!("{}\n", damaged.display()),
        )
        .unwrap();

        // A normal connection still refuses to touch it.
        let bootstrap = bootstrap_script(HostPlatform::Unix, Some(home)).unwrap();
        let result = run_unix_script(home, &bin, &bootstrap, "30");
        assert!(!result.status.success());

        let script = upgrade_script(HostPlatform::Unix, DEFAULT_PORT, Some(home), false).unwrap();
        let result = run_unix_script(home, &bin, &script, "30");
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(result.status.success(), "{stderr}");
        assert!(stderr.contains("damaged"), "{stderr}");
        assert_eq!(result.stdout, b"{\"port\":3775,\"pid\":123}\n");
        let pointer = fs::read_to_string(base.join("runtime-path")).unwrap();
        assert_ne!(pointer.trim(), damaged.display().to_string());
        assert!(Path::new(pointer.trim()).join("monocode-host").exists());
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn an_update_nobody_asked_for_waits_for_turns_and_a_stopped_engine_is_started() {
        use std::fs;
        let host = |build: &str| {
            format!(
                r#"# {build}
case "$1" in
  --help) echo 'default ~/.monocode-next-host' ;;
  --version) echo "$APP_VERSION" ;;
  service)
    echo "$*" >> "$HOME/calls"
    case "$*" in *--only-if-idle*) exit "$(cat "$HOME/idle-stop")" ;; esac ;;
  connection-info) echo '{{"port":4000,"pid":123}}' ;;
  *) exit 1 ;;
esac
"#
            )
        };
        let (resources, bin) = fake_unix_machine(&host("first"));
        let home = resources.path();
        let pointer = || fs::read_to_string(home.join(HOST_DIR_NAME).join("runtime-path")).unwrap();
        let install = bootstrap_script(HostPlatform::Unix, Some(home)).unwrap();
        assert!(run_unix_script(home, &bin, &install, "30").status.success());
        let first = pointer();

        fs::write(home.join("host/monocode-host.mjs"), host("second")).unwrap();
        let quiet = upgrade_script(HostPlatform::Unix, DEFAULT_PORT, Some(home), true).unwrap();
        // What the engine answered when asked to stop only if idle: busy, cannot say, stopped.
        for (answer, marker) in [("75", HOST_BUSY), ("76", HOST_UNSURE)] {
            fs::write(home.join("idle-stop"), answer).unwrap();
            let result = run_unix_script(home, &bin, &quiet, "30");
            assert_eq!(result.status.code(), Some(75));
            let said = String::from_utf8_lossy(&result.stderr);
            assert!(said.contains(&format!("{marker}:")), "{said}");
            assert_eq!(pointer(), first);
            // Asked, refused, and nothing else was done to the machine.
            let calls = fs::read_to_string(home.join("calls")).unwrap();
            assert!(calls.ends_with("service uninstall --reason update --only-if-idle\n"));
            assert_eq!(calls.matches("service install").count(), 1, "{calls}");
        }

        fs::write(home.join("idle-stop"), "0").unwrap();
        let result = run_unix_script(home, &bin, &quiet, "30");
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_ne!(pointer(), first);

        let start = |quiet| {
            run_unix_script(
                home,
                &bin,
                &start_script(HostPlatform::Unix, 4321, quiet),
                "30",
            )
        };
        let result = start(false);
        assert_eq!(result.stdout, b"{\"port\":4000,\"pid\":123}\n");
        let calls = || fs::read_to_string(home.join("calls")).unwrap();
        assert!(calls().ends_with("service install --port 4321\n"));

        // A setup is still at work on the machine: it holds the lock the installer takes.
        let hold = format!(
            "LOCK_WAIT=0\nBASE=\"$HOME/{HOST_DIR_NAME}\"\n{}touch \"$HOME/held\"\nsleep 3\ndrop_lock\n",
            lock_block()
        );
        assert!(hold.contains("take_lock"));
        let mut holder = Command::new("/bin/sh")
            .args(["-c", &hold])
            .env_clear()
            .env("HOME", home)
            .env("PATH", "/usr/bin:/bin")
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !home.join("held").exists() {
            assert!(Instant::now() < deadline, "the lock was never taken");
            std::thread::sleep(Duration::from_millis(20));
        }
        // What the app does unasked gives way at once and starts nothing under it.
        let before = calls();
        let began = Instant::now();
        let quiet = start(true);
        assert!(!quiet.status.success());
        assert!(
            String::from_utf8_lossy(&quiet.stderr).contains("Another host installation is running")
        );
        assert_eq!(calls(), before);
        // A person's start waits for it to finish, then goes ahead.
        let own = start(false);
        assert_eq!(own.stdout, b"{\"port\":4000,\"pid\":123}\n");
        assert!(began.elapsed() >= Duration::from_secs(2));
        assert!(holder.wait().unwrap().success());
        // And the lock is free again afterwards.
        assert!(start(true).status.success());

        // A machine the engine was removed from says so instead of waiting for a lock.
        fs::remove_file(home.join(HOST_DIR_NAME).join("bin/monocode-host")).unwrap();
        let gone = start(false);
        assert!(String::from_utf8_lossy(&gone.stderr).contains("is not installed on this machine"));
    }

    #[test]
    fn a_job_nobody_started_never_waits_for_an_answer() {
        let job = Job::quiet();
        assert_eq!(job.prompt("Password:".into(), false), None);
        assert!(job.view().prompt.is_none());
        let target = SshTarget {
            target: "user@example.com".into(),
            port: None,
            remote_port: DEFAULT_PORT,
            engine: None,
            identity: None,
        };
        let args = |interactive| {
            command(&target, interactive)
                .get_args()
                .map(|arg| arg.to_string_lossy().to_string())
                .collect::<Vec<_>>()
        };
        assert!(args(!job.quiet).contains(&"BatchMode=yes".to_string()));
        assert!(args(!Job::new().quiet).contains(&"BatchMode=no".to_string()));
    }

    #[test]
    fn a_reader_whose_pipe_stays_open_does_not_hold_a_job_for_good() {
        let soon = || Instant::now() + Duration::from_millis(200);
        assert_eq!(finished(std::thread::spawn(|| 7), soon()), Some(7));
        let (release, held) = std::sync::mpsc::channel::<()>();
        let started = Instant::now();
        let stuck = std::thread::spawn(move || held.recv().is_ok());
        assert_eq!(finished(stuck, soon()), None);
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(release);

        // What such a reader had read still counts: it says why an update did not happen.
        struct Held(Option<&'static [u8]>, std::sync::mpsc::Receiver<()>);
        impl Read for Held {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                match self.0.take() {
                    Some(line) => {
                        buffer[..line.len()].copy_from_slice(line);
                        Ok(line.len())
                    }
                    None => {
                        let _ = self.1.recv();
                        Ok(0)
                    }
                }
            }
        }
        let (release, held) = std::sync::mpsc::channel::<()>();
        let started = Instant::now();
        let reader = capture(Held(Some(b"MONOCODE_HOST_BUSY: chats"), held));
        assert_eq!(captured(reader, soon()), "MONOCODE_HOST_BUSY: chats");
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(release);
    }

    #[test]
    fn scripts_use_only_the_next_host_identity() {
        let resources = bundled_host();
        let dir = Some(resources.path());
        let identity = include_str!("../../host/identity.ts");
        assert!(identity.contains(&format!("HOST_DIR_NAME = \"{HOST_DIR_NAME}\"")));
        assert!(identity.contains(&format!("DEFAULT_PORT = {DEFAULT_PORT};")));
        for platform in [HostPlatform::Unix, HostPlatform::Windows] {
            let bootstrap = bootstrap_script(platform, dir).unwrap();
            let upgrade = upgrade_script(platform, DEFAULT_PORT, dir, false).unwrap();
            let pairing = pairing_script(platform, "Test desktop");
            let start = start_script(platform, DEFAULT_PORT, false);
            for script in [&bootstrap, &upgrade, &pairing, &start] {
                assert!(script.contains(".monocode-next-host"));
                assert!(!script.contains(".monocode-host"));
                assert!(!script.contains("monocode-host.service"));
                assert!(!script.contains("com.monocode.host\""));
                assert!(!script.contains("@@"));
            }
            assert!(bootstrap.contains("3775"));
            assert!(upgrade.contains("3775"));
        }
    }
    #[test]
    fn bootstrap_is_versioned_and_only_explicit_upgrade_restarts_the_host() {
        let resources = bundled_host();
        let dir = Some(resources.path());
        let script = bootstrap_script(HostPlatform::Unix, dir).unwrap();
        assert!(!script.contains("github.com"));
        assert!(script.contains("https://nodejs.org/dist/"));
        assert!(!script.contains('\r'));
        assert!(!script.contains("@@"));
        assert!(script.contains("--proto '=https'"));
        assert!(script.contains("checksum mismatch"));
        assert!(script.contains("\"$FORCE_UPGRADE\" = 1"));
        assert!(script.contains("service uninstall"));
        let upgrade = upgrade_script(HostPlatform::Unix, 4321, dir, false).unwrap();
        assert!(upgrade.starts_with("MONOCODE_HOST_FORCE_UPGRADE=1\nMONOCODE_HOST_PORT=4321\n"));
        assert!(!upgrade.contains('\r'));
        assert!(upgrade_script(HostPlatform::Unix, 4321, dir, true)
            .unwrap()
            .starts_with(
                "MONOCODE_HOST_FORCE_UPGRADE=1\nMONOCODE_HOST_ONLY_IF_IDLE=1\nMONOCODE_HOST_PORT=4321\n"
            ));
        assert!(
            upgrade_script(HostPlatform::Windows, DEFAULT_PORT, None, false)
                .unwrap()
                .starts_with("$env:MONOCODE_HOST_FORCE_UPGRADE = '1'")
        );
        // Its installer cannot wait for turns, so it never runs unasked.
        assert!(upgrade_script(HostPlatform::Windows, DEFAULT_PORT, None, true).is_err());
    }
    #[test]
    fn remote_platform_probe_handles_cmd_powershell_and_unix() {
        assert_eq!(
            parse_platform("MONOCODE_PLATFORM $env:OS Windows_NT $OS\r\n").unwrap(),
            HostPlatform::Windows
        );
        assert_eq!(
            parse_platform("MONOCODE_PLATFORM\r\nWindows_NT\r\n%OS%\r\n").unwrap(),
            HostPlatform::Windows
        );
        assert_eq!(
            parse_platform("MONOCODE_PLATFORM :OS %OS%\n").unwrap(),
            HostPlatform::Unix
        );
        assert!(parse_platform("unrecognized shell").is_err());
        assert!(powershell_reader().len() < 4096);
        let script = bootstrap_script(HostPlatform::Windows, None).unwrap();
        assert!(!script.contains("@@"));
        assert!(script.contains("checksum mismatch"));
        assert!(script.contains("Protect-MonoCodeDirectory"));
        assert!(pairing_script(HostPlatform::Windows, "Nick's $PC").contains("'Nick''s $PC'"));
    }
    #[cfg(windows)]
    #[test]
    fn windows_shells_detect_the_platform_and_accept_utf8_scripts() {
        for (program, args) in [
            ("cmd.exe", vec!["/D", "/C"]),
            (
                "powershell.exe",
                vec!["-NoProfile", "-NonInteractive", "-Command"],
            ),
        ] {
            let output = Command::new(program)
                .env_remove("PSModulePath")
                .args(args)
                .arg(PLATFORM_PROBE.join(" "))
                .output()
                .unwrap();
            assert!(output.status.success());
            assert_eq!(
                parse_platform(&String::from_utf8_lossy(&output.stdout)).unwrap(),
                HostPlatform::Windows
            );
        }
        let mut child = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                &powershell_reader(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all("Write-Output '日本語 🖥'\n".as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), "日本語 🖥");
    }
    #[test]
    fn device_names_are_bounded_single_lines() {
        let name = device_name();
        assert!(name.starts_with("MonoCode"));
        assert!(name.chars().count() <= 100);
        assert!(!name.chars().any(char::is_control));
    }
    #[test]
    fn answers_must_match_the_current_prompt() {
        let job = Job::new();
        assert!(job.answer("old", "yes".into()).is_err());
        let waiter = job.clone();
        let thread = std::thread::spawn(move || waiter.prompt("Trust this host?".into(), true));
        while job.view().prompt.is_none() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let prompt = job.view().prompt.unwrap();
        assert!(job.answer(&prompt.id, "arbitrary".into()).is_err());
        job.answer(&prompt.id, "yes".into()).unwrap();
        assert_eq!(thread.join().unwrap(), Some("yes".into()));
        assert!(job.answer(&prompt.id, "yes".into()).is_err());
    }
}
