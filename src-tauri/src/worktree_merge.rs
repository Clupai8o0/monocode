use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::Manager;

mod safety;
use safety::*;

use crate::fs::{expand_home, path_to_js};

const FALLBACK_NAME: &str = "MonoCode";
const FALLBACK_EMAIL: &str = "merge@monocode.local";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeStatus {
    pub branch: String,
    pub target: String,
    pub ahead: u64,
    pub behind: u64,
    pub dirty: bool,
    pub target_checkout: Option<String>,
    pub target_dirty: bool,
    /// The folder and its branch are both gone, so nothing could be compared.
    pub branch_missing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeOutcome {
    Merged,
    Nothing,
    Conflict,
    Blocked,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    pub status: MergeOutcome,
    pub commit: Option<String>,
    pub conflicts: Vec<String>,
    pub reason: Option<String>,
    pub removed: bool,
}

type EnvOverride<'a> = (&'a str, Option<&'a str>);

struct GitOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

#[derive(Default)]
struct ParsedWorktree {
    path: String,
    branch: Option<String>,
    is_main: bool,
}

struct ResolvedInputs {
    repo_root: PathBuf,
    worktree_path: PathBuf,
    branch: String,
    target: String,
    target_oid: String,
    target_checkout: Option<String>,
}

enum CheckoutMerge {
    Merged(String),
    Conflict(Vec<String>),
    Blocked(String),
}

struct TempWorktree<'a, 'b> {
    repo_root: &'a Path,
    path: PathBuf,
    extra_env: &'a [EnvOverride<'b>],
    cleaned: bool,
}

fn repo_temp_prefix(repo_root: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    path_to_js(repo_root).hash(&mut hasher);
    format!("monocode-merge-{:016x}-", hasher.finish())
}

impl<'a, 'b> TempWorktree<'a, 'b> {
    fn create(
        repo_root: &'a Path,
        commit_oid: &str,
        extra_env: &'a [EnvOverride<'b>],
    ) -> Result<Self, String> {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap_or_else(|_| std::env::temp_dir());
        let prefix = repo_temp_prefix(repo_root);
        let path = base.join(format!("{prefix}{}", uuid::Uuid::new_v4()));
        let path_str = path_to_js(&path);
        git_stdout_env(
            repo_root,
            &["worktree", "add", "--detach", "--", &path_str, commit_oid],
            extra_env,
        )?;
        Ok(Self {
            repo_root,
            path,
            extra_env,
            cleaned: false,
        })
    }

    fn cleanup(&mut self) -> Result<(), String> {
        if self.cleaned {
            return Ok(());
        }
        self.cleaned = true;
        let path_str = path_to_js(&self.path);
        let remove_res = git_stdout_env(
            self.repo_root,
            &["worktree", "remove", "--force", "--", &path_str],
            self.extra_env,
        );
        match std::fs::remove_dir_all(&self.path) {
            Ok(()) => {}
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => eprintln!(
                "Failed to remove temporary merge directory {}: {err}",
                self.path.display()
            ),
        }
        let prune_res = git_stdout_env(self.repo_root, &["worktree", "prune"], self.extra_env);
        remove_res?;
        prune_res?;
        Ok(())
    }
}

impl Drop for TempWorktree<'_, '_> {
    fn drop(&mut self) {
        if let Err(err) = self.cleanup() {
            eprintln!("Temporary merge worktree cleanup failed: {err}");
        }
    }
}

fn run_git_raw(
    dir: &Path,
    args: &[&str],
    extra_env: &[EnvOverride<'_>],
) -> Result<GitOutput, String> {
    let mut cmd = Command::new("git");
    crate::hide_window_console(&mut cmd);
    cmd.arg("--no-pager")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("PATH", crate::harness::cached_gui_search_path());
    for &(key, value) in extra_env {
        match value {
            Some(val) => {
                cmd.env(key, val);
            }
            None => {
                cmd.env_remove(key);
            }
        }
    }
    let output = cmd
        .output()
        .map_err(|error| format!("Failed to run git: {error}"))?;
    let stdout = String::from_utf8(output.stdout)
        .map_err(|err| format!("Git returned non-UTF-8 output: {err}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    Ok(GitOutput {
        success: output.status.success(),
        stdout,
        stderr,
    })
}

fn git_stdout_env(
    dir: &Path,
    args: &[&str],
    extra_env: &[EnvOverride<'_>],
) -> Result<String, String> {
    let out = run_git_raw(dir, args, extra_env)?;
    if out.success {
        return Ok(out.stdout);
    }
    let stderr = out.stderr.trim();
    if !stderr.is_empty() {
        return Err(stderr.to_string());
    }
    let stdout = out.stdout.trim();
    if !stdout.is_empty() {
        return Err(stdout.to_string());
    }
    Err(format!("git {} failed", args.join(" ")))
}

fn effective_env_has(key: &str, extra_env: &[EnvOverride<'_>]) -> bool {
    for &(k, val) in extra_env.iter().rev() {
        if k == key {
            return val.is_some_and(|v| !v.trim().is_empty());
        }
    }
    std::env::var_os(key).is_some_and(|v| !v.to_string_lossy().trim().is_empty())
}

fn git_config_has(dir: &Path, key: &str, extra_env: &[EnvOverride<'_>]) -> Result<bool, String> {
    let out = run_git_raw(dir, &["config", "--get", key], extra_env)?;
    Ok(out.success && !out.stdout.trim().is_empty())
}

fn with_identity_env<'a>(
    dir: &Path,
    base_env: &[EnvOverride<'a>],
) -> Result<Vec<EnvOverride<'a>>, String> {
    let mut env = base_env.to_vec();
    if !git_config_has(dir, "user.name", base_env)? {
        if !effective_env_has("GIT_AUTHOR_NAME", base_env) {
            env.push(("GIT_AUTHOR_NAME", Some(FALLBACK_NAME)));
        }
        if !effective_env_has("GIT_COMMITTER_NAME", base_env) {
            env.push(("GIT_COMMITTER_NAME", Some(FALLBACK_NAME)));
        }
    }
    if !git_config_has(dir, "user.email", base_env)? {
        if !effective_env_has("GIT_AUTHOR_EMAIL", base_env) {
            env.push(("GIT_AUTHOR_EMAIL", Some(FALLBACK_EMAIL)));
        }
        if !effective_env_has("GIT_COMMITTER_EMAIL", base_env) {
            env.push(("GIT_COMMITTER_EMAIL", Some(FALLBACK_EMAIL)));
        }
    }
    Ok(env)
}

fn parse_worktrees(text: &str) -> Vec<ParsedWorktree> {
    let mut result = Vec::new();
    let mut current = ParsedWorktree::default();
    for field in text.split('\0') {
        if field.is_empty() {
            if !current.path.is_empty() {
                current.is_main = result.is_empty();
                result.push(std::mem::take(&mut current));
            }
        } else if let Some(path) = field.strip_prefix("worktree ") {
            current.path = path_to_js(Path::new(path));
        } else if let Some(branch) = field.strip_prefix("branch refs/heads/") {
            current.branch = Some(branch.to_string());
        }
    }
    result
}

fn list_worktrees(
    cwd: &Path,
    extra_env: &[EnvOverride<'_>],
) -> Result<Vec<ParsedWorktree>, String> {
    let text = git_stdout_env(cwd, &["worktree", "list", "--porcelain", "-z"], extra_env)?;
    Ok(parse_worktrees(&text))
}

fn same_path(a: &Path, b: &Path) -> bool {
    let a = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let b = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    if cfg!(windows) {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

/// Checks a merge target by name and returns the commit it points at.
fn resolve_target(
    repo_root: &Path,
    target: &str,
    branch: &str,
    extra_env: &[EnvOverride<'_>],
) -> Result<String, String> {
    if target.is_empty() || target.starts_with('-') || target.starts_with('@') {
        return Err("Enter a valid target branch name".into());
    }
    git_stdout_env(repo_root, &["check-ref-format", "--branch", target], extra_env)
        .map_err(|err| format!("Invalid target branch '{target}': {err}"))?;
    if target == branch {
        return Err("Target branch cannot be the worktree's own branch".into());
    }
    let target_commit_spec = format!("refs/heads/{target}^{{commit}}");
    Ok(git_stdout_env(
        repo_root,
        &["rev-parse", "--verify", "--end-of-options", &target_commit_spec],
        extra_env,
    )
    .map_err(|err| format!("Target branch '{target}' does not exist: {err}"))?
    .trim()
    .to_string())
}

fn resolve_inputs(
    cwd: &Path,
    path: &Path,
    target: &str,
    extra_env: &[EnvOverride<'_>],
) -> Result<ResolvedInputs, String> {
    let trees = list_worktrees(cwd, extra_env)?;
    let main_tree = trees
        .first()
        .ok_or_else(|| "No working copies found in repository".to_string())?;
    let repo_root = PathBuf::from(&main_tree.path);

    let chat_tree = trees
        .iter()
        .find(|entry| same_path(Path::new(&entry.path), path))
        .ok_or_else(|| "This path is not a registered worktree of this repository".to_string())?;
    if chat_tree.is_main {
        return Err("The main working copy is not a chat worktree".into());
    }
    let branch = chat_tree
        .branch
        .clone()
        .ok_or_else(|| "Worktree is detached; expected an mc/ branch".to_string())?;
    if !branch.starts_with("mc/") || branch.len() <= 3 {
        return Err(format!(
            "Only mc/ worktree branches can be merged back (got '{branch}')"
        ));
    }
    git_stdout_env(&repo_root, &["check-ref-format", "--branch", &branch], extra_env)?;
    let worktree_path = PathBuf::from(&chat_tree.path);
    if !worktree_path.is_dir() {
        return Err("The worktree directory does not exist on disk".into());
    }

    let target = target.trim();
    let target_oid = resolve_target(&repo_root, target, &branch, extra_env)?;

    let target_checkout = trees
        .iter()
        .find(|entry| entry.branch.as_deref() == Some(target))
        .map(|entry| entry.path.clone());

    Ok(ResolvedInputs {
        repo_root,
        worktree_path,
        branch,
        target: target.to_string(),
        target_oid,
        target_checkout,
    })
}

pub(crate) fn ahead_behind(
    repo_root: &Path,
    target: &str,
    branch: &str,
    extra_env: &[EnvOverride<'_>],
) -> Result<(u64, u64), String> {
    let range = format!("refs/heads/{target}...refs/heads/{branch}");
    let out = git_stdout_env(
        repo_root,
        &["rev-list", "--left-right", "--count", "--end-of-options", &range, "--"],
        extra_env,
    )?;
    let mut parts = out.split_whitespace();
    let behind_str = parts
        .next()
        .ok_or_else(|| "Unexpected rev-list output: missing behind count".to_string())?;
    let ahead_str = parts
        .next()
        .ok_or_else(|| "Unexpected rev-list output: missing ahead count".to_string())?;
    let behind = behind_str
        .parse::<u64>()
        .map_err(|err| format!("Invalid behind count '{behind_str}': {err}"))?;
    let ahead = ahead_str
        .parse::<u64>()
        .map_err(|err| format!("Invalid ahead count '{ahead_str}': {err}"))?;
    Ok((ahead, behind))
}

fn is_dirty(checkout: &Path, extra_env: &[EnvOverride<'_>]) -> Result<bool, String> {
    let out = git_stdout_env(
        checkout,
        &["status", "--porcelain", "--untracked-files=normal"],
        extra_env,
    )?;
    Ok(!out.is_empty())
}

fn run_merge_in_checkout(
    checkout: &Path,
    branch: &str,
    target: Option<&str>,
    extra_env: &[EnvOverride<'_>],
) -> Result<CheckoutMerge, String> {
    if has_merge_in_progress(checkout, extra_env)?
        || !unmerged_files(checkout, extra_env)?.is_empty()
    {
        return Ok(CheckoutMerge::Blocked(
            "The target checkout already has an unfinished merge or unmerged files.".into(),
        ));
    }

    let merge_env = with_identity_env(checkout, extra_env)?;
    let merge_msg = format!("Merge {branch}");
    let branch_ref = format!("refs/heads/{branch}");
    if let Some(reason) = ignored_overwrite_reason(checkout, &branch_ref, extra_env)? {
        return Ok(CheckoutMerge::Blocked(reason));
    }
    if let Some(target) = target {
        let head = run_git_raw(checkout, &["symbolic-ref", "--short", "HEAD"], extra_env)?;
        if !head.success || head.stdout.trim() != target {
            return Ok(CheckoutMerge::Blocked(format!(
                "{} is no longer on {target}",
                path_to_js(checkout)
            )));
        }
    }
    let out = run_git_raw(
        checkout,
        &[
            "merge",
            "--no-ff",
            "--no-edit",
            "--no-overwrite-ignore",
            "-m",
            &merge_msg,
            "--end-of-options",
            &branch_ref,
        ],
        &merge_env,
    )?;

    if out.success {
        let commit = git_stdout_env(checkout, &["rev-parse", "HEAD"], extra_env)?
            .trim()
            .to_string();
        return Ok(CheckoutMerge::Merged(commit));
    }

    let conflicts = unmerged_files(checkout, extra_env)?;
    let merge_head = run_git_raw(
        checkout,
        &["rev-parse", "--verify", "-q", "MERGE_HEAD"],
        extra_env,
    )?;
    if merge_head.success || !conflicts.is_empty() {
        git_stdout_env(checkout, &["merge", "--abort"], extra_env)?;
        return Ok(CheckoutMerge::Conflict(conflicts));
    }

    if let Some(reason) = parse_overwritten_reason(&out.stderr, &out.stdout) {
        return Ok(CheckoutMerge::Blocked(reason));
    }

    let stderr = out.stderr.trim();
    if !stderr.is_empty() {
        return Err(stderr.to_string());
    }
    let stdout = out.stdout.trim();
    if !stdout.is_empty() {
        return Err(stdout.to_string());
    }
    Err("git merge failed".into())
}

fn merge_via_temp_worktree(
    resolved: &ResolvedInputs,
    extra_env: &[EnvOverride<'_>],
) -> Result<CheckoutMerge, String> {
    let mut temp = TempWorktree::create(&resolved.repo_root, &resolved.target_oid, extra_env)?;
    let outcome = match run_merge_in_checkout(&temp.path, &resolved.branch, None, extra_env)? {
        CheckoutMerge::Merged(new_oid) => {
            let current_trees = list_worktrees(&resolved.repo_root, extra_env)?;
            if current_trees
                .iter()
                .any(|entry| entry.branch.as_deref() == Some(resolved.target.as_str()))
            {
                CheckoutMerge::Blocked(
                    "Target branch was checked out while merging; try again.".into(),
                )
            } else {
                let target_ref = format!("refs/heads/{}", resolved.target);
                let reflog_msg = format!("Merge {}", resolved.branch);
                match git_stdout_env(
                    &resolved.repo_root,
                    &[
                        "update-ref",
                        "-m",
                        &reflog_msg,
                        &target_ref,
                        &new_oid,
                        &resolved.target_oid,
                    ],
                    extra_env,
                ) {
                    Ok(_) => CheckoutMerge::Merged(new_oid),
                    Err(err) => CheckoutMerge::Blocked(format!(
                        "Target branch '{}' moved while merging ({err}); try again.",
                        resolved.target
                    )),
                }
            }
        }
        other => other,
    };
    temp.cleanup()?;
    Ok(outcome)
}

fn remove_worktree_and_branch(
    repo_root: &Path,
    worktree_path: &Path,
    branch: &str,
    target: &str,
    extra_env: &[EnvOverride<'_>],
) -> Result<(), String> {
    if let Some(reason) = ignored_cleanup_reason(worktree_path, extra_env)? {
        return Err(reason);
    }
    let wt_str = path_to_js(worktree_path);
    git_stdout_env(repo_root, &["worktree", "remove", "--", &wt_str], extra_env)?;
    let remote_cfg = format!("branch.{branch}.remote=.");
    let merge_cfg = format!("branch.{branch}.merge=refs/heads/{target}");
    git_stdout_env(
        repo_root,
        &["-c", &remote_cfg, "-c", &merge_cfg, "branch", "-d", "--", branch],
        extra_env,
    )?;
    Ok(())
}

/// A missing parent is more likely an unmounted drive, unless it would sit
/// beside the project, which is there.
fn folder_is_gone(cwd: &Path, path: &Path) -> bool {
    if !matches!(std::fs::symlink_metadata(path), Err(err) if err.kind() == ErrorKind::NotFound) {
        return false;
    }
    let Some(parent) = path.parent() else {
        return false;
    };
    parent.is_dir()
        || matches!((parent.parent(), cwd.parent()), (Some(a), Some(b)) if a.is_dir() && same_path(a, b))
}

/// `same_path` for a folder that no longer exists, so only what is left of it
/// can be resolved.
fn same_gone_path(a: &Path, b: &Path) -> bool {
    fn resolve(path: &Path) -> PathBuf {
        for base in path.ancestors().skip(1) {
            if let (Ok(real), Ok(rest)) = (base.canonicalize(), path.strip_prefix(base)) {
                return real.join(rest);
            }
        }
        path.to_path_buf()
    }
    same_path(&resolve(a), &resolve(b))
}

/// Status for a chat whose worktree folder was deleted outside the app. No
/// uncommitted files are left, so only the branch's own commits count. Git's
/// record of the folder beats the chat's saved branch, which can be out of date.
fn branch_status(
    cwd: &Path,
    path: &Path,
    saved_branch: &str,
    target: &str,
) -> Result<MergeStatus, String> {
    let trees = list_worktrees(cwd, &[])?;
    let main_tree = trees
        .first()
        .ok_or_else(|| "No working copies found in repository".to_string())?;
    let repo_root = Path::new(&main_tree.path);
    let registered = trees
        .iter()
        .find(|entry| same_gone_path(Path::new(&entry.path), path));
    let branch = match registered {
        Some(entry) if entry.is_main => {
            return Err("The main working copy is not a chat worktree".into());
        }
        Some(entry) => entry
            .branch
            .as_deref()
            .ok_or_else(|| "The deleted worktree was not on a branch".to_string())?,
        None if saved_branch.starts_with("mc/") && saved_branch.len() > 3 => saved_branch,
        None => return Err(format!("Expected an mc/ branch (got '{saved_branch}')")),
    };
    git_stdout_env(repo_root, &["check-ref-format", "--branch", branch], &[])?;
    let target = target.trim();
    resolve_target(repo_root, target, branch, &[])?;

    // An empty listing means the branch is gone too; a failed one is an error.
    let branch_ref = format!("refs/heads/{branch}");
    let refs = git_stdout_env(
        repo_root,
        &["for-each-ref", "--format=%(refname)", "--", &branch_ref],
        &[],
    )?;
    let branch_missing = !refs.lines().any(|line| line == branch_ref);
    let (ahead, behind) = if branch_missing {
        (0, 0)
    } else {
        ahead_behind(repo_root, target, branch, &[])?
    };
    Ok(MergeStatus {
        branch: branch.to_string(),
        target: target.to_string(),
        ahead,
        behind,
        dirty: false,
        target_checkout: None,
        target_dirty: false,
        branch_missing,
    })
}

fn merge_status(cwd: &Path, path: &Path, target: &str) -> Result<MergeStatus, String> {
    let resolved = resolve_inputs(cwd, path, target, &[])?;
    let (ahead, behind) = ahead_behind(
        &resolved.repo_root,
        &resolved.target,
        &resolved.branch,
        &[],
    )?;
    let dirty = is_dirty(&resolved.worktree_path, &[])?;
    let target_dirty = match &resolved.target_checkout {
        Some(tc) if Path::new(tc).is_dir() => is_dirty(Path::new(tc), &[])?,
        _ => false,
    };
    Ok(MergeStatus {
        branch: resolved.branch,
        target: resolved.target,
        ahead,
        behind,
        dirty,
        target_checkout: resolved.target_checkout,
        target_dirty,
        branch_missing: false,
    })
}

#[cfg(test)]
fn merge_back(cwd: &Path, path: &Path, target: &str, message: &str) -> Result<MergeResult, String> {
    merge_back_with_env(cwd, path, target, message, &[])
}

#[cfg(test)]
fn merge_back_with_env(
    cwd: &Path,
    path: &Path,
    target: &str,
    message: &str,
    extra_env: &[EnvOverride<'_>],
) -> Result<MergeResult, String> {
    merge_back_core(cwd, path, target, message, extra_env, &|| false, false)
}

fn merge_back_core(
    cwd: &Path,
    path: &Path,
    target: &str,
    message: &str,
    extra_env: &[EnvOverride<'_>],
    in_use: &dyn Fn() -> bool,
    keep_worktree: bool,
) -> Result<MergeResult, String> {
    let _reservation = crate::worktree_lifecycle::reserve_removal(path)?;
    let resolved = resolve_inputs(cwd, path, target, extra_env)?;

    if has_unmerged_entries(&resolved.worktree_path, extra_env)? {
        return Ok(blocked_result(
            "The chat worktree has unmerged files; resolve them before merging.",
        ));
    }
    if has_merge_in_progress(&resolved.worktree_path, extra_env)? {
        return Ok(blocked_result(
            "The chat worktree has an unfinished Git operation; finish or abort it before merging.",
        ));
    }

    if is_dirty(&resolved.worktree_path, extra_env)? {
        git_stdout_env(&resolved.worktree_path, &["add", "-A"], extra_env)?;
        let staged = git_stdout_env(
            &resolved.worktree_path,
            &["diff", "--cached", "--name-only", "-z"],
            extra_env,
        )?;
        if !staged.is_empty() {
            let commit_env = with_identity_env(&resolved.worktree_path, extra_env)?;
            let commit_msg = if message.trim().is_empty() {
                format!("Changes from {}", resolved.branch)
            } else {
                message.to_string()
            };
            git_stdout_env(
                &resolved.worktree_path,
                &["commit", "-m", &commit_msg],
                &commit_env,
            )?;
        }
    }

    let (ahead, _behind) = ahead_behind(
        &resolved.repo_root,
        &resolved.target,
        &resolved.branch,
        extra_env,
    )?;
    if ahead == 0 {
        // Nothing merged, so say "nothing" even when the worktree has to stay.
        let kept = |reason: String| MergeResult {
            status: MergeOutcome::Nothing,
            commit: None,
            conflicts: Vec::new(),
            reason: Some(reason),
            removed: false,
        };
        if keep_worktree {
            return Ok(kept("cleanup deferred until after Undo".into()));
        }
        if in_use() {
            return Ok(kept(
                "a terminal or agent is still using it; close it, then remove it in Settings → Worktrees".into(),
            ));
        }
        if let Err(reason) = remove_worktree_and_branch(
            &resolved.repo_root,
            &resolved.worktree_path,
            &resolved.branch,
            &resolved.target,
            extra_env,
        ) {
            return Ok(kept(reason));
        }
        return Ok(MergeResult {
            status: MergeOutcome::Nothing,
            commit: None,
            conflicts: Vec::new(),
            reason: None,
            removed: true,
        });
    }

    let merge_outcome = match &resolved.target_checkout {
        Some(target_checkout) => {
            let target_path = Path::new(target_checkout);
            if !target_path.is_dir() {
                return Ok(MergeResult {
                    status: MergeOutcome::Blocked,
                    commit: None,
                    conflicts: Vec::new(),
                    reason: Some(
                        "The target branch checkout directory is missing on disk.".into(),
                    ),
                    removed: false,
                });
            }
            run_merge_in_checkout(
                target_path,
                &resolved.branch,
                Some(&resolved.target),
                extra_env,
            )?
        }
        None => merge_via_temp_worktree(&resolved, extra_env)?,
    };

    match merge_outcome {
        CheckoutMerge::Merged(commit) => {
            if keep_worktree {
                return Ok(kept_after_merge(
                    Some(commit),
                    "cleanup deferred until after Undo".into(),
                ));
            }
            if in_use() {
                return Ok(kept_in_use(Some(commit)));
            }
            match remove_worktree_and_branch(
                &resolved.repo_root,
                &resolved.worktree_path,
                &resolved.branch,
                &resolved.target,
                extra_env,
            ) {
                Ok(()) => Ok(MergeResult {
                    status: MergeOutcome::Merged,
                    commit: Some(commit),
                    conflicts: Vec::new(),
                    reason: None,
                    removed: true,
                }),
                Err(err) => Ok(kept_after_merge(Some(commit), err)),
            }
        }
        CheckoutMerge::Conflict(conflicts) => Ok(MergeResult {
            status: MergeOutcome::Conflict,
            commit: None,
            conflicts,
            reason: None,
            removed: false,
        }),
        CheckoutMerge::Blocked(reason) => Ok(MergeResult {
            status: MergeOutcome::Blocked,
            commit: None,
            conflicts: Vec::new(),
            reason: Some(reason),
            removed: false,
        }),
    }
}

#[tauri::command(async)]
pub async fn git_worktree_merge_status(
    cwd: String,
    path: String,
    target: String,
    branch: Option<String>,
) -> Result<MergeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (cwd, path) = (expand_home(&cwd), expand_home(&path));
        match branch {
            Some(branch) if folder_is_gone(&cwd, &path) => {
                branch_status(&cwd, &path, &branch, &target)
            }
            _ => merge_status(&cwd, &path, &target),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command(async)]
pub async fn git_worktree_merge_back(
    cwd: String,
    path: String,
    target: String,
    message: String,
    keep_worktree: Option<bool>,
    app: tauri::AppHandle,
) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = expand_home(&path);
        let in_use = || {
            app.state::<crate::pty::PtyHost>().has_working_dir(&path)
                || app
                    .state::<crate::harness::HarnessHost>()
                    .has_working_dir(&path)
        };
        merge_back_core(
            &expand_home(&cwd),
            &path,
            &target,
            &message,
            &[],
            &in_use,
            keep_worktree.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests;
