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
pub async fn statusline_run(cwd: String, input: String) -> Result<Option<String>, String> {
    if input.len() > MAX_INPUT {
        return Err("status line input exceeds 64 KB".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let home = crate::dirs_home().ok_or("Home directory not found")?;
        let home = Path::new(&home);
        run(&cwd, &input, &home.join(".claude/settings.json"), home)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn settings_command(settings: &str) -> Option<String> {
    let settings: serde_json::Value = serde_json::from_str(settings).ok()?;
    let command = settings.get("statusLine")?.get("command")?.as_str()?;
    (!command.trim().is_empty()).then(|| command.to_string())
}

fn transcript_input(input: &str, home: &Path) -> String {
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
    let path = home
        .join(".claude/projects")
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
    #[cfg(not(unix))]
    let _ = child.kill();
    let _ = child.wait();
}

fn run(cwd: &str, input: &str, settings: &Path, home: &Path) -> Result<Option<String>, String> {
    if input.len() > MAX_INPUT {
        return Err("status line input exceeds 64 KB".into());
    }
    let settings = match std::fs::read_to_string(settings) {
        Ok(settings) => settings,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let Some(command) = settings_command(&settings) else {
        return Ok(None);
    };
    let workdir = Path::new(cwd);
    let mut command_builder = Command::new("/bin/sh");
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
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command_builder.process_group(0);
    }
    let mut child = command_builder.spawn().map_err(|error| error.to_string())?;
    let deadline = Instant::now() + TIMEOUT;
    let mut stdin = child.stdin.take().ok_or("status line stdin unavailable")?;
    let input = transcript_input(input, home);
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

    #[cfg(unix)]
    fn fixture(command: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let home =
            std::env::temp_dir().join(format!("monocode-statusline-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        let settings = home.join("settings.json");
        std::fs::write(
            &settings,
            json!({ "statusLine": { "command": command } }).to_string(),
        )
        .unwrap();
        (home, settings)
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
            std::path::Path::new("/home/test"),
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
                transcript_input(input, std::path::Path::new("/home/test")),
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
    #[cfg(unix)]
    fn runs_shell_with_stdin_and_an_injectable_settings_path() {
        let (home, settings) = fixture("cat");
        assert_eq!(
            run("relative", "\nhello\r\nsecond", &settings, &home).unwrap(),
            Some("hello".into())
        );
        let enriched = run(
            "",
            r#"{"session_id":"safe","cwd":"/repo"}"#,
            &settings,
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
            run(cwd.to_str().unwrap(), "", &settings, &home).unwrap(),
            Some(cwd.canonicalize().unwrap().to_string_lossy().into_owned())
        );
        assert_eq!(
            run("relative", "", &settings, &home).unwrap(),
            Some(home.canonicalize().unwrap().to_string_lossy().into_owned())
        );
        assert_eq!(
            run("/missing/statusline/dir", "", &settings, &home).unwrap(),
            Some(home.canonicalize().unwrap().to_string_lossy().into_owned())
        );
        assert_eq!(
            run("", "", &home.join("missing.json"), &home).unwrap(),
            None
        );
        assert!(run("", &"x".repeat(64 * 1024 + 1), &settings, &home).is_err());
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn bounds_stdout_and_times_out_even_when_a_grandchild_holds_the_pipes() {
        let (home, settings) = fixture("yes x");
        crate::harness::gui_search_path();
        let started = std::time::Instant::now();
        assert_eq!(run("", "", &settings, &home).unwrap(), Some("x".into()));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        std::fs::write(
            &settings,
            json!({ "statusLine": { "command": "sleep 30 & wait" } }).to_string(),
        )
        .unwrap();
        let started = std::time::Instant::now();
        assert_eq!(
            run("", &"x".repeat(64 * 1024), &settings, &home),
            Err("status line timed out".into())
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn times_out_when_the_shell_exits_but_a_descendant_keeps_stdout_open() {
        let (home, settings) = fixture("sleep 30 &");
        // Exclude the existing GUI PATH helper's cold login-shell lookup from the process budget.
        crate::harness::gui_search_path();
        let started = Instant::now();
        assert_eq!(
            run("", "", &settings, &home),
            Err("status line timed out".into())
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        std::fs::remove_dir_all(home).unwrap();
    }
}
