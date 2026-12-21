use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::fs::expand_home;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSize {
    pub path: String,
    pub bytes: Option<u64>,
    pub error: Option<String>,
}

const TTL: Duration = Duration::from_secs(10 * 60);
type Cache = HashMap<PathBuf, (Instant, Arc<OnceLock<Result<u64, String>>>)>;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn invalidate(path: &Path) {
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).remove(path);
}

fn cached_size(path: PathBuf) -> Result<u64, String> {
    // Share concurrent walks without holding the map lock during I/O. An
    // invalidated walk can finish but cannot put its result back in the map.
    let cell = {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let (_, cell) = cache
            .entry(path.clone())
            .or_insert_with(|| (Instant::now(), Arc::default()));
        cell.clone()
    };
    cell.get_or_init(|| allocated_bytes(&path).map_err(|e| e.to_string()))
        .clone()
}

pub(super) fn measure(paths: Vec<String>) -> Vec<WorktreeSize> {
    CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|_, (when, _)| when.elapsed() < TTL);
    paths
        .into_iter()
        .map(|path| {
            let result = cached_size(expand_home(&path));
            let (bytes, error) = match result {
                Ok(bytes) => (Some(bytes), None),
                Err(error) => (None, Some(error)),
            };
            WorktreeSize { path, bytes, error }
        })
        .collect()
}

fn allocated_bytes(root: &Path) -> io::Result<u64> {
    let mut total = 0u64;
    // A trailing slash would make lstat follow a root directory symlink.
    let mut pending = vec![root.components().collect::<PathBuf>()];
    #[cfg(unix)]
    let mut seen = std::collections::HashSet::new();
    while let Some(path) = pending.pop() {
        let metadata = fs::symlink_metadata(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if !metadata.is_dir()
                && metadata.nlink() > 1
                && !seen.insert((metadata.dev(), metadata.ino()))
            {
                continue;
            }
            total = total.saturating_add(metadata.blocks().saturating_mul(512));
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            total = total.saturating_add(windows_allocation(&path)?);
            // Directory junctions can also point outside the worktree.
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
        }
        if metadata.is_dir() {
            for entry in fs::read_dir(&path)? {
                pending.push(entry?.path());
            }
        }
    }
    Ok(total)
}

#[cfg(windows)]
fn windows_allocation(path: &Path) -> io::Result<u64> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileStandardInfo, GetFileInformationByHandleEx, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_STANDARD_INFO,
    };

    let file = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut info = std::mem::MaybeUninit::<FILE_STANDARD_INFO>::uninit();
    // The handle stays live for the call and FileStandardInfo fills this exact
    // structure on success, including the filesystem's allocation size.
    unsafe {
        if GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileStandardInfo,
            info.as_mut_ptr().cast(),
            std::mem::size_of::<FILE_STANDARD_INFO>() as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(info.assume_init().AllocationSize as u64)
    }
}
