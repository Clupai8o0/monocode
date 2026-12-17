use crate::operator_policy::{run_command, VerifyOutcome, VerifyRuns};
use std::ffi::OsString;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

#[derive(Default)]
pub struct LearnRuns(VerifyRuns);

// One preparation at a time, so a retry never races a cancelled run's first copy.
static PREPARING: Mutex<()> = Mutex::new(());

fn preparing() -> std::sync::MutexGuard<'static, ()> {
    PREPARING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(serde::Serialize)]
pub struct Opened {
    scratch: PathBuf,
    created: bool,
}

fn valid_id(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|ch: char| ch.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(ErrorKind::InvalidInput, message)
}

fn relative(name: &str) -> io::Result<&Path> {
    if name.trim().is_empty()
        || name.encode_utf16().count() > 200
        || name.starts_with('/')
        || name.contains(['\\', ':', '\0'])
        || name
            .split('/')
            .any(|part| part == ".." || part.eq_ignore_ascii_case(".git"))
    {
        return Err(invalid("Use a relative path inside the exercise folder."));
    }
    Ok(Path::new(name))
}

// Compare aliases before relative() rejects parent components. Never open the folded path.
fn exercise_path_key(name: &str) -> String {
    let mut parts = Vec::new();
    for part in name.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    parts.join("/").to_lowercase().nfc().collect()
}

fn check_tests(file: Option<&str>, tests: &[String]) -> io::Result<()> {
    if let Some(name) = file {
        let key = exercise_path_key(name);
        if tests.iter().any(|test| exercise_path_key(test) == key) {
            return Err(invalid("Exercise tests overlap the editable file."));
        }
        relative(name)?;
    }
    Ok(())
}

fn source_dir(pack_dir: &Path, dir: &str) -> io::Result<PathBuf> {
    let pack = pack_dir.canonicalize()?;
    let source = pack.join(relative(dir)?).canonicalize()?;
    if !pack.is_dir() || !source.is_dir() || !source.starts_with(&pack) {
        return Err(invalid("The exercise folder must be inside the pack."));
    }
    Ok(source)
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Directory junctions can redirect writes just like symlinks.
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn real_dir(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() || linked(&meta) {
        return Err(invalid("Choose a folder without symbolic links."));
    }
    Ok(())
}

// Check each parent before creating anything under it.
fn ensure_dir(path: &Path) -> io::Result<()> {
    match fs::create_dir(path) {
        Err(error) if error.kind() == ErrorKind::AlreadyExists => real_dir(path),
        result => result,
    }
}

fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut input = options.open(from)?;
    let meta = input.metadata()?;
    if !meta.is_file() {
        return Err(invalid("Expected a regular exercise file."));
    }
    let mut output = fs::File::create_new(to)?;
    io::copy(&mut input, &mut output)?;
    output.set_permissions(meta.permissions())
}

fn copy_starter(source: &Path, scratch: &Path) -> io::Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        let meta = fs::symlink_metadata(entry.path())?;
        if linked(&meta) || name.eq_ignore_ascii_case(".git") {
            continue;
        }
        let target = scratch.join(name);
        if meta.is_dir() {
            fs::create_dir(&target)?;
            copy_starter(&entry.path(), &target)?;
        } else if meta.is_file() {
            copy_file(&entry.path(), &target)?;
        }
    }
    Ok(())
}

// A previous run may have left a link on the path the editor will open.
fn check_edit_path(scratch: &Path, name: &str) -> io::Result<()> {
    let mut current = scratch.to_owned();
    for part in relative(name)? {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if linked(&meta) => {
                return Err(invalid("The exercise file cannot be a link."))
            }
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => break,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn refresh_test(source: &Path, scratch: &Path, name: &str) -> io::Result<()> {
    let path = relative(name)?;
    let file = path
        .file_name()
        .ok_or_else(|| invalid("Missing test file name."))?;
    let mut from = source.to_owned();
    let mut to = scratch.to_owned();
    for part in path.parent().unwrap_or(Path::new("")).iter() {
        from.push(part);
        real_dir(&from)?;
        to.push(part);
        ensure_dir(&to)?;
    }
    from.push(file);
    let meta = fs::symlink_metadata(&from)?;
    if !meta.is_file() || linked(&meta) {
        return Err(invalid("The exercise test must be a regular file."));
    }
    // Replace the directory entry, never truncate through a symlink or hard link.
    let temp = to.join(format!(".test-{}", Uuid::new_v4()));
    let result = copy_file(&from, &temp).and_then(|()| fs::rename(&temp, to.join(file)));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn exercise_env() -> Vec<(OsString, OsString)> {
    // Limit the inherited environment to paths and locale.
    [
        "HOME",
        "LANG",
        "TMPDIR",
        "TEMP",
        "TMP",
        "SystemRoot",
        "USERPROFILE",
        "PATHEXT",
        "ComSpec",
    ]
    .into_iter()
    .filter_map(|key| std::env::var_os(key).map(|value| (key.into(), value)))
    .collect()
}

fn starter_commit(scratch: &Path) -> io::Result<()> {
    let path = crate::harness::cached_gui_search_path();
    for args in [
        &["init", "--quiet", "--template="][..],
        &["add", "--all", "--force"],
        &[
            "commit",
            "--quiet",
            "--allow-empty",
            "--no-gpg-sign",
            "-m",
            "starter",
        ],
    ] {
        let mut git = Command::new("git");
        crate::hide_window_console(&mut git);
        let result = git
            .current_dir(scratch)
            .env_clear()
            .envs(exercise_env())
            .env("PATH", &path)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .args([
                "-c",
                "user.name=MonoCode",
                "-c",
                "user.email=learn@localhost",
            ])
            .args(args)
            .output();
        match result {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
            Ok(output) if !output.status.success() => {
                return Err(io::Error::other(
                    String::from_utf8_lossy(&output.stderr).into_owned(),
                ));
            }
            Ok(_) => {}
        }
    }
    Ok(())
}

// On a case-insensitive volume two distinct progress ids can name the same folder.
fn check_spelling(parent: &Path, id: &str) -> io::Result<()> {
    for entry in fs::read_dir(parent)? {
        if entry?.file_name() == id {
            return Ok(());
        }
    }
    Err(invalid(
        "Another exercise uses this folder with different capitalization.",
    ))
}

fn prepare(
    data: &Path,
    pack_dir: &Path,
    pack: &str,
    step: &str,
    dir: &str,
) -> io::Result<(PathBuf, Opened)> {
    if !valid_id(pack) || !valid_id(step) {
        return Err(invalid("Invalid pack or step id."));
    }
    let source = source_dir(pack_dir, dir)?;
    fs::create_dir_all(data)?;
    let root = data.join("learn-scratch");
    ensure_dir(&root)?;
    let parent = root.join(pack);
    ensure_dir(&parent)?;
    check_spelling(&root, pack)?;
    let scratch = parent.join(step);
    if parent.canonicalize()?.starts_with(&source) {
        return Err(invalid("The starter cannot contain the scratch folder."));
    }
    match real_dir(&scratch) {
        Ok(()) => {
            check_spelling(&parent, step)?;
            return Ok((
                source,
                Opened {
                    scratch,
                    created: false,
                },
            ));
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    // Publish only a completed starter. A failed first copy can be retried safely.
    let temp = parent.join(format!(".starter-{}", Uuid::new_v4()));
    fs::create_dir(&temp)?;
    let result = copy_starter(&source, &temp)
        .and_then(|()| starter_commit(&temp))
        .and_then(|()| fs::rename(&temp, &scratch));
    if let Err(error) = result {
        let _ = fs::remove_dir_all(temp);
        // Another app window may have published the same starter first.
        return match real_dir(&scratch) {
            Ok(()) => Ok((
                source,
                Opened {
                    scratch,
                    created: false,
                },
            )),
            Err(_) => Err(error),
        };
    }
    Ok((
        source,
        Opened {
            scratch,
            created: true,
        },
    ))
}

#[tauri::command]
pub async fn learn_exercise_open(
    app: AppHandle,
    pack_dir: PathBuf,
    pack: String,
    step: String,
    dir: String,
    file: Option<String>,
) -> Result<Opened, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _preparing = preparing();
        let (_, opened) =
            prepare(&data, &pack_dir, &pack, &step, &dir).map_err(|e| e.to_string())?;
        if let Some(name) = file {
            check_edit_path(&opened.scratch, &name).map_err(|e| e.to_string())?;
        }
        Ok(opened)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn learn_exercise_run(
    app: AppHandle,
    state: tauri::State<'_, LearnRuns>,
    pack_dir: PathBuf,
    pack: String,
    step: String,
    dir: String,
    file: Option<String>,
    test: String,
    tests: Vec<String>,
    run_id: String,
) -> Result<VerifyOutcome, String> {
    if test.trim().is_empty() || test.encode_utf16().count() > 500 || test.contains('\0') {
        return Err("Invalid exercise test command.".into());
    }
    check_tests(file.as_deref(), &tests).map_err(|e| e.to_string())?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let lease = state.inner().0.start(run_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let scratch = {
            let _preparing = preparing();
            let (source, opened) =
                prepare(&data, &pack_dir, &pack, &step, &dir).map_err(|e| e.to_string())?;
            for name in tests {
                refresh_test(&source, &opened.scratch, &name).map_err(|e| e.to_string())?;
            }
            opened.scratch
        };
        run_command(
            &scratch,
            &test,
            lease,
            Duration::from_secs(120),
            exercise_env(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn learn_exercise_cancel(state: tauri::State<'_, LearnRuns>, run_id: String) {
    state.inner().0.cancel(&run_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("learn-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("pack/start/sub")).unwrap();
            Self(root)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn ids_and_paths_cannot_escape() {
        assert!(valid_id("A0-_"));
        assert!(valid_id(&"x".repeat(128)));
        for id in ["", "-x", "_x", "a/b", ".", "..", "a.b", "é", "a\n"] {
            assert!(!valid_id(id));
        }
        assert!(!valid_id(&"x".repeat(129)));
        for path in [
            "",
            "/abs",
            "C:/file",
            "a\\b",
            "a/../b",
            "../../file",
            ".git/config",
        ] {
            assert!(relative(path).is_err());
        }
        assert!(relative(&"x".repeat(201)).is_err());
        let temp = Temp::new();
        let pack = temp.0.join("pack");
        assert_eq!(
            source_dir(&pack, "./start").unwrap(),
            pack.join("start").canonicalize().unwrap()
        );
        fs::write(pack.join("file"), "x").unwrap();
        assert!(source_dir(&pack.join("file"), ".").is_err());
        assert!(source_dir(&pack, "file").is_err());
        assert!(source_dir(&pack, "missing").is_err());
    }

    #[test]
    fn refreshed_tests_cannot_replace_the_editable_file() {
        for (file, test) in [
            ("src/main.rs", "src/main.rs"),
            ("./src/main.rs", "SRC//./Main.RS"),
            ("src/main.rs", "./src/a/b/../../MAIN.rs"),
            ("src/old/../main.rs", "src/main.rs"),
            ("café.js", "CAFE\u{301}.js"),
        ] {
            let tests = vec!["other.rs".to_owned(), test.to_owned()];
            assert_eq!(
                check_tests(Some(file), &tests).unwrap_err().to_string(),
                "Exercise tests overlap the editable file."
            );
        }
        let tests = vec!["tests/main.rs".to_owned()];
        assert!(check_tests(Some("src/main.rs"), &tests).is_ok());
        assert!(check_tests(None, &tests).is_ok());
    }

    #[test]
    fn reopening_keeps_work_and_only_declared_tests_are_replaced() {
        let temp = Temp::new();
        let data = temp.0.join("data");
        let pack = temp.0.join("pack");
        let start = pack.join("start");
        fs::write(start.join("work"), "starter").unwrap();
        fs::write(start.join("sub/check"), "original").unwrap();
        fs::create_dir(start.join(".git")).unwrap();
        fs::write(start.join(".git/config"), "do not copy").unwrap();
        let (source, opened) = prepare(&data, &pack, "demo", "one", "start").unwrap();
        assert!(opened.created);
        let scratch = opened.scratch;
        assert_eq!(scratch, data.join("learn-scratch/demo/one"));
        assert!(check_spelling(scratch.parent().unwrap(), "One").is_err());
        assert!(check_edit_path(&scratch, "work").is_ok());
        assert_eq!(fs::read_to_string(scratch.join("work")).unwrap(), "starter");
        fs::write(scratch.join("work"), "edited").unwrap();
        fs::write(scratch.join("sub/check"), "changed").unwrap();
        fs::write(start.join("sub/check"), "fresh").unwrap();
        let (_, again) = prepare(&data, &pack, "demo", "one", "start").unwrap();
        assert!(!again.created);
        assert_eq!(
            fs::read_to_string(scratch.join("sub/check")).unwrap(),
            "changed"
        );
        refresh_test(&source, &scratch, "sub/check").unwrap();
        assert_eq!(
            fs::read_to_string(scratch.join("sub/check")).unwrap(),
            "fresh"
        );
        assert_eq!(fs::read_to_string(scratch.join("work")).unwrap(), "edited");
        assert!(refresh_test(&source, &scratch, "../work").is_err());
        assert!(refresh_test(&source, &scratch, "sub").is_err());
        assert!(refresh_test(&source, &scratch, "missing").is_err());
    }

    #[test]
    fn racing_first_opens_share_one_starter() {
        let temp = Temp::new();
        let data = temp.0.join("data");
        let pack = temp.0.join("pack");
        for index in 0..40 {
            fs::write(pack.join(format!("start/file{index}")), "starter").unwrap();
        }
        let opened: Vec<bool> = std::thread::scope(|scope| {
            let runs: Vec<_> = (0..4)
                .map(|_| scope.spawn(|| prepare(&data, &pack, "demo", "race", "start")))
                .collect();
            runs.into_iter()
                .map(|run| run.join().unwrap().unwrap().1.created)
                .collect()
        });
        assert!(opened.iter().filter(|created| **created).count() <= 1);
        let left: Vec<_> = fs::read_dir(data.join("learn-scratch/demo"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left, ["race"]);
    }

    #[cfg(unix)]
    #[test]
    fn neither_side_follows_links_outside_the_copy_tree() {
        use std::os::unix::fs::symlink;
        let temp = Temp::new();
        let pack = temp.0.join("pack");
        let source = pack.join("start");
        let scratch = temp.0.join("scratch");
        fs::create_dir(&scratch).unwrap();
        let outside = temp.0.join("check");
        fs::write(&outside, "keep").unwrap();
        symlink(&temp.0, pack.join("outside")).unwrap();
        assert!(source_dir(&pack, "outside").is_err());
        symlink(&outside, source.join("linked")).unwrap();
        symlink(&temp.0, source.join("other")).unwrap();
        copy_starter(&source, &scratch).unwrap();
        assert!(!scratch.join("linked").exists());
        assert!(!scratch.join("other").exists());
        assert!(refresh_test(&source, &scratch, "linked").is_err());
        assert!(refresh_test(&source, &scratch, "other/check").is_err());
        fs::write(source.join("sub/check"), "new").unwrap();
        fs::remove_dir(scratch.join("sub")).unwrap();
        symlink(&temp.0, scratch.join("sub")).unwrap();
        assert!(refresh_test(&source, &scratch, "sub/check").is_err());
        symlink(&outside, scratch.join("file")).unwrap();
        assert!(check_edit_path(&scratch, "sub/check").is_err());
        assert!(check_edit_path(&scratch, "file").is_err());
        assert!(check_edit_path(&scratch, "../check").is_err());
        assert!(check_edit_path(&scratch, "new/file").is_ok());
        symlink(&temp.0, temp.0.join("learn-scratch")).unwrap();
        assert!(prepare(&temp.0, &pack, "demo", "one", "start").is_err());
        assert_eq!(fs::read_to_string(outside).unwrap(), "keep");
    }
}
