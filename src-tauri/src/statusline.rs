use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const MAX_INPUT: usize = 64 * 1024;
const MAX_OUTPUT: u64 = 16 * 1024;
const TIMEOUT: Duration = Duration::from_secs(3);

#[tauri::command]
pub async fn statusline_run(
    app: tauri::AppHandle,
    cwd: String,
    input: String,
    account_id: Option<String>,
) -> Result<Option<String>, String> {
    if input.len() > MAX_INPUT {
        return Err("status line input exceeds 64 KB".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let home = crate::dirs_home().ok_or("Home directory not found")?;
        let home = Path::new(&home);
        let config_dir = match account_id.as_deref() {
            Some(id) if id != "default" => {
                // The path sessions launch with, not its realpath: Claude keys
                // its Keychain login on this exact string (a cx profile is a
                // symlink to ~/.claude-exec).
                crate::harness::provider_account_path(&app, "claude", id)?
            }
            _ => home.join(".claude"),
        };
        run(&cwd, &input, &config_dir, home)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn settings_command(settings: &str) -> Option<String> {
    let settings: serde_json::Value = serde_json::from_str(settings).ok()?;
    let command = settings.get("statusLine")?.get("command")?.as_str()?;
    (!command.trim().is_empty()).then(|| command.to_string())
}

fn transcript_input(input: &str, config_dir: &Path) -> String {
    let Ok(serde_json::Value::Object(mut object)) = serde_json::from_str(input) else {
        return input.into();
    };
    let Some(sid) = object.get("session_id").and_then(|value| value.as_str()) else {
        return input.into();
    };
    if sid.is_empty()
        || !sid
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return input.into();
    }
    let Some(cwd) = object
        .get("cwd")
        .and_then(|value| value.as_str())
        .filter(|cwd| !cwd.is_empty())
    else {
        return input.into();
    };
    let project: String = cwd
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let path = config_dir
        .join("projects")
        .join(project)
        .join(format!("{sid}.jsonl"));
    object.insert(
        "transcript_path".into(),
        path.to_string_lossy().into_owned().into(),
    );
    serde_json::Value::Object(object).to_string()
}

fn first_line(output: &[u8]) -> Option<String> {
    String::from_utf8_lossy(output)
        .split('\n')
        .map(|line| line.trim_end_matches('\r'))
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

fn stop(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    crate::harness::terminate_all(&[child.id()]);
    #[cfg(not(unix))]
    let _ = child.kill();
    let _ = child.wait();
}

fn config_command(config_dir: &Path) -> Result<Option<String>, String> {
    let settings = match std::fs::read_to_string(config_dir.join("settings.json")) {
        Ok(settings) => settings,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    Ok(settings_command(&settings))
}

fn run(cwd: &str, input: &str, config_dir: &Path, home: &Path) -> Result<Option<String>, String> {
    if input.len() > MAX_INPUT {
        return Err("status line input exceeds 64 KB".into());
    }
    let default_config_dir = home.join(".claude");
    // An account folder that resolves to ~/.claude is the default login; never
    // export CLAUDE_CONFIG_DIR for it (that changes Claude's credential lookup).
    let config_dir = if config_dir != default_config_dir
        && std::fs::canonicalize(config_dir).ok().is_some()
        && std::fs::canonicalize(config_dir).ok() == std::fs::canonicalize(&default_config_dir).ok()
    {
        default_config_dir.as_path()
    } else {
        config_dir
    };
    let command = match config_command(config_dir)? {
        Some(command) => Some(command),
        None if config_dir != default_config_dir => config_command(&default_config_dir)?,
        None => None,
    };
    let Some(command) = command else {
        return Ok(None);
    };
    let workdir = Path::new(cwd);
    let mut command_builder = Command::new(if cfg!(windows) { "powershell.exe" } else { "/bin/sh" });
    command_builder
        .args(["-c", &command])
        .current_dir(if workdir.is_absolute() && workdir.is_dir() {
            workdir
        } else {
            home
        })
        .env("PATH", crate::harness::gui_search_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if config_dir != default_config_dir {
        command_builder
            .env("CLAUDE_CONFIG_DIR", config_dir)
            .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", config_dir);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command_builder.process_group(0);
    }
    let mut child = command_builder.spawn().map_err(|error| error.to_string())?;
    let deadline = Instant::now() + TIMEOUT;
    let mut stdin = child.stdin.take().ok_or("status line stdin unavailable")?;
    let input = transcript_input(input, config_dir);
    thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let stdout = child
        .stdout
        .take()
        .ok_or("status line stdout unavailable")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let result = stdout
            .take(MAX_OUTPUT)
            .read_to_end(&mut output)
            .map(|_| output);
        let _ = tx.send(result);
    });

    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                // A descendant may still hold stdout after the shell exits.
                // Bound that wait too, without joining either pipe thread.
                if let Some(remaining) = deadline.checked_duration_since(Instant::now()) {
                    match rx.recv_timeout(remaining) {
                        Ok(output) => {
                            return output
                                .map(|bytes| first_line(&bytes))
                                .map_err(|error| error.to_string())
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            return Err("status line stdout disconnected".into())
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                }
                break;
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => break,
            Err(error) => {
                stop(&mut child);
                return Err(error.to_string());
            }
        }
    }
    stop(&mut child);
    Err("status line timed out".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(command: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let home =
            std::env::temp_dir().join(format!("monocode-statusline-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        let settings = home.join(".claude/settings.json");
        std::fs::write(
            &settings,
            json!({ "statusLine": { "command": command } }).to_string(),
        )
        .unwrap();
        (home, settings)
    }

    #[test]
    #[cfg(windows)]
    fn runs_a_status_command_with_windows_powershell() {
        let (home, _) = fixture("Write-Output 'ready'");
        let output = run("", "{}", &home.join(".claude"), &home).unwrap();
        assert_eq!(output.as_deref(), Some("ready"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn parses_only_nonempty_settings_commands() {
        assert_eq!(
            settings_command(r#"{"statusLine":{"command":"printf hello"}}"#),
            Some("printf hello".into())
        );
        for settings in [
            "",
            "invalid",
            "{}",
            r#"{"statusLine":null}"#,
            r#"{"statusLine":{"command":1}}"#,
            r#"{"statusLine":{"command":"  "}}"#,
        ] {
            assert_eq!(settings_command(settings), None);
        }
    }

    #[test]
    fn adds_safe_transcript_paths_and_preserves_other_fields() {
        let input = json!({ "session_id": "abc-123_X", "cwd": "/repo/my.project_1", "other": 7 });
        let output: serde_json::Value = serde_json::from_str(&transcript_input(
            &input.to_string(),
            std::path::Path::new("/home/test/.claude"),
        ))
        .unwrap();
        assert_eq!(
            output["transcript_path"],
            Path::new("/home/test")
                .join(".claude/projects")
                .join("-repo-my-project-1")
                .join("abc-123_X.jsonl")
                .to_string_lossy()
                .as_ref()
        );
        assert_eq!(output["other"], 7);
        for input in [
            "not json",
            "[]",
            r#"{"session_id":"../bad","cwd":"/repo"}"#,
            r#"{"session_id":"","cwd":"/repo"}"#,
            r#"{"session_id":"safe","cwd":""}"#,
            r#"{"session_id":"safe"}"#,
        ] {
            assert_eq!(
                transcript_input(input, std::path::Path::new("/home/test/.claude")),
                input
            );
        }
    }

    #[test]
    fn returns_first_nonempty_line_without_carriage_return() {
        assert_eq!(first_line(b"\n\r\nhello\r\nsecond\n"), Some("hello".into()));
        assert_eq!(first_line(b"\n\r\n"), None);
    }

    #[test]
    fn named_account_transcript_paths_use_the_account_config_dir() {
        let output: serde_json::Value = serde_json::from_str(&transcript_input(
            r#"{"session_id":"abc-123_X","cwd":"/repo/my.project_1"}"#,
            Path::new("/home/test/.claude-exec"),
        ))
        .unwrap();
        assert_eq!(
            output["transcript_path"],
            "/home/test/.claude-exec/projects/-repo-my-project-1/abc-123_X.jsonl"
        );
    }

    #[test]
    #[cfg(unix)]
    fn account_settings_fall_back_to_home_without_a_command() {
        let (home, _) = fixture("printf home");
        let config_dir = home.join("account");
        assert_eq!(
            run("", "", &config_dir, &home).unwrap(),
            Some("home".into())
        );
        std::fs::create_dir_all(&config_dir).unwrap();
        assert_eq!(
            run("", "", &config_dir, &home).unwrap(),
            Some("home".into())
        );
        for settings in [
            "invalid",
            "{}",
            r#"{"statusLine":{"command":" "}}"#,
            r#"{"statusLine":{"command":null}}"#,
        ] {
            std::fs::write(config_dir.join("settings.json"), settings).unwrap();
            assert_eq!(
                run("", "", &config_dir, &home).unwrap(),
                Some("home".into())
            );
        }
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn account_settings_take_precedence_over_home() {
        let (home, settings) = fixture("printf account");
        let config_dir = home.join("account");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::rename(settings, config_dir.join("settings.json")).unwrap();
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(
            home.join(".claude/settings.json"),
            json!({ "statusLine": { "command": "printf home" } }).to_string(),
        )
        .unwrap();
        assert_eq!(
            run("", "", &config_dir, &home).unwrap(),
            Some("account".into())
        );
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn account_config_dir_reaches_the_status_command() {
        let (home, settings) = fixture("printf %s \"$CLAUDE_CONFIG_DIR\"");
        let config_dir = home.join("account");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::rename(&settings, config_dir.join("settings.json")).unwrap();
        let expected = Some(config_dir.to_string_lossy().into_owned());
        assert_eq!(run("", "", &config_dir, &home).unwrap(), expected);
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::rename(
            config_dir.join("settings.json"),
            home.join(".claude/settings.json"),
        )
        .unwrap();
        assert_eq!(run("", "", &config_dir, &home).unwrap(), expected);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn runs_shell_with_stdin_and_an_injectable_config_dir() {
        let (home, settings) = fixture("cat");
        let config_dir = home.join(".claude");
        assert_eq!(
            run("relative", "\nhello\r\nsecond", &config_dir, &home).unwrap(),
            Some("hello".into())
        );
        let enriched = run(
            "",
            r#"{"session_id":"safe","cwd":"/repo"}"#,
            &config_dir,
            &home,
        )
        .unwrap()
        .unwrap();
        let enriched: serde_json::Value = serde_json::from_str(&enriched).unwrap();
        assert_eq!(
            enriched["transcript_path"],
            home.join(".claude/projects/-repo/safe.jsonl")
                .to_string_lossy()
                .as_ref()
        );
        std::fs::write(
            &settings,
            r#"{"statusLine":{"command":"printf '%s' \"$PWD\""}}"#,
        )
        .unwrap();
        let cwd = home.join("project");
        std::fs::create_dir(&cwd).unwrap();
        assert_eq!(
            run(cwd.to_str().unwrap(), "", &config_dir, &home).unwrap(),
            Some(cwd.canonicalize().unwrap().to_string_lossy().into_owned())
        );
        assert_eq!(
            run("relative", "", &config_dir, &home).unwrap(),
            Some(home.canonicalize().unwrap().to_string_lossy().into_owned())
        );
        assert_eq!(
            run("/missing/statusline/dir", "", &config_dir, &home).unwrap(),
            Some(home.canonicalize().unwrap().to_string_lossy().into_owned())
        );
        std::fs::remove_file(&settings).unwrap();
        assert_eq!(
            run("", "", &home.join("missing-config"), &home).unwrap(),
            None
        );
        assert!(run("", &"x".repeat(64 * 1024 + 1), &config_dir, &home).is_err());
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn bounds_stdout_and_times_out_even_when_a_grandchild_holds_the_pipes() {
        let (home, settings) = fixture("yes x");
        let config_dir = home.join(".claude");
        crate::harness::gui_search_path();
        let started = std::time::Instant::now();
        assert_eq!(run("", "", &config_dir, &home).unwrap(), Some("x".into()));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        std::fs::write(
            &settings,
            json!({ "statusLine": { "command": "sleep 30 & wait" } }).to_string(),
        )
        .unwrap();
        let started = std::time::Instant::now();
        assert_eq!(
            run("", &"x".repeat(64 * 1024), &config_dir, &home),
            Err("status line timed out".into())
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn times_out_when_the_shell_exits_but_a_descendant_keeps_stdout_open() {
        let (home, _) = fixture("sleep 30 &");
        // Exclude the existing GUI PATH helper's cold login-shell lookup from the process budget.
        crate::harness::gui_search_path();
        let started = Instant::now();
        assert_eq!(
            run("", "", &home.join(".claude"), &home),
            Err("status line timed out".into())
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        std::fs::remove_dir_all(home).unwrap();
    }
}
