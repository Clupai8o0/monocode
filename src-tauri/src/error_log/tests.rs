use super::*;
use std::fs::File;
use std::process::Command;

fn temp_log() -> ErrorLog {
    ErrorLog::new(std::env::temp_dir().join(format!("monocode-errors-{}", uuid::Uuid::new_v4())))
}

fn read_entries(log: &ErrorLog, name: &str) -> Vec<ErrorEntry> {
    fs::read_to_string(log.dir.join(name))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn append_json_lines() {
    let log = temp_log();
    log.append(vec![
        rust_entry("harness:spawn", "could not spawn", ErrorKind::Reported),
        rust_entry("test", "second", ErrorKind::Reported),
    ])
    .unwrap();
    let entries = read_entries(&log, "errors.jsonl");
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].message, "could not spawn");
    assert_eq!(entries[0].app_version, env!("CARGO_PKG_VERSION"));
    assert!(time::OffsetDateTime::parse(
        &entries[0].time,
        &time::format_description::well_known::Rfc3339
    )
    .is_ok());
    fs::remove_dir_all(log.dir).unwrap();
}

#[test]
fn caps_sizes_at_utf8_boundaries_and_rejects_large_batches() {
    let log = temp_log();
    let mut entry = rust_entry("test", &"🦀".repeat(2000), ErrorKind::Reported);
    entry.stack = Some("🦀".repeat(6000));
    log.append(vec![entry.clone()]).unwrap();
    let entries = read_entries(&log, "errors.jsonl");
    assert_eq!(entries[0].message.len(), 4096);
    assert_eq!(entries[0].stack.as_ref().unwrap().len(), 16384);
    assert!(log.append(vec![entry; 101]).is_err());
    assert_eq!(read_entries(&log, "errors.jsonl").len(), 1);
    fs::remove_dir_all(log.dir).unwrap();
}

#[test]
fn rotates_before_crossing_limit_and_keeps_one_old_file() {
    let log = temp_log();
    fs::create_dir_all(&log.dir).unwrap();
    fs::write(log.dir.join("errors.1.jsonl"), "old rotation").unwrap();
    let file = File::create(log.dir.join("errors.jsonl")).unwrap();
    file.set_len(MAX_LOG_BYTES).unwrap();
    log.append(vec![rust_entry("test", "new file", ErrorKind::Reported)])
        .unwrap();
    assert_eq!(
        fs::metadata(log.dir.join("errors.1.jsonl")).unwrap().len(),
        MAX_LOG_BYTES
    );
    assert_eq!(read_entries(&log, "errors.jsonl")[0].message, "new file");
    assert_eq!(fs::read_dir(&log.dir).unwrap().count(), 2);
    fs::remove_dir_all(log.dir).unwrap();
}

#[test]
fn rotates_when_the_next_line_would_exceed_limit() {
    let log = temp_log();
    fs::create_dir_all(&log.dir).unwrap();
    File::create(log.dir.join("errors.jsonl"))
        .unwrap()
        .set_len(MAX_LOG_BYTES - 1)
        .unwrap();
    log.append(vec![rust_entry("test", "over limit", ErrorKind::Reported)])
        .unwrap();
    assert!(log.dir.join("errors.1.jsonl").exists());
    fs::remove_dir_all(log.dir).unwrap();
}

#[test]
fn panic_hook_writes_even_while_the_writer_is_locked() {
    let log = temp_log();
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "error_log::tests::panic_child", "--ignored"])
        .env("MONOCODE_ERROR_TEST_DIR", &log.dir)
        .status()
        .unwrap();
    assert!(status.success());
    let entries = read_entries(&log, "errors.jsonl");
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|e| matches!(e.kind, ErrorKind::Panic)));
    assert!(entries[0].message.contains("panic payload"));
    assert!(entries[0].message.contains("tests.rs:"));
    assert!(log.dir.join("previous-hook").exists());
    fs::remove_dir_all(log.dir).unwrap();
}

// A separate process keeps hook changes isolated from every other Rust test.
#[test]
#[ignore]
fn panic_child() {
    let dir = PathBuf::from(std::env::var_os("MONOCODE_ERROR_TEST_DIR").unwrap());
    let log = Box::leak(Box::new(ErrorLog::new(dir.clone())));
    std::panic::set_hook(Box::new(move |_| {
        fs::write(dir.join("previous-hook"), "called").unwrap();
    }));
    install_panic_hook(log);
    assert!(std::panic::catch_unwind(|| panic!("panic payload")).is_err());
    let _guard = log.write_lock.lock().unwrap();
    assert!(std::panic::catch_unwind(|| panic!("panic with lock held")).is_err());
}

#[test]
fn rust_fingerprint_masks_volatile_values() {
    let first = rust_entry(
        "harness:spawn",
        "Failed 12 0xabc123 /Users/a/a.ts",
        ErrorKind::Reported,
    );
    let next = rust_entry(
        "harness:spawn",
        "Failed 99 0xdef456 /home/b/b.ts",
        ErrorKind::Reported,
    );
    assert_eq!(first.fingerprint, next.fingerprint);
    assert_ne!(
        first.fingerprint,
        rust_entry(
            "other",
            "Failed 99 0xdef456 /home/b/b.ts",
            ErrorKind::Reported
        )
        .fingerprint
    );
}
