//! A cross-process exclusive lock held for as long as the value lives.
//!
//! Unix uses `flock`. Windows opens the lock file with no sharing, so a second
//! open fails with a sharing violation until the holder drops it; we retry.
//! If the lock file cannot be opened at all the caller goes ahead unlocked.

use std::fs::{File, OpenOptions};
use std::path::Path;

pub(crate) struct FileLock(#[allow(dead_code)] Option<File>);

impl FileLock {
    pub(crate) fn acquire(path: &Path) -> FileLock
    {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        FileLock(open_locked(path))
    }
}

#[cfg(unix)]
fn open_locked(path: &Path) -> Option<File> {
    use std::os::unix::io::AsRawFd;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .ok()?;
    // SAFETY: flock on an fd we own; it blocks until the lock is free and is
    // released when the file closes on drop.
    unsafe {
        libc::flock(file.as_raw_fd(), libc::LOCK_EX);
    }
    Some(file)
}

#[cfg(windows)]
fn open_locked(path: &Path) -> Option<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        match OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .share_mode(0)
            .open(path)
        {
            Ok(file) => return Some(file),
            // ERROR_SHARING_VIOLATION: another process holds it.
            Err(error) if error.raw_os_error() == Some(32) => {
                if std::time::Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(_) => return None,
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn open_locked(_path: &Path) -> Option<File> {
    None
}
