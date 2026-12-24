use super::*;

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
        branch_missing: false,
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
            "branchMissing": false,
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
            branch_missing: false,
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
    let base_head = git_out(&repo.root, &["rev-parse", "HEAD"])
        .trim()
        .to_owned();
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

#[test]
fn a_deleted_folder_reports_its_branch() {
    let repo = TempRepo::new();
    let root = &repo.root;
    let wt = repo.add_worktree("mc/gone", "main");
    assert!(!folder_is_gone(root, &wt));
    std::fs::remove_dir_all(&wt).unwrap();
    git_checked(root, &["worktree", "prune"]).unwrap();
    assert!(folder_is_gone(root, &wt));

    // Everything landed: nothing to lose.
    let status = branch_status(root, &wt, "mc/gone", "main").unwrap();
    assert_eq!((status.ahead, status.dirty, status.branch_missing), (0, false, false));

    // Commits only on the branch are still reported.
    let again = repo.add_worktree("mc/ahead", "main");
    commit_file(&again, "only_here.txt", "work\n", "unmerged");
    std::fs::remove_dir_all(&again).unwrap();
    assert_eq!(branch_status(root, &again, "mc/ahead", "main").unwrap().ahead, 1);

    // The branch went too: there is nothing to compare, so it says so.
    git_checked(root, &["branch", "-D", "mc/gone"]).unwrap();
    assert!(branch_status(root, &wt, "mc/gone", "main").unwrap().branch_missing);

    // Anything unclear still fails.
    assert!(branch_status(root, &again, "mc/ahead", "does-not-exist").is_err());
    assert!(branch_status(root, &wt, "main", "main").is_err());
    assert!(branch_status(&repo.dir, &again, "mc/ahead", "main").is_err());
}

#[test]
fn a_deleted_folder_uses_the_branch_git_recorded_for_it() {
    let repo = TempRepo::new();
    let root = &repo.root;
    // The chat still has mc/old saved, but its work moved to another branch.
    let wt = repo.add_worktree("mc/old", "main");
    git_checked(&wt, &["switch", "-c", "fix/real"]).unwrap();
    commit_file(&wt, "only_here.txt", "work\n", "unmerged");
    std::fs::remove_dir_all(&wt).unwrap();
    let status = branch_status(root, &wt, "mc/old", "main").unwrap();
    assert_eq!((status.branch.as_str(), status.ahead), ("fix/real", 1));

    // Landed and nothing staged: free to go while git still lists the folder.
    let landed = repo.add_worktree("mc/landed", "main");
    std::fs::remove_dir_all(&landed).unwrap();
    assert_eq!(branch_status(root, &landed, "mc/landed", "main").unwrap().ahead, 0);

    // Staged files outlive the folder, so they are not reported as nothing.
    let staged = repo.add_worktree("mc/staged", "main");
    std::fs::write(staged.join("staged.txt"), "work\n").unwrap();
    git_checked(&staged, &["add", "staged.txt"]).unwrap();
    std::fs::remove_dir_all(&staged).unwrap();
    let error = branch_status(root, &staged, "mc/staged", "main").unwrap_err();
    assert!(error.contains("staged changes"), "{error}");

    // Commits on no branch at all cannot be counted, so it refuses.
    let loose = repo.add_worktree("mc/loose", "main");
    git_checked(&loose, &["switch", "--detach"]).unwrap();
    std::fs::remove_dir_all(&loose).unwrap();
    assert!(branch_status(root, &loose, "mc/loose", "main").is_err());
}

#[test]
fn a_missing_parent_counts_only_beside_the_project() {
    let repo = TempRepo::new();
    let base = repo.root.parent().unwrap();
    assert!(folder_is_gone(&repo.root, &base.join("app-worktrees/chat")));
    // Anywhere else it is more likely an unmounted drive.
    assert!(!folder_is_gone(&repo.root, &base.join("drive/app-worktrees/chat")));
}
