//! A cross-process exclusive lock held for as long as the value lives.
//!
//! Unix uses `flock`. Windows opens the lock file with no sharing, so a second
//! open fails with a sharing violation until the holder drops it; we retry.
//! If locking is unavailable, `acquire` is best-effort and `require` fails closed.

use std::fs::{File, OpenOptions};
use std::path::Path;
use std::time::{Duration, Instant};

pub(crate) struct FileLock(Option<File>);

impl FileLock {
    /// Errors only when another process kept the lock past the wait limit;
    /// going ahead unlocked then would let two boots stop each other.
    pub(crate) fn acquire(path: &Path) -> Result<FileLock, String>
    {
        Self::acquire_within(path, WAIT_LIMIT)
    }

    /// Security-sensitive updates must never proceed without the lock.
    pub(crate) fn require(path: &Path, limit: Duration) -> Result<FileLock, String>
    {
        let lock = Self::acquire_within(path, limit)?;
        if lock.0.is_none() {
            return Err(format!("Could not lock {}", path.display()));
        }
        Ok(lock)
    }

    pub(crate) fn acquire_within(path: &Path, limit: Duration) -> Result<FileLock, String>
    {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        open_locked(path, limit).map(FileLock)
    }
}

const WAIT_LIMIT: Duration = Duration::from_secs(120);

fn busy_error(path: &Path) -> String
{
    format!(
        "Another MonoCode process is holding {}; try again shortly.",
        path.display()
    )
}

#[cfg(unix)]
fn open_locked(path: &Path, limit: Duration) -> Result<Option<File>, String> {
    use std::os::unix::io::AsRawFd;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path);
    let Ok(file) = file else {
        return Ok(None);
    };
    let deadline = Instant::now() + limit;
    loop {
        // SAFETY: flock on an fd we own; LOCK_NB never blocks, and the lock is
        // released when the file closes on drop.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        if rc == 0 {
            return Ok(Some(file));
        }
        let error = std::io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(libc::EWOULDBLOCK) => {
                if Instant::now() >= deadline {
                    return Err(busy_error(path));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            // flock unsupported here (some network file systems): go unlocked.
            _ => return Ok(None),
        }
    }
}

#[cfg(windows)]
fn open_locked(path: &Path, limit: Duration) -> Result<Option<File>, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let deadline = Instant::now() + limit;
    loop {
        match OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .share_mode(0)
            .open(path)
        {
            Ok(file) => return Ok(Some(file)),
            // ERROR_SHARING_VIOLATION: another process holds it.
            Err(error) if error.raw_os_error() == Some(32) => {
                if Instant::now() >= deadline {
                    return Err(busy_error(path));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => return Ok(None),
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn open_locked(_path: &Path, _limit: Duration) -> Result<Option<File>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_lock() -> std::path::PathBuf
    {
        std::env::temp_dir()
            .join(format!("mc-lock-{}", uuid::Uuid::new_v4()))
            .join("x.lock")
    }

    #[test]
    fn a_held_lock_fails_with_a_clear_error_instead_of_waiting_forever()
    {
        let path = temp_lock();
        let _holder = FileLock::acquire(&path).unwrap();
        let started = Instant::now();
        let error = FileLock::acquire_within(&path, Duration::from_millis(300))
            .err()
            .expect("second lock must time out");
        assert!(error.contains("Another MonoCode process is holding"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_released_lock_can_be_taken_again()
    {
        let path = temp_lock();
        drop(FileLock::acquire(&path).unwrap());
        assert!(FileLock::acquire_within(&path, Duration::from_millis(300)).is_ok());
    }
}
