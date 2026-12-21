use std::fs;
use std::path::Path;
use std::sync::MutexGuard;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{Manager, State};

use crate::fs::{expand_home, git_checked, path_to_js};
use crate::session_store::SessionStore;
use crate::worktree_lifecycle::reserve_removal;
use crate::worktrees::{
    git, git_output, list, matching_session_ids, remove_with_sessions, same_path, SessionScope,
    Worktree, WorktreeRemoval,
};

mod sizes;
#[cfg(test)]
mod tests;

#[tauri::command]
pub async fn worktree_sizes(paths: Vec<String>) -> Result<Vec<sizes::WorktreeSize>, String> {
    crate::background_work::read(move || sizes::measure(paths)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalCheck {
    removable: bool,
    reason: Option<String>,
}

impl From<Result<(), String>> for RemovalCheck {
    fn from(result: Result<(), String>) -> Self {
        Self {
            removable: result.is_ok(),
            reason: result.err(),
        }
    }
}

fn could_not_check(error: impl ToString) -> String {
    let error = error.to_string();
    let message = error.trim().lines().next().unwrap_or("Git failed");
    format!(
        "could not check: {}",
        message.chars().take(140).collect::<String>()
    )
}

const REGENERABLE: &[&str] = &[
    "node_modules",
    "dist",
    ".vite",
    ".turbo",
    ".cache",
    "coverage",
    "__pycache__",
    "*.pyc",
    "*.tsbuildinfo",
    ".DS_Store",
];

fn metadata_if_present(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

fn regenerable(path: &Path) -> Result<bool, String> {
    let metadata = fs::symlink_metadata(path).map_err(could_not_check)?;
    if metadata.is_symlink() {
        return Ok(true);
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| could_not_check("invalid ignored filename"))?;
    if name == "target" && metadata.is_dir() {
        return Ok(metadata_if_present(&path.join("CACHEDIR.TAG"))
            .map_err(could_not_check)?
            .is_some_and(|tag| tag.is_file()));
    }
    Ok(REGENERABLE
        .iter()
        .any(|pattern| match pattern.strip_prefix('*') {
            Some(suffix) => name.ends_with(suffix),
            None => name == *pattern,
        }))
}

fn git_listing(path: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = git_output(path, args).map_err(could_not_check)?;
    // Git can succeed with a partial listing and an unreadable-directory warning.
    if !output.stderr.is_empty() {
        return Err(could_not_check(String::from_utf8_lossy(&output.stderr)));
    }
    Ok(output.stdout)
}

fn check_files(path: &Path) -> Result<(), String> {
    let output = git_listing(
        path,
        &[
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=normal",
            "--ignored",
            "--ignore-submodules=none",
        ],
    )?;
    let status = String::from_utf8(output).map_err(could_not_check)?;
    let mut entries = status.split_terminator('\0');
    let mut dirty = 0;
    let mut ignored = Vec::new();
    while let Some(entry) = entries.next() {
        let (code, name) = entry
            .split_at_checked(2)
            .and_then(|(code, rest)| rest.strip_prefix(' ').map(|name| (code, name)))
            .filter(|(_, name)| !name.is_empty())
            .ok_or_else(|| could_not_check("unexpected Git status"))?;
        if code == "!!" {
            ignored.push(name);
        } else {
            dirty += 1;
            // With -z, a rename or copy is followed by a second, bare filename.
            if code.contains(['R', 'C']) && entries.next().is_none() {
                return Err(could_not_check("incomplete Git status"));
            }
        }
    }
    if dirty > 0 {
        let noun = if dirty == 1 { "file" } else { "files" };
        return Err(format!("{dirty} uncommitted {noun}"));
    }
    // status and worktree remove both overlook edits to assume-unchanged
    // (lowercase tag) and skip-worktree (S) entries.
    let files = git_listing(path, &["ls-files", "-v", "-z"])?;
    if files.split(|&b| b == 0).any(|entry| {
        entry
            .first()
            .is_some_and(|tag| *tag == b'S' || tag.is_ascii_lowercase())
    }) {
        return Err(could_not_check("Git skips some tracked files"));
    }
    let mut keep = Vec::new();
    for name in ignored {
        if !regenerable(&path.join(name.trim_end_matches('/')))? {
            keep.push(name);
        }
    }
    if !keep.is_empty() {
        return Err(format!("ignored files worth keeping: {}", keep.join(", ")));
    }
    Ok(())
}

fn check_operation(root: &Path, path: &Path) -> Result<(), String> {
    // A stale registration alone doesn't prove that status will inspect this
    // project's checkout. Check the on-disk Git link in both directions.
    let main = git(root, &["rev-parse", "--absolute-git-dir"]).map_err(could_not_check)?;
    let linked = git(path, &["rev-parse", "--absolute-git-dir"]).map_err(could_not_check)?;
    let dir = Path::new(linked.trim_end_matches(['\r', '\n']));
    let expected = Path::new(main.trim_end_matches(['\r', '\n'])).join("worktrees");
    let target = fs::read_to_string(dir.join("gitdir")).map_err(could_not_check)?;
    let backlink = dir.join(target.trim_end_matches(['\r', '\n']));
    if !dir.parent().is_some_and(|p| same_path(p, &expected))
        || !same_path(&backlink, &path.join(".git"))
    {
        return Err("not a worktree of this project".into());
    }
    // REBASE_HEAD can outlive a completed rebase. Git uses the two folders.
    for marker in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "sequencer",
        "BISECT_LOG",
        "BISECT_START",
    ] {
        if metadata_if_present(&dir.join(marker))
            .map_err(could_not_check)?
            .is_some()
        {
            return Err("a merge or rebase is in progress".into());
        }
    }
    Ok(())
}

struct Removal<'a> {
    root: &'a Path,
    path: &'a Path,
    merge_target: Option<&'a str>,
    except_session_ids: &'a [String],
}

impl Removal<'_> {
    // Take the store lock only after the expensive Git checks. For actual
    // removal keep it through session detachment, so no chat can slip in.
    fn check<'s>(
        &self,
        store: &'s SessionStore,
        in_use: impl FnOnce(&Path) -> bool,
    ) -> Result<MutexGuard<'s, Connection>, String> {
        let trees = list(self.root).map_err(could_not_check)?;
        let tree = trees
            .iter()
            .find(|tree| same_path(Path::new(&tree.path), self.path))
            .ok_or("not a worktree of this project")?;
        if tree.is_main {
            return Err("main checkout".into());
        }
        if tree.locked {
            return Err("locked".into());
        }
        let path = Path::new(&tree.path);
        if tree.prunable
            || !fs::symlink_metadata(path)
                .map_err(could_not_check)?
                .is_dir()
        {
            return Err(could_not_check("missing or invalid worktree folder"));
        }
        check_operation(self.root, path)?;
        check_files(path)?;
        let branch = tree.branch.as_deref().ok_or("no branch")?;
        let target = self
            .merge_target
            .or_else(|| trees.first()?.branch.as_deref())
            .ok_or_else(|| could_not_check("main checkout has no branch"))?;
        if target == branch || target.starts_with(['-', '@']) {
            return Err(could_not_check("invalid merge target"));
        }
        git(self.root, &["check-ref-format", "--branch", target]).map_err(could_not_check)?;
        let (ahead, _) = crate::worktree_merge::ahead_behind(self.root, target, branch, &[])
            .map_err(could_not_check)?;
        if ahead != 0 {
            return Err(format!("branch not merged into {target}"));
        }
        if in_use(self.path) {
            return Err("a terminal or agent is using it".into());
        }
        let conn = store.lock_conn().map_err(could_not_check)?;
        let ids = matching_session_ids(&conn, path, SessionScope::Open).map_err(could_not_check)?;
        if ids.iter().any(|id| !self.except_session_ids.contains(id)) {
            return Err("another open chat uses it".into());
        }
        Ok(conn)
    }

    fn remove(
        &self,
        store: &SessionStore,
        in_use: impl FnOnce(&Path) -> bool,
    ) -> Result<WorktreeRemoval, String> {
        // Never let a redirected alias select a different checkout between
        // the reservation, the checks and the existing removal helper.
        let root = self.root.canonicalize().map_err(could_not_check)?;
        let path = self.path.canonicalize().map_err(could_not_check)?;
        let _reservation = reserve_removal(&path)?;
        let pinned = Removal {
            root: &root,
            path: &path,
            ..*self
        };
        let conn = pinned.check(store, in_use)?;
        if self.path.canonicalize().map_err(could_not_check)? != path
            || self.root.canonicalize().map_err(could_not_check)? != root
        {
            return Err(could_not_check("the folder changed during the check"));
        }
        let result = remove_with_sessions(&conn, &root, &path, false, true)?;
        sizes::invalidate(&path);
        sizes::invalidate(self.path);
        Ok(result)
    }
}

fn in_use(app: &tauri::AppHandle, path: &Path) -> bool {
    app.state::<crate::pty::PtyHost>().has_working_dir(path)
        || app
            .state::<crate::harness::HarnessHost>()
            .has_working_dir(path)
}

#[tauri::command]
pub async fn worktree_removal_check(
    cwd: String,
    path: String,
    merge_target: Option<String>,
    except_session_ids: Vec<String>,
    app: tauri::AppHandle,
) -> RemovalCheck {
    crate::background_work::read(move || {
        let removal = Removal {
            root: &expand_home(&cwd),
            path: &expand_home(&path),
            merge_target: merge_target.as_deref(),
            except_session_ids: &except_session_ids,
        };
        removal
            .check(&app.state::<SessionStore>(), |p| in_use(&app, p))
            .map(drop)
    })
    .await
    .map_err(could_not_check)
    .and_then(|check| check)
    .into()
}

#[tauri::command(async)]
pub fn worktree_remove_if_safe(
    cwd: String,
    path: String,
    merge_target: Option<String>,
    except_session_ids: Vec<String>,
    app: tauri::AppHandle,
) -> Result<WorktreeRemoval, String> {
    Removal {
        root: &expand_home(&cwd),
        path: &expand_home(&path),
        merge_target: merge_target.as_deref(),
        except_session_ids: &except_session_ids,
    }
    .remove(&app.state::<SessionStore>(), |p| in_use(&app, p))
}

fn restore(
    store: &SessionStore,
    root: &Path,
    path: &Path,
    branch: &str,
) -> Result<Worktree, String> {
    let _reservation = reserve_removal(path)?;
    if !path.is_absolute() {
        return Err("Choose an absolute worktree path".into());
    }
    if let Some(meta) = metadata_if_present(path)? {
        if !meta.is_dir()
            || fs::read_dir(path)
                .map_err(|e| e.to_string())?
                .next()
                .transpose()
                .map_err(|e| e.to_string())?
                .is_some()
        {
            return Err("The worktree folder is not empty".into());
        }
    }
    if branch.starts_with(['-', '@']) || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    git(
        root,
        &["show-ref", "--verify", &format!("refs/heads/{branch}")],
    )?;
    if list(root)?
        .iter()
        .any(|tree| tree.branch.as_deref() == Some(branch))
    {
        return Err("This branch already has a working copy".into());
    }

    git_checked(root, &["worktree", "add", "--", &path_to_js(path), branch])?;
    sizes::invalidate(path);
    let mut tree = list(root)?
        .into_iter()
        .find(|tree| {
            same_path(Path::new(&tree.path), path) && tree.branch.as_deref() == Some(branch)
        })
        .ok_or("Could not find the restored working copy")?;
    let conn = store.lock_conn()?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tree.session_ids = matching_session_ids(&tx, path, SessionScope::Removed)?;
    for id in &tree.session_ids {
        tx.execute(
            "UPDATE sessions SET worktree_removed = 0, branch = ?2 WHERE id = ?1",
            rusqlite::params![id, branch],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(tree)
}

#[tauri::command(async)]
pub fn git_worktree_restore(
    cwd: String,
    path: String,
    branch: String,
    store: State<'_, SessionStore>,
) -> Result<Worktree, String> {
    restore(&store, &expand_home(&cwd), &expand_home(&path), &branch)
}
