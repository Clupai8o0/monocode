use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOutcome {
    pub exit_code: Option<i32>,
    pub output: String,
    pub timed_out: bool,
    pub ms: u64,
}

#[derive(Clone, Default)]
pub struct VerifyRuns {
    running: Arc<Mutex<HashMap<String, Arc<VerifyControl>>>>,
    // Tauri may schedule the cancel IPC before the async start is first polled.
    pending_cancels: Arc<Mutex<HashMap<String, Instant>>>,
}

#[derive(Default)]
struct VerifyControl {
    cancelled: AtomicBool,
    group: Mutex<Option<ProcessGroup>>,
}

pub struct VerifyLease {
    runs: VerifyRuns,
    id: String,
    control: Arc<VerifyControl>,
}

impl VerifyRuns {
    pub fn start(&self, id: String) -> Result<VerifyLease, String> {
        if id.is_empty() || id.len() > 256 {
            return Err("Invalid verify run id".into());
        }
        let mut running = self.running.lock().map_err(|error| error.to_string())?;
        if running.contains_key(&id) {
            return Err("Verify run is already running".into());
        }
        let control = Arc::new(VerifyControl::default());
        if self
            .pending_cancels
            .lock()
            .map_err(|error| error.to_string())?
            .remove(&id)
            .is_some_and(|at| at.elapsed() < Duration::from_secs(600))
        {
            control.cancelled.store(true, Ordering::SeqCst);
        }
        running.insert(id.clone(), control.clone());
        Ok(VerifyLease {
            runs: self.clone(),
            id,
            control,
        })
    }

    pub fn cancel(&self, id: &str) {
        if id.is_empty() || id.len() > 256 {
            return;
        }
        let running = self
            .running
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(control) = running.get(id) {
            control.cancelled.store(true, Ordering::SeqCst);
            let group = control
                .group
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if let Some(group) = group.as_ref() {
                if let Err(error) = group.kill() {
                    eprintln!("Could not cancel verify process group: {error}");
                }
            }
        } else {
            let mut pending = self
                .pending_cancels
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            pending.retain(|_, at| at.elapsed() < Duration::from_secs(600));
            if pending.len() < 1024 {
                pending.insert(id.to_string(), Instant::now());
            }
        }
    }
}

impl Drop for VerifyLease {
    fn drop(&mut self) {
        self.control.cancelled.store(true, Ordering::SeqCst);
        self.control
            .group
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        self.runs
            .running
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.id);
    }
}

#[cfg(unix)]
fn output_ready(reader: &std::io::PipeReader) -> Result<bool, String> {
    use std::os::fd::AsRawFd;
    let mut poll = libc::pollfd {
        fd: reader.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    let ready = unsafe { libc::poll(&mut poll, 1, 10) };
    if ready >= 0 {
        return Ok(ready > 0);
    }
    let error = std::io::Error::last_os_error();
    if error.kind() == std::io::ErrorKind::Interrupted {
        Ok(false)
    } else {
        Err(error.to_string())
    }
}

#[cfg(windows)]
fn output_ready(reader: &std::io::PipeReader) -> Result<bool, String> {
    use std::os::windows::io::AsRawHandle;
    // Peek keeps the read cancellable even when a detached descendant owns a writer.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn PeekNamedPipe(
            pipe: *mut std::ffi::c_void,
            buffer: *mut std::ffi::c_void,
            size: u32,
            read: *mut u32,
            available: *mut u32,
            left: *mut u32,
        ) -> i32;
    }
    let mut available = 0;
    let ok = unsafe {
        PeekNamedPipe(
            reader.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut available,
            std::ptr::null_mut(),
        )
    };
    if ok != 0 {
        if available == 0 {
            std::thread::sleep(Duration::from_millis(10));
        }
        return Ok(available > 0);
    }
    let error = std::io::Error::last_os_error();
    if matches!(error.raw_os_error(), Some(109 | 233)) {
        Ok(true)
    } else {
        Err(error.to_string())
    }
}

pub(super) fn policy_key(path: &str) -> String {
    let bytes = path.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\');
    let windows = drive || path.starts_with("\\\\") || path.starts_with("//");
    let mut slashed = if windows {
        path.replace('\\', "/")
    } else {
        path.to_string()
    };
    if slashed
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"//?/unc/"))
    {
        slashed = format!("//{}", &slashed[8..]);
    } else if slashed.len() >= 7
        && slashed.starts_with("//?/")
        && slashed.as_bytes()[4].is_ascii_alphabetic()
        && slashed.as_bytes()[5] == b':'
        && slashed.as_bytes()[6] == b'/'
    {
        slashed = slashed[4..].to_string();
    }
    let trimmed = slashed.trim_end_matches('/');
    let key = if trimmed.is_empty() { "/" } else { trimmed };
    let key_bytes = key.as_bytes();
    if windows
        || (key_bytes.len() == 2 && key_bytes[0].is_ascii_alphabetic() && key_bytes[1] == b':')
    {
        key.to_lowercase()
    } else {
        key.to_string()
    }
}

pub fn command_at(path: &Path, project: &str) -> Result<(std::path::PathBuf, String), String> {
    let missing = "No verify command for this project";
    let text = super::load_at(path)?.ok_or(missing)?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("Operator policy is malformed: {error}"))?;
    if !value.is_object()
        || value
            .get("version")
            .is_some_and(|version| version.as_u64() != Some(1))
    {
        return Err("Operator policy must be an object with version 1".into());
    }
    let Some(projects) = value.get("projects") else {
        return Err(missing.into());
    };
    let projects = projects
        .as_object()
        .ok_or("Operator projects must be an object")?;
    let key = policy_key(project);
    let (root, rule) = projects
        .iter()
        .find(|(path, _)| policy_key(path) == key)
        .or_else(|| {
            projects
                .iter()
                .find(|(path, _)| policy_key(path).to_lowercase() == key.to_lowercase())
        })
        .or_else(|| {
            let real_key = policy_key(&super::canonical(project)).to_lowercase();
            projects
                .iter()
                .find(|(path, _)| policy_key(&super::canonical(path)).to_lowercase() == real_key)
        })
        .ok_or(missing)?;
    let command = rule
        .get("verifyCommand")
        .ok_or(missing)?
        .as_str()
        .ok_or("verifyCommand must be a string")?
        .trim();
    if command.is_empty() {
        return Err(missing.into());
    }
    if command.chars().count() > 2000 {
        return Err("verifyCommand exceeds 2000 characters".into());
    }
    Ok((root.into(), command.to_string()))
}

// The window redacts before applying the 8,000-character result limit.
// Keep bounded context, dropping a clipped line whose credential prefix
// may have fallen out of the buffer.
#[derive(Default)]
struct OutputTail {
    bytes: VecDeque<u8>,
    clipped: bool,
}

impl OutputTail {
    fn append(&mut self, bytes: &[u8]) {
        self.bytes.extend(bytes);
        let remove = self.bytes.len().saturating_sub(65_536);
        self.clipped |= remove > 0;
        self.bytes.drain(..remove);
    }

    fn text(mut self) -> String {
        let bytes = self.bytes.make_contiguous();
        let start = if self.clipped {
            bytes
                .iter()
                .position(|&b| b == b'\n')
                .map_or(bytes.len(), |i| i + 1)
        } else {
            0
        };
        String::from_utf8_lossy(&bytes[start..]).into_owned()
    }
}

#[cfg(unix)]
struct ProcessGroup(u32);

#[cfg(unix)]
impl ProcessGroup {
    fn attach(child: &Child) -> Result<Self, String> {
        Ok(Self(child.id()))
    }
    fn kill(&self) -> Result<(), String> {
        let result = unsafe { libc::kill(-(self.0 as i32), libc::SIGKILL) };
        if result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }
}

#[cfg(windows)]
struct ProcessGroup(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl ProcessGroup {
    fn attach(child: &Child) -> Result<Self, String> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) == 0
            {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(Self(job))
        }
    }
    fn kill(&self) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        if unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0.as_raw_handle(), 1)
        } == 0
        {
            Err(std::io::Error::last_os_error().to_string())
        } else {
            Ok(())
        }
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        if let Err(error) = self.kill() {
            eprintln!("Could not stop verify process group: {error}");
        }
    }
}

pub fn run_command(
    cwd: &Path,
    command: &str,
    lease: VerifyLease,
    timeout: Duration,
    env: Vec<(OsString, OsString)>,
) -> Result<VerifyOutcome, String> {
    if !cwd.is_dir() {
        return Err("Verify cwd must be an existing directory".into());
    }
    let started = Instant::now();
    let (mut reader, writer) = std::io::pipe().map_err(|error| error.to_string())?;
    #[cfg(unix)]
    let mut shell = {
        use std::os::unix::process::CommandExt;
        let mut shell = Command::new("/bin/sh");
        shell.args(["-c", command]).process_group(0);
        shell
    };
    #[cfg(windows)]
    let mut shell = {
        use std::os::windows::process::CommandExt;
        let mut shell = Command::new("cmd.exe");
        shell
            .args(["/C", command])
            // No window, new process group, suspended until it is in the job.
            .creation_flags(0x08000000 | 0x00000200 | 0x00000004);
        shell
    };
    shell
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(writer.try_clone().map_err(|error| error.to_string())?)
        .stderr(writer);
    shell.env_clear().envs(env.into_iter().filter(|(key, _)| {
        let key = key.to_string_lossy().to_uppercase();
        !key.starts_with("MONOCODE_CONTROL_") && !key.starts_with("MONOCODE_APP_")
    }));
    shell.env("PATH", crate::harness::gui_search_path());
    // Cancel may arrive before this blocking thread starts, or during spawn.
    let mut group = lease
        .control
        .group
        .lock()
        .map_err(|error| error.to_string())?;
    if lease.control.cancelled.load(Ordering::SeqCst) {
        return Ok(VerifyOutcome {
            exit_code: None,
            output: String::new(),
            timed_out: false,
            ms: 0,
        });
    }
    let mut child = shell.spawn().map_err(|error| error.to_string())?;
    drop(shell); // Close the parent's copies of the pipe writers before reading EOF.
    match ProcessGroup::attach(&child) {
        Ok(value) => *group = Some(value),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    }
    // Windows starts the shell suspended so nothing it spawns can escape the job.
    #[cfg(windows)]
    if let Err(error) = crate::windows::resume_child(child.id()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error.to_string());
    }
    drop(group);
    let output_control = lease.control.clone();
    let output = std::thread::spawn(move || {
        let mut tail = OutputTail::default();
        let mut bytes = [0; 4096];
        loop {
            if started.elapsed() >= timeout || output_control.cancelled.load(Ordering::SeqCst) {
                return Ok((tail.text(), started.elapsed() >= timeout));
            }
            if !output_ready(&reader)? {
                continue;
            }
            match reader.read(&mut bytes) {
                Ok(0) => return Ok((tail.text(), false)),
                Ok(count) => tail.append(&bytes[..count]),
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error.to_string()),
            }
        }
    });
    let mut timed_out = false;
    let status = loop {
        if started.elapsed() >= timeout || lease.control.cancelled.load(Ordering::SeqCst) {
            timed_out = started.elapsed() >= timeout;
            if let Some(group) = lease
                .control
                .group
                .lock()
                .map_err(|error| error.to_string())?
                .as_ref()
            {
                if let Err(error) = group.kill() {
                    eprintln!("Could not stop verify group: {error}");
                    child.kill().map_err(|error| error.to_string())?;
                }
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(error) => return Err(error.to_string()),
        }
    };
    lease
        .control
        .group
        .lock()
        .map_err(|error| error.to_string())?
        .take();
    let (output, output_timed_out) = output
        .join()
        .map_err(|_| "Verify output reader panicked")??;
    Ok(VerifyOutcome {
        exit_code: status.code(),
        output,
        timed_out: timed_out || output_timed_out,
        ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn directory() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("monocode-verify-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn policy_keys_match_typescript_paths() {
        assert_eq!(policy_key("/Repo///"), "/Repo");
        assert_eq!(policy_key("C:\\Work\\Repo\\"), "c:/work/repo");
        assert_eq!(policy_key("//Server/Share/Repo/"), "//server/share/repo");
        assert_eq!(
            policy_key("\\\\Server\\Share\\Repo\\"),
            "//server/share/repo"
        );
        assert_eq!(policy_key("\\\\?\\C:\\Work\\Repo\\"), "c:/work/repo");
        assert_eq!(
            policy_key("\\\\?\\UNC\\Server\\Share\\Repo\\"),
            "//server/share/repo"
        );
        assert_eq!(policy_key("/"), "/");
        // A multi-byte letter across byte 8 must not panic.
        assert_eq!(policy_key("/abcdef\u{e9}/x"), "/abcdef\u{e9}/x");
        assert_eq!(policy_key("//?/abc\u{e9}"), "//?/abc\u{e9}");
    }

    #[test]
    fn policy_selects_normalized_keys_and_reports_missing_command() {
        let dir = directory();
        let path = dir.join("operator-policy.json");
        std::fs::write(&path, r#"{"version":1,"projects":{"C:\\Work\\Repo\\":{"verifyCommand":" test -f done.txt "}}}"#).unwrap();
        assert_eq!(
            command_at(&path, "c:/work/repo").unwrap().1,
            "test -f done.txt"
        );
        #[cfg(unix)]
        {
            let real = dir.join("real-repo");
            let link = dir.join("link-repo");
            std::fs::create_dir_all(&real).unwrap();
            std::os::unix::fs::symlink(&real, &link).unwrap();
            let symlink_policy = serde_json::json!({
                "version": 1,
                "projects": {
                    link.to_string_lossy(): { "verifyCommand": "cargo test" }
                }
            });
            std::fs::write(&path, symlink_policy.to_string()).unwrap();
            assert_eq!(
                command_at(&path, real.to_str().unwrap()).unwrap().1,
                "cargo test"
            );
        }
        assert_eq!(
            command_at(&path, "/missing").unwrap_err(),
            "No verify command for this project"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn output_cap_keeps_complete_unicode_lines_for_redaction() {
        let mut tail = OutputTail::default();
        let text = format!("{}\nTOKEN={}\nTAIL", "🙂".repeat(18_000), "🙂".repeat(8_000));
        for chunk in text.as_bytes().chunks(17) {
            tail.append(chunk);
        }
        let output = tail.text();
        assert!(output.starts_with("TOKEN="));
        assert_eq!(output.chars().count(), 8011);
        assert!(output.ends_with("TAIL"));
        assert!(!output.contains('�'));
    }

    #[test]
    fn output_cap_drops_an_oversized_partial_assignment() {
        let mut tail = OutputTail::default();
        tail.append(b"TOKEN=");
        tail.append(&vec![b'x'; 70_000]);
        tail.append(b"\ndone");
        assert_eq!(tail.text(), "done");
    }

    #[cfg(unix)]
    fn run(command: &str, timeout: Duration) -> VerifyOutcome {
        let dir = directory();
        let runs = VerifyRuns::default();
        let lease = runs.start("test".into()).unwrap();
        let result =
            run_command(&dir, command, lease, timeout, std::env::vars_os().collect()).unwrap();
        assert!(runs.running.lock().unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
        result
    }

    #[cfg(unix)]
    #[test]
    fn verify_merges_output_and_returns_exit_code() {
        let result = run(
            "printf first; printf second >&2; exit 7",
            Duration::from_secs(10),
        );
        assert_eq!(result.exit_code, Some(7));
        assert_eq!(result.output, "firstsecond");
        assert!(!result.timed_out);
    }

    #[cfg(unix)]
    #[test]
    fn verify_timeout_kills_the_group_and_output_readers() {
        let result = run("sleep 30 & wait", Duration::from_secs(1));
        assert!(result.timed_out);
        assert!(result.ms < 4000);
    }

    #[cfg(unix)]
    #[test]
    fn verify_output_deadline_survives_a_detached_pipe_writer() {
        let result = run("python3 -c 'import subprocess; p=subprocess.Popen([\"sleep\",\"30\"],start_new_session=True); print(p.pid,flush=True)'", Duration::from_secs(1));
        let pid: i32 = result.output.trim().parse().unwrap();
        unsafe {
            libc::kill(pid, libc::SIGKILL);
        }
        assert!(result.timed_out);
        assert!(result.ms < 3000);
    }

    #[cfg(unix)]
    #[test]
    fn verify_cancel_kills_and_duplicate_ids_are_rejected() {
        let dir = directory();
        let runs = VerifyRuns::default();
        let lease = runs.start("cancel".into()).unwrap();
        assert!(runs.start("cancel".into()).is_err());
        let cwd = dir.clone();
        let handle = std::thread::spawn(move || {
            run_command(
                &cwd,
                "sleep 30 & wait",
                lease,
                Duration::from_secs(10),
                std::env::vars_os().collect(),
            )
        });
        std::thread::sleep(Duration::from_millis(100));
        runs.cancel("cancel");
        let result = handle.join().unwrap().unwrap();
        assert!(result.ms < 3000);
        assert_ne!(result.exit_code, Some(0));
        runs.cancel("missing");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn verify_cancel_before_start_prevents_shell_execution() {
        let dir = directory();
        let runs = VerifyRuns::default();
        runs.cancel("early");
        let lease = runs.start("early".into()).unwrap();
        let result = run_command(
            &dir,
            "touch should-not-exist",
            lease,
            Duration::from_secs(10),
            std::env::vars_os().collect(),
        )
        .unwrap();
        assert_eq!(result.exit_code, None);
        assert!(!dir.join("should-not-exist").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn verify_replaces_a_restricted_inherited_path() {
        let dir = directory();
        let lease = VerifyRuns::default().start("path".into()).unwrap();
        let result = run_command(
            &dir,
            "test \"$PATH\" = \"$EXPECTED_PATH\"",
            lease,
            Duration::from_secs(10),
            vec![
                ("PATH".into(), "/restricted".into()),
                ("EXPECTED_PATH".into(), crate::harness::gui_search_path().into()),
            ],
        )
        .unwrap();
        assert_eq!(result.exit_code, Some(0));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn verify_removes_all_control_and_app_env_vars() {
        let dir = directory();
        let runs = VerifyRuns::default();
        let lease = runs.start("env".into()).unwrap();
        let mut env: Vec<_> = std::env::vars_os().collect();
        env.extend([
            ("MONOCODE_CONTROL_TOKEN".into(), "secret".into()),
            ("MONOCODE_APP_OTHER".into(), "secret".into()),
            ("VERIFY_KEEP".into(), "kept".into()),
        ]);
        let result = run_command(
            &dir,
            "printf '%s' \"$VERIFY_KEEP:$MONOCODE_CONTROL_TOKEN:$MONOCODE_APP_OTHER\"",
            lease,
            Duration::from_secs(10),
            env,
        )
        .unwrap();
        assert_eq!(result.output, "kept::");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
