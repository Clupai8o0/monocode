use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};

use super::boot::{boot_or_reuse, stop_engine, EnginePaths};
use super::ops::{smoke_engine_path, CommandOutput, DescribeCheck, EngineOps, SystemEngineOps};
use super::state::HostRunning;
use super::state::{
    app_engine_path, credential_path, decide_reuse, is_disabled_by_env, parse_node_version,
    read_json, resolve_host_script, running_path, upsert_local_engine_machine, write_private_json,
    AppCredential, AppEngineRecord, ReuseDecision,
};
use super::{
    died_recheck, engine_moved, watch_step, EngineState, WatchAction, WatchBackoff,
    EXIT_STOP_TIMEOUT, LOCAL_ENGINE_MACHINE_ID, LOCAL_ENGINE_MACHINE_NAME,
    WATCH_BACKOFF_INITIAL_SECS, WATCH_BACKOFF_MAX_SECS,
};
use crate::remote::{self, StoredMachine};

struct TempFixture {
    root: PathBuf,
}

impl TempFixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("monocode-local-engine-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }

    fn paths(&self, script_contents: &[u8]) -> EnginePaths {
        let script_path = self.root.join("monocode-host.mjs");
        std::fs::write(&script_path, script_contents).unwrap();
        EnginePaths {
            data_dir: self.root.join("engine"),
            script_path,
            cli_path: self.root.join("monocode-bin"),
            operator_policy_path: self.root.join("operator-policy.json"),
            machines_store_path: self.root.join("remote-machines.json"),
        }
    }
}

impl Drop for TempFixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

struct FakeEngineOps {
    node_path: PathBuf,
    node_version: String,
    alive_pids: Mutex<HashSet<u32>>,
    next_port: Mutex<u16>,
    environment_id: String,
    issued_tokens: Mutex<Vec<String>>,
    accepted_tokens: Mutex<HashSet<String>>,
    calls: Mutex<Vec<Vec<String>>>,
    fail_start: Mutex<bool>,
    stray_stops: Mutex<Vec<PathBuf>>,
}

impl FakeEngineOps {
    fn new(version: &str, port: u16) -> Self {
        Self {
            node_path: PathBuf::from("/fake/bin/node"),
            node_version: version.to_string(),
            alive_pids: Mutex::new(HashSet::new()),
            next_port: Mutex::new(port),
            environment_id: "env-local-1".into(),
            issued_tokens: Mutex::new(Vec::new()),
            accepted_tokens: Mutex::new(HashSet::new()),
            calls: Mutex::new(Vec::new()),
            fail_start: Mutex::new(false),
            stray_stops: Mutex::new(Vec::new()),
        }
    }

    fn recorded_commands(&self) -> Vec<String> {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .map(|args| {
                if args.first().map(String::as_str) == Some("--version") {
                    "--version".to_string()
                } else {
                    args.get(1).cloned().unwrap_or_default()
                }
            })
            .collect()
    }
}

impl EngineOps for FakeEngineOps {
    fn resolve_node(&self, env_override: Option<&str>) -> Result<PathBuf, String> {
        match env_override {
            Some(path) => Ok(PathBuf::from(path)),
            None => Ok(self.node_path.clone()),
        }
    }

    fn run_node(
        &self,
        _node: &Path,
        args: &[String],
        _timeout: Duration,
    ) -> Result<CommandOutput, String> {
        self.calls.lock().unwrap().push(args.to_vec());
        if args.first().map(String::as_str) == Some("--version") {
            return Ok(CommandOutput {
                success: true,
                stdout: format!("{}\n", self.node_version),
                stderr: String::new(),
            });
        }
        let subcommand = args.get(1).map(String::as_str).unwrap_or("");
        match subcommand {
            "stop" => Ok(CommandOutput {
                success: true,
                stdout: "Host is stopped\n".into(),
                stderr: String::new(),
            }),
            "start" if *self.fail_start.lock().unwrap() => Err("Timed out after 20s".into()),
            "start" => {
                let port_idx = args.iter().position(|a| a == "--port").unwrap();
                let dir_idx = args.iter().position(|a| a == "--data-dir").unwrap();
                assert!(args.iter().any(|a| a == "--cli-path"));
                assert!(args.iter().any(|a| a == "--operator-policy"));
                let port: u16 = args[port_idx + 1].parse().unwrap();
                let data_dir = PathBuf::from(&args[dir_idx + 1]);
                std::fs::create_dir_all(&data_dir).unwrap();
                let pid = 4242;
                self.alive_pids.lock().unwrap().insert(pid);
                std::fs::write(
                    running_path(&data_dir),
                    serde_json::to_vec(&json!({ "pid": pid, "port": port, "secret": "adm" }))
                        .unwrap(),
                )
                .unwrap();
                Ok(CommandOutput {
                    success: true,
                    stdout: format!("Host started on 127.0.0.1:{port}\n"),
                    stderr: String::new(),
                })
            }
            "pair" => {
                let mut issued = self.issued_tokens.lock().unwrap();
                let n = issued.len() + 1;
                let token = format!("tok_{n:039}");
                assert_eq!(token.len(), 43);
                issued.push(token.clone());
                self.accepted_tokens.lock().unwrap().insert(token.clone());
                Ok(CommandOutput {
                    success: true,
                    stdout: format!(
                        "{}\n",
                        json!({
                            "id": format!("dev-{n}"),
                            "token": token,
                            "environmentId": self.environment_id,
                        })
                    ),
                    stderr: String::new(),
                })
            }
            other => Err(format!("Unexpected command {other}")),
        }
    }

    fn is_pid_alive(&self, pid: u32) -> bool {
        self.alive_pids.lock().unwrap().contains(&pid)
    }

    fn is_engine_pid(&self, pid: u32, _data_dir: &Path) -> bool {
        pid == 4242 && self.is_pid_alive(pid)
    }

    fn free_loopback_port(&self) -> Result<u16, String> {
        let mut p = self.next_port.lock().unwrap();
        let out = *p;
        *p += 1;
        Ok(out)
    }

    fn stop_strays(&self, data_dir: &Path) {
        self.stray_stops
            .lock()
            .unwrap()
            .push(data_dir.to_path_buf());
    }

    fn check_describe(&self, _data_dir: &Path, _port: u16, token: &str) -> DescribeCheck {
        if self.accepted_tokens.lock().unwrap().contains(token) {
            DescribeCheck::Ok {
                environment_id: self.environment_id.clone(),
            }
        } else {
            DescribeCheck::Unauthorized(401)
        }
    }
}

#[test]
fn engine_drops_the_launchers_provider_accounts() {
    let mut cmd = std::process::Command::new("node");
    cmd.env("CODEX_HOME", "/client").env("CLAUDE_CONFIG_DIR", "/other");
    super::ops::apply_engine_env(&mut cmd);
    for name in [
        "OPENROUTER_API_KEY",
        "CODEX_HOME", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN",
        "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
    ] {
        assert!(cmd.get_envs().any(|(key, value)| key == name && value.is_none()), "{name}");
    }
}

#[test]
fn node_version_parsing_enforces_22_13_minimum() {
    assert!(parse_node_version("v22.12.0").is_err());
    assert!(parse_node_version("v22.12.9").is_err());
    assert!(parse_node_version("v20.18.0").is_err());
    assert!(parse_node_version("not-node").is_err());
    assert_eq!(parse_node_version("v22.13.0").unwrap(), (22, 13, 0));
    assert_eq!(parse_node_version("v24.15.0\n").unwrap(), (24, 15, 0));
    assert_eq!(parse_node_version("v26.4.0").unwrap(), (26, 4, 0));
}

#[test]
fn reuse_decision_checks_live_pid_bundle_hash_and_state_files() {
    let fixture = TempFixture::new();
    let dir = fixture.root.join("engine");
    std::fs::create_dir_all(&dir).unwrap();

    // Missing files -> restart.
    assert!(matches!(
        decide_reuse(&dir, "hash-a", |_| true),
        ReuseDecision::Restart { .. }
    ));

    std::fs::write(
        running_path(&dir),
        serde_json::to_vec(&json!({ "pid": 9001, "port": 3880, "secret": "s" })).unwrap(),
    )
    .unwrap();
    // Missing app-engine.json -> restart.
    assert!(matches!(
        decide_reuse(&dir, "hash-a", |_| true),
        ReuseDecision::Restart { .. }
    ));

    write_private_json(
        &app_engine_path(&dir),
        &AppEngineRecord {
            bundle_hash: "hash-a".into(),
            port: 3880,
            node_path: "/usr/local/bin/node".into(),
        },
    )
    .unwrap();

    // Live pid + matching hash -> reuse.
    assert_eq!(
        decide_reuse(&dir, "hash-a", |pid| pid == 9001),
        ReuseDecision::Reuse {
            pid: 9001,
            port: 3880
        }
    );

    // Dead pid -> restart.
    assert!(matches!(
        decide_reuse(&dir, "hash-a", |_| false),
        ReuseDecision::Restart { .. }
    ));

    // Different bundle hash -> restart.
    assert!(matches!(
        decide_reuse(&dir, "hash-b", |pid| pid == 9001),
        ReuseDecision::Restart { .. }
    ));
}

#[test]
fn machine_upsert_keeps_single_local_engine_and_updates_port() {
    let fixture = TempFixture::new();
    let store_file = fixture.root.join("remote-machines.json");
    let lock = Mutex::new(());

    remote::write(
        &store_file,
        &[StoredMachine {
            id: "remote-linux".into(),
            name: "Vivobook".into(),
            endpoint: "http://127.0.0.1:3774".into(),
            environment_id: "env-remote".into(),
            token: "r".repeat(43),
            ssh: None,
        }],
    )
    .unwrap();

    upsert_local_engine_machine(&lock, &store_file, 4501, "env-mac", &"t".repeat(43)).unwrap();
    let first = remote::read(&store_file).unwrap();
    assert_eq!(first.len(), 2);
    let local = first
        .iter()
        .find(|m| m.id == LOCAL_ENGINE_MACHINE_ID)
        .unwrap();
    assert_eq!(local.name, LOCAL_ENGINE_MACHINE_NAME);
    assert_eq!(local.endpoint, "http://127.0.0.1:4501");
    assert!(local.ssh.is_none());

    upsert_local_engine_machine(&lock, &store_file, 4502, "env-mac", &"u".repeat(43)).unwrap();
    let second = remote::read(&store_file).unwrap();
    assert_eq!(second.len(), 2);
    assert_eq!(
        second
            .iter()
            .filter(|m| m.id == LOCAL_ENGINE_MACHINE_ID)
            .count(),
        1
    );
    let updated = second
        .iter()
        .find(|m| m.id == LOCAL_ENGINE_MACHINE_ID)
        .unwrap();
    assert_eq!(updated.endpoint, "http://127.0.0.1:4502");
    assert_eq!(updated.token, "u".repeat(43));
}

#[test]
fn boot_reuses_live_engine_repairs_rejected_token_and_protects_credentials() {
    let fixture = TempFixture::new();
    let paths = fixture.paths(b"export const host = 1;\n");
    let store_lock = Mutex::new(());
    let ops = FakeEngineOps::new("v24.15.0", 5100);

    let mut owner = None;
    let first = boot_or_reuse(&ops, &paths, &store_lock, None, false, |node| {
        owner = super::OwnedEngine::started(node, &paths.data_dir);
    }).unwrap();
    assert!(owner.is_some());
    assert_eq!(first.port, 5100);
    assert!(!first.reused);
    assert_eq!(
        ops.recorded_commands(),
        vec!["--version", "stop", "start", "pair"]
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for file in [
            credential_path(&paths.data_dir),
            app_engine_path(&paths.data_dir),
        ] {
            let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{} mode was {mode:o}", file.display());
        }
    }

    // Second launch with live pid and same script hash reuses without stop/start/pair.
    let mut borrower = None;
    let second = boot_or_reuse(&ops, &paths, &store_lock, None, false, |node| {
        borrower = super::OwnedEngine::started(node, &paths.data_dir);
    }).unwrap();
    super::stop_owned(&ops, borrower, &paths.data_dir, Ok(paths.script_path.clone())).unwrap();
    assert!(ops.stray_stops.lock().unwrap().is_empty());
    assert_eq!(second.port, 5100);
    assert!(second.reused);
    assert_eq!(
        ops.recorded_commands(),
        vec!["--version", "stop", "start", "pair", "--version"]
    );

    // Revoke token -> next check receives 401 and pairs again once.
    ops.accepted_tokens.lock().unwrap().clear();
    let third = boot_or_reuse(&ops, &paths, &store_lock, None, false, |_| unreachable!()).unwrap();
    assert!(third.reused);
    assert_eq!(ops.issued_tokens.lock().unwrap().len(), 2);
    super::stop_owned(&ops, owner, &paths.data_dir, Ok(paths.script_path.clone())).unwrap();
    assert_eq!(ops.recorded_commands().last().unwrap(), "stop");
}

#[test]
fn exit_waits_for_ownership_from_an_in_flight_start() {
    let fixture = TempFixture::new();
    let paths = fixture.paths(b"host");
    let ops = FakeEngineOps::new("v24.15.0", 5100);
    let host = super::LocalEngineHost::from_env();
    std::thread::scope(|scope| {
        let starting = host.lock_lifecycle();
        let exit = scope.spawn(|| host.take_owned_on_exit());
        boot_or_reuse(&ops, &paths, &Mutex::new(()), None, false, |node| {
            *host.owned.lock().unwrap() = super::OwnedEngine::started(node, &paths.data_dir);
        }).unwrap();
        drop(starting);
        let owned = exit.join().unwrap();
        super::stop_owned(&ops, owned, &paths.data_dir, Ok(paths.script_path.clone())).unwrap();
    });
    assert_eq!(ops.recorded_commands(), ["--version", "stop", "start", "pair", "stop"]);
}

#[test]
fn exit_does_not_stop_an_engine_that_replaced_ours() {
    let fixture = TempFixture::new();
    let ops = FakeEngineOps::new("v24.15.0", 5100);
    let record = running_path(&fixture.root);
    std::fs::write(&record, r#"{"pid":42,"port":5100,"generation":1}"#).unwrap();
    let owned = super::OwnedEngine::started(&ops.node_path, &fixture.root);
    std::fs::write(&record, r#"{"pid":42,"port":5100,"generation":2}"#).unwrap();
    super::stop_owned(&ops, owned, &fixture.root, Ok("host".into())).unwrap();
    assert!(ops.recorded_commands().is_empty());
    assert!(ops.stray_stops.lock().unwrap().is_empty());
}

#[test]
fn a_reused_pid_cannot_block_recovery_or_receive_a_stop_request() {
    let fixture = TempFixture::new();
    let ops = FakeEngineOps::new("v24.15.0", 5100);
    ops.alive_pids.lock().unwrap().insert(1234);
    let record = running_path(&fixture.root);
    std::fs::write(&record, r#"{"pid":1234,"port":5100}"#).unwrap();
    stop_engine(&ops, &ops.node_path, Path::new("host"), &fixture.root, "update", EXIT_STOP_TIMEOUT).unwrap();
    assert!(!record.exists());
    assert!(ops.recorded_commands().is_empty());
    assert!(ops.is_pid_alive(1234));
}

#[test]
fn failed_start_stops_an_engine_that_comes_up_late() {
    let fixture = TempFixture::new();
    let paths = fixture.paths(b"export const host = 1;\n");
    let store_lock = Mutex::new(());
    let ops = FakeEngineOps::new("v24.15.0", 5100);
    *ops.fail_start.lock().unwrap() = true;
    assert!(boot_or_reuse(&ops, &paths, &store_lock, None, false, |_| unreachable!()).is_err());
    assert_eq!(
        *ops.stray_stops.lock().unwrap(),
        vec![paths.data_dir.clone()]
    );
}

#[test]
fn stray_engine_scan_matches_only_this_data_dir() {
    use super::ops::host_command_pids_in;
    let dir = Path::new("/Users/a/Library/Application Support/app/engine");
    let listing = format!(
        "  101 /usr/bin/node /x/monocode-host.mjs serve --data-dir {d} --port 5100\n\
           102 /usr/bin/node /x/monocode-host.mjs serve --data-dir {d}2 --port 5101\n\
           103 /usr/bin/node /x/monocode-host.mjs start --data-dir {d} --port 5102 --cli-path /a\n\
           104 /usr/bin/node /x/other.mjs serve --data-dir {d} --port 5103\n\
           105 /usr/bin/node /x/monocode-host.mjs serve --data-dir {d} backup --port 5104\n\
           106 /usr/bin/node /x/monocode-host.mjs serve --data-dir {d}\n",
        d = dir.display()
    );
    assert_eq!(host_command_pids_in(&listing, dir, "serve"), vec![101]);
    assert_eq!(host_command_pids_in(&listing, dir, "start"), vec![103]);
}

#[test]
fn watch_step_restarts_when_pid_is_dead_or_running_file_is_missing() {
    let running = HostRunning {
        pid: 4242,
        port: 5100,
    };
    let alive = |pid: u32| pid == 4242;
    assert_eq!(
        watch_step(
            EngineState::Running,
            None,
            alive,
            0,
            false,
            &WatchBackoff::default()
        ),
        WatchAction::Restart
    );
    assert_eq!(
        watch_step(
            EngineState::Running,
            Some(&running),
            |_| false,
            0,
            false,
            &WatchBackoff::default()
        ),
        WatchAction::Restart
    );
    assert_eq!(
        watch_step(
            EngineState::Running,
            Some(&running),
            alive,
            0,
            false,
            &WatchBackoff::default()
        ),
        WatchAction::Idle
    );
}

#[test]
fn watch_step_idles_while_starting_off_or_lifecycle_is_busy() {
    let running = HostRunning { pid: 1, port: 80 };
    assert_eq!(
        watch_step(
            EngineState::Starting,
            Some(&running),
            |_| false,
            0,
            false,
            &WatchBackoff::default()
        ),
        WatchAction::Idle
    );
    assert_eq!(
        watch_step(
            EngineState::Off,
            Some(&running),
            |_| false,
            0,
            false,
            &WatchBackoff::default()
        ),
        WatchAction::Idle
    );
    assert_eq!(
        watch_step(
            EngineState::Running,
            Some(&running),
            |_| false,
            0,
            true,
            &WatchBackoff::default()
        ),
        WatchAction::Idle
    );
}

#[test]
fn watch_step_waits_then_restarts_failed_engine_with_backoff() {
    let base = 1_000_000u64;
    let backoff = WatchBackoff::default().after_failure(base);
    assert_eq!(backoff.step_secs, WATCH_BACKOFF_INITIAL_SECS);
    assert_eq!(
        watch_step(EngineState::Failed, None, |_| true, base, false, &backoff),
        WatchAction::Wait
    );
    assert_eq!(
        watch_step(
            EngineState::Failed,
            None,
            |_| true,
            backoff.retry_after_ms,
            false,
            &backoff
        ),
        WatchAction::Restart
    );

    let mut stepped = backoff;
    let mut expected = WATCH_BACKOFF_INITIAL_SECS;
    while expected < WATCH_BACKOFF_MAX_SECS {
        let at = stepped.retry_after_ms;
        let next = stepped.after_failure(at);
        expected = (expected * 2).min(WATCH_BACKOFF_MAX_SECS);
        assert_eq!(next.step_secs, expected);
        stepped = next;
    }
    let capped = stepped.after_failure(stepped.retry_after_ms);
    assert_eq!(capped.step_secs, WATCH_BACKOFF_MAX_SECS);
}

#[test]
fn off_switch_recognizes_zero_only() {
    assert!(is_disabled_by_env(Some("0")));
    assert!(is_disabled_by_env(Some(" 0 ")));
    assert!(!is_disabled_by_env(Some("1")));
    assert!(!is_disabled_by_env(None));
}

#[test]
#[ignore]
fn real_host_engine_starts_pairs_describes_and_stops() {
    struct StopGuard {
        node: Option<PathBuf>,
        script: PathBuf,
        data_dir: PathBuf,
    }
    impl Drop for StopGuard {
        fn drop(&mut self) {
            if let Some(node) = &self.node {
                let _ = stop_engine(
                    &SystemEngineOps,
                    node,
                    &self.script,
                    &self.data_dir,
                    "stopped",
                    EXIT_STOP_TIMEOUT,
                );
            }
        }
    }

    let fixture = TempFixture::new();
    let script_path = resolve_host_script(None, true)
        .expect("build/host/monocode-host.mjs must exist (run `npm run host:build`)");
    let paths = EnginePaths {
        data_dir: fixture.root.join("engine"),
        script_path: script_path.clone(),
        cli_path: std::env::current_exe().unwrap(),
        operator_policy_path: fixture.root.join("operator-policy.json"),
        machines_store_path: fixture.root.join("remote-machines.json"),
    };
    let env_node = std::env::var("MONOCODE_ENGINE_NODE").ok();
    let ops = SystemEngineOps;
    let store_lock = Mutex::new(());

    let resolved_node = ops.resolve_node(env_node.as_deref()).unwrap();
    let mut guard = StopGuard {
        node: Some(resolved_node),
        script: script_path,
        data_dir: paths.data_dir.clone(),
    };

    let outcome = boot_or_reuse(&ops, &paths, &store_lock, env_node.as_deref(), false, |_| {}).unwrap();
    assert!(!outcome.reused);
    assert!(outcome.port > 0);

    let cred: AppCredential = read_json(&credential_path(&paths.data_dir)).unwrap();
    let desc = remote::rpc_status(
        &format!("http://127.0.0.1:{}", outcome.port),
        &cred.token,
        Some(&cred.environment_id),
        "environment.describe",
        json!({}),
    )
    .unwrap_or_else(|e| panic!("environment.describe failed: {}", e.message));
    assert_eq!(desc.get("protocolVersion").and_then(Value::as_u64), Some(1));
    assert_eq!(
        desc.get("environmentId").and_then(Value::as_str),
        Some(cred.environment_id.as_str())
    );

    let reused = boot_or_reuse(&ops, &paths, &store_lock, env_node.as_deref(), false, |_| {}).unwrap();
    assert!(reused.reused);
    assert_eq!(reused.port, outcome.port);

    // The exit sweep finds the real engine by its command line.
    #[cfg(unix)]
    {
        let running: super::state::HostRunning =
            serde_json::from_slice(&std::fs::read(running_path(&paths.data_dir)).unwrap()).unwrap();
        assert_eq!(
            super::ops::host_command_pids(&paths.data_dir, "serve"),
            vec![running.pid]
        );
    }

    stop_engine(
        &ops,
        guard.node.as_ref().unwrap(),
        &paths.script_path,
        &paths.data_dir,
        "stopped",
        EXIT_STOP_TIMEOUT,
    )
    .unwrap();
    guard.node = None;
    assert!(!running_path(&paths.data_dir).exists());
    #[cfg(unix)]
    assert!(super::ops::host_command_pids(&paths.data_dir, "serve").is_empty());
}

#[cfg(unix)]
#[test]
fn exit_fallback_signals_only_the_host_bundle() {
    use std::process::Command;
    let mut other = Command::new("/bin/sleep").arg("30").spawn().unwrap();
    assert!(!super::ops::terminate_host_pid(other.id()));
    assert!(!super::ops::signal_if_host(other.id(), "/bin/sleep 30"));
    assert!(other.try_wait().unwrap().is_none());
    let _ = other.kill();
    let _ = other.wait();

    let dir = std::env::temp_dir().join(format!("monocode-exit-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("monocode-host.sh");
    std::fs::write(&script, "sleep 5\nsleep 5\n").unwrap();
    let mut host = Command::new("/bin/sh").arg(&script).spawn().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(100));
    if Command::new("/bin/ps").args(["-p", &host.id().to_string()]).output()
        .is_err_and(|error| error.kind() == std::io::ErrorKind::PermissionDenied)
    {
        // Sandboxed tests cannot inspect processes. Verify the fail-closed
        // path, then exercise the signal guard with our own child's argv.
        assert!(!super::ops::terminate_host_pid(host.id()));
        assert!(super::ops::signal_if_host(host.id(), &format!("/bin/sh {}", script.display())));
    } else {
        assert!(super::ops::terminate_host_pid(host.id()));
    }
    let status = host.wait().unwrap();
    assert!(!status.success());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn smoke_engine_path_puts_the_runner_path_first() {
    let joined = |parts: &[&str]| std::env::join_paths(parts).unwrap();
    let path = smoke_engine_path(
        Some(joined(&["/fake/bin", "/usr/bin"])),
        joined(&["/opt/homebrew/bin", "/usr/bin"]),
    )
    .unwrap();
    let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
    assert_eq!(parts[0], PathBuf::from("/fake/bin"));
    assert_eq!(parts[2], PathBuf::from("/opt/homebrew/bin"));
    assert_eq!(smoke_engine_path(None, joined(&["/usr/bin"])), None);
    assert_eq!(
        smoke_engine_path(Some(OsString::new()), joined(&["/usr/bin"])),
        None
    );
}

#[test]
fn the_cli_can_silence_engine_boot_logs() {
    super::boot::set_quiet(true);
    assert!(!super::boot::logging_enabled());
    super::boot::set_quiet(false);
    assert!(super::boot::logging_enabled());
}

#[test]
fn died_recheck_keeps_an_engine_a_cli_call_just_booted() {
    let alive = |pid: u32| pid == 7000 || pid == 4242;
    let fresh = HostRunning {
        pid: 7000,
        port: 5200,
    };
    let same = HostRunning {
        pid: 4242,
        port: 5100,
    };
    let dead = HostRunning {
        pid: 9999,
        port: 5100,
    };
    let run = EngineState::Running;
    // A CLI booted a new engine while the watchdog waited on the boot lock: reuse it.
    assert_eq!(
        died_recheck(run, run, Some(4242), Some(&fresh), alive),
        Some(false)
    );
    // The engine we saw dead is alive after all: nothing to do.
    assert_eq!(died_recheck(run, run, Some(4242), Some(&same), alive), None);
    // Still dead or no record: forced restart.
    assert_eq!(
        died_recheck(run, run, Some(9999), Some(&dead), alive),
        Some(true)
    );
    assert_eq!(died_recheck(run, run, Some(4242), None, alive), Some(true));
    // A manual restart changed the state first: skip.
    assert_eq!(
        died_recheck(run, EngineState::Starting, Some(4242), None, alive),
        None
    );
    // A failed engine retried while a live one is recorded: reuse, never force.
    let failed = EngineState::Failed;
    assert_eq!(
        died_recheck(failed, failed, None, Some(&fresh), alive),
        Some(false)
    );
    assert_eq!(died_recheck(failed, failed, None, None, alive), Some(true));
}

#[test]
fn engine_moved_spots_a_replacement_on_another_port() {
    let record = |pid, port| HostRunning { pid, port };
    let moved = record(42, 9001);
    assert!(engine_moved(EngineState::Running, Some(9000), Some(&moved)));
    assert!(!engine_moved(
        EngineState::Running,
        Some(9001),
        Some(&moved)
    ));
    assert!(!engine_moved(
        EngineState::Starting,
        Some(9000),
        Some(&moved)
    ));
    assert!(!engine_moved(EngineState::Running, Some(9000), None));
    assert!(!engine_moved(
        EngineState::Running,
        Some(9000),
        Some(&record(0, 9001))
    ));
}
