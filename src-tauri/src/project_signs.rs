use std::collections::HashSet;
use std::path::Path;

use crate::fs::{expand_home, git_output, git_output_capped};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSigns {
    conflicted_files: usize,
    operation: Option<&'static str>,
    empty_folder: bool,
    disk_free_bytes: Option<u64>,
    disk_total_bytes: Option<u64>,
}

#[tauri::command]
pub async fn project_signs(project: String) -> Result<ProjectSigns, String> {
    crate::background_work::read(move || signs(&expand_home(&project))).await
}

fn signs(root: &Path) -> ProjectSigns {
    let disk = disk_space(root);
    ProjectSigns {
        conflicted_files: conflicted_files(root),
        operation: operation(root),
        empty_folder: empty_folder(root),
        disk_free_bytes: disk.map(|(free, _)| free),
        disk_total_bytes: disk.map(|(_, total)| total),
    }
}

/// Reads the index only, for this folder only, so a huge checkout stays quick.
fn conflicted_files(root: &Path) -> usize {
    let Some((entries, _)) = git_output_capped(root, &["ls-files", "-u", "-z"], 1 << 20, None)
    else {
        return 0;
    };
    // Each conflicted path is listed once per side: "mode hash stage<tab>path".
    entries
        .split(|&byte| byte == 0)
        .filter_map(|entry| entry.splitn(2, |&byte| byte == b'\t').nth(1))
        .collect::<HashSet<_>>()
        .len()
}

fn operation(root: &Path) -> Option<&'static str> {
    // Linked worktrees have their own markers, separate from the common dir.
    let bytes = git_output(root, &["rev-parse", "--absolute-git-dir"])?;
    let dir = Path::new(
        std::str::from_utf8(&bytes)
            .ok()?
            .trim_end_matches(['\r', '\n']),
    );
    if dir.join("rebase-merge").is_dir() || dir.join("rebase-apply").is_dir() {
        Some("rebase")
    } else if dir.join("MERGE_HEAD").is_file() {
        Some("merge")
    } else if dir.join("CHERRY_PICK_HEAD").is_file() {
        Some("cherry-pick")
    } else {
        None
    }
}

fn empty_folder(root: &Path) -> bool {
    let Ok(mut entries) = root.read_dir() else {
        return false;
    };
    entries.all(|entry| {
        let Ok(entry) = entry else { return false };
        match entry.file_name().to_str() {
            Some(".DS_Store" | ".git" | ".gitignore" | ".claude") => true,
            Some("AGENTS.md" | "CLAUDE.md") => entry.file_type().is_ok_and(|ty| ty.is_symlink()),
            _ => false,
        }
    })
}

#[cfg(unix)]
fn disk_space(root: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;

    let path = std::ffi::CString::new(root.as_os_str().as_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // The path is NUL-terminated and statvfs fills the buffer on success.
    let stats = unsafe {
        if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
            return None;
        }
        stats.assume_init()
    };
    let size = stats.f_frsize as u64;
    Some((
        (stats.f_bavail as u64).checked_mul(size)?,
        (stats.f_blocks as u64).checked_mul(size)?,
    ))
}

#[cfg(not(unix))]
fn disk_space(_: &Path) -> Option<(u64, u64)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs::git_checked;
    use std::fs;

    #[test]
    fn empty_ignores_setup_files_but_keeps_written_instructions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(".claude")).unwrap();
        fs::write(root.join(".gitignore"), "").unwrap();
        fs::write(root.join(".DS_Store"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("CLAUDE.md", root.join("AGENTS.md")).unwrap();
        let result = signs(root);
        assert!(result.empty_folder);
        assert_eq!(result.conflicted_files, 0);
        assert_eq!(result.operation, None);
        #[cfg(unix)]
        assert!(result.disk_total_bytes.unwrap() >= result.disk_free_bytes.unwrap());
        fs::write(root.join("CLAUDE.md"), "Instructions").unwrap();
        assert!(!empty_folder(root));
        let missing = signs(&root.join("missing"));
        assert!(!missing.empty_folder);
        assert_eq!(missing.disk_free_bytes, None);
        assert_eq!(missing.disk_total_bytes, None);
    }

    #[test]
    fn detects_each_operation_in_the_checkout() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        git_checked(root, &["init"]).unwrap();
        assert!(signs(root).empty_folder);
        let git = root.join(".git");
        fs::write(git.join("CHERRY_PICK_HEAD"), "").unwrap();
        assert_eq!(operation(root), Some("cherry-pick"));
        for marker in ["rebase-apply", "rebase-merge"] {
            fs::create_dir(git.join(marker)).unwrap();
            assert_eq!(operation(root), Some("rebase"));
            fs::remove_dir(git.join(marker)).unwrap();
        }
    }

    #[test]
    fn real_merge_conflict_only_in_linked_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("main");
        let linked = dir.path().join("linked");
        fs::create_dir(&main).unwrap();
        git_checked(&main, &["init", "-b", "main"]).unwrap();
        for (key, value) in [
            ("user.name", "test"),
            ("user.email", "test"),
            ("commit.gpgsign", "false"),
            ("core.hooksPath", "no-hooks"),
        ] {
            git_checked(&main, &["config", key, value]).unwrap();
        }
        let commit = |root: &Path, text: &str| {
            fs::write(root.join("a file"), text).unwrap();
            git_checked(root, &["add", "."]).unwrap();
            git_checked(root, &["commit", "-m", text]).unwrap();
        };
        commit(&main, "base");
        git_checked(&main, &["worktree", "add", "-b", "side", "../linked"]).unwrap();
        commit(&main, "ours");
        commit(&linked, "theirs");
        assert!(git_checked(&linked, &["merge", "main"]).is_err());
        let result = signs(&linked);
        assert_eq!(result.conflicted_files, 1);
        assert_eq!(result.operation, Some("merge"));
        let result = signs(&main);
        assert_eq!(result.conflicted_files, 0);
        assert_eq!(result.operation, None);
    }
}
