use super::*;

#[test]
fn continued_turn_history_and_rewind_preserve_the_interrupted_turn() {
    for committed in [false, true] {
        let f = Fixture::new();
        run_git(&f.repo, &["checkout", "-b", "mc/continued"]).unwrap();
        f.store.begin_turn("session", f.cwd(), "first").unwrap();
        f.write("a.txt", "interrupted turn\n");
        if committed {
            run_git(&f.repo, &["add", "a.txt"]).unwrap();
            run_git(&f.repo, &["commit", "-m", "interrupted turn"]).unwrap();
        }
        let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
        let reopened = CheckpointStore::new(f.dir.join("checkpoints"));
        reopened.begin_turn("session", f.cwd(), "second").unwrap();
        f.write("b.txt", "continued turn\n");
        if committed {
            run_git(&f.repo, &["add", "b.txt"]).unwrap();
            run_git(&f.repo, &["commit", "-m", "continued turn"]).unwrap();
        }
        reopened.finish_turn("session", f.cwd(), "second").unwrap();

        let diff = reopened.history_diff("session", "second").unwrap();
        assert_eq!(
            diff.files
                .iter()
                .map(|file| file.relative.as_str())
                .collect::<Vec<_>>(),
            ["b.txt"]
        );
        let file = reopened
            .history_file_diff("session", "second", "b.txt")
            .unwrap();
        assert_eq!(file.original, "");
        assert_eq!(file.current, "continued turn\n");
        assert!(reopened
            .history_file_diff("session", "second", "a.txt")
            .is_err());
        let turns = reopened.turns("session").unwrap();
        let second = turns.iter().find(|turn| turn.turn_id == "second").unwrap();
        assert_eq!(
            (second.files, second.additions, second.deletions),
            (1, 1, 0)
        );

        reopened.rewind("session", f.cwd(), "second", true).unwrap();
        assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
        assert_eq!(
            std::fs::read(f.repo.join("a.txt")).unwrap(),
            b"interrupted turn\n"
        );
        assert!(!f.repo.join("b.txt").exists());
    }

    for missing in [false, true] {
        let f = Fixture::new();
        f.store.begin_turn("session", f.cwd(), "first").unwrap();
        f.write("a.txt", "interrupted turn\n");
        f.store.begin_turn("session", f.cwd(), "second").unwrap();
        f.write("b.txt", "continued turn\n");
        f.store.finish_turn("session", f.cwd(), "second").unwrap();
        let path = f.dir.join("checkpoints/session/turns/first.json");
        if missing {
            std::fs::remove_file(path).unwrap();
        } else {
            let mut saved: SavedTurn = read_json(&path).unwrap();
            saved.turn.after = None;
            write_json(&path, &saved).unwrap();
        }
        // Older or incomplete metadata retains the saved B.before fallback.
        assert_eq!(
            f.store
                .history_diff("session", "second")
                .unwrap()
                .files
                .len(),
            2
        );
        let turns = f.store.turns("session").unwrap();
        assert_eq!(
            turns
                .iter()
                .find(|turn| turn.turn_id == "second")
                .unwrap()
                .files,
            2
        );
        f.store.rewind("session", f.cwd(), "second", false).unwrap();
        assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"original\n");
        assert!(!f.repo.join("b.txt").exists());
    }
}

#[cfg(unix)]
#[test]
fn failed_rewind_rolls_back_partial_file_writes_index_and_head() {
    use std::os::unix::fs::PermissionsExt;

    struct LockedDirectory(PathBuf);
    impl Drop for LockedDirectory {
        fn drop(&mut self) {
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
        }
    }

    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/rollback"]).unwrap();
    f.write("!-locked/restore.txt", "before\n");
    f.write("empty", "before\n");
    f.write("!-locked/keep.txt", "keep directory nonempty\n");
    f.write("private/file.txt", "before\n");
    std::fs::set_permissions(
        f.repo.join("private"),
        std::fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    f.write(".gitignore", "# before\nsecret.env\n");
    f.write(
        ".gitattributes",
        "a.txt text eol=lf\nfiltered.txt filter=broken\n",
    );
    run_git(&f.repo, &["config", "filter.broken.clean", "cat"]).unwrap();
    run_git(&f.repo, &["config", "filter.broken.smudge", "false"]).unwrap();
    run_git(&f.repo, &["config", "filter.broken.required", "true"]).unwrap();
    f.write("secret.env", "private bytes\n");
    run_git(&f.repo, &["add", "."]).unwrap();
    run_git(&f.repo, &["commit", "-m", "before"]).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "committed\n");
    run_git(&f.repo, &["rm", "!-locked/restore.txt"]).unwrap();
    run_git(&f.repo, &["rm", "empty"]).unwrap();
    std::fs::create_dir(f.repo.join("empty")).unwrap();
    std::fs::set_permissions(f.repo.join("empty"), std::fs::Permissions::from_mode(0o700)).unwrap();
    f.write(".gitignore", "# after\nsecret.env\n");
    run_git(&f.repo, &["add", "."]).unwrap();
    run_git(&f.repo, &["commit", "-m", "after"]).unwrap();
    f.write("a.txt", "staged only\n");
    run_git(&f.repo, &["add", "a.txt"]).unwrap();
    f.write("a.txt", "unstaged bytes\r\n");
    std::fs::set_permissions(f.repo.join("a.txt"), std::fs::Permissions::from_mode(0o600)).unwrap();
    f.write("untracked.txt", "untracked bytes\n");
    f.write("private/file.txt", "private rollback bytes\n");
    f.write("filtered.txt", "unavailable smudge filter\n");
    f.write("intent.txt", "intent to add\n");
    run_git(&f.repo, &["add", "-N", "intent.txt"]).unwrap();
    run_git(
        &f.repo,
        &["update-index", "--assume-unchanged", "delete.txt"],
    )
    .unwrap();
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
    let index = run_git(&f.repo, &["write-tree"]).unwrap();
    let status = run_git(&f.repo, &["status", "--porcelain=v1", "-z"]).unwrap();
    let index_bytes = std::fs::read(f.repo.join(".git/index")).unwrap();
    let locked = LockedDirectory(f.repo.join("!-locked"));
    std::fs::set_permissions(&locked.0, std::fs::Permissions::from_mode(0o555)).unwrap();
    // Root can bypass mode bits; this regression needs enforced permissions.
    let probe = locked.0.join("probe");
    if std::fs::write(&probe, "probe").is_ok() {
        std::fs::remove_file(probe).unwrap();
        return;
    }

    let error = f.store.rewind("session", f.cwd(), "one", true).unwrap_err();
    assert!(error.starts_with("Could not rewind:"), "{error}");
    assert!(error.ends_with(". Nothing was changed."), "{error}");
    assert_eq!(
        std::fs::read(f.repo.join(".git/index")).unwrap(),
        index_bytes
    );
    assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
    assert_eq!(run_git(&f.repo, &["write-tree"]).unwrap(), index);
    assert_eq!(
        run_git(&f.repo, &["status", "--porcelain=v1", "-z"]).unwrap(),
        status
    );
    assert_eq!(
        std::fs::read(f.repo.join("a.txt")).unwrap(),
        b"unstaged bytes\r\n"
    );
    assert_eq!(
        std::fs::metadata(f.repo.join("a.txt"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(
        std::fs::read(f.repo.join(".gitignore")).unwrap(),
        b"# after\nsecret.env\n"
    );
    assert_eq!(
        std::fs::read(f.repo.join("private/file.txt")).unwrap(),
        b"private rollback bytes\n"
    );
    assert_eq!(
        std::fs::metadata(f.repo.join("private"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
    assert_eq!(
        std::fs::read(f.repo.join("filtered.txt")).unwrap(),
        b"unavailable smudge filter\n"
    );
    assert_eq!(
        std::fs::read(f.repo.join("secret.env")).unwrap(),
        b"private bytes\n"
    );
    assert_eq!(
        std::fs::read(f.repo.join("intent.txt")).unwrap(),
        b"intent to add\n"
    );
    assert_eq!(
        std::fs::read(f.repo.join("untracked.txt")).unwrap(),
        b"untracked bytes\n"
    );
    assert_eq!(
        std::fs::read(locked.0.join("keep.txt")).unwrap(),
        b"keep directory nonempty\n"
    );
    assert!(!locked.0.join("restore.txt").exists());
    assert!(f.repo.join("empty").is_dir());
    assert_eq!(
        std::fs::metadata(f.repo.join("empty"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
}
