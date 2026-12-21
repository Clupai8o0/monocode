use super::*;

pub(super) fn kept_in_use(commit: Option<String>) -> MergeResult {
    kept_after_merge(commit, "Merged, but a terminal or agent is still using the worktree; close it, then remove it in Settings → Worktrees.".into())
}

pub(super) fn kept_after_merge(commit: Option<String>, reason: String) -> MergeResult {
    MergeResult {
        status: MergeOutcome::Merged,
        commit,
        conflicts: Vec::new(),
        reason: Some(reason),
        removed: false,
    }
}

pub(super) fn ignored_cleanup_reason(
    checkout: &Path,
    extra_env: &[EnvOverride<'_>],
) -> Result<Option<String>, String> {
    let ignored = git_stdout_env(
        checkout,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ],
        extra_env,
    )?;
    let mut private = Vec::new();
    for path in ignored.split('\0').filter(|path| !path.is_empty()) {
        // Only directory components are disposable; an ignored file named
        // "build" or a private directory containing a cache stays protected.
        if path.split_inclusive('/').any(|part| {
            matches!(
                part,
                "node_modules/"
                    | "target/"
                    | "dist/"
                    | "build/"
                    | ".next/"
                    | ".turbo/"
                    | ".cache/"
                    | "__pycache__/"
                    | ".venv/"
                    | "venv/"
                    | "coverage/"
            )
        }) {
            continue;
        }
        // Finder litter, not user work.
        if path == ".DS_Store" || path.ends_with("/.DS_Store") {
            continue;
        }
        if path.ends_with('/') {
            // --directory also lists unignored parents of ignored directories
            // (app/ alongside app/node_modules/). Their ignored children are
            // separate entries; only keep the parent if it is itself ignored.
            let checked = run_git_raw(
                checkout,
                &["check-ignore", "--no-index", "--", &format!("./{path}")],
                extra_env,
            )?;
            if !checked.success {
                if checked.stderr.is_empty() {
                    continue;
                }
                return Err(checked.stderr);
            }
        }
        private.push(path);
    }
    private.sort_unstable();
    if private.is_empty() {
        return Ok(None);
    }
    let paths = private
        .iter()
        .take(3)
        .copied()
        .collect::<Vec<_>>()
        .join(", ");
    let more = if private.len() > 3 { ", …" } else { "" };
    Ok(Some(format!(
        "it has ignored files that would be lost: {paths}{more}"
    )))
}

/// Git's ort strategy can overwrite ignored files even with --no-overwrite-ignore.
/// Check incoming paths before it gets a chance to touch the target index or files.
pub(super) fn ignored_overwrite_reason(
    checkout: &Path,
    branch_ref: &str,
    extra_env: &[EnvOverride<'_>],
) -> Result<Option<String>, String> {
    let ignored = git_stdout_env(
        checkout,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "-z",
        ],
        extra_env,
    )?;
    if ignored.is_empty() {
        return Ok(None);
    }
    // Directory rename detection can relocate incoming files, so inspect the
    // computed result rather than just the source branch's changed paths.
    let merge = run_git_raw(
        checkout,
        &[
            "merge-tree",
            "--write-tree",
            "--name-only",
            "-z",
            "--no-messages",
            "HEAD",
            branch_ref,
        ],
        extra_env,
    )?;
    // Conflicted merges also produce a result tree (and exit nonzero).
    let tree = merge.stdout.split('\0').next().unwrap_or_default().trim();
    if tree.is_empty() {
        return Err(format!(
            "Could not check ignored files before merging: {}",
            merge.stderr.trim()
        ));
    }
    let incoming = git_stdout_env(
        checkout,
        &[
            "diff",
            "--name-only",
            "--no-renames",
            "--diff-filter=ACMRT",
            "-z",
            "HEAD",
            tree,
            "--",
        ],
        extra_env,
    )?;
    let ignore_case = run_git_raw(
        checkout,
        &["config", "--bool", "core.ignoreCase"],
        extra_env,
    )?
    .stdout
    .trim()
        == "true";
    let incoming: Vec<_> = incoming
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(|path| {
            if ignore_case {
                path.to_lowercase()
            } else {
                path.to_string()
            }
        })
        .collect();
    let mut collisions: Vec<_> = ignored
        .split('\0')
        .filter(|file| !file.is_empty())
        .filter(|file| {
            let file = if ignore_case {
                file.to_lowercase()
            } else {
                file.to_string()
            };
            incoming.iter().any(|path| {
                Path::new(path).starts_with(&file) || Path::new(&file).starts_with(path)
            })
        })
        .collect();
    if collisions.is_empty() {
        return Ok(None);
    }
    collisions.sort_unstable();
    collisions.dedup();
    Ok(Some(format!(
        "Ignored files in the target checkout would be overwritten by merge: {}",
        collisions.join(", ")
    )))
}

pub(super) fn has_merge_in_progress(
    checkout: &Path,
    extra_env: &[EnvOverride<'_>],
) -> Result<bool, String> {
    // Not REBASE_HEAD: git can leave it behind after a rebase ends, and its own
    // status only counts the rebase-merge and rebase-apply folders.
    for name in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
    ] {
        let path = git_stdout_env(checkout, &["rev-parse", "--git-path", name], extra_env)?;
        if checkout
            .join(path.trim_end_matches(['\r', '\n']))
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn has_unmerged_entries(
    checkout: &Path,
    extra_env: &[EnvOverride<'_>],
) -> Result<bool, String> {
    Ok(!git_stdout_env(checkout, &["ls-files", "-u"], extra_env)?.is_empty())
}

pub(super) fn blocked_result(reason: &str) -> MergeResult {
    MergeResult {
        status: MergeOutcome::Blocked,
        commit: None,
        conflicts: Vec::new(),
        reason: Some(reason.to_string()),
        removed: false,
    }
}

pub(super) fn unmerged_files(
    checkout: &Path,
    extra_env: &[EnvOverride<'_>],
) -> Result<Vec<String>, String> {
    let out = git_stdout_env(
        checkout,
        &["diff", "--name-only", "--diff-filter=U", "-z"],
        extra_env,
    )?;
    let mut files: Vec<String> = out
        .split('\0')
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
        .collect();
    files.sort();
    files.dedup();
    Ok(files)
}

pub(super) fn parse_overwritten_reason(stderr: &str, stdout: &str) -> Option<String> {
    let combined = if stderr.is_empty() {
        stdout.to_string()
    } else if stdout.is_empty() {
        stderr.to_string()
    } else {
        format!("{stderr}\n{stdout}")
    };
    let lower = combined.to_ascii_lowercase();
    if !lower.contains("would be overwritten by merge")
        && !lower.contains("not uptodate")
        && !lower.contains("uncommitted changes")
    {
        return None;
    }
    let mut files: Vec<String> = Vec::new();
    let mut reading_files = false;
    for line in combined.lines() {
        if line
            .to_ascii_lowercase()
            .contains("would be overwritten by merge")
        {
            reading_files = true;
            continue;
        }
        if reading_files {
            if let Some(rest) = line.strip_prefix('\t').or_else(|| line.strip_prefix("  ")) {
                let file = rest.trim().to_string();
                if !file.is_empty() && !files.contains(&file) {
                    files.push(file);
                }
            } else {
                reading_files = false;
            }
        }
    }
    if !files.is_empty() {
        return Some(format!(
            "Local changes in the target checkout would be overwritten by merge: {}",
            files.join(", ")
        ));
    }
    let detail = stderr.trim();
    if !detail.is_empty() {
        Some(detail.to_string())
    } else {
        Some("Local changes in the target checkout blocked the merge.".to_string())
    }
}
