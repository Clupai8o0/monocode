use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

use crate::fs::{expand_home, git_checked, git_diff_files_for, path_to_js, resolve_repo_path};
use crate::session_store::SessionStore;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
    pub is_main: bool,
    pub locked: bool,
    pub prunable: bool,
    pub missing: bool,
    pub dirty: Option<bool>,
    pub unpushed: Option<u64>,
    pub session_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktrees {
    pub worktrees: Vec<Worktree>,
    pub default_root: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorktreeStatus {
    Own,
    All,
}

pub(crate) fn git_command(root: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    command
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        // `status` runs git-lfs on LFS files; see `fs::git_cmd`.
        .env("PATH", crate::harness::cached_gui_search_path());
    command
}

pub(crate) fn git_output(root: &Path, args: &[&str]) -> Result<std::process::Output, String> {
    let output = git_command(root, args)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(output)
}

pub(crate) fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_output(root, args)?;
    String::from_utf8(output.stdout).map_err(|_| "Git returned a non-UTF-8 path".into())
}

fn parse_worktrees(text: &str) -> Vec<Worktree> {
    let mut result = Vec::new();
    let mut current = Worktree::default();
    for field in text.split('\0') {
        if field.is_empty() {
            if !current.path.is_empty() {
                current.is_main = result.is_empty();
                result.push(std::mem::take(&mut current));
            }
        } else if let Some(path) = field.strip_prefix("worktree ") {
            current.path = path_to_js(Path::new(path));
        } else if let Some(head) = field.strip_prefix("HEAD ") {
            current.head = head.into();
        } else if let Some(branch) = field.strip_prefix("branch refs/heads/") {
            current.branch = Some(branch.into());
        } else if field == "locked" || field.starts_with("locked ") {
            current.locked = true;
        } else if field == "prunable" || field.starts_with("prunable ") {
            current.prunable = true;
        }
    }
    result
}

pub(crate) fn list(root: &Path) -> Result<Vec<Worktree>, String> {
    Ok(parse_worktrees(&git(
        root,
        &["worktree", "list", "--porcelain", "-z"],
    )?))
}

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    let a = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let b = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    if cfg!(windows) {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

pub(crate) fn contains_working_dir(root: &Path, cwd: &Path) -> bool {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    if cfg!(windows) {
        let root = path_to_js(&root).to_lowercase();
        let cwd = path_to_js(&cwd).to_lowercase();
        cwd == root || cwd.starts_with(&format!("{}/", root.trim_end_matches('/')))
    } else {
        cwd.starts_with(root)
    }
}

fn session_ids(conn: &rusqlite::Connection, path: &Path) -> Result<Vec<String>, String> {
    matching_session_ids(conn, path, SessionScope::Attached)
}

pub(crate) enum SessionScope {
    Attached,
    Open,
}

pub(crate) fn matching_session_ids(
    conn: &rusqlite::Connection,
    path: &Path,
    scope: SessionScope,
) -> Result<Vec<String>, String> {
    let filter = match scope {
        SessionScope::Attached => "worktree_removed = 0",
        SessionScope::Open => "archived = 0",
    };
    let mut query = conn
        .prepare(&format!(
            "SELECT id, COALESCE(NULLIF(worktree_cwd, ''), cwd) FROM sessions WHERE {filter}"
        ))
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut ids = Vec::new();
    for row in rows {
        let (id, cwd) = row.map_err(|e| e.to_string())?;
        let cwd = expand_home(&cwd);
        if contains_working_dir(path, &cwd) {
            ids.push(id);
        }
    }
    Ok(ids)
}

fn default_root(main: &Path) -> PathBuf {
    let name = main.file_name().unwrap_or_default().to_string_lossy();
    main.with_file_name(format!("{name}-worktrees"))
}

fn session_paths(store: &SessionStore) -> Result<Vec<(String, String)>, String> {
    let conn = store.lock_conn()?;
    let mut query = conn
        .prepare("SELECT id, COALESCE(NULLIF(worktree_cwd, ''), cwd) FROM sessions WHERE worktree_removed = 0")
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn path_key(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(not(windows))]
fn ancestors(path: &Path) -> impl Iterator<Item = &Path> {
    path.ancestors()
}

// Like contains_working_dir, compare literal, case-folded prefixes on Windows.
// Path::ancestors would normalize dots and repeated separators in missing paths.
#[cfg(windows)]
fn path_key(path: &Path) -> String {
    let resolved = path.canonicalize();
    path_to_js(resolved.as_deref().unwrap_or(path))
        .trim_end_matches('/')
        .to_lowercase()
}

#[cfg(windows)]
fn ancestors(path: &str) -> impl Iterator<Item = &str> {
    std::iter::once(path).chain(path.rmatch_indices('/').map(|(end, _)| &path[..end]))
}

fn read_status(tree: &mut Worktree) {
    if tree.missing {
        return;
    }
    let path = Path::new(&tree.path);
    tree.dirty = git(path, &["status", "--porcelain", "--untracked-files=normal"])
        .ok()
        .map(|status| !status.is_empty());
    tree.unpushed = git(path, &["rev-list", "--count", "HEAD", "--not", "--remotes"])
        .ok()
        .and_then(|count| count.trim().parse().ok());
}

fn scan_worktrees(
    cwd: &Path,
    status: Option<WorktreeStatus>,
    sessions: Vec<(String, String)>,
) -> Result<Worktrees, String> {
    let mut worktrees = list(cwd)?;
    let main = worktrees.first().ok_or("No working copies found")?;
    let default_root = path_to_js(&default_root(Path::new(&main.path)));
    let mut roots: HashMap<_, Vec<usize>> = HashMap::new();
    for (index, tree) in worktrees.iter_mut().enumerate() {
        let path = Path::new(&tree.path);
        tree.missing = !path.is_dir();
        roots.entry(path_key(path)).or_default().push(index);
    }

    // Walk in row order: a nested checkout counts for every enclosing root.
    let mut paths = HashMap::new();
    for (id, dir) in sessions {
        let path = paths
            .entry(dir)
            .or_insert_with_key(|dir| path_key(&expand_home(dir)));
        for ancestor in ancestors(path) {
            if let Some(indices) = roots.get(ancestor) {
                for &index in indices {
                    worktrees[index].session_ids.push(id.clone());
                }
            }
        }
    }

    match status {
        None => {}
        Some(WorktreeStatus::Own) => {
            if let Some(indices) = ancestors(&path_key(cwd)).find_map(|path| roots.get(path)) {
                read_status(&mut worktrees[indices[0]]);
            }
        }
        Some(WorktreeStatus::All) => {
            let size = worktrees.len().div_ceil(4);
            std::thread::scope(|scope| {
                for chunk in worktrees.chunks_mut(size) {
                    scope.spawn(move || chunk.iter_mut().for_each(read_status));
                }
            });
        }
    }
    Ok(Worktrees {
        worktrees,
        default_root,
    })
}

#[tauri::command]
pub async fn git_worktrees(
    cwd: String,
    status: Option<WorktreeStatus>,
    app: tauri::AppHandle,
) -> Result<Worktrees, String> {
    let scan = move || {
        let sessions = session_paths(&app.state::<SessionStore>())?;
        scan_worktrees(&expand_home(&cwd), status, sessions)
    };
    if matches!(status, Some(WorktreeStatus::All)) {
        crate::background_work::read(scan).await?
    } else {
        tauri::async_runtime::spawn_blocking(scan)
            .await
            .map_err(|error| error.to_string())?
    }
}

fn create(root: &Path, branch: &str, base: &str, existing: bool) -> Result<Worktree, String> {
    let (tree, main) = create_unseeded(root, branch, base, existing)?;
    crate::worktree_seed::seed_ignored_files(Path::new(&main), Path::new(&tree.path));
    Ok(tree)
}

fn create_unseeded(
    root: &Path,
    branch: &str,
    base: &str,
    existing: bool,
) -> Result<(Worktree, String), String> {
    let branch = branch.trim();
    if branch.starts_with('-') || branch.starts_with('@') || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    let trees = list(root)?;
    if trees
        .iter()
        .any(|tree| tree.branch.as_deref() == Some(branch))
    {
        return Err("This branch already has a working copy. Select it from the picker.".into());
    }
    let main = trees.first().ok_or("No working copies found")?;
    let parent = default_root(Path::new(&main.path));
    let slug: String = branch
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let path = parent.join(slug);
    if path.exists() {
        return Err(format!(
            "{} already exists. Choose another branch name.",
            path.display()
        ));
    }
    // Resolve user-supplied refs before passing them to worktree add. Never
    // interpret a ref as an option, and only accept existing local branches.
    let source = if existing {
        format!("refs/heads/{branch}")
    } else {
        base.trim().to_owned()
    };
    let commit = git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{source}^{{commit}}"),
        ],
    )?;
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let path_str = path_to_js(&path);
    if existing {
        git_checked(root, &["worktree", "add", "--", &path_str, branch])?;
    } else {
        git_checked(
            root,
            &[
                "worktree",
                "add",
                "--no-track",
                "-b",
                branch,
                "--",
                &path_str,
                commit.trim(),
            ],
        )?;
    }
    list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), &path))
        .map(|tree| (tree, main.path.clone()))
        .ok_or_else(|| {
            "Worktree created, but could not be found. Refresh the working copies.".into()
        })
}

#[tauri::command(async)]
pub async fn git_worktree_create(
    cwd: String,
    branch: String,
    base: String,
    existing: bool,
) -> Result<Worktree, String> {
    tauri::async_runtime::spawn_blocking(move || {
        create(&expand_home(&cwd), &branch, &base, existing)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn copy_checkout_state(source: &Path, target: &Path) -> Result<(), String> {
    for file in git_diff_files_for(source).files {
        let relative = resolve_repo_path(source, &file.relative)?;
        let from = source.join(&relative);
        let to = target.join(&relative);
        if path_contains_symlink(source, &relative) || path_contains_symlink(target, &relative) {
            return Err(format!(
                "Cannot seed orchestration worktree: {relative} contains a symbolic link"
            ));
        }
        match std::fs::symlink_metadata(&from) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
                return Err(format!(
                    "Cannot seed orchestration worktree: {relative} is not a regular file"
                ));
            }
            Ok(meta) => {
                if let Some(parent) = to.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::copy(&from, &to).map_err(|e| e.to_string())?;
                std::fs::set_permissions(&to, meta.permissions()).map_err(|e| e.to_string())?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if to.is_file() || to.is_symlink() {
                    std::fs::remove_file(&to).map_err(|e| e.to_string())?;
                } else if to.exists() {
                    return Err(format!(
                        "Cannot seed orchestration worktree: {relative} is a directory"
                    ));
                }
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn path_contains_symlink(root: &Path, relative: &str) -> bool {
    let mut current = root.to_path_buf();
    for part in relative.split('/') {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            Err(_) => return true,
        }
    }
    false
}

#[cfg(unix)]
fn file_mode(path: &Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::symlink_metadata(path)
        .ok()
        .map(|meta| meta.permissions().mode() & 0o777)
}

#[cfg(not(unix))]
fn file_mode(_path: &Path) -> Option<u32> {
    None
}

fn checkout_state_matches(source: &Path, target: &Path) -> bool {
    let source_files = git_diff_files_for(source).files;
    let target_files = git_diff_files_for(target).files;
    let source_paths: Vec<&str> = source_files
        .iter()
        .map(|file| file.relative.as_str())
        .collect();
    let target_paths: Vec<&str> = target_files
        .iter()
        .map(|file| file.relative.as_str())
        .collect();
    if source_paths != target_paths {
        return false;
    }
    source_paths.into_iter().all(|relative| {
        if path_contains_symlink(source, relative) || path_contains_symlink(target, relative) {
            return false;
        }
        let from = source.join(relative);
        let to = target.join(relative);
        match (
            std::fs::symlink_metadata(&from),
            std::fs::symlink_metadata(&to),
        ) {
            (Err(left), Err(right))
                if left.kind() == std::io::ErrorKind::NotFound
                    && right.kind() == std::io::ErrorKind::NotFound =>
            {
                true
            }
            (Ok(left), Ok(right)) if left.is_file() && right.is_file() => {
                file_mode(&from) == file_mode(&to)
                    && matches!(
                        (std::fs::read(from), std::fs::read(to)),
                        (Ok(left), Ok(right)) if left == right
                    )
            }
            _ => false,
        }
    })
}

fn create_seeded(root: &Path, branch: &str) -> Result<Worktree, String> {
    if let Some(tree) = list(root)?
        .into_iter()
        .find(|tree| tree.branch.as_deref() == Some(branch))
    {
        let source_head = git(root, &["rev-parse", "HEAD"])?;
        if tree.head != source_head.trim() || !checkout_state_matches(root, Path::new(&tree.path)) {
            return Err(format!(
                "The recovered orchestration worktree for {branch} is incomplete or has unexpected changes. It was kept for manual review."
            ));
        }
        return Ok(tree);
    }
    let branch_ref = format!("refs/heads/{branch}");
    let branch_exists = git(root, &["rev-parse", "--verify", &branch_ref]).is_ok();
    if branch_exists {
        let head = git(root, &["rev-parse", "HEAD"])?;
        let branch_head = git(root, &["rev-parse", &branch_ref])?;
        if head.trim() != branch_head.trim() {
            return Err(format!(
                "The recovery branch {branch} no longer starts at this checkout. Remove or rename it before retrying."
            ));
        }
    }
    let (tree, main) = create_unseeded(root, branch, "HEAD", branch_exists)?;
    if let Err(error) = copy_checkout_state(root, Path::new(&tree.path)) {
        let _ = remove(root, Path::new(&tree.path), true);
        if !branch_exists {
            let _ = git(root, &["branch", "-D", branch]);
        }
        return Err(error);
    }
    // The lead's dirty checkout can change which files Git will ignore.
    crate::worktree_seed::seed_ignored_files(Path::new(&main), Path::new(&tree.path));
    Ok(tree)
}

/// Create an isolated worker checkout with the lead checkout's current file
/// contents as its baseline. Reusing the deterministic branch makes a crash
/// between Git creation and run-state persistence recoverable.
#[tauri::command(async)]
pub async fn git_orchestration_worktree_create(
    cwd: String,
    branch: String,
) -> Result<Worktree, String> {
    tauri::async_runtime::spawn_blocking(move || create_seeded(&expand_home(&cwd), branch.trim()))
        .await
        .map_err(|error| error.to_string())?
}

fn rename_branch(root: &Path, path: &Path, branch: &str) -> Result<Worktree, String> {
    let branch = branch.trim();
    if branch.starts_with('-') || branch.starts_with('@') || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    let tree = list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    if tree.is_main {
        return Err("The main working copy cannot be renamed here".into());
    }
    let current = tree.branch.as_deref().ok_or("The worktree is detached")?;
    if !current.starts_with("mc/") && !current.starts_with("monocode/") {
        return Err("Only automatically created worktree branches can be renamed".into());
    }
    if current == branch {
        return Ok(tree);
    }
    git(Path::new(&tree.path), &["branch", "-m", branch])?;
    crate::fs::forget_git_info();
    list(root)?
        .into_iter()
        .find(|entry| same_path(Path::new(&entry.path), path))
        .ok_or_else(|| "Branch renamed, but its worktree could not be found".into())
}

#[tauri::command(async)]
pub async fn git_worktree_rename_branch(
    cwd: String,
    path: String,
    branch: String,
) -> Result<Worktree, String> {
    tauri::async_runtime::spawn_blocking(move || {
        rename_branch(&expand_home(&cwd), &expand_home(&path), &branch)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn removal_target(root: &Path, path: &Path) -> Result<Worktree, String> {
    let tree = list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    if tree.is_main {
        return Err("The main working copy cannot be deleted".into());
    }
    if tree.locked {
        return Err("This worktree is locked. Unlock it in Git before deleting it.".into());
    }
    if tree.branch.is_none() {
        // There is no branch retaining detached commits after removal.
        return Err("Create a branch for this detached worktree before deleting it.".into());
    }
    Ok(tree)
}

#[tauri::command(async)]
pub fn git_worktree_check_remove(
    cwd: String,
    path: String,
    force: bool,
    terminals: State<'_, crate::pty::PtyHost>,
) -> Result<(), String> {
    let path = expand_home(&path);
    check_removal(
        &expand_home(&cwd),
        &path,
        force,
        terminals.has_working_dir(&path),
    )
}

fn check_removal(root: &Path, path: &Path, force: bool, has_terminals: bool) -> Result<(), String> {
    let tree = removal_target(root, path)?;
    if has_terminals {
        return Err("Close the terminals using this worktree first.".into());
    }
    // Sessions and their agents still exist during preflight. The actual
    // removal below checks them again after the session deletion lifecycle.
    if !force
        && !git(
            Path::new(&tree.path),
            &["status", "--porcelain", "--untracked-files=normal"],
        )?
        .is_empty()
    {
        return Err("This worktree has uncommitted or untracked changes.".into());
    }
    Ok(())
}

fn remove(root: &Path, path: &Path, force: bool) -> Result<(), String> {
    let tree = removal_target(root, path)?;
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", tree.path.as_str()]);
    git_checked(root, &args)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemoval {
    session_ids: Vec<String>,
    project_cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    partial_reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct SessionBeforeRemoval {
    id: String,
    cwd: String,
    worktree_cwd: Option<String>,
    branch: Option<String>,
    // Only older journals lack the owner. New ones name even the default account.
    #[serde(default)]
    harness: Option<String>,
    #[serde(default)]
    provider_account_id: Option<String>,
    provider_session_id: Option<String>,
    context_used: Option<i64>,
    context_window: Option<i64>,
    #[serde(default)]
    usage_totals_json: Option<String>,
    in_flight_cwd: Option<String>,
    in_flight_sort_index: Option<i64>,
    detached_cwd: String,
    #[serde(default)]
    project_cwd: Option<String>,
    // The chat's own branch can be unset even on a named checkout.
    #[serde(default)]
    worktree_branch: Option<String>,
}

/// Make sessions safe to reopen *before* touching Git. A small metadata journal
/// lets a failed/interrupted deletion restore their original working context.
fn prepare_removal(
    conn: &rusqlite::Connection,
    tree: &Worktree,
    project_cwd: &str,
    check: impl FnOnce(&[String]) -> Result<(), String>,
) -> Result<(Vec<String>, Vec<SessionBeforeRemoval>), String> {
    // A previous failed check may have left these chats detached. Recover
    // them before collecting and validating the IDs for this removal.
    reconcile_pending(conn, Some((&tree.path, project_cwd)))?;
    let path = Path::new(&tree.path);
    let ids = session_ids(conn, path)?;
    check(&ids)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut saved = Vec::new();
    for id in &ids {
        let mut session = tx
            .query_row(
                "SELECT s.cwd, s.worktree_cwd, s.branch, s.provider_session_id,
                    s.context_used, s.context_window, f.cwd, f.sort_index,
                    s.usage_totals_json, s.harness, COALESCE(s.provider_account_id, 'default')
             FROM sessions s LEFT JOIN in_flight_sessions f ON f.session_id = s.id
             WHERE s.id = ?1",
                [id],
                |row| {
                    Ok(SessionBeforeRemoval {
                        id: id.clone(),
                        cwd: row.get(0)?,
                        worktree_cwd: row.get(1)?,
                        branch: row.get(2)?,
                        harness: row.get(9)?,
                        provider_account_id: row.get(10)?,
                        provider_session_id: row.get(3)?,
                        context_used: row.get(4)?,
                        context_window: row.get(5)?,
                        usage_totals_json: row.get(8)?,
                        in_flight_cwd: row.get(6)?,
                        in_flight_sort_index: row.get(7)?,
                        detached_cwd: String::new(),
                        project_cwd: Some(project_cwd.to_owned()),
                        worktree_branch: tree.branch.clone(),
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        session.detached_cwd = if contains_working_dir(path, &expand_home(&session.cwd)) {
            project_cwd.to_owned()
        } else {
            session.cwd.clone()
        };
        tx.execute(
            "UPDATE sessions SET worktree_removed = 1,
               worktree_cwd = COALESCE(NULLIF(worktree_cwd, ''), cwd),
               cwd = ?2, branch = NULL, provider_session_id = NULL,
               context_used = NULL, context_window = NULL WHERE id = ?1",
            rusqlite::params![id, session.detached_cwd],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM in_flight_sessions WHERE session_id = ?1", [id])
            .map_err(|e| e.to_string())?;
        saved.push(session);
    }
    tx.execute(
        "INSERT INTO worktree_removals (path, sessions_json) VALUES (?1, ?2)",
        rusqlite::params![
            tree.path,
            serde_json::to_string(&saved).map_err(|e| e.to_string())?
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok((ids, saved))
}

fn finish_removal(
    conn: &rusqlite::Connection,
    path: &str,
    restore: &[SessionBeforeRemoval],
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for session in restore {
        // A cleanup failure can leave a journal until the next launch. Do not
        // overwrite sessions which the user has since reattached or deleted.
        let changed = tx
            .execute(
                "UPDATE sessions SET cwd = ?2, worktree_cwd = ?3, branch = ?4,
               worktree_removed = 0, usage_totals_json = ?7
             WHERE id = ?1 AND worktree_removed = 1 AND cwd = ?5 AND worktree_cwd = ?6",
                rusqlite::params![
                    session.id,
                    session.cwd,
                    session.worktree_cwd,
                    session.branch,
                    session.detached_cwd,
                    session
                        .worktree_cwd
                        .as_deref()
                        .filter(|cwd| !cwd.is_empty())
                        .unwrap_or(&session.cwd),
                    session.usage_totals_json
                ],
            )
            .map_err(|e| e.to_string())?;
        if changed > 0 {
            // Recovery can reattach an intact checkout after the chat switched agents.
            tx.execute(
                "UPDATE sessions SET provider_session_id = ?2, context_used = ?3, context_window = ?4
                 WHERE id = ?1 AND harness = COALESCE(?5, harness)
                   AND COALESCE(provider_account_id, 'default') = COALESCE(?6, provider_account_id, 'default')",
                rusqlite::params![
                    session.id,
                    session.provider_session_id,
                    session.context_used,
                    session.context_window,
                    session.harness,
                    session.provider_account_id
                ],
            )
            .map_err(|e| e.to_string())?;
            if let (Some(cwd), Some(index)) = (&session.in_flight_cwd, session.in_flight_sort_index)
            {
                tx.execute(
                    "INSERT OR REPLACE INTO in_flight_sessions (session_id, cwd, sort_index) VALUES (?1, ?2, ?3)",
                    rusqlite::params![session.id, cwd, index],
                ).map_err(|e| e.to_string())?;
            }
        }
    }
    close_removal_journal(&tx, path)?;
    tx.commit().map_err(|e| e.to_string())
}

// A restore can also finish a journal left by interrupted cleanup. Keep only
// conversations still detached from this folder. A chat may have moved and
// been removed again while an older journal was waiting for recovery.
pub(crate) fn close_removal_journal(
    tx: &rusqlite::Transaction<'_>,
    path: &str,
) -> Result<(), String> {
    tx.execute(
        "INSERT OR REPLACE INTO worktree_resumes
           (session_id, path, cwd, harness, provider_account_id, provider_session_id, context_used, context_window)
         SELECT s.id, r.path, s.worktree_cwd, s.harness, COALESCE(s.provider_account_id, 'default'),
                chat.value ->> 'provider_session_id',
                chat.value ->> 'context_used', chat.value ->> 'context_window'
         FROM worktree_removals r JOIN json_each(r.sessions_json) chat
         JOIN sessions s ON s.id = chat.value ->> 'id'
         WHERE r.path = ?1 AND s.worktree_removed = 1
           AND s.harness = chat.value ->> 'harness'
           AND COALESCE(s.provider_account_id, 'default') =
               COALESCE(chat.value ->> 'provider_account_id', 'default')
           AND s.worktree_cwd = COALESCE(NULLIF(chat.value ->> 'worktree_cwd', ''), chat.value ->> 'cwd')
           AND trim(chat.value ->> 'provider_session_id') <> ''",
        [path],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM worktree_removals WHERE path = ?1", [path])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn still_registered(
    project_cwd: &str,
    path: &str,
    matches_branch: impl Fn(&Worktree) -> bool,
) -> Result<bool, String> {
    // Both paths come from Git. A leftover .git file proves nothing, and a
    // locked checkout is still registered even though removal_target rejects it.
    Ok(list(&expand_home(project_cwd))?
        .iter()
        .any(|tree| !tree.is_main && !tree.prunable && tree.path == path && matches_branch(tree)))
}

pub(crate) fn reconcile_removals(conn: &rusqlite::Connection) -> Result<(), String> {
    reconcile_pending(conn, None)?;
    conn.execute(
        "DELETE FROM worktree_resumes WHERE NOT EXISTS (
           SELECT 1 FROM sessions WHERE id = worktree_resumes.session_id AND worktree_removed = 1
         )",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn reconcile_pending(
    conn: &rusqlite::Connection,
    retry: Option<(&str, &str)>,
) -> Result<(), String> {
    let pending = conn
        .prepare("SELECT path, sessions_json FROM worktree_removals WHERE ?1 IS NULL OR path = ?1")
        .map_err(|e| e.to_string())?
        .query_map([retry.map(|(path, _)| path)], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    for (path, json) in pending {
        let mut restore: Vec<SessionBeforeRemoval> =
            serde_json::from_str(&json).map_err(|e| e.to_string())?;
        // Older journals only have the chat's project directory. An empty
        // journal has no saved root, so use the retrying project if available.
        let root = match restore.first() {
            Some(s) => Some(s.project_cwd.as_deref().unwrap_or(&s.detached_cwd)),
            None => retry.map(|(_, root)| root),
        };
        if let Some(root) = root {
            let matches_branch = |tree: &Worktree| {
                restore.iter().all(|session| {
                    let branch = session.worktree_branch.as_ref().or(session.branch.as_ref());
                    branch.is_none() || branch == tree.branch.as_ref()
                })
            };
            match still_registered(root, &path, matches_branch) {
                Ok(true) => {}
                Ok(false) => restore.clear(),
                Err(error) if retry.is_some() => return Err(error),
                Err(error) => {
                    // An offline project must not prevent the app from opening.
                    eprintln!("Could not check worktree {path}, keeping recovery journal: {error}");
                    continue;
                }
            }
        }
        finish_removal(conn, &path, &restore)?;
    }
    Ok(())
}

pub(crate) fn remove_with_sessions(
    conn: &rusqlite::Connection,
    root: &Path,
    path: &Path,
    force: bool,
    keep_sessions: bool,
) -> Result<WorktreeRemoval, String> {
    let tree = removal_target(root, path)?;
    let worktrees = list(root)?;
    let main = worktrees
        .iter()
        .find(|tree| tree.is_main)
        .ok_or("No main working copy found")?;
    let (ids, saved) = prepare_removal(conn, &tree, &main.path, |ids| {
        if !keep_sessions && !ids.is_empty() {
            return Err("Sessions still use this worktree. Move or delete those sessions first (including archived sessions).".into());
        }
        Ok(())
    })?;
    // Use the main copy even if Settings was opened directly on the target.
    let result = remove(Path::new(&main.path), path, force);
    let restore = if result.is_err() {
        saved.as_slice()
    } else {
        &[]
    };
    removal_result(result, finish_removal(conn, &tree.path, restore))?;
    Ok(WorktreeRemoval {
        session_ids: ids,
        project_cwd: main.path.clone(),
        partial_reason: None,
    })
}

struct TidyRemovalGuard<'a> {
    store: &'a SessionStore,
    project_cwd: &'a str,
    path: &'a str,
    saved: &'a [SessionBeforeRemoval],
    outcome: &'a mut Result<Option<String>, String>,
}

impl Drop for TidyRemovalGuard<'_> {
    fn drop(&mut self) {
        let mut restore = &[][..];
        if let Err(error) = &*self.outcome {
            // A rename or detached HEAD can leave the live checkout intact.
            // Only later recovery needs the old branch.
            match still_registered(self.project_cwd, self.path, |_| true) {
                Ok(true) => restore = self.saved,
                Ok(false) => {
                    let first = error.lines().next().unwrap_or("Git failed");
                    *self.outcome = Ok(Some(format!("partly removed: {first}")));
                }
                // Leave the journal for startup and the restore markers in the app.
                Err(reason) => {
                    *self.outcome = Ok(Some(format!("could not check removal: {reason}")));
                    return;
                }
            }
        }
        let cleanup = self
            .store
            .lock_conn()
            .and_then(|conn| finish_removal(&conn, self.path, restore));
        if let Err(reason) = cleanup {
            if let Err(error) = &*self.outcome {
                *self.outcome = Ok(Some(format!("{error}. Chats remain detached: {reason}")));
            } else {
                eprintln!(
                    "Worktree removed; recovery journal cleanup will retry on restart: {reason}"
                );
            }
        }
    }
}

// Tidy keeps the lifecycle reservation while the journal guards session writes.
pub(crate) fn remove_tidy_with_sessions(
    store: &SessionStore,
    tree: &Worktree,
    project_cwd: String,
    check: impl FnOnce(&rusqlite::Connection, &[String]) -> Result<(), String>,
    delete: impl FnOnce() -> Result<(), String>,
) -> Result<WorktreeRemoval, String> {
    let (ids, saved) = {
        let conn = store.lock_conn()?;
        prepare_removal(&conn, tree, &project_cwd, |ids| check(&conn, ids))?
    };
    // Even a panicking delete must settle the IPC promise. The guard uses
    // the interruption error unless the closure returns a normal result.
    let mut outcome = Err("Worktree removal interrupted".into());
    {
        let guard = TidyRemovalGuard {
            store,
            project_cwd: &project_cwd,
            path: &tree.path,
            saved: &saved,
            outcome: &mut outcome,
        };
        if let Ok(result) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(delete)) {
            *guard.outcome = result.map(|()| None);
        }
    }
    Ok(WorktreeRemoval {
        session_ids: ids,
        project_cwd,
        partial_reason: outcome?,
    })
}

fn removal_result(result: Result<(), String>, cleanup: Result<(), String>) -> Result<(), String> {
    if let Err(error) = result {
        cleanup.map_err(|restore| {
            format!("{error}. Sessions remain detached until recovery on restart: {restore}")
        })?;
        return Err(error);
    }
    // Git has succeeded and the sessions are already durably detached. A
    // cleanup failure must not tell the UI to resume them in the deleted path.
    if let Err(error) = cleanup {
        eprintln!("Worktree removed; recovery journal cleanup will retry on restart: {error}");
    }
    Ok(())
}

#[tauri::command(async)]
pub fn git_worktree_remove(
    cwd: String,
    path: String,
    force: bool,
    keep_sessions: Option<bool>,
    store: State<'_, SessionStore>,
    terminals: State<'_, crate::pty::PtyHost>,
    agents: State<'_, crate::harness::HarnessHost>,
) -> Result<WorktreeRemoval, String> {
    let path = expand_home(&path);
    let _reservation = crate::worktree_lifecycle::reserve_removal(&path)?;
    if terminals.has_working_dir(&path) || agents.has_working_dir(&path) {
        return Err("Close the terminals and agent processes using this worktree first.".into());
    }
    let conn = store.lock_conn()?;
    remove_with_sessions(
        &conn,
        &expand_home(&cwd),
        &path,
        force,
        keep_sessions.unwrap_or(false),
    )
}

#[tauri::command(async)]
pub fn git_orchestration_worktree_remove(
    cwd: String,
    path: String,
    store: State<'_, SessionStore>,
    terminals: State<'_, crate::pty::PtyHost>,
    agents: State<'_, crate::harness::HarnessHost>,
) -> Result<WorktreeRemoval, String> {
    let root = expand_home(&cwd);
    let path = expand_home(&path);
    let _reservation = crate::worktree_lifecycle::reserve_removal(&path)?;
    if terminals.has_working_dir(&path) || agents.has_working_dir(&path) {
        return Err("Close the terminals and agent processes using this worktree first.".into());
    }
    let tree = removal_target(&root, &path)?;
    let branch = tree.branch.clone();
    let conn = store.lock_conn()?;
    let removed = remove_with_sessions(&conn, &root, &path, true, true)?;
    if let Some(branch) = branch {
        if branch.starts_with("mc/orch-") {
            if let Err(error) = git(Path::new(&removed.project_cwd), &["branch", "-D", &branch]) {
                eprintln!("Orchestration worktree removed; temporary branch cleanup will need a retry: {error}");
            }
        }
    }
    Ok(removed)
}

#[tauri::command(async)]
pub async fn git_orchestration_branch_remove(cwd: String, branch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = expand_home(&cwd);
        let branch = branch.trim();
        if !branch.starts_with("mc/orch-") {
            return Err("Only orchestration temporary branches can be removed here".into());
        }
        git(&root, &["check-ref-format", "--branch", branch])?;
        let branch_ref = format!("refs/heads/{branch}");
        if git(&root, &["rev-parse", "--verify", &branch_ref]).is_err() {
            return Ok(());
        }
        if list(&root)?
            .iter()
            .any(|tree| tree.branch.as_deref() == Some(branch))
        {
            return Err("The orchestration branch still has a worktree".into());
        }
        git(&root, &["branch", "-D", branch]).map(|_| ())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo(PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn repo() -> Repo {
        let dir =
            std::env::temp_dir().join(format!("monocode-worktree-test-{}", uuid::Uuid::new_v4()));
        let root = dir.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_checked(&root, &["init", "-b", "main"]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "initial",
            ],
        )
        .unwrap();
        Repo(dir)
    }

    #[test]
    fn parses_literal_paths_and_worktree_flags() {
        let trees = parse_worktrees("worktree /repo\0HEAD abc\0branch refs/heads/main\0\0worktree /a\nquoted\"path\0HEAD def\0detached\0locked reason\0prunable missing\0\0");
        assert!(trees[0].is_main);
        assert_eq!(trees[1].path, "/a\nquoted\"path");
        assert!(trees[1].locked && trees[1].prunable);
        assert!(!trees[1].is_main);
    }

    #[test]
    fn isolates_changes_and_preserves_branch_on_removal() {
        let repo = repo();
        let root = repo.0.join("repo");
        std::fs::write(root.join("main-only"), "main change").unwrap();
        git_checked(&root, &["add", "main-only"]).unwrap();
        let tree = create(&root, "feature/test", "main", false).unwrap();
        let path = Path::new(&tree.path);
        assert!(!path.join("main-only").exists());
        assert!(git(path, &["diff", "--cached", "--name-only"])
            .unwrap()
            .is_empty());
        std::fs::write(path.join("feature-only"), "feature change").unwrap();
        git_checked(path, &["add", "feature-only"]).unwrap();
        git_checked(
            path,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "feature commit",
            ],
        )
        .unwrap();
        let commit = git(path, &["rev-parse", "HEAD"]).unwrap();
        assert_ne!(commit, git(&root, &["rev-parse", "HEAD"]).unwrap());
        assert_eq!(
            git(&root, &["diff", "--cached", "--name-only"])
                .unwrap()
                .trim(),
            "main-only"
        );
        assert!(!root.join("feature-only").exists());
        std::fs::write(path.join("uncommitted"), "keep unless forced").unwrap();
        assert!(remove(&root, path, false).is_err());
        assert!(path.join("uncommitted").exists());
        assert!(remove(&root, &root, true).is_err());
        remove(&root, path, true).unwrap();
        assert!(root.join("main-only").exists());
        assert_eq!(
            git(&root, &["rev-parse", "--verify", "refs/heads/feature/test"]).unwrap(),
            commit
        );
    }

    #[test]
    fn verify_accepts_only_the_project_and_its_registered_checkouts() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "worker", "HEAD", false).unwrap();
        let other = repo.0.join("other");
        std::fs::create_dir_all(&other).unwrap();
        let checkout = crate::operator_policy::verify_checkout;
        assert!(checkout(&root, &root).is_ok());
        assert!(checkout(&root, Path::new(&tree.path)).is_ok());
        assert!(checkout(&root, &other).is_err());
        let project = root.join("packages/app");
        let unrelated = Path::new(&tree.path).join("packages/other");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&unrelated).unwrap();
        assert!(checkout(&project, Path::new(&tree.path)).is_ok());
        assert!(checkout(&project, &unrelated).is_err());
        assert!(checkout(&project, &other).is_err());
        #[cfg(unix)]
        {
            let link = root.join("linked");
            std::os::unix::fs::symlink(&other, &link).unwrap();
            assert!(checkout(&root, &link).is_err());
        }
    }

    #[test]
    fn orchestration_seeds_only_files_ignored_after_the_lead_edits() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, "setup.local\nsetup.keep\n");
        commit_gitignore(&root);
        let lead = create(&root, "lead", "HEAD", false).unwrap();
        let lead = Path::new(&lead.path);
        std::fs::write(root.join(".worktreeinclude"), "setup.*\n").unwrap();
        std::fs::write(root.join("setup.local"), "fixture").unwrap();
        std::fs::write(root.join("setup.keep"), "fixture").unwrap();
        write_gitignore(lead, "setup.keep\n");
        let worker = create_seeded(lead, "mc/orch-ignore").unwrap();
        assert!(!Path::new(&worker.path).join("setup.local").exists());
        assert!(Path::new(&worker.path).join("setup.keep").is_file());
    }

    #[test]
    fn orchestration_worktree_starts_from_the_lead_checkout_contents() {
        let repo = repo();
        let root = repo.0.join("repo");
        std::fs::write(root.join("tracked.txt"), "head\n").unwrap();
        std::fs::write(root.join("deleted.txt"), "delete me\n").unwrap();
        git_checked(&root, &["add", "."]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "files",
            ],
        )
        .unwrap();
        std::fs::write(root.join("tracked.txt"), "lead dirty\n").unwrap();
        std::fs::write(root.join("untracked.txt"), "lead new\n").unwrap();
        std::fs::remove_file(root.join("deleted.txt")).unwrap();

        let tree = create_seeded(&root, "mc/orch-testworker").unwrap();
        let worker = Path::new(&tree.path);
        assert_eq!(
            std::fs::read_to_string(worker.join("tracked.txt")).unwrap(),
            "lead dirty\n"
        );
        assert_eq!(
            std::fs::read_to_string(worker.join("untracked.txt")).unwrap(),
            "lead new\n"
        );
        assert!(!worker.join("deleted.txt").exists());
        assert_eq!(
            create_seeded(&root, "mc/orch-testworker").unwrap().path,
            tree.path
        );

        std::fs::write(root.join("tracked.txt"), "later lead edit\n").unwrap();
        assert!(create_seeded(&root, "mc/orch-testworker").is_err());
        assert_eq!(
            std::fs::read_to_string(worker.join("tracked.txt")).unwrap(),
            "lead dirty\n"
        );
        remove(&root, worker, true).unwrap();
    }

    #[test]
    fn reuses_branches_and_rejects_locked_or_unregistered_paths() {
        let repo = repo();
        let root = repo.0.join("repo");
        git_checked(&root, &["branch", "existing"]).unwrap();
        let tree = create(&root, "existing", "HEAD", true).unwrap();
        assert!(create(&root, "existing", "HEAD", true).is_err());
        assert!(create(&root, "main", "HEAD", true).is_err());
        assert!(create(&root, "bad name", "HEAD", false).is_err());
        assert!(create(&root, "valid", "--help", false).is_err());
        git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
        assert!(remove(&root, Path::new(&tree.path), true).is_err());
        assert!(remove(&root, &repo.0, true).is_err());
    }

    #[test]
    fn renames_only_temporary_worktree_branches() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "mc/12345678", "main", false).unwrap();
        let shown = || crate::fs::git_info_for(Path::new(&tree.path)).branch;
        assert_eq!(shown().as_deref(), Some("mc/12345678"));
        let renamed = rename_branch(&root, Path::new(&tree.path), "mc/faster-worktrees").unwrap();
        assert_eq!(renamed.branch.as_deref(), Some("mc/faster-worktrees"));
        // A save right after must not put the old name back on the chat.
        assert_eq!(shown().as_deref(), Some("mc/faster-worktrees"));
        assert!(git(
            &root,
            &["rev-parse", "--verify", "refs/heads/mc/faster-worktrees"]
        )
        .is_ok());
        assert!(rename_branch(&root, &root, "mc/nope").is_err());

        let regular = create(&root, "feature/manual", "main", false).unwrap();
        assert!(rename_branch(&root, Path::new(&regular.path), "mc/should-not-change").is_err());
    }

    #[test]
    fn removal_preflight_is_read_only_and_rejects_blockers() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let path = Path::new(&tree.path);
        std::fs::write(path.join("keep-me"), "local changes").unwrap();
        assert!(check_removal(&root, path, true, true)
            .unwrap_err()
            .contains("terminals"));
        assert!(check_removal(&root, path, false, false).is_err());
        check_removal(&root, path, true, false).unwrap();
        assert!(path.join("keep-me").exists());
        assert_eq!(list(&root).unwrap().len(), 2);
        assert!(check_removal(&root, &root, true, false).is_err());
        assert!(check_removal(&root, &repo.0, true, false).is_err());
        git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
        assert!(check_removal(&root, path, true, false)
            .unwrap_err()
            .contains("locked"));
        assert!(path.join("keep-me").exists());
    }

    #[test]
    fn references_include_archived_sessions_and_directly_opened_worktrees() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let gone = create(&root, "gone", "main", false).unwrap();
        std::fs::remove_dir_all(&gone.path).unwrap();
        git_checked(&root, &["worktree", "add", "-b", "nested", "nested"]).unwrap();
        let nested = root.join("nested/src");
        std::fs::create_dir(&nested).unwrap();
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        for (id, cwd, worktree, archived) in [
            ("shared", path_to_js(&root), Some(tree.path.clone()), 0),
            ("nested", path_to_js(&nested), None, 0),
            ("archived", path_to_js(&root), Some(tree.path.clone()), 1),
            ("direct", tree.path.clone(), None, 0),
            ("main", path_to_js(&root), None, 0),
            ("prefix", format!("{}-other", tree.path), None, 0),
            ("missing", format!("{}/src", gone.path), None, 0),
            ("trailing", format!("{}/", gone.path), None, 0),
            (
                "literal",
                gone.path.replace("/gone", "/./gone/src"),
                None,
                0,
            ),
            ("removed", tree.path.clone(), None, 0),
            #[cfg(windows)]
            ("case", gone.path.to_uppercase(), None, 0),
        ] {
            conn.execute(
                "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at, worktree_cwd, archived) VALUES (?1, ?2, 'codex', 'test', 'supervised', 'Test', '[]', 0, 0, ?3, ?4)",
                rusqlite::params![id, cwd, worktree, archived],
            ).unwrap();
        }
        conn.execute(
            "UPDATE sessions SET worktree_removed = 1 WHERE id = 'removed'",
            [],
        )
        .unwrap();
        let mut ids = session_ids(&conn, Path::new(&tree.path)).unwrap();
        ids.sort();
        assert_eq!(ids, vec!["archived", "direct", "shared"]);
        assert!(!contains_working_dir(
            &root,
            &PathBuf::from(format!("{}-other", root.display()))
        ));
        drop(conn);

        let rows = session_paths(&store).unwrap();
        let trees = scan_worktrees(&root, None, rows).unwrap().worktrees;
        let conn = store.lock_conn().unwrap();
        for tree in &trees {
            assert_eq!(
                tree.session_ids,
                session_ids(&conn, Path::new(&tree.path)).unwrap(),
                "{}",
                tree.path
            );
        }
        assert_eq!(
            trees
                .iter()
                .filter(|t| t.session_ids.contains(&"nested".into()))
                .count(),
            2
        );
    }

    #[test]
    fn status_is_optional_and_own_uses_the_deepest_checkout() {
        let repo = repo();
        let root = repo.0.join("repo");
        git_checked(&root, &["worktree", "add", "-b", "nested", "nested"]).unwrap();
        let cwd = root.join("nested/src");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("dirty"), "changed").unwrap();
        let gone = create(&root, "gone", "main", false).unwrap();
        std::fs::remove_dir_all(&gone.path).unwrap();
        let listed = list(&root).unwrap();
        assert_eq!(listed.len(), 3);
        for status in [None, Some(WorktreeStatus::Own), Some(WorktreeStatus::All)] {
            let trees = scan_worktrees(&cwd, status, vec![]).unwrap().worktrees;
            assert_eq!(trees.len(), listed.len());
            for (tree, expected) in trees.iter().zip(&listed) {
                assert_eq!(tree.path, expected.path);
                assert_eq!(tree.missing, tree.path == gone.path);
                let checked = match status {
                    None => false,
                    Some(WorktreeStatus::Own) => tree.branch.as_deref() == Some("nested"),
                    Some(WorktreeStatus::All) => !tree.missing,
                };
                assert_eq!(tree.dirty.is_some(), checked);
                assert_eq!(tree.unpushed, checked.then_some(1));
            }
        }
    }

    #[test]
    fn scan_can_read_status_after_the_session_store_is_dropped() {
        let repo = repo();
        let root = repo.0.join("repo");
        let store = SessionStore::open_in_memory().unwrap();
        store.lock_conn().unwrap().execute(
            "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, created_at, updated_at)
             VALUES ('s1', ?1, 'codex', 'test', 'supervised', 'Test', 10, 20)",
            [path_to_js(&root)],
        ).unwrap();
        let rows = session_paths(&store).unwrap();
        drop(store);
        let trees = scan_worktrees(&root, Some(WorktreeStatus::All), rows)
            .unwrap()
            .worktrees;
        assert_eq!(trees[0].session_ids, ["s1"]);
        assert_eq!(trees[0].dirty, Some(false));
    }

    #[test]
    fn removal_preserves_shared_archived_and_direct_sessions() {
        let repo = repo();
        let root = repo.0.join("repo").canonicalize().unwrap();
        let tree = create(&root, "feature", "main", false).unwrap();
        let path = Path::new(&tree.path);
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        let blocks = r#"[{"id":"u","role":"user","text":"Keep my conversation"}]"#;
        for (id, cwd, worktree, archived) in [
            ("shared", path_to_js(&root), Some(tree.path.clone()), 0),
            ("archived", path_to_js(&root), Some(tree.path.clone()), 1),
            ("direct", tree.path.clone(), None, 0),
            ("main", path_to_js(&root), None, 0),
        ] {
            conn.execute(
                "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at, worktree_cwd, archived, branch, provider_session_id) VALUES (?1, ?2, 'codex', 'test', 'supervised', 'Keep title', ?3, 10, 20, ?4, ?5, 'feature', 'provider')",
                rusqlite::params![id, cwd, blocks, worktree, archived],
            ).unwrap();
        }
        assert!(remove_with_sessions(&conn, &root, path, true, false).is_err());
        // An actual Git removal failure must roll back the database changes.
        std::fs::write(path.join("dirty"), "uncommitted").unwrap();
        assert!(remove_with_sessions(&conn, &root, path, false, true).is_err());
        assert_eq!(session_ids(&conn, path).unwrap().len(), 3);
        let mut removed = remove_with_sessions(&conn, path, path, true, true).unwrap();
        removed.session_ids.sort();
        assert_eq!(removed.session_ids, vec!["archived", "direct", "shared"]);
        // Git omits the verbatim prefix added by canonicalize() on Windows.
        assert!(same_path(Path::new(&removed.project_cwd), &root));
        assert!(!path.exists());
        assert!(session_ids(&conn, path).unwrap().is_empty());
        for id in &removed.session_ids {
            let row: (String, String, String, i64, i64, i64, Option<String>, Option<String>, String) = conn.query_row(
                "SELECT cwd, title, blocks_json, created_at, updated_at, worktree_removed, branch, provider_session_id, worktree_cwd FROM sessions WHERE id = ?1", [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?)),
            ).unwrap();
            let expected_cwd = if id == "direct" {
                removed.project_cwd.clone()
            } else {
                path_to_js(&root)
            };
            assert_eq!(
                row,
                (
                    expected_cwd,
                    "Keep title".into(),
                    blocks.into(),
                    10,
                    20,
                    1,
                    None,
                    None,
                    tree.path.clone()
                )
            );
        }
        let archived: bool = conn
            .query_row(
                "SELECT archived FROM sessions WHERE id = 'archived'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(archived);
        let main_removed: bool = conn
            .query_row(
                "SELECT worktree_removed FROM sessions WHERE id = 'main'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!main_removed);
        assert!(git(&root, &["rev-parse", "--verify", "refs/heads/feature"]).is_ok());
    }

    #[test]
    fn startup_recovers_interruptions_before_and_after_git_removal() {
        type StoredContext = (
            String,
            Option<String>,
            bool,
            Option<String>,
            Option<String>,
            Option<i64>,
            Option<i64>,
        );
        for (git_removed, leftover) in [(false, false), (true, false), (true, true)] {
            let repo = repo();
            let root = repo.0.join("repo");
            let tree = create(&root, "feature", "main", false).unwrap();
            let main = list(&root).unwrap().remove(0).path;
            let db = repo.0.join("sessions.db");
            {
                let store = SessionStore::open(db.clone()).unwrap();
                let conn = store.lock_conn().unwrap();
                conn.execute(
                    "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, created_at, updated_at, branch, provider_session_id, context_used, context_window, usage_totals_json)
                     VALUES ('s1', ?1, 'codex', 'test', 'supervised', 'Keep title', 10, 20, 'feature', 'provider', 12, 100, '{\"turns\":2,\"costUsd\":0.1}')",
                    [&tree.path],
                ).unwrap();
                conn.execute(
                    "INSERT INTO in_flight_sessions VALUES ('s1', ?1, 3)",
                    [&tree.path],
                )
                .unwrap();
                prepare_removal(&conn, &tree, &main, |_| Ok(())).unwrap();
                let journal: String = conn
                    .query_row("SELECT sessions_json FROM worktree_removals", [], |row| {
                        row.get(0)
                    })
                    .unwrap();
                let journal: serde_json::Value = serde_json::from_str(&journal).unwrap();
                assert_eq!(
                    journal[0]["usage_totals_json"],
                    "{\"turns\":2,\"costUsd\":0.1}"
                );
                if git_removed {
                    let link = std::fs::read(Path::new(&tree.path).join(".git")).unwrap();
                    remove(&root, Path::new(&tree.path), true).unwrap();
                    // Git may have unregistered a worktree but left its link behind.
                    if leftover {
                        std::fs::create_dir(&tree.path).unwrap();
                        std::fs::write(Path::new(&tree.path).join(".git"), link).unwrap();
                    }
                }
                // Drop the connection without finalizing, as on process exit.
            }
            let store = SessionStore::open(db).unwrap();
            let conn = store.lock_conn().unwrap();
            let totals: String = conn
                .query_row(
                    "SELECT usage_totals_json FROM sessions WHERE id = 's1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(totals, "{\"turns\":2,\"costUsd\":0.1}");
            let state: StoredContext = conn.query_row(
                "SELECT cwd, worktree_cwd, worktree_removed, branch, provider_session_id, context_used, context_window FROM sessions WHERE id = 's1'", [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)),
            ).unwrap();
            if git_removed {
                assert_eq!(state, (main, Some(tree.path), true, None, None, None, None));
            } else {
                assert_eq!(
                    state,
                    (
                        tree.path.clone(),
                        None,
                        false,
                        Some("feature".into()),
                        Some("provider".into()),
                        Some(12),
                        Some(100)
                    )
                );
                let in_flight: (String, i64) = conn
                    .query_row(
                        "SELECT cwd, sort_index FROM in_flight_sessions WHERE session_id = 's1'",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .unwrap();
                assert_eq!(in_flight, (tree.path, 3));
            }
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM worktree_removals", [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0);
        }
    }

    #[test]
    fn recovery_keeps_chats_detached_if_another_branch_reuses_the_path() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let path = Path::new(&tree.path);
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        conn.execute(
            "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, created_at, updated_at, branch, provider_session_id)
             VALUES ('s1', ?1, 'codex', 'test', 'supervised', 'Test', 10, 20, 'feature', 'provider')",
            [&tree.path],
        ).unwrap();
        prepare_removal(&conn, &tree, &path_to_js(&root), |_| Ok(())).unwrap();
        remove(&root, path, false).unwrap();
        git_checked(&root, &["worktree", "add", "-b", "other", "--", &tree.path]).unwrap();

        reconcile_removals(&conn).unwrap();
        let chat = crate::session_store::get_session(&conn, "s1")
            .unwrap()
            .unwrap();
        assert!(chat.worktree_removed);
        assert!(chat.branch.is_none());
        assert!(chat.provider_session_id.is_none());
    }

    #[test]
    fn database_failures_keep_worktree_and_session_state_consistent() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        conn.execute(
            "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, created_at, updated_at)
             VALUES ('s1', ?1, 'codex', 'test', 'supervised', 'Keep title', 10, 20)",
            [&tree.path],
        ).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_prepare BEFORE INSERT ON worktree_removals
             BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END;",
        )
        .unwrap();
        assert!(remove_with_sessions(&conn, &root, Path::new(&tree.path), true, true).is_err());
        assert!(Path::new(&tree.path).exists());
        assert_eq!(session_ids(&conn, Path::new(&tree.path)).unwrap(), ["s1"]);
        conn.execute_batch("DROP TRIGGER fail_prepare").unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_cleanup BEFORE DELETE ON worktree_removals
             BEGIN SELECT RAISE(ABORT, 'cleanup unavailable'); END;",
        )
        .unwrap();
        let removed =
            remove_with_sessions(&conn, &root, Path::new(&tree.path), true, true).unwrap();
        assert_eq!(removed.session_ids, ["s1"]);
        assert!(!Path::new(&tree.path).exists());
        let detached: bool = conn
            .query_row(
                "SELECT worktree_removed FROM sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(detached);
        let pending: i64 = conn
            .query_row("SELECT COUNT(*) FROM worktree_removals", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(pending, 1);
        conn.execute_batch("DROP TRIGGER fail_cleanup").unwrap();
        reconcile_removals(&conn).unwrap();
        let detached: bool = conn
            .query_row(
                "SELECT worktree_removed FROM sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(detached);
    }

    fn write_gitignore(root: &Path, lines: &str) {
        std::fs::write(root.join(".gitignore"), lines).unwrap();
    }

    fn commit_gitignore(root: &Path) {
        git_checked(root, &["add", ".gitignore"]).unwrap();
        git_checked(
            root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "gitignore",
            ],
        )
        .unwrap();
    }

    fn sync_gitignore(from: &Path, to: &Path) {
        let gitignore = from.join(".gitignore");
        if gitignore.is_file() {
            std::fs::copy(gitignore, to.join(".gitignore")).unwrap();
        }
    }

    fn seed_target(root: &Path) -> PathBuf {
        let path = root.parent().unwrap().join("target-worktree");
        if path.exists() {
            let _ = git_checked(
                root,
                &[
                    "worktree",
                    "remove",
                    "--force",
                    path.to_str().expect("target path"),
                ],
            );
        }
        git_checked(
            root,
            &[
                "worktree",
                "add",
                "--detach",
                path.to_str().expect("target path"),
                "HEAD",
            ],
        )
        .unwrap();
        sync_gitignore(root, &path);
        path
    }

    #[test]
    fn seed_copies_default_env_files_and_skips_examples() {
        let repo = repo();
        let root = repo.0.join("repo");
        // Even ignored, untracked templates must be excluded by the seed rules.
        write_gitignore(&root, ".env\n.env.*\nignored.env.example\n");
        std::fs::create_dir_all(root.join("apps/web")).unwrap();
        let secrets = [".env", ".env.local", "apps/web/.env", "apps/web/.env.local"];
        for rel in secrets {
            std::fs::write(root.join(rel), format!("secret:{rel}\n")).unwrap();
        }
        let excluded = [
            ".env.example",
            ".env.sample",
            ".env.template",
            "apps/web/.env.example",
            "apps/web/.env.sample",
            "apps/web/.env.template",
            "ignored.env.example",
        ];
        for rel in excluded {
            std::fs::write(root.join(rel), "template\n").unwrap();
        }

        let target = seed_target(&root);
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, secrets);
        for rel in secrets {
            assert_eq!(
                std::fs::read_to_string(target.join(rel)).unwrap(),
                format!("secret:{rel}\n")
            );
        }
        for rel in excluded {
            assert!(!target.join(rel).exists(), "{rel}");
        }
        assert!(!root
            .join(".git/info/worktree-seed-default-patterns")
            .exists());
    }

    #[test]
    fn seed_skips_tracked_and_non_ignored_untracked_files() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n.env.*\n!.env.visible\n");
        std::fs::write(root.join(".env"), "ignored\n").unwrap();
        std::fs::write(root.join(".env.tracked"), "tracked\n").unwrap();
        std::fs::write(root.join(".env.visible"), "visible\n").unwrap();
        // Track it in the source index only, so the target's HEAD lacks it.
        git_checked(&root, &["add", "-f", ".env.tracked"]).unwrap();

        let target = seed_target(&root);
        // Both paths would pass the target check if the source filter failed.
        write_gitignore(&target, ".env\n.env.*\n");
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, [".env"]);
        assert!(!target.join(".env.tracked").exists());
        assert!(!target.join(".env.visible").exists());
    }

    #[test]
    fn seed_skips_default_excluded_directories_at_any_depth() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n.env.*\nnode_modules/\n");
        let excluded = [
            "apps/web/node_modules/pkg/.env",
            "apps/web/target/.env.local",
            "apps/web/dist/.env",
            "apps/web/build/subdir/.env",
            "apps/web/.venv/.env.local",
        ];
        let allowed = "apps/web/build-tools/.env";
        for rel in excluded.into_iter().chain([allowed]) {
            let file = root.join(rel);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "env\n").unwrap();
        }

        let target = seed_target(&root);
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, [allowed]);
        for rel in excluded {
            assert!(!target.join(rel).exists(), "{rel}");
        }
    }

    #[test]
    fn seed_honors_worktreeinclude_patterns() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n.env.*\nconfig/secrets.json\n");
        std::fs::create_dir_all(root.join("config")).unwrap();
        std::fs::write(root.join(".env"), "root env\n").unwrap();
        std::fs::write(root.join(".env.local"), "local env\n").unwrap();
        std::fs::write(root.join("config/secrets.json"), "{\"key\":1}\n").unwrap();
        std::fs::write(
            root.join(".worktreeinclude"),
            "config/secrets.json\n!.env.local\n",
        )
        .unwrap();

        let target = seed_target(&root);
        std::fs::create_dir_all(&target).unwrap();
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, vec!["config/secrets.json".to_owned()]);
        assert!(!target.join(".env").exists());
        assert!(!target.join(".env.local").exists());
    }

    #[test]
    fn seed_skips_symlinks_and_existing_target_files() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n");
        std::fs::write(root.join("real.env"), "source\n").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("real.env"), root.join(".env")).unwrap();
        #[cfg(not(unix))]
        {
            return;
        }

        let target = seed_target(&root);
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join(".env.other"), "keep\n").unwrap();
        write_gitignore(&root, ".env\n.env.other\n");
        std::fs::write(root.join(".env.other"), "from main\n").unwrap();
        sync_gitignore(&root, &target);

        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert!(report
            .skipped
            .iter()
            .any(|(path, reason)| path == ".env" && reason.contains("symbolic link")));
        assert!(report
            .skipped
            .iter()
            .any(|(path, reason)| path == ".env.other" && reason.contains("already exists")));
        assert_eq!(
            std::fs::read_to_string(target.join(".env.other")).unwrap(),
            "keep\n"
        );
    }

    #[test]
    #[cfg(unix)]
    fn seed_skips_target_symlink_without_losing_other_files() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n");
        std::fs::create_dir(root.join("apps")).unwrap();
        std::fs::write(root.join(".env"), "root\n").unwrap();
        std::fs::write(root.join("apps/.env"), "nested\n").unwrap();

        let target = seed_target(&root);
        std::os::unix::fs::symlink(&repo.0, target.join("apps")).unwrap();
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, [".env"]);
        assert!(report
            .skipped
            .iter()
            .any(|(path, reason)| { path == "apps/.env" && reason.contains("symbolic link") }));
        assert!(!repo.0.join(".env").exists());
    }

    #[test]
    fn seed_checks_large_batches_before_applying_the_copy_limit() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env.*\n");
        // More input and matching output than can fit in the Git process's pipes.
        let prefix = "a".repeat(170);
        for index in 0..1600 {
            std::fs::write(root.join(format!(".env.{prefix}{index:04}")), "env\n").unwrap();
        }

        let target = seed_target(&root);
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied.len(), 200);
        assert!(!target.join(format!(".env.{prefix}0200")).exists());
    }

    #[test]
    fn seed_ignores_node_modules_by_default_and_create_without_ignored_files() {
        let fixture = repo();
        let root = fixture.0.join("repo");
        write_gitignore(&root, ".env\nnode_modules/\n");
        std::fs::create_dir_all(root.join("node_modules/x")).unwrap();
        std::fs::write(root.join("node_modules/x/.env"), "nested\n").unwrap();
        std::fs::write(root.join(".env"), "root\n").unwrap();

        let target = seed_target(&root);
        std::fs::create_dir_all(&target).unwrap();
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, vec![".env".to_owned()]);
        assert!(!target.join("node_modules/x/.env").exists());

        commit_gitignore(&root);
        let tree = create(&root, "feature/no-secrets", "main", false).unwrap();
        assert_eq!(
            std::fs::read_to_string(Path::new(&tree.path).join(".env")).unwrap(),
            "root\n"
        );

        let bare = repo();
        let bare_root = bare.0.join("repo");
        assert!(create(&bare_root, "feature/empty-seed", "main", false).is_ok());
    }

    #[test]
    fn create_seeds_ignored_env_into_new_worktree() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n");
        commit_gitignore(&root);
        std::fs::write(root.join(".env"), "from main\n").unwrap();
        let tree = create(&root, "feature/with-env", "main", false).unwrap();
        assert_eq!(
            std::fs::read_to_string(Path::new(&tree.path).join(".env")).unwrap(),
            "from main\n"
        );
    }

    #[test]
    fn seed_ignored_files_is_fast_with_large_ignored_directories() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\nnode_modules/\n");
        std::fs::write(root.join(".env"), "root\n").unwrap();
        let nm = root.join("node_modules/pkg");
        std::fs::create_dir_all(&nm).unwrap();
        for index in 0..5_000 {
            std::fs::write(nm.join(format!("file-{index}.txt")), "x").unwrap();
        }
        git_checked(&root, &["config", "core.untrackedCache", "true"]).unwrap();
        git_checked(&root, &["update-index", "--untracked-cache"]).unwrap();
        let target = seed_target(&root);
        std::fs::create_dir_all(&target).unwrap();
        git(&root, &["rev-parse", "HEAD"]).unwrap();

        let start = std::time::Instant::now();
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        let elapsed = start.elapsed();
        eprintln!("seed_ignored_files elapsed: {elapsed:?}");
        assert_eq!(report.copied, vec![".env".to_owned()]);
        // Pathspec-limited `git ls-files` should stay well under 150ms in release
        // builds; allow extra headroom for debug binaries and parallel `cargo test`.
        let limit = if cfg!(debug_assertions) { 3.0 } else { 1.0 };
        assert!(
            elapsed.as_secs_f64() < limit,
            "seed took too long: {elapsed:?} (limit {limit}s)"
        );
    }

    #[test]
    fn seed_skips_env_when_target_branch_does_not_ignore_env() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\n");
        git_checked(&root, &["add", ".gitignore"]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "ignore env",
            ],
        )
        .unwrap();
        std::fs::write(root.join(".env"), "secret\n").unwrap();

        git_checked(&root, &["branch", "no-env-ignore"]).unwrap();
        git_checked(&root, &["checkout", "no-env-ignore"]).unwrap();
        write_gitignore(&root, "# no .env rule\n");
        git_checked(&root, &["add", ".gitignore"]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "stop ignoring env",
            ],
        )
        .unwrap();

        git_checked(&root, &["checkout", "main"]).unwrap();
        std::fs::write(root.join(".env"), "secret\n").unwrap();

        let target = repo.0.join("wt-no-env-ignore");
        git_checked(
            &root,
            &[
                "worktree",
                "add",
                target.to_str().expect("target path"),
                "no-env-ignore",
            ],
        )
        .unwrap();

        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert!(!target.join(".env").exists());
        assert!(report.copied.is_empty());
        assert!(report.skipped.iter().any(|(path, reason)| {
            path == ".env" && reason.contains("not ignored in target worktree")
        }));
    }

    #[test]
    fn seed_honors_worktreeinclude_double_star_negation() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env*\n");
        std::fs::write(root.join(".env"), "root\n").unwrap();
        std::fs::write(root.join(".env.production"), "prod\n").unwrap();
        std::fs::write(
            root.join(".worktreeinclude"),
            ".env*\n!**/.env.production\n",
        )
        .unwrap();

        let target = seed_target(&root);
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        let mut copied = report.copied.clone();
        copied.sort();
        assert_eq!(copied, vec![".env".to_owned()]);
        assert!(!target.join(".env.production").exists());
    }

    #[test]
    fn seed_honors_worktreeinclude_directory_pattern() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, ".env\nconfig/\n");
        std::fs::create_dir_all(root.join("config")).unwrap();
        std::fs::create_dir_all(root.join("apps/web/config")).unwrap();
        std::fs::write(root.join("apps/web/config/local.toml"), "nested\n").unwrap();
        std::fs::write(root.join(".env"), "root env\n").unwrap();
        std::fs::write(root.join("config/secrets.json"), "{\"key\":1}\n").unwrap();
        std::fs::write(root.join("config/local.toml"), "secret\n").unwrap();
        std::fs::write(root.join(".worktreeinclude"), "config/\n").unwrap();

        let target = seed_target(&root);
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        let mut copied = report.copied.clone();
        copied.sort();
        assert_eq!(
            copied,
            vec![
                "apps/web/config/local.toml".to_owned(),
                "config/local.toml".to_owned(),
                "config/secrets.json".to_owned(),
            ]
        );
        assert!(!target.join(".env").exists());
    }

    #[test]
    fn seed_includes_directory_contents_for_a_rule_without_slash() {
        let repo = repo();
        let root = repo.0.join("repo");
        write_gitignore(&root, "config/\n");
        std::fs::create_dir_all(root.join("config")).unwrap();
        std::fs::write(root.join("config/secrets.json"), "{}\n").unwrap();
        std::fs::write(root.join(".worktreeinclude"), "config\n").unwrap();

        let target = seed_target(&root);
        let report = crate::worktree_seed::seed_ignored_files(&root, &target);
        assert_eq!(report.copied, ["config/secrets.json"]);
    }
}
