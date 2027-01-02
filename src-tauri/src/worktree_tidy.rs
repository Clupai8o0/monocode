use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::{Manager, State};

use crate::fs::{expand_home, git_checked, path_to_js};
use crate::pr_watch::{merged_proof, MergedProof};
use crate::session_store::{resolve_prefix, SessionStore};
use crate::worktree_lifecycle::reserve_removal;
use crate::worktrees::{
    contains_working_dir, git, git_command, git_output, list, matching_session_ids, removal_target,
    remove_tidy_with_sessions, same_path, SessionScope, Worktree, WorktreeRemoval,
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

fn full_commit_id(id: &str) -> bool {
    (id.len() == 40 || id.len() == 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Equal only as a whole object id. A prefix, of any length, is not a match.
fn same_full_commit(stored: &str, tip: &str) -> bool {
    let stored = stored.trim();
    let tip = tip.trim();
    full_commit_id(stored) && full_commit_id(tip) && stored == tip
}

/// What GitHub recorded as merged for chats whose folder is `path`.
/// `Attached` is the widest scope that still includes archived chats.
fn merged_proofs(store: &SessionStore, path: &Path) -> Result<Vec<MergedProof>, String> {
    let conn = store.lock_conn().map_err(could_not_check)?;
    let ids = matching_session_ids(&conn, path, SessionScope::Attached).map_err(could_not_check)?;
    Ok(ids
        .into_iter()
        .filter_map(|id| merged_proof(&conn, &id))
        .collect())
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
    // --ignored=matching also reports empty ignored directories.
    if metadata.is_dir()
        && fs::read_dir(path)
            .map_err(could_not_check)?
            .next()
            .transpose()
            .map_err(could_not_check)?
            .is_none()
    {
        return Ok(true);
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
    check_files_with(path, Ignored::Kept)
}

/// What ignored files that cannot be rebuilt mean to a check.
#[derive(Clone, Copy, PartialEq)]
enum Ignored {
    /// The folder would take them with it: refuse.
    Kept,
    /// Only the merge is asked about: they say nothing.
    Passed,
}

fn check_files_with(path: &Path, ignored_files: Ignored) -> Result<(), String> {
    let output = git_listing(
        path,
        &[
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=normal",
            "--ignored=matching",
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
    if ignored_files == Ignored::Passed {
        return Ok(());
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

fn parse_common_dir(output: &str) -> Result<&Path, String> {
    // Before Git 2.31 rev-parse echoes --path-format=absolute as a line.
    let mut lines = output.lines();
    let path = Path::new(lines.next().unwrap_or_default());
    if !path.is_absolute() || lines.next().is_some() {
        return Err(could_not_check("Git is too old"));
    }
    Ok(path)
}

fn worktree_records(root: &Path) -> Result<PathBuf, String> {
    let common = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .map_err(could_not_check)?;
    Ok(parse_common_dir(&common)?.join("worktrees"))
}

fn worktree_backlink(dir: &Path) -> Result<PathBuf, String> {
    let target = fs::read_to_string(dir.join("gitdir")).map_err(could_not_check)?;
    Ok(dir.join(target.trim_end_matches(['\r', '\n'])))
}

fn linked_git_dir(root: &Path, path: &Path) -> Result<PathBuf, String> {
    // A stale registration alone doesn't prove that status will inspect this
    // project's checkout. Check the on-disk Git link in both directions.
    let expected = worktree_records(root)?;
    let linked = git(path, &["rev-parse", "--absolute-git-dir"]).map_err(could_not_check)?;
    let dir = Path::new(linked.trim_end_matches(['\r', '\n']));
    let backlink = worktree_backlink(dir)?;
    if !dir.parent().is_some_and(|p| same_path(p, &expected))
        || !same_path(&backlink, &path.join(".git"))
    {
        return Err("not a worktree of this project".into());
    }
    Ok(dir.to_path_buf())
}

fn has_private_refs(dir: &Path, worktree: Option<&Path>) -> Result<bool, String> {
    let mut args = Vec::new();
    if worktree.is_none() {
        // A stale registration has no checkout. Run inside the record itself.
        args.push("--git-dir=.");
    }
    args.extend([
        "for-each-ref",
        "--format=%(refname)",
        "refs/worktree",
        "refs/bisect",
        "refs/rewritten",
    ]);
    Ok(!git_listing(worktree.unwrap_or(dir), &args)?.is_empty())
}

fn check_operation(root: &Path, path: &Path, branch: Option<&str>) -> Result<(), String> {
    let dir = linked_git_dir(root, path)?;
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
    check_private_git_state(&dir, Some(path))?;
    if let Some(branch) = branch {
        check_head_reflog(path, branch)?;
    }
    Ok(())
}

fn has_private_config(dir: &Path) -> Result<bool, String> {
    let local = dir.join("config.worktree");
    let Some(meta) = metadata_if_present(&local).map_err(could_not_check)? else {
        return Ok(false);
    };
    // Git can copy the main config into <common>/worktrees/<name> on add.
    let common = dir
        .ancestors()
        .nth(2)
        .ok_or_else(|| could_not_check("invalid Git directory"))?;
    let main = common.join("config.worktree");
    if !meta.is_file()
        || !metadata_if_present(&main)
            .map_err(could_not_check)?
            .is_some_and(|m| m.is_file())
    {
        return Ok(true);
    }
    Ok(fs::read(local).map_err(could_not_check)? != fs::read(main).map_err(could_not_check)?)
}

fn check_private_git_state(dir: &Path, worktree: Option<&Path>) -> Result<(), String> {
    if has_private_refs(dir, worktree)? || has_private_config(dir)? {
        return Err(could_not_check("Git keeps private refs or settings here"));
    }
    Ok(())
}

fn check_head_reflog(path: &Path, branch: &str) -> Result<(), String> {
    let mut revisions = git_listing(
        path,
        &[
            "log",
            "-g",
            "--no-show-signature",
            "--format=%H",
            "HEAD",
            "--",
        ],
    )?;
    if revisions.is_empty() {
        return Ok(());
    }
    // Only the HEAD reflog disappears. Exclude shared refs and the branch
    // reflog, which retains the old tips after an amend or rebase.
    let branch_ref = format!("refs/heads/{branch}");
    revisions.extend(git_listing(
        path,
        &[
            "log",
            "-g",
            "--no-show-signature",
            "--format=^%H",
            &branch_ref,
            "--",
        ],
    )?);
    let mut child = git_command(
        path,
        &[
            "rev-list",
            "--max-count=1",
            "--single-worktree",
            "--not",
            "--all",
            "--not",
            "--stdin",
        ],
    )
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(could_not_check)?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| could_not_check("rev-list stdin unavailable"))?;
    // Drain diagnostics while writing even when the reflogs exceed a pipe buffer.
    let (output, written) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || stdin.write_all(&revisions));
        (child.wait_with_output(), writer.join())
    });
    let output = output.map_err(could_not_check)?;
    if !output.status.success() || !output.stderr.is_empty() {
        return Err(could_not_check(String::from_utf8_lossy(&output.stderr)));
    }
    written
        .map_err(|_| could_not_check("rev-list writer panicked"))?
        .map_err(could_not_check)?;
    if !output.stdout.is_empty() {
        return Err("commits not on any branch".into());
    }
    Ok(())
}

struct Removal<'a> {
    root: &'a Path,
    path: &'a Path,
    merge_target: Option<&'a str>,
    except_session_ids: &'a [String],
    marker: Option<(&'a str, &'a [String])>,
}

impl Removal<'_> {
    #[cfg(test)]
    fn check_git(&self) -> Result<(Worktree, String), String> {
        self.check_git_with(&|| Ok(Vec::new()), Ignored::Kept)
    }

    fn check_git_with(
        &self,
        merged_proofs: &dyn Fn() -> Result<Vec<MergedProof>, String>,
        ignored_files: Ignored,
    ) -> Result<(Worktree, String), String> {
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
        check_operation(self.root, path, tree.branch.as_deref())?;
        check_files_with(path, ignored_files)?;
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
            // A squash or rebase merge on GitHub leaves this branch ahead.
            // The stored merged head has to be this branch's own full tip, and
            // merged into the target: a stacked branch's base is not enough.
            let tip = git(path, &["rev-parse", &format!("refs/heads/{branch}")])
                .map_err(could_not_check)?;
            let proofs = merged_proofs()?;
            if !proofs
                .iter()
                .any(|proof| proof.base == target && same_full_commit(&proof.head, tip.trim()))
            {
                return Err(format!("branch not merged into {target}"));
            }
        }
        Ok((tree.clone(), trees[0].path.clone()))
    }

    fn check_sessions(&self, conn: &Connection) -> Result<(), String> {
        let ids =
            matching_session_ids(conn, self.path, SessionScope::Open).map_err(could_not_check)?;
        if ids.iter().any(|id| !self.except_session_ids.contains(id)) {
            return Err("another open chat uses it".into());
        }
        Ok(())
    }

    /// Whether the folder's work has landed, for a chat that is still open:
    /// the git part of `check`, without the rule about ignored files. Those
    /// stop the folder's removal, not the chat's archive.
    fn check_merged(&self, store: &SessionStore) -> Result<(), String> {
        self.check_git_with(&|| merged_proofs(store, self.path), Ignored::Passed)
            .map(drop)
    }

    fn check(
        &self,
        store: &SessionStore,
        in_use: impl FnOnce(&Path) -> Result<bool, String>,
    ) -> Result<(), String> {
        let path = self.path;
        self.check_git_with(&|| merged_proofs(store, path), Ignored::Kept)?;
        if in_use(self.path).map_err(could_not_check)? {
            return Err("a terminal or agent is using it".into());
        }
        let conn = store.lock_conn().map_err(could_not_check)?;
        self.check_sessions(&conn)
    }

    fn remove(
        &self,
        store: &SessionStore,
        in_use: impl FnOnce(&Path) -> Result<bool, String>,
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
        let proof_path = pinned.path;
        let (tree, main) =
            pinned.check_git_with(&|| merged_proofs(store, proof_path), Ignored::Kept)?;
        let result = remove_tidy_with_sessions(
            store,
            &tree,
            main.clone(),
            |conn, ids| {
                pinned.check_sessions(conn)?;
                if let Some((branch, expected)) = self.marker {
                    if tree.branch.as_deref() != Some(branch)
                        || ids.len() != expected.len()
                        || ids.iter().any(|id| !expected.contains(id))
                    {
                        return Err("the chat’s folder changed".into());
                    }
                }
                Ok(())
            },
            || {
                if in_use(&path).map_err(could_not_check)? {
                    return Err("a terminal or agent is using it".into());
                }
                if self.path.canonicalize().map_err(could_not_check)? != path
                    || self.root.canonicalize().map_err(could_not_check)? != root
                {
                    return Err(could_not_check("the folder changed during the check"));
                }
                let main = Path::new(&main);
                let current = removal_target(main, &path).map_err(could_not_check)?;
                if current.branch != tree.branch
                    || current.path != tree.path
                    || current.head != tree.head
                {
                    return Err(could_not_check("the working copy changed"));
                }
                // An external writer can still race the last few milliseconds before Git removes it.
                check_files(&path)?;
                check_operation(main, &path, current.branch.as_deref())?;
                git_checked(main, &["worktree", "remove", "--", &tree.path])
            },
        )?;
        sizes::invalidate(&path);
        sizes::invalidate(self.path);
        Ok(result)
    }
}

#[cfg(unix)]
mod processes {
    use crate::worktrees::contains_working_dir;
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    static PREVIEW: Mutex<Option<(Instant, Vec<PathBuf>)>> = Mutex::new(None);

    pub(super) fn list() -> Result<Vec<PathBuf>, String> {
        // SAFETY: getuid has no preconditions. -a intersects the user and cwd filters.
        let uid = unsafe { libc::getuid() };
        let output = std::process::Command::new("lsof")
            .args(["-w", "-n", "-P", "-d", "cwd", "-F", "pn", "-a", "-u"])
            .arg(uid.to_string())
            .env("LC_ALL", "C")
            .env("PATH", crate::harness::cached_gui_search_path())
            .output()
            .map_err(|e| format!("lsof: {e}"))?;
        parse(output.status.code(), &output.stdout)
    }

    fn decode_path(path: &str) -> Result<PathBuf, String> {
        let mut input = path.bytes().peekable();
        let mut bytes = Vec::with_capacity(path.len());
        while let Some(byte) = input.next() {
            let decoded = match byte {
                b'\\' => match input.next() {
                    Some(b'\\') => b'\\',
                    Some(b'n') => b'\n',
                    Some(b't') => b'\t',
                    Some(b'b') => 8,
                    Some(b'f') => 12,
                    Some(b'r') => b'\r',
                    Some(b'e') => 27,
                    Some(b'a') => 7,
                    Some(b'v') => 11,
                    Some(b'x') => {
                        let mut hex = || {
                            input
                                .next()
                                .and_then(|b| (b as char).to_digit(16))
                                .ok_or("invalid lsof hex escape")
                        };
                        (hex()? * 16 + hex()?) as u8
                    }
                    _ => return Err("unknown lsof escape".into()),
                },
                b'^' if matches!(input.peek(), Some(b'?'..=b'_')) => input.next().unwrap() ^ 64,
                other => other,
            };
            if decoded == 0 {
                return Err("invalid lsof path".into());
            }
            bytes.push(decoded);
        }
        Ok(OsString::from_vec(bytes).into())
    }

    pub(super) fn parse(code: Option<i32>, stdout: &[u8]) -> Result<Vec<PathBuf>, String> {
        if !matches!(code, Some(0 | 1)) {
            return Err("lsof failed".into());
        }
        if !stdout.ends_with(b"\n") {
            return Err("incomplete lsof output".into());
        }
        let mut dirs = Vec::new();
        let mut fields = std::str::from_utf8(stdout)
            .map_err(|_| "invalid lsof output")?
            .lines()
            .filter(|line| *line != "fcwd");
        while let Some(pid) = fields.next() {
            if !pid
                .strip_prefix('p')
                .is_some_and(|id| id.parse::<u32>().is_ok())
            {
                return Err("invalid lsof output".into());
            }
            let path = fields
                .next()
                .and_then(|line| line.strip_prefix('n'))
                .filter(|path| path.starts_with('/'))
                .ok_or("incomplete lsof output")?;
            dirs.push(decode_path(path)?);
        }
        if dirs.is_empty() {
            return Err("lsof returned no working directories".into());
        }
        dirs.sort_unstable();
        dirs.dedup();
        Ok(dirs)
    }

    pub(super) fn in_use(
        path: &Path,
        preview: bool,
        list: impl FnOnce() -> Result<Vec<PathBuf>, String>,
    ) -> Result<bool, String> {
        // lsof prints a literal ^A and byte 1 identically. Refuse names
        // where a literal caret could start an escape in the encoded path.
        if path.as_os_str().as_encoded_bytes().windows(2).any(|pair| {
            pair[0] == b'^' && (!pair[1].is_ascii_graphic() || matches!(pair[1], b'?'..=b'_'))
        }) {
            return Err("lsof cannot reliably identify this folder name".into());
        }
        let busy = |dirs: &[PathBuf]| dirs.iter().any(|cwd| contains_working_dir(path, cwd));
        if !preview {
            return Ok(busy(&list()?));
        }
        let mut cache = PREVIEW.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((when, dirs)) = cache.as_ref() {
            if when.elapsed() < Duration::from_secs(5) {
                return Ok(busy(dirs));
            }
        }
        let dirs = list()?;
        let result = busy(&dirs);
        *cache = Some((Instant::now(), dirs));
        Ok(result)
    }
}

fn in_use(app: &tauri::AppHandle, path: &Path, preview: bool) -> Result<bool, String> {
    if app.state::<crate::pty::PtyHost>().has_working_dir(path)
        || app
            .state::<crate::harness::HarnessHost>()
            .has_working_dir(path)
    {
        return Ok(true);
    }
    #[cfg(unix)]
    {
        processes::in_use(path, preview, processes::list)
    }
    #[cfg(not(unix))]
    {
        let _ = preview;
        Ok(false)
    }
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
            marker: None,
        };
        removal.check(&app.state::<SessionStore>(), |p| in_use(&app, p, true))
    })
    .await
    .map_err(could_not_check)
    .and_then(|check| check)
    .into()
}

/// Whether the folder's work has landed, asked before its chat is archived. It
/// does not look at terminals, agents or open chats.
#[tauri::command]
pub async fn worktree_merged_check(
    cwd: String,
    path: String,
    merge_target: Option<String>,
    app: tauri::AppHandle,
) -> RemovalCheck {
    crate::background_work::read(move || {
        let removal = Removal {
            root: &expand_home(&cwd),
            path: &expand_home(&path),
            merge_target: merge_target.as_deref(),
            except_session_ids: &[],
            marker: None,
        };
        removal.check_merged(&app.state::<SessionStore>())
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
    branch: String,
    session_ids: Vec<String>,
    app: tauri::AppHandle,
) -> Result<WorktreeRemoval, String> {
    Removal {
        root: &expand_home(&cwd),
        path: &expand_home(&path),
        merge_target: merge_target.as_deref(),
        except_session_ids: &except_session_ids,
        marker: Some((&branch, &session_ids)),
    }
    .remove(&app.state::<SessionStore>(), |p| in_use(&app, p, false))
}

/// Refuses when git's record of a deleted folder still holds something, such as
/// staged files.
pub(crate) fn check_stale_record(root: &Path, path: &Path) -> Result<(), String> {
    // The checkout's .git file is gone. Git can suffix the record name,
    // so identify it by its backlink rather than the folder name.
    let link = resolve_prefix(&path.join(".git"));
    let mut record = None;
    for entry in fs::read_dir(worktree_records(root)?).map_err(could_not_check)? {
        let entry = entry.map_err(could_not_check)?;
        if !entry.file_type().map_err(could_not_check)?.is_dir() {
            continue;
        }
        let dir = entry.path();
        if same_path(&resolve_prefix(&worktree_backlink(&dir)?), &link) {
            if record.is_some() {
                return Err(could_not_check("multiple working copies registered here"));
            }
            record = Some(dir);
        }
    }
    let dir = record.ok_or_else(|| could_not_check("missing working copy registration"))?;
    // A forced add deletes the private Git directory just like removal does.
    check_private_git_state(&dir, None)?;
    // Run in the record itself. The trailing -- disambiguates its HEAD file.
    git_listing(
        &dir,
        &["--git-dir=.", "diff", "--cached", "--quiet", "HEAD", "--"],
    )
    .map_err(|_| format!("Cannot rule out staged changes in {}", path.display()))?;
    Ok(())
}

fn restore(
    store: &SessionStore,
    root: &Path,
    path: &Path,
    branch: &str,
    session_ids: &[String],
) -> Result<Worktree, String> {
    let _reservation = reserve_removal(path)?;
    if !path.is_absolute() {
        return Err("Choose an absolute worktree path".into());
    }
    if branch.starts_with(['-', '@']) || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    git(
        root,
        &["show-ref", "--verify", &format!("refs/heads/{branch}")],
    )?;
    let mut trees = list(root)?;
    let resolved = resolve_prefix(path);
    let at_path = |tree: &Worktree| same_path(&resolve_prefix(Path::new(&tree.path)), &resolved);
    // Replace only this missing checkout. Other registrations may be offline.
    let stale = trees
        .iter()
        .position(|tree| !tree.is_main && tree.prunable && at_path(tree));
    if let Some(index) = stale {
        if trees[index].branch.as_deref() != Some(branch) {
            return Err(format!(
                "A different working copy is registered at {}",
                path.display()
            ));
        }
        trees.remove(index);
    }
    let valid =
        |tree: &Worktree| !tree.is_main && !tree.prunable && tree.branch.as_deref() == Some(branch);
    // Git may have succeeded just before a crash or a failed SQLite commit.
    let mut tree = if let Some(tree) = trees.iter().find(|tree| at_path(tree)) {
        if !valid(tree)
            || !fs::symlink_metadata(path)
                .map_err(could_not_check)?
                .is_dir()
        {
            return Err(format!("A different working copy uses {}", path.display()));
        }
        // The restoring chat's project may itself be a linked checkout.
        linked_git_dir(Path::new(&trees[0].path), path)?;
        tree.clone()
    } else {
        if let Some(meta) = metadata_if_present(path)? {
            if !meta.is_dir()
                || fs::read_dir(path)
                    .map_err(|e| e.to_string())?
                    .next()
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .is_some()
            {
                return Err(format!(
                    "The folder {} was only partly removed. Check the remaining files before retrying.",
                    path.display()
                ));
            }
        }
        if trees
            .iter()
            .any(|tree| tree.branch.as_deref() == Some(branch))
        {
            return Err("This branch already has a working copy".into());
        }
        let mut args = vec!["worktree", "add"];
        if stale.is_some() {
            check_stale_record(root, path)?;
            args.push("-f");
        }
        let destination = path_to_js(path);
        args.extend(["--", &destination, branch]);
        git_checked(root, &args)?;
        let restored = list(root)?
            .into_iter()
            .find(|tree| valid(tree) && at_path(tree))
            .ok_or("Could not find the restored working copy")?;
        // Git does not bring back ignored setup files such as `.env`.
        crate::worktree_seed::seed_ignored_files(
            Path::new(&trees[0].path),
            Path::new(&restored.path),
        );
        restored
    };
    sizes::invalidate(path);
    crate::fs::forget_git_info();
    let conn = store.lock_conn()?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    // Use Git's path, as prepare_removal did, even for a /var alias.
    crate::worktrees::close_removal_journal(&tx, &tree.path)?;
    for id in session_ids {
        let saved: Option<String> = tx
            .query_row(
                "SELECT COALESCE(NULLIF(worktree_cwd, ''), cwd) FROM sessions
                 WHERE id = ?1 AND worktree_removed = 1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(saved) = saved else { continue };
        let cwd = expand_home(&saved);
        // Git does not recreate empty directories. Check the nearest existing
        // ancestor (also resolves /var aliases), then fall back to the worktree.
        let Some(existing) = cwd.ancestors().find(|dir| dir.exists()) else {
            continue;
        };
        if cwd
            .components()
            .any(|part| part == std::path::Component::ParentDir)
            || !contains_working_dir(path, existing)
        {
            continue;
        }
        let restored = if cwd.is_dir() { &saved } else { &tree.path };
        // Reattaching consumes the resume row even if the folder changed or
        // the user started another conversation while detached.
        let resume: Option<(String, String)> = tx
            .query_row(
                "SELECT r.path, r.cwd FROM worktree_resumes r JOIN sessions s ON s.id = r.session_id
                 WHERE r.session_id = ?1 AND r.harness = s.harness
                   AND r.provider_account_id = COALESCE(s.provider_account_id, 'default')",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if resume.is_some_and(|(root, folder)| {
            same_path(Path::new(&root), path)
                && same_path(&expand_home(&folder), &expand_home(restored))
        }) {
            tx.execute(
                "UPDATE sessions SET (provider_session_id, context_used, context_window) = (
                   SELECT provider_session_id, context_used, context_window
                   FROM worktree_resumes WHERE session_id = ?1
                 ) WHERE id = ?1 AND COALESCE(provider_session_id, '') = ''",
                [id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE sessions SET worktree_removed = 0, branch = ?2, worktree_cwd = ?3 WHERE id = ?1",
            rusqlite::params![id, branch, restored],
        )
        .map_err(|e| e.to_string())?;
        tree.session_ids.push(id.clone());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(tree)
}

#[tauri::command(async)]
pub fn git_worktree_restore(
    cwd: String,
    path: String,
    branch: String,
    session_ids: Vec<String>,
    store: State<'_, SessionStore>,
) -> Result<Worktree, String> {
    restore(
        &store,
        &expand_home(&cwd),
        &expand_home(&path),
        &branch,
        &session_ids,
    )
}
