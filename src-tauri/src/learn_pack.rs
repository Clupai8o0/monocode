use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use time::{Duration, OffsetDateTime, PrimitiveDateTime};

const CONFLICT: &str = "Pack changed on disk. Try again.";

#[derive(Debug, serde::Serialize)]
pub struct PackWrite {
    backup: Option<String>,
}

fn pack_dir(folder: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    if slug.is_empty()
        || slug.len() > 64
        || slug.starts_with('-')
        || !slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(io::Error::other("Use a pack slug of 1 to 64 lowercase letters, digits and dashes, starting with a letter or digit."));
    }
    if !folder.is_absolute() {
        return Err(io::Error::other(
            "Pick a Courses folder in Settings > Learn first.",
        ));
    }
    let root = folder.canonicalize()?;
    let dir = root.join(slug);
    if create {
        if let Err(e) = fs::create_dir(&dir) {
            if e.kind() != ErrorKind::AlreadyExists {
                return Err(e);
            }
        }
    } else if !dir.try_exists()? {
        return Err(io::Error::other(CONFLICT));
    }
    let real = dir.canonicalize()?;
    if real.parent() != Some(&root) || !real.is_dir() {
        return Err(io::Error::other(
            "The pack folder must be directly inside the Courses folder.",
        ));
    }
    // A link named like the slug can point at another pack's folder.
    if real.file_name() != Some(std::ffi::OsStr::new(slug)) {
        return Err(io::Error::other(
            "Name the pack folder exactly like its slug.",
        ));
    }
    Ok(real)
}

fn current(file: &Path) -> io::Result<Option<String>> {
    match fs::symlink_metadata(file) {
        Ok(meta) if meta.is_file() => fs::read_to_string(file).map(Some),
        Ok(_) => Err(io::Error::other(
            "Use a regular file for pack.json, not a link.",
        )),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn write_new(path: &Path, text: &str) -> io::Result<()> {
    let mut options = File::options();
    options.create_new(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    if let Err(error) = file
        .write_all(text.as_bytes())
        .and_then(|_| file.sync_all())
    {
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

/// Writes the backup and returns it with the older copies past the last twenty.
/// The caller deletes those once the new pack is in place.
fn backup(dir: &Path, old: &str) -> io::Result<(String, Vec<PathBuf>)> {
    let history = dir.join(".history");
    fs::create_dir_all(&history)?;
    if history.canonicalize()? != history || !fs::symlink_metadata(&history)?.is_dir() {
        return Err(io::Error::other("Keep .history inside the pack folder."));
    }
    let format = time::format_description::parse_borrowed::<2>(
        "pack-[year][month][day]T[hour][minute][second]Z.json",
    )
    .expect("valid backup format");
    let mut copies = Vec::new();
    for entry in fs::read_dir(&history)? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            if let Ok(stamp) =
                PrimitiveDateTime::parse(&entry.file_name().to_string_lossy(), &format)
            {
                copies.push((stamp, entry.path()));
            }
        }
    }
    copies.sort_unstable();
    // Two saves can land in one second. Keep the names unique and ordered.
    let mut now = OffsetDateTime::now_utc();
    if let Some((last, _)) = copies.last() {
        let next = last
            .assume_utc()
            .checked_add(Duration::SECOND)
            .ok_or_else(|| io::Error::other("Check the dates of the backups in .history."))?;
        now = now.max(next);
    }
    let path = history.join(now.format(&format).map_err(io::Error::other)?);
    write_new(&path, old)?;
    let stale = copies.into_iter().rev().skip(19).map(|(_, path)| path);
    Ok((path.to_string_lossy().into_owned(), stale.collect()))
}

fn replace(dir: &Path, expected: Option<&str>, text: &str) -> io::Result<PackWrite> {
    // Serialize the comparison and rename across app windows and agents.
    #[cfg(unix)]
    let lock = File::open(dir)?;
    #[cfg(unix)]
    lock.lock()?;
    #[cfg(not(unix))]
    let _guard = {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|e| e.into_inner())
    };
    let file = dir.join("pack.json");
    if current(&file)?.as_deref() != expected {
        return Err(io::Error::other(CONFLICT));
    }
    if expected == Some(text) {
        return Ok(PackWrite { backup: None });
    }
    let temp = dir.join(format!(".pack-{}.tmp", uuid::Uuid::new_v4()));
    write_new(&temp, text)?;
    let result = (|| {
        let (backup, stale) = expected.map(|old| backup(dir, old)).transpose()?.unzip();
        if current(&file)?.as_deref() != expected {
            return Err(io::Error::other(CONFLICT));
        }
        // The temp file starts private. The pack keeps its mode, or gets a normal file's.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&file)
                .map(|meta| meta.permissions())
                .unwrap_or_else(|_| fs::Permissions::from_mode(0o644));
            fs::set_permissions(&temp, mode)?;
        }
        fs::rename(&temp, file)?;
        // The save is done. A copy that will not delete is tried again next time.
        for path in stale.unwrap_or_default() {
            let _ = fs::remove_file(path);
        }
        Ok(PackWrite { backup })
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn write_pack(
    folder: &Path,
    slug: &str,
    expected: Option<&str>,
    text: &str,
) -> Result<PackWrite, String> {
    if text.len() as u64 > crate::fs::MAX_TEXT_FILE_BYTES {
        return Err("Keep pack.json under 8 MiB so Learn can open it.".into());
    }
    pack_dir(folder, slug, expected.is_none())
        .and_then(|dir| replace(&dir, expected, text))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn learn_pack_write(
    folder: String,
    slug: String,
    expected: Option<String>,
    text: String,
) -> Result<PackWrite, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_pack(Path::new(&folder), &slug, expected.as_deref(), &text)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn creates_then_replaces_by_rename_and_backs_up_exact_bytes() {
        let root = tempdir().unwrap();
        let save = |old, text| write_pack(root.path(), "demo-1", old, text).unwrap();
        let first = save(None, "{\r\n}\r\n");
        let dir = root.path().join("demo-1");
        let file = dir.join("pack.json");
        assert!(first.backup.is_none());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        // A hard link keeps the original inode after a rename, unlike an in-place write.
        let original = root.path().join("original");
        fs::hard_link(&file, &original).unwrap();
        let second = save(Some("{\r\n}\r\n"), "{}\n");
        assert_eq!(fs::read_to_string(file).unwrap(), "{}\n");
        assert_eq!(fs::read_to_string(original).unwrap(), "{\r\n}\r\n");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
        let backup = second.backup.unwrap();
        assert!(backup.ends_with("Z.json"));
        assert_eq!(fs::read_to_string(backup).unwrap(), "{\r\n}\r\n");
        assert!(save(Some("{}\n"), "{}\n").backup.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_new_pack_is_a_normal_file_and_a_replaced_one_keeps_its_mode() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempdir().unwrap();
        write_pack(root.path(), "demo", None, "1").unwrap();
        let file = root.path().join("demo/pack.json");
        let mode = |file: &Path| fs::metadata(file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&file), 0o644);
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        write_pack(root.path(), "demo", Some("1"), "2").unwrap();
        assert_eq!(mode(&file), 0o640);
    }

    #[test]
    fn retains_the_last_twenty_even_for_rapid_changes() {
        let root = tempdir().unwrap();
        let save =
            |old: Option<&str>, text: &str| write_pack(root.path(), "demo", old, text).unwrap();
        save(None, "0");
        let history = root.path().join("demo/.history");
        fs::create_dir_all(&history).unwrap();
        fs::write(history.join("pack-notes.json"), "mine").unwrap();
        for n in 0..24 {
            save(Some(&n.to_string()), &(n + 1).to_string());
        }
        let mut files: Vec<_> = fs::read_dir(history)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        files.sort();
        assert_eq!(files.len(), 21);
        assert_eq!(fs::read_to_string(files.pop().unwrap()).unwrap(), "mine");
        for (i, path) in files.iter().enumerate() {
            let name = path.file_name().unwrap().to_str().unwrap();
            assert!(name.starts_with("pack-") && name.ends_with("Z.json") && name.len() == 26);
            assert_eq!(fs::read_to_string(path).unwrap(), (i + 4).to_string());
        }
    }

    #[test]
    fn stale_read_or_create_never_overwrites_or_backs_up() {
        let root = tempdir().unwrap();
        let save = |old| write_pack(root.path(), "demo", old, "new");
        assert_eq!(save(Some("gone")).unwrap_err(), CONFLICT);
        assert!(!root.path().join("demo").exists());
        save(None).unwrap();
        assert_eq!(save(None).unwrap_err(), CONFLICT);
        assert_eq!(save(Some("old")).unwrap_err(), CONFLICT);
        assert!(!root.path().join("demo/.history").exists());
        assert_eq!(
            fs::read_to_string(root.path().join("demo/pack.json")).unwrap(),
            "new"
        );
    }

    #[test]
    fn only_one_writer_can_replace_the_same_version() {
        let root = tempdir().unwrap();
        write_pack(root.path(), "demo", None, "first").unwrap();
        std::thread::scope(|scope| {
            let start = |text| write_pack(root.path(), "demo", Some("first"), text);
            let a = scope.spawn(move || start("second"));
            let b = scope.spawn(move || start("third"));
            let results = [a.join().unwrap(), b.join().unwrap()];
            assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
            assert!(results
                .iter()
                .any(|r| r.as_ref().err().map(String::as_str) == Some(CONFLICT)));
        });
    }

    #[test]
    fn refuses_a_pack_too_large_for_the_text_reader() {
        let root = tempdir().unwrap();
        let text = "x".repeat(crate::fs::MAX_TEXT_FILE_BYTES as usize + 1);
        assert!(write_pack(root.path(), "demo", None, &text).is_err());
        assert!(!root.path().join("demo/pack.json").exists());
    }

    #[test]
    fn rejects_invalid_slugs_before_creating_a_folder() {
        let root = tempdir().unwrap();
        for slug in [
            "",
            "-x",
            ".",
            "..",
            "a/b",
            "a\\b",
            "A",
            "a_b",
            "é",
            &"a".repeat(65),
        ] {
            assert!(write_pack(root.path(), slug, None, "{}").is_err(), "{slug}");
        }
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        write_pack(root.path(), &"a".repeat(64), None, "{}").unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_links_outside_courses_including_history_and_pack_file() {
        use std::os::unix::fs::symlink;
        let root = tempdir().unwrap();
        let outside = tempdir().unwrap();
        symlink(outside.path(), root.path().join("away")).unwrap();
        assert!(write_pack(root.path(), "away", None, "{}").is_err());
        assert!(!outside.path().join("pack.json").exists());
        let dir = root.path().join("demo");
        fs::create_dir(&dir).unwrap();
        fs::write(outside.path().join("other"), "mine").unwrap();
        symlink(outside.path().join("other"), dir.join("pack.json")).unwrap();
        assert!(write_pack(root.path(), "demo", Some("mine"), "{}").is_err());
        fs::remove_file(dir.join("pack.json")).unwrap();
        fs::write(dir.join("pack.json"), "old").unwrap();
        symlink(outside.path(), dir.join(".history")).unwrap();
        assert!(write_pack(root.path(), "demo", Some("old"), "{}").is_err());
        assert_eq!(fs::read_to_string(dir.join("pack.json")).unwrap(), "old");
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_named_like_the_slug_to_another_pack_folder() {
        use std::os::unix::fs::symlink;
        let root = tempdir().unwrap();
        let notes = root.path().join("notes");
        fs::create_dir(&notes).unwrap();
        symlink(&notes, root.path().join("demo")).unwrap();
        assert!(write_pack(root.path(), "demo", None, "{}").is_err());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);
        fs::write(notes.join("pack.json"), "old").unwrap();
        assert!(write_pack(root.path(), "demo", Some("old"), "{}").is_err());
        assert_eq!(fs::read_to_string(notes.join("pack.json")).unwrap(), "old");
        write_pack(root.path(), "notes", Some("old"), "{}").unwrap();
    }

    #[test]
    fn a_backup_deletes_nothing_itself() {
        let root = tempdir().unwrap();
        let dir = root.path().canonicalize().unwrap();
        let mut stale = Vec::new();
        for n in 0..22 {
            stale = backup(&dir, &n.to_string()).unwrap().1;
        }
        // Nothing is gone until the caller has the new pack in place.
        assert_eq!(fs::read_dir(dir.join(".history")).unwrap().count(), 22);
        assert_eq!(stale.len(), 2);
        let oldest: Vec<_> = stale
            .iter()
            .map(|path| fs::read_to_string(path).unwrap())
            .collect();
        assert_eq!(oldest, ["1", "0"]);
    }
}
