use super::*;
use std::ffi::OsString;
use std::path::PathBuf;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("monocode-smoke-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn config(&self) -> SmokeConfig {
        SmokeConfig {
            script: serde_json::json!({ "name": "test" }),
            out_dir: self.0.clone(),
            launched_at_ms: 123,
        }
    }

    fn env(&self, key: &str) -> Option<OsString> {
        match key {
            "MONOCODE_SMOKE" => Some(self.0.join("script.json").into_os_string()),
            "MONOCODE_SMOKE_OUT" => Some(self.0.join("out").into_os_string()),
            _ => None,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn snapshot_names_match_contract() {
    for name in ["a", "0", "01-reply", &"a".repeat(64)] {
        assert!(validate_name(name, false).is_ok(), "{name}");
    }
    for name in [
        "",
        "-a",
        ".a",
        "A",
        "a.png",
        "a_b",
        "a/b",
        "../a",
        "é",
        &"a".repeat(65),
    ] {
        assert!(validate_name(name, false).is_err(), "{name}");
    }
}

#[test]
fn write_names_match_contract_without_parent_components() {
    for name in ["a", "0", "result.json", "a-b.c", "a.", &"a".repeat(64)] {
        assert!(validate_name(name, true).is_ok(), "{name}");
    }
    for name in [
        "",
        ".",
        "..",
        "../outside",
        "a/../b",
        "a..b",
        "/tmp/a",
        "a/b",
        "a\\b",
        "A",
        "a_b",
        "é",
        &"a".repeat(65),
    ] {
        assert!(validate_name(name, true).is_err(), "{name}");
    }
}

#[test]
fn config_is_disabled_unless_both_env_vars_exist() {
    let fixture = Fixture::new();
    assert!(config_from_env(|_| None, 123).unwrap().is_none());
    for missing in ["MONOCODE_SMOKE", "MONOCODE_SMOKE_OUT"] {
        assert!(config_from_env(
            |key| if key == missing {
                None
            } else {
                fixture.env(key)
            },
            123
        )
        .unwrap()
        .is_none());
    }
}

#[test]
fn config_reads_script_and_serializes_camel_case() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.0.join("script.json"),
        r#"{"name":"test","steps":[]}"#,
    )
    .unwrap();
    let config = config_from_env(|key| fixture.env(key), 123)
        .unwrap()
        .unwrap();
    assert_eq!(config.script["name"], "test");
    assert_eq!(config.out_dir, fixture.0.join("out"));
    let json = serde_json::to_value(config).unwrap();
    assert_eq!(json["launchedAtMs"], 123);
    assert!(json.get("outDir").is_some());
    assert!(json.get("launched_at_ms").is_none());
}

#[test]
fn config_rejects_relative_paths() {
    let fixture = Fixture::new();
    for relative in ["MONOCODE_SMOKE", "MONOCODE_SMOKE_OUT"] {
        let error = config_from_env(
            |key| {
                if key == relative {
                    Some("relative".into())
                } else {
                    fixture.env(key)
                }
            },
            123,
        )
        .unwrap_err();
        assert!(error.contains("absolute"), "{error}");
    }
}

#[test]
fn config_reports_missing_and_invalid_script() {
    let fixture = Fixture::new();
    assert!(config_from_env(|key| fixture.env(key), 123)
        .unwrap_err()
        .contains("read"));
    std::fs::write(fixture.0.join("script.json"), "not json").unwrap();
    assert!(config_from_env(|key| fixture.env(key), 123)
        .unwrap_err()
        .contains("parse"));
}

#[test]
fn smoke_write_creates_output_and_preserves_contents() {
    let fixture = Fixture::new();
    let mut config = fixture.config();
    config.out_dir = fixture.0.join("nested");
    write_contents(&config, "result.json", "hello 🦀").unwrap();
    assert_eq!(
        std::fs::read_to_string(config.out_dir.join("result.json")).unwrap(),
        "hello 🦀"
    );
}

#[test]
fn smoke_write_caps_utf8_bytes_at_five_megabytes() {
    let fixture = Fixture::new();
    let config = fixture.config();
    let contents = "x".repeat(MAX_WRITE_BYTES);
    write_contents(&config, "limit", &contents).unwrap();
    assert_eq!(
        std::fs::metadata(config.out_dir.join("limit"))
            .unwrap()
            .len(),
        MAX_WRITE_BYTES as u64
    );
    assert!(write_contents(&config, "oversize", &(contents + "x")).is_err());
    assert!(write_contents(&config, "utf8", &"é".repeat(MAX_WRITE_BYTES / 2 + 1)).is_err());
    assert!(!config.out_dir.join("oversize").exists());
    assert!(!config.out_dir.join("utf8").exists());
}

#[test]
fn smoke_write_rejects_traversal() {
    let fixture = Fixture::new();
    for name in ["../escaped", "a/b", "/tmp/escaped", "a..b", "a\\b"] {
        assert!(write_contents(&fixture.config(), name, "bad").is_err());
    }
    assert_eq!(std::fs::read_dir(&fixture.0).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn smoke_write_does_not_follow_output_symlinks() {
    let fixture = Fixture::new();
    let outside = Fixture::new();
    let target = outside.0.join("target");
    std::fs::write(&target, "unchanged").unwrap();
    std::os::unix::fs::symlink(&target, fixture.0.join("result.json")).unwrap();
    assert!(write_contents(&fixture.config(), "result.json", "bad").is_err());
    assert_eq!(std::fs::read_to_string(target).unwrap(), "unchanged");
}

#[test]
fn smoke_write_replaces_hard_links_without_changing_files_outside_output() {
    let fixture = Fixture::new();
    let outside = Fixture::new();
    let target = outside.0.join("target");
    std::fs::write(&target, "unchanged").unwrap();
    std::fs::hard_link(&target, fixture.0.join("result.json")).unwrap();
    write_contents(&fixture.config(), "result.json", "result").unwrap();
    assert_eq!(std::fs::read_to_string(target).unwrap(), "unchanged");
    assert_eq!(
        std::fs::read_to_string(fixture.0.join("result.json")).unwrap(),
        "result"
    );
}

#[cfg(unix)]
#[test]
fn smoke_write_replaces_existing_fifo_with_regular_file() {
    use std::os::unix::{ffi::OsStrExt, fs::OpenOptionsExt};
    let fixture = Fixture::new();
    let path = fixture.0.join("result.json");
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    // SAFETY: c_path is a valid NUL-terminated pathname.
    assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);
    // Keep a nonblocking reader open so the old implementation can be tested
    // without hanging forever when it opens this FIFO for writing.
    let _fifo = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(&path)
        .unwrap();
    write_contents(&fixture.config(), "result.json", "result").unwrap();
    assert!(std::fs::metadata(&path).unwrap().is_file());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "result");
}

#[test]
fn smoke_snapshot_accepts_a_64_character_name_before_png_suffix() {
    let fixture = Fixture::new();
    let name = "a".repeat(64);
    validate_name(&name, false).unwrap();
    let path = write_bytes(&fixture.0, &format!("{name}.png"), b"image").unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"image");
}

#[test]
fn smoke_state_enforces_the_build_gate() {
    let fixture = Fixture::new();
    let state = SmokeState(Ok(Some(fixture.config())));
    if cfg!(debug_assertions) {
        assert!(state.active().is_ok());
        assert!(state.config().unwrap().is_some());
    } else {
        assert!(state.active().is_err());
        assert!(state.config().unwrap().is_none());
    }
    assert!(SmokeState(Ok(None)).active().is_err());
    assert!(SmokeState(Err("bad config".into())).active().is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn smoke_rss_reports_positive_resident_bytes() {
    assert!(resident_bytes().unwrap() > 0);
}

#[test]
fn smoke_exit_preserves_status_and_runs_cleanup_before_terminating() {
    const CHILD_ENV: &str = "MONOCODE_SMOKE_TEST_EXIT";
    if let Ok(payload) = std::env::var(CHILD_ENV) {
        let (code, marker): (i32, PathBuf) = serde_json::from_str(&payload).unwrap();
        finish_exit(code, || std::fs::write(marker, "cleaned up").unwrap());
    }
    let fixture = Fixture::new();
    for code in [0, 1, 17] {
        let marker = fixture.0.join(format!("exit-{code}"));
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "smoke::tests::smoke_exit_preserves_status_and_runs_cleanup_before_terminating",
            ])
            .env(CHILD_ENV, serde_json::to_string(&(code, &marker)).unwrap())
            .output()
            .unwrap();
        assert_eq!(
            output.status.code(),
            Some(code),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(std::fs::read_to_string(marker).unwrap(), "cleaned up");
    }
}

#[test]
fn seeded_binary_paths_come_from_the_script_seed() {
    let fixture = Fixture::new();
    let mut config = fixture.config();
    config.script = serde_json::json!({
        "name": "test",
        "seed": { "localStorage": {
            "monocode.providerBinaryPaths.v1": "{\"codex\":\"/tmp/fake-codex.mjs\"}"
        } }
    });
    let state = SmokeState(Ok(Some(config)));
    let paths = state.seeded_binary_paths().unwrap();
    assert_eq!(
        paths.get("codex").map(String::as_str),
        Some("/tmp/fake-codex.mjs")
    );

    let none = SmokeState(Ok(Some(fixture.config())));
    assert!(none.seeded_binary_paths().is_none());
    assert!(SmokeState(Ok(None)).seeded_binary_paths().is_none());
}
