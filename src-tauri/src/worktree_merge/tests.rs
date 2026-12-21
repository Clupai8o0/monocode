use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::*;
use crate::fs::{git_checked, path_to_js};

struct TempRepo {
    dir: PathBuf,
    root: PathBuf,
}

impl Drop for TempRepo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl TempRepo {
    fn new() -> Self {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap_or_else(|_| std::env::temp_dir());
        let dir = base.join(format!("monocode-wt-merge-test-{}", uuid::Uuid::new_v4()));
        let root = dir.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_checked(&root, &["init", "-b", "main"]).unwrap();
        std::fs::write(root.join("README.md"), "# Repo\n").unwrap();
        git_checked(&root, &["add", "README.md"]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test User",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "initial",
            ],
        )
        .unwrap();
        Self { dir, root }
    }

    fn add_worktree(&self, branch: &str, base: &str) -> PathBuf {
        let slug: String = branch
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || c == '-' {
                    c
                } else {
                    '-'
                }
            })
            .collect();
        let wt = self.dir.join("worktrees").join(slug);
        std::fs::create_dir_all(wt.parent().unwrap()).unwrap();
        git_checked(
            &self.root,
            &[
                "worktree",
                "add",
                "--no-track",
                "-b",
                branch,
                "--",
                &path_to_js(&wt),
                base,
            ],
        )
        .unwrap();
        wt
    }
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

fn commit_file(dir: &Path, rel: &str, content: &str, msg: &str) -> String {
    let full = dir.join(rel);
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(&full, content).unwrap();
    git_checked(dir, &["add", "--", rel]).unwrap();
    git_checked(
        dir,
        &[
            "-c",
            "user.name=Test User",
            "-c",
            "user.email=test@example.com",
            "commit",
            "-m",
            msg,
        ],
    )
    .unwrap();
    git_out(dir, &["rev-parse", "HEAD"]).trim().to_owned()
}

fn branch_exists(dir: &Path, branch: &str) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("refs/heads/{branch}"),
        ])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn temp_merge_dirs(repo_root: &Path) -> HashSet<PathBuf> {
    let prefix = repo_temp_prefix(repo_root);
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap_or_else(|_| std::env::temp_dir());
    std::fs::read_dir(base)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(|n| n.starts_with(&prefix))
        })
        .collect()
}

#[test]
fn chat_unmerged_index_is_blocked_before_staging() {
    let repo = TempRepo::new();
    let wt = repo.add_worktree("mc/unmerged", "main");
    let oid = git_out(&wt, &["rev-parse", "HEAD:README.md"]);
    git_out(&wt, &["update-index", "--force-remove", "README.md"]);
    use std::io::Write;
    let mut child = Command::new("git")
        .arg("-C")
        .arg(&wt)
        .args(["update-index", "--index-info"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(
            format!(
                "100644 {} 1\tREADME.md\n100644 {} 2\tREADME.md\n",
                oid.trim(),
                oid.trim()
            )
            .as_bytes(),
        )
        .unwrap();
    assert!(child.wait().unwrap().success());
    let index = git_out(&wt, &["ls-files", "--stage"]);
    let head = git_out(&wt, &["rev-parse", "HEAD"]);
    let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(result.status, MergeOutcome::Blocked);
    assert!(result.reason.unwrap().contains("unmerged"));
    assert_eq!(git_out(&wt, &["ls-files", "--stage"]), index);
    assert_eq!(git_out(&wt, &["rev-parse", "HEAD"]), head);
    assert!(branch_exists(&repo.root, "mc/unmerged"));
}

#[test]
fn chat_unfinished_operations_are_blocked_before_staging() {
    for operation in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
    ] {
        let repo = TempRepo::new();
        let wt = repo.add_worktree("mc/unfinished", "main");
        std::fs::write(wt.join("leftover.txt"), "leftover\n").unwrap();
        let git_path = git_out(&wt, &["rev-parse", "--git-path", operation]);
        let marker = wt.join(git_path.trim());
        if operation.starts_with("rebase-") {
            std::fs::create_dir(&marker).unwrap();
        } else {
            std::fs::write(&marker, git_out(&wt, &["rev-parse", "HEAD"])).unwrap();
        }
        let head = git_out(&wt, &["rev-parse", "HEAD"]);
        let index = git_out(&wt, &["ls-files", "--stage"]);
        let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
        assert_eq!(result.status, MergeOutcome::Blocked, "{operation}");
        assert!(result.reason.unwrap().contains("unfinished"));
        assert_eq!(git_out(&wt, &["ls-files", "--stage"]), index);
        assert_eq!(git_out(&wt, &["rev-parse", "HEAD"]), head);
        assert!(marker.exists());
    }
}

#[test]
fn leftover_rebase_head_does_not_block_merge_back() {
    let repo = TempRepo::new();
    let wt = repo.add_worktree("mc/leftover", "main");
    std::fs::write(wt.join("done.txt"), "done\n").unwrap();
    git_out(&wt, &["add", "-A"]);
    git_out(&wt, &["commit", "-m", "done"]);
    // A finished rebase can leave REBASE_HEAD with no rebase folder.
    let git_path = git_out(&wt, &["rev-parse", "--git-path", "REBASE_HEAD"]);
    std::fs::write(wt.join(git_path.trim()), git_out(&wt, &["rev-parse", "HEAD"])).unwrap();
    let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(result.status, MergeOutcome::Merged, "{:?}", result.reason);
}

#[cfg(unix)]
fn install_hook(repo: &TempRepo, name: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let hooks = repo.dir.join("hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let path = hooks.join(name);
    std::fs::write(&path, format!("#!/bin/sh\nset -eu\n{script}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    git_out(
        &repo.root,
        &["config", "core.hooksPath", &path_to_js(&hooks)],
    );
}

#[cfg(unix)]
#[test]
fn ignored_target_files_block_checked_out_and_temp_merges_without_changes() {
    for checked_out in [true, false] {
        let repo = TempRepo::new();
        commit_file(
            &repo.root,
            ".gitignore",
            ".env\nprivate.txt\n",
            "ignore private files",
        );
        let wt = repo.add_worktree("mc/ignored", "main");
        for file in [".env", "private.txt"] {
            std::fs::write(wt.join(file), "from chat\n").unwrap();
            git_out(&wt, &["add", "-f", file]);
        }
        commit_file(&wt, "feature.txt", "feature\n", "chat files");
        if !checked_out {
            git_out(&repo.root, &["checkout", "-b", "other"]);
            install_hook(
                &repo,
                "post-checkout",
                "printf 'private bytes\\n' > .env\nprintf 'private bytes\\n' > private.txt",
            );
        }
        for file in [".env", "private.txt"] {
            std::fs::write(repo.root.join(file), "private bytes\n").unwrap();
        }
        let head = git_out(&repo.root, &["rev-parse", "main"]);
        let index = git_out(&repo.root, &["ls-files", "--stage"]);
        let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
        assert_eq!(result.status, MergeOutcome::Blocked);
        let reason = result.reason.unwrap();
        assert!(
            reason.contains(".env") && reason.contains("private.txt"),
            "{reason}"
        );
        assert_eq!(git_out(&repo.root, &["rev-parse", "main"]), head);
        assert_eq!(git_out(&repo.root, &["ls-files", "--stage"]), index);
        assert!(!repo.root.join("feature.txt").exists());
        for file in [".env", "private.txt"] {
            assert_eq!(
                std::fs::read(repo.root.join(file)).unwrap(),
                b"private bytes\n"
            );
        }
        assert!(wt.exists());
        assert!(branch_exists(&repo.root, "mc/ignored"));
        assert!(temp_merge_dirs(&repo.root).is_empty());
    }
}

#[cfg(unix)]
#[test]
fn target_checkout_switch_during_leftover_commit_is_blocked() {
    let repo = TempRepo::new();
    let wt = repo.add_worktree("mc/switched", "main");
    git_out(&repo.root, &["branch", "other"]);
    let head = git_out(&repo.root, &["rev-parse", "main"]);
    install_hook(
        &repo,
        "pre-commit",
        &format!(
            "unset GIT_INDEX_FILE GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR\ngit -C '{}' checkout other",
            path_to_js(&repo.root)
        ),
    );
    std::fs::write(wt.join("feature.txt"), "feature\n").unwrap();
    let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(result.status, MergeOutcome::Blocked);
    assert_eq!(
        result.reason.unwrap(),
        format!("{} is no longer on main", path_to_js(&repo.root))
    );
    assert_eq!(git_out(&repo.root, &["rev-parse", "main"]), head);
    assert_eq!(git_out(&repo.root, &["rev-parse", "other"]), head);
    assert!(!repo.root.join("feature.txt").exists());
    assert!(wt.exists());
}

#[test]
fn tidy_merge_keeps_the_branch_and_folder_until_safe_cleanup() {
    for ahead in [false, true] {
        let repo = TempRepo::new();
        let wt = repo.add_worktree("mc/tidy", "main");
        if ahead {
            commit_file(&wt, "feature.txt", "feature\n", "feature");
        }
        let result =
            merge_back_core(&repo.root, &wt, "main", "merge", &[], &|| false, true).unwrap();
        assert!(!result.removed);
        assert!(wt.exists());
        assert!(branch_exists(&repo.root, "mc/tidy"));
        assert_eq!(merge_status(&repo.root, &wt, "main").unwrap().ahead, 0);
    }
}

#[test]
fn live_terminal_or_agent_keeps_merged_worktree_and_branch() {
    for ahead in [false, true] {
        let repo = TempRepo::new();
        let wt = repo.add_worktree("mc/in-use", "main");
        if ahead {
            commit_file(&wt, "feature.txt", "feature\n", "feature");
        }
        let result =
            merge_back_core(&repo.root, &wt, "main", "merge", &[], &|| true, false).unwrap();
        assert!(!result.removed);
        if ahead {
            assert_eq!(result.status, MergeOutcome::Merged);
            assert_eq!(result.reason.as_deref(), Some("Merged, but a terminal or agent is still using the worktree; close it, then remove it in Settings → Worktrees."));
        } else {
            // Nothing was merged, so the result says so.
            assert_eq!(result.status, MergeOutcome::Nothing);
            assert!(result.reason.unwrap().contains("still using it"));
        }
        assert!(wt.exists());
        assert!(branch_exists(&repo.root, "mc/in-use"));
        if ahead {
            assert_eq!(
                std::fs::read(repo.root.join("feature.txt")).unwrap(),
                b"feature\n"
            );
        }
    }
}

#[test]
fn ignored_relocated_file_blocks_directory_rename_merge_without_changes() {
    let repo = TempRepo::new();
    commit_file(&repo.root, ".gitignore", "secret*\n", "ignore secrets");
    commit_file(&repo.root, "old/base.txt", "base\n", "directory");
    let wt = repo.add_worktree("mc/relocated", "main");
    std::fs::write(wt.join("old/secret.txt"), "chat bytes\n").unwrap();
    git_out(&wt, &["add", "-f", "old/secret.txt"]);
    commit_file(&wt, "feature.txt", "feature\n", "chat");
    git_out(&repo.root, &["mv", "old", "new"]);
    commit_file(&repo.root, "target.txt", "target\n", "rename directory");
    std::fs::write(repo.root.join("new/secret.txt"), "private bytes\n").unwrap();
    let head = git_out(&repo.root, &["rev-parse", "HEAD"]);
    let index = git_out(&repo.root, &["ls-files", "--stage"]);
    let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(result.status, MergeOutcome::Blocked);
    assert!(result.reason.unwrap().contains("new/secret.txt"));
    assert_eq!(
        std::fs::read(repo.root.join("new/secret.txt")).unwrap(),
        b"private bytes\n"
    );
    assert_eq!(git_out(&repo.root, &["rev-parse", "HEAD"]), head);
    assert_eq!(git_out(&repo.root, &["ls-files", "--stage"]), index);
    assert!(!repo.root.join("feature.txt").exists());
}

#[test]
fn ignored_case_alias_blocks_merge_on_case_insensitive_filesystem() {
    let repo = TempRepo::new();
    commit_file(&repo.root, ".gitignore", ".env\n.ENV\n", "ignore secrets");
    let wt = repo.add_worktree("mc/case-alias", "main");
    std::fs::write(wt.join(".ENV"), "chat bytes\n").unwrap();
    git_out(&wt, &["add", "-f", ".ENV"]);
    commit_file(&wt, "feature.txt", "feature\n", "chat");
    std::fs::write(repo.root.join(".env"), "private bytes\n").unwrap();
    if !repo.root.join(".ENV").exists() {
        return;
    }
    let head = git_out(&repo.root, &["rev-parse", "HEAD"]);
    let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(result.status, MergeOutcome::Blocked);
    assert!(result.reason.unwrap().contains(".env"));
    assert_eq!(
        std::fs::read(repo.root.join(".env")).unwrap(),
        b"private bytes\n"
    );
    assert_eq!(git_out(&repo.root, &["rev-parse", "HEAD"]), head);
}

#[path = "existing_tests.rs"]
mod existing_tests;

#[test]
fn merge_back_keeps_ignored_private_files_but_removes_rebuildable_directories() {
    for (ignored, keep, entry) in [
        (".env", true, ".env"),
        ("build", true, "build"),
        ("private/node_modules/x", true, "private/"),
        (":vault/secret", true, ":vault/"),
        ("node_modules/x", false, ""),
        ("app/node_modules/x", false, ""),
    ] {
        let repo = TempRepo::new();
        commit_file(
            &repo.root,
            ".gitignore",
            ".env\nbuild\nprivate/\n:vault/\nnode_modules/\n",
            "ignore local files",
        );
        let wt = repo.add_worktree("mc/ignored-cleanup", "main");
        commit_file(&wt, "a.txt", "chat work\n", "chat");
        let private = wt.join(ignored);
        std::fs::create_dir_all(private.parent().unwrap()).unwrap();
        std::fs::write(&private, "local bytes\n").unwrap();

        let result = merge_back(&repo.root, &wt, "main", "merge").unwrap();
        assert_eq!(result.status, MergeOutcome::Merged);
        assert_eq!(
            std::fs::read(repo.root.join("a.txt")).unwrap(),
            b"chat work\n"
        );
        assert_eq!(result.removed, !keep, "{ignored}");
        assert_eq!(branch_exists(&repo.root, "mc/ignored-cleanup"), keep);
        if keep {
            assert_eq!(std::fs::read(&private).unwrap(), b"local bytes\n");
            assert!(result
                .reason
                .unwrap()
                .contains(&format!("it has ignored files that would be lost: {entry}")));
            // Retrying an already merged chat must preserve the same files.
            let again = merge_back(&repo.root, &wt, "main", "merge").unwrap();
            assert_eq!(again.status, MergeOutcome::Nothing);
            assert!(!again.removed);
            assert!(again.reason.unwrap().contains("ignored files"));
            assert_eq!(std::fs::read(private).unwrap(), b"local bytes\n");
        } else {
            assert!(!wt.exists());
        }
    }
}
