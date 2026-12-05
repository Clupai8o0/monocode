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
            .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '-' })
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
fn serializes_camel_case_contract_matching_typescript() {
    let status = MergeStatus {
        branch: "mc/chat-1".into(),
        target: "main".into(),
        ahead: 2,
        behind: 1,
        dirty: true,
        target_checkout: Some("/tmp/repo".into()),
        target_dirty: false,
    };
    let status_json = serde_json::to_value(&status).unwrap();
    assert_eq!(
        status_json,
        serde_json::json!({
            "branch": "mc/chat-1",
            "target": "main",
            "ahead": 2,
            "behind": 1,
            "dirty": true,
            "targetCheckout": "/tmp/repo",
            "targetDirty": false,
        })
    );

    let result = MergeResult {
        status: MergeOutcome::Conflict,
        commit: None,
        conflicts: vec!["src/lib.rs".into()],
        reason: None,
        removed: false,
    };
    let result_json = serde_json::to_value(&result).unwrap();
    assert_eq!(
        result_json,
        serde_json::json!({
            "status": "conflict",
            "commit": null,
            "conflicts": ["src/lib.rs"],
            "reason": null,
            "removed": false,
        })
    );
}

#[test]
fn merge_status_reports_ahead_behind_dirty_ignored_and_target_checkout() {
    let repo = TempRepo::new();
    std::fs::write(repo.root.join(".gitignore"), "*.ignored\nbuild/\n").unwrap();
    commit_file(&repo.root, ".gitignore", "*.ignored\nbuild/\n", "ignore");

    let wt = repo.add_worktree("mc/status-check", "main");

    let initial = merge_status(&repo.root, &wt, "main").unwrap();
    assert_eq!(
        initial,
        MergeStatus {
            branch: "mc/status-check".into(),
            target: "main".into(),
            ahead: 0,
            behind: 0,
            dirty: false,
            target_checkout: Some(path_to_js(&repo.root)),
            target_dirty: false,
        }
    );

    // Ignored files must not mark dirty.
    std::fs::write(wt.join("secret.ignored"), "nope").unwrap();
    std::fs::create_dir_all(wt.join("build")).unwrap();
    std::fs::write(wt.join("build/out.bin"), "bin").unwrap();
    assert!(!merge_status(&repo.root, &wt, "main").unwrap().dirty);

    // 2 commits on mc/status-check, 1 commit on main -> ahead = 2, behind = 1.
    commit_file(&wt, "a.txt", "one\n", "c1");
    commit_file(&wt, "b.txt", "two\n", "c2");
    commit_file(&repo.root, "main.txt", "m1\n", "m1");

    std::fs::write(wt.join("untracked.txt"), "dirty wt\n").unwrap();
    std::fs::write(repo.root.join("README.md"), "# Dirty main\n").unwrap();

    // Also test passing a subdirectory of the worktree as `cwd`.
    let sub_cwd = repo.root.join("subdir");
    std::fs::create_dir_all(&sub_cwd).unwrap();

    let updated = merge_status(&sub_cwd, &wt, "main").unwrap();
    assert_eq!(updated.branch, "mc/status-check");
    assert_eq!(updated.target, "main");
    assert_eq!(updated.ahead, 2);
    assert_eq!(updated.behind, 1);
    assert!(updated.dirty);
    assert_eq!(updated.target_checkout, Some(path_to_js(&repo.root)));
    assert!(updated.target_dirty);
}

#[test]
fn clean_merge_with_target_checked_out_in_main_checkout() {
    let repo = TempRepo::new();
    git_checked(&repo.root, &["config", "user.name", "Repo Owner"]).unwrap();
    git_checked(&repo.root, &["config", "user.email", "owner@example.com"]).unwrap();
    let base_head = git_out(&repo.root, &["rev-parse", "HEAD"]).trim().to_owned();
    let wt = repo.add_worktree("mc/clean-feature", "main");
    let feat_oid = commit_file(&wt, "src/feature.txt", "hello slot 3\n", "add feature");

    // Passing `wt` itself as `cwd` must also succeed when `wt` is removed at the end.
    let res = merge_back(&wt, &wt, "main", "unused commit msg").unwrap();
    assert_eq!(res.status, MergeOutcome::Merged);
    assert!(res.conflicts.is_empty());
    assert_eq!(res.reason, None);
    assert!(res.removed);
    let merge_oid = res.commit.expect("merge commit oid");

    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD"]).trim(),
        merge_oid
    );
    // Must be a --no-ff merge commit with two parents (base_head and feat_oid).
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD^1"]).trim(),
        base_head
    );
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD^2"]).trim(),
        feat_oid
    );
    assert_eq!(
        git_out(&repo.root, &["log", "-1", "--pretty=%s", "HEAD"]).trim(),
        "Merge mc/clean-feature"
    );
    // Configured repo author/committer must be preserved rather than replaced by fallback.
    assert_eq!(
        git_out(&repo.root, &["log", "-1", "--pretty=%an <%ae>", "HEAD"]).trim(),
        "Repo Owner <owner@example.com>"
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("src/feature.txt")).unwrap(),
        "hello slot 3\n"
    );
    assert!(!wt.exists());
    assert!(!branch_exists(&repo.root, "mc/clean-feature"));
}

#[test]
fn dirty_worktree_gets_committed_first_with_fallback_author_without_touching_config() {
    let repo = TempRepo::new();
    commit_file(&repo.root, ".gitignore", "node_modules/\n", "add gitignore");
    commit_file(&repo.root, "remove_me.txt", "bye\n", "add removable");

    let wt = repo.add_worktree("mc/dirty-work", "main");
    // Modify tracked file, add untracked file, delete tracked file, and add ignored file.
    std::fs::write(wt.join("README.md"), "# Updated\n").unwrap();
    std::fs::write(wt.join("added.txt"), "new content\n").unwrap();
    std::fs::remove_file(wt.join("remove_me.txt")).unwrap();
    std::fs::create_dir_all(wt.join("node_modules/pkg")).unwrap();
    std::fs::write(wt.join("node_modules/pkg/index.js"), "ignored").unwrap();

    let empty_gitconfig = repo.dir.join("empty.gitconfig");
    std::fs::write(&empty_gitconfig, "").unwrap();
    let empty_cfg_str = path_to_js(&empty_gitconfig);

    let res = merge_back_with_env(
        &repo.root,
        &wt,
        "main",
        "Commit leftover chat edits",
        &[
            ("GIT_CONFIG_NOSYSTEM", Some("1")),
            ("GIT_CONFIG_GLOBAL", Some(&empty_cfg_str)),
            ("GIT_AUTHOR_NAME", None),
            ("GIT_AUTHOR_EMAIL", None),
            ("GIT_COMMITTER_NAME", None),
            ("GIT_COMMITTER_EMAIL", None),
            ("EMAIL", None),
        ],
    )
    .unwrap();

    assert_eq!(res.status, MergeOutcome::Merged);
    assert!(res.removed);
    assert!(res.commit.is_some());

    // Verify files in main checkout.
    assert_eq!(
        std::fs::read_to_string(repo.root.join("README.md")).unwrap(),
        "# Updated\n"
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("added.txt")).unwrap(),
        "new content\n"
    );
    assert!(!repo.root.join("remove_me.txt").exists());
    assert!(!repo.root.join("node_modules").exists());

    // Verify commit message & fallback identity on the auto-commit and merge commit.
    assert_eq!(
        git_out(&repo.root, &["log", "-1", "--pretty=%s", "HEAD^2"]).trim(),
        "Commit leftover chat edits"
    );
    assert_eq!(
        git_out(&repo.root, &["log", "-1", "--pretty=%an <%ae>", "HEAD^2"]).trim(),
        "MonoCode <merge@monocode.local>"
    );
    assert_eq!(
        git_out(&repo.root, &["log", "-1", "--pretty=%cn <%ce>", "HEAD"]).trim(),
        "MonoCode <merge@monocode.local>"
    );

    // Repo and global git config must remain untouched.
    let local_name = Command::new("git")
        .arg("-C")
        .arg(&repo.root)
        .args(["config", "--local", "--get", "user.name"])
        .output()
        .unwrap();
    assert!(!local_name.status.success());
    assert_eq!(std::fs::read_to_string(&empty_gitconfig).unwrap(), "");
    assert!(!wt.exists());
    assert!(!branch_exists(&repo.root, "mc/dirty-work"));
}

#[test]
fn nothing_to_merge_removes_worktree_and_branch() {
    let repo = TempRepo::new();
    let wt = repo.add_worktree("mc/no-op", "main");
    // Advance main so mc/no-op is behind by 1, ahead by 0.
    let main_head = commit_file(&repo.root, "later.txt", "on main\n", "main advances");

    let res = merge_back(&repo.root, &wt, "main", "nothing").unwrap();
    assert_eq!(
        res,
        MergeResult {
            status: MergeOutcome::Nothing,
            commit: None,
            conflicts: Vec::new(),
            reason: None,
            removed: true,
        }
    );
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD"]).trim(),
        main_head
    );
    assert!(!wt.exists());
    assert!(!branch_exists(&repo.root, "mc/no-op"));

    // Also works when `main` is not checked out anywhere (`repo.root` is on another branch).
    let wt2 = repo.add_worktree("mc/no-op-headless", "main");
    git_checked(&repo.root, &["checkout", "-b", "side-branch"]).unwrap();
    commit_file(&repo.root, "side.txt", "side\n", "side commit");
    let res2 = merge_back(&repo.root, &wt2, "main", "nothing").unwrap();
    assert_eq!(res2.status, MergeOutcome::Nothing);
    assert!(res2.removed);
    assert!(!wt2.exists());
    assert!(!branch_exists(&repo.root, "mc/no-op-headless"));
}

#[test]
fn conflict_changes_nothing_and_lists_conflicting_files() {
    let repo = TempRepo::new();
    commit_file(&repo.root, "shared.txt", "line 1\n", "add shared");
    commit_file(&repo.root, "unrelated.txt", "clean\n", "add unrelated");

    let wt = repo.add_worktree("mc/conflicting", "main");
    commit_file(&wt, "shared.txt", "from worktree\n", "wt edit");
    commit_file(&wt, "extra_wt.txt", "should not stay\n", "wt extra");

    let main_head = commit_file(&repo.root, "shared.txt", "from main\n", "main edit");
    // Keep an unrelated unstaged change in main checkout to verify abort preserves it.
    std::fs::write(repo.root.join("unrelated.txt"), "local wip\n").unwrap();

    let res = merge_back(&repo.root, &wt, "main", "merge msg").unwrap();
    assert_eq!(res.status, MergeOutcome::Conflict);
    assert_eq!(res.commit, None);
    assert_eq!(res.conflicts, vec!["shared.txt".to_string()]);
    assert_eq!(res.reason, None);
    assert!(!res.removed);

    // Target checkout HEAD, tracked files, and local unstaged files are all unchanged.
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD"]).trim(),
        main_head
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("shared.txt")).unwrap(),
        "from main\n"
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("unrelated.txt")).unwrap(),
        "local wip\n"
    );
    assert!(!repo.root.join("extra_wt.txt").exists());
    let merge_head = Command::new("git")
        .arg("-C")
        .arg(&repo.root)
        .args(["rev-parse", "--verify", "-q", "MERGE_HEAD"])
        .output()
        .unwrap();
    assert!(!merge_head.status.success());

    // Chat worktree and branch remain intact for conflict resolution.
    assert!(wt.is_dir());
    assert!(branch_exists(&repo.root, "mc/conflicting"));
}

#[test]
fn target_checkout_with_overlapping_dirty_file_is_blocked_and_changes_nothing() {
    let repo = TempRepo::new();
    let main_head = commit_file(&repo.root, "overlap.txt", "base\n", "add overlap");

    let wt = repo.add_worktree("mc/blocked-edit", "main");
    commit_file(&wt, "overlap.txt", "branch version\n", "wt overlap");
    commit_file(&wt, "untracked_collision.txt", "from branch\n", "wt new");

    // 1) Overlapping tracked modification in target checkout.
    std::fs::write(repo.root.join("overlap.txt"), "uncommitted main edit\n").unwrap();
    let res = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(res.status, MergeOutcome::Blocked);
    assert_eq!(res.commit, None);
    assert!(res.conflicts.is_empty());
    assert!(!res.removed);
    let reason = res.reason.expect("blocked reason");
    assert!(
        reason.contains("overlap.txt"),
        "expected reason to name overlap.txt, got: {reason}"
    );
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD"]).trim(),
        main_head
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("overlap.txt")).unwrap(),
        "uncommitted main edit\n"
    );
    assert!(wt.is_dir());
    assert!(branch_exists(&repo.root, "mc/blocked-edit"));

    // 2) Overlapping untracked file in target checkout.
    git_checked(&repo.root, &["checkout", "--", "overlap.txt"]).unwrap();
    std::fs::write(
        repo.root.join("untracked_collision.txt"),
        "untracked local\n",
    )
    .unwrap();
    let res_untracked = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(res_untracked.status, MergeOutcome::Blocked);
    assert!(!res_untracked.removed);
    let reason_untracked = res_untracked.reason.expect("blocked reason for untracked");
    assert!(
        reason_untracked.contains("untracked_collision.txt"),
        "expected reason to name untracked_collision.txt, got: {reason_untracked}"
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("untracked_collision.txt")).unwrap(),
        "untracked local\n"
    );
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD"]).trim(),
        main_head
    );
}

#[test]
fn target_not_checked_out_merges_via_temp_worktree_moves_ref_and_cleans_up() {
    let repo = TempRepo::new();
    let base_main = git_out(&repo.root, &["rev-parse", "refs/heads/main"])
        .trim()
        .to_owned();
    let wt = repo.add_worktree("mc/detached-target", "main");
    let feat_oid = commit_file(&wt, "bg_feature.txt", "merged headless\n", "bg work");

    // Switch main checkout away from `main` onto `other` with dirty local state.
    git_checked(&repo.root, &["checkout", "-b", "other"]).unwrap();
    let other_head = commit_file(&repo.root, "other_only.txt", "other\n", "other commit");
    std::fs::write(repo.root.join("README.md"), "# Dirty on other\n").unwrap();

    let status = merge_status(&repo.root, &wt, "main").unwrap();
    assert_eq!(status.target_checkout, None);
    assert!(!status.target_dirty);
    assert_eq!(status.ahead, 1);
    assert_eq!(status.behind, 0);

    let before_temps = temp_merge_dirs(&repo.root);
    let res = merge_back(&repo.root, &wt, "main", "merge headless").unwrap();
    let after_temps = temp_merge_dirs(&repo.root);

    assert_eq!(res.status, MergeOutcome::Merged);
    assert!(res.conflicts.is_empty());
    assert_eq!(res.reason, None);
    assert!(res.removed);
    let merge_oid = res.commit.expect("merge oid");

    // `refs/heads/main` moved to the new --no-ff merge commit.
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "refs/heads/main"]).trim(),
        merge_oid
    );
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "main^1"]).trim(),
        base_main
    );
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "main^2"]).trim(),
        feat_oid
    );
    assert_eq!(
        git_out(&repo.root, &["show", "refs/heads/main:bg_feature.txt"]),
        "merged headless\n"
    );

    // Active `other` checkout was not touched.
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "HEAD"]).trim(),
        other_head
    );
    assert_eq!(
        std::fs::read_to_string(repo.root.join("README.md")).unwrap(),
        "# Dirty on other\n"
    );
    assert!(!repo.root.join("bg_feature.txt").exists());

    // Temp worktree and mc/ worktree are both gone and pruned.
    let new_temps: Vec<_> = after_temps.difference(&before_temps).collect();
    assert!(
        new_temps.is_empty(),
        "temp worktree should be removed: {new_temps:?}"
    );
    let worktree_list = git_out(&repo.root, &["worktree", "list", "--porcelain"]);
    assert_eq!(
        worktree_list
            .lines()
            .filter(|l| l.starts_with("worktree "))
            .count(),
        1
    );
    assert!(!wt.exists());
    assert!(!branch_exists(&repo.root, "mc/detached-target"));
}

#[test]
fn target_not_checked_out_conflict_leaves_ref_unchanged_and_removes_temp_worktree() {
    let repo = TempRepo::new();
    commit_file(&repo.root, "conflict.txt", "base\n", "base");
    let wt = repo.add_worktree("mc/headless-conflict", "main");
    commit_file(&wt, "conflict.txt", "wt side\n", "wt");
    let main_oid = commit_file(&repo.root, "conflict.txt", "main side\n", "main");

    git_checked(&repo.root, &["checkout", "-b", "away"]).unwrap();

    let before_temps = temp_merge_dirs(&repo.root);
    let res = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    let after_temps = temp_merge_dirs(&repo.root);

    assert_eq!(res.status, MergeOutcome::Conflict);
    assert_eq!(res.commit, None);
    assert_eq!(res.conflicts, vec!["conflict.txt".to_string()]);
    assert!(!res.removed);
    assert_eq!(
        git_out(&repo.root, &["rev-parse", "refs/heads/main"]).trim(),
        main_oid
    );
    assert!(after_temps.difference(&before_temps).next().is_none());
    assert!(wt.is_dir());
    assert!(branch_exists(&repo.root, "mc/headless-conflict"));
}

#[test]
fn locked_worktree_still_returns_merged_with_removed_false_and_reason() {
    let repo = TempRepo::new();
    let wt = repo.add_worktree("mc/locked-wt", "main");
    commit_file(&wt, "landed.txt", "landed\n", "add landed");
    git_checked(&repo.root, &["worktree", "lock", &path_to_js(&wt)]).unwrap();

    let res = merge_back(&repo.root, &wt, "main", "merge").unwrap();
    assert_eq!(res.status, MergeOutcome::Merged);
    assert!(res.commit.is_some());
    assert!(!res.removed);
    let reason = res.reason.expect("reason when removal fails");
    assert!(!reason.is_empty());
    assert_eq!(
        std::fs::read_to_string(repo.root.join("landed.txt")).unwrap(),
        "landed\n"
    );
    assert!(wt.is_dir());
}

#[test]
fn rejects_non_mc_branches_unregistered_paths_and_option_like_targets() {
    let repo = TempRepo::new();
    let manual_wt = repo.add_worktree("feature/not-mc", "main");
    let mc_wt = repo.add_worktree("mc/valid", "main");

    // Non-mc branch worktree -> Err.
    assert!(merge_status(&repo.root, &manual_wt, "main").is_err());
    assert!(merge_back(&repo.root, &manual_wt, "main", "msg").is_err());

    // Main working copy (branch `main`) -> Err.
    assert!(merge_status(&repo.root, &repo.root, "main").is_err());
    assert!(merge_back(&repo.root, &repo.root, "main", "msg").is_err());

    // Unregistered path -> Err.
    assert!(merge_status(&repo.root, &repo.dir, "main").is_err());
    assert!(merge_back(&repo.root, &repo.dir, "main", "msg").is_err());

    // Detached worktree -> Err.
    let detached_wt = repo.dir.join("worktrees/detached");
    git_checked(
        &repo.root,
        &[
            "worktree",
            "add",
            "--detach",
            "--",
            &path_to_js(&detached_wt),
            "main",
        ],
    )
    .unwrap();
    assert!(merge_status(&repo.root, &detached_wt, "main").is_err());
    assert!(merge_back(&repo.root, &detached_wt, "main", "msg").is_err());

    // Option-looking or invalid targets -> Err.
    for bad_target in [
        "-x",
        "--help",
        "--upload-pack=evil",
        " -x",
        "@{-1}",
        "@",
        "",
        "   ",
        "bad..branch",
        "bad name",
        "does-not-exist",
        "mc/valid",
    ] {
        assert!(
            merge_status(&repo.root, &mc_wt, bad_target).is_err(),
            "expected merge_status Err for target {bad_target:?}"
        );
        assert!(
            merge_back(&repo.root, &mc_wt, bad_target, "msg").is_err(),
            "expected merge_back Err for target {bad_target:?}"
        );
    }

    // Reservation exclusion: holding a spawn reservation on mc_wt blocks merge_back.
    let _spawn_guard = crate::worktree_lifecycle::reserve_spawn(&mc_wt).unwrap();
    assert!(merge_back(&repo.root, &mc_wt, "main", "msg").is_err());
}
