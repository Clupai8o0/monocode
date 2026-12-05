use super::*;

fn three_turns(f: &Fixture) {
    f.write(".gitignore", "*.log\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "first\nsecond\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    f.store.begin_turn("session", f.cwd(), "two").unwrap();
    f.write("b.txt", "shell file\n");
    f.write("c.sh", "#!/bin/sh\necho hello\n");
    #[cfg(unix)]
    set_file_mode(&f.repo.join("c.sh"), Some(0o755)).unwrap();
    f.write("keep.log", "ignored bytes\n");
    f.store.finish_turn("session", f.cwd(), "two").unwrap();
    f.store.begin_turn("session", f.cwd(), "three").unwrap();
    std::fs::remove_file(f.repo.join("a.txt")).unwrap();
    f.write("dir/d.txt", "third\n");
    f.store.finish_turn("session", f.cwd(), "three").unwrap();
}

fn assert_point(f: &Fixture, point: usize) {
    assert_eq!(
        std::fs::read(f.repo.join("delete.txt")).unwrap(),
        b"remove me\n"
    );
    if point == 3 {
        assert!(!f.repo.join("a.txt").exists());
    } else {
        assert_eq!(
            std::fs::read(f.repo.join("a.txt")).unwrap(),
            if point == 0 {
                b"original\n".as_slice()
            } else {
                b"first\nsecond\n".as_slice()
            }
        );
    }
    for (path, bytes) in [
        ("b.txt", "shell file\n"),
        ("c.sh", "#!/bin/sh\necho hello\n"),
    ] {
        if point >= 2 {
            assert_eq!(std::fs::read(f.repo.join(path)).unwrap(), bytes.as_bytes());
        } else {
            assert!(!f.repo.join(path).exists());
        }
    }
    #[cfg(unix)]
    if point >= 2 {
        assert_ne!(file_mode(&f.repo.join("c.sh")).unwrap() & 0o111, 0);
    }
    if point == 3 {
        assert_eq!(std::fs::read(f.repo.join("dir/d.txt")).unwrap(), b"third\n");
    } else {
        assert!(!f.repo.join("dir").exists());
    }
    assert_eq!(
        std::fs::read(f.repo.join("keep.log")).unwrap(),
        b"ignored bytes\n"
    );
}

#[test]
fn rewind_each_turn_and_undo_twice_restore_every_byte_mode_and_delete() {
    let f = Fixture::new();
    three_turns(&f);
    for (point, id) in ["one", "two", "three"].into_iter().enumerate() {
        let result = f.store.rewind("session", f.cwd(), id, false).unwrap();
        assert!(!result.head_moved);
        assert!(result.files.contains(&"a.txt".into()));
        assert_point(&f, point);
        let undo = f
            .store
            .rewind_undo("session", f.cwd(), &result.undo_id)
            .unwrap();
        assert_point(&f, 3);
        let redo = f
            .store
            .rewind_undo("session", f.cwd(), &undo.undo_id)
            .unwrap();
        assert_point(&f, point);
        f.store
            .rewind_undo("session", f.cwd(), &redo.undo_id)
            .unwrap();
        assert_point(&f, 3);
    }
    let refs = run_git(
        &f.repo,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/monocode/rewinds/",
        ],
    )
    .unwrap();
    assert!(!refs.is_empty());
    assert!(!String::from_utf8(refs).unwrap().contains("/before"));
}

#[test]
fn history_lists_all_shell_changes_and_immutable_diffs_after_reopening() {
    let f = Fixture::new();
    three_turns(&f);
    let store = CheckpointStore::new(f.dir.join("checkpoints"));
    let turns = store.turns("session").unwrap();
    // The first listing caches each finished turn's counts in its file.
    let saved = std::fs::read_to_string(
        f.dir.join("checkpoints/session/turns/one.json"),
    )
    .unwrap();
    assert!(saved.contains("\"stats\""), "{saved}");
    assert_eq!(
        turns
            .iter()
            .map(|turn| turn.turn_id.as_str())
            .collect::<Vec<_>>(),
        ["one", "two", "three"]
    );
    assert_eq!(
        turns
            .iter()
            .map(|turn| (turn.files, turn.additions, turn.deletions))
            .collect::<Vec<_>>(),
        [(1, 2, 1), (2, 3, 0), (2, 1, 2)]
    );
    assert!(turns.iter().all(|turn| turn.rewindable
        && !turn.active
        && turn.started_at.is_some()
        && turn.finished_at >= turn.started_at));
    assert_eq!(
        turns[0].cwd,
        path_to_js(&std::fs::canonicalize(&f.repo).unwrap())
    );
    for (id, paths) in [
        ("one", vec!["a.txt"]),
        ("two", vec!["b.txt", "c.sh"]),
        ("three", vec!["a.txt", "dir/d.txt"]),
    ] {
        let status = store.history_diff("session", id).unwrap();
        assert_eq!(
            status
                .files
                .iter()
                .map(|file| file.relative.as_str())
                .collect::<Vec<_>>(),
            paths
        );
        assert!(status.files.iter().all(|file| file.exact && !file.undoable));
    }
    let diff = store.history_file_diff("session", "one", "a.txt").unwrap();
    assert_eq!(
        (diff.original.as_str(), diff.current.as_str()),
        ("original\n", "first\nsecond\n")
    );
    store.keep("session", f.cwd(), None).unwrap();
    assert_eq!(
        store.history_diff("session", "three").unwrap().files.len(),
        2
    );
    store.rewind("session", f.cwd(), "one", false).unwrap();
    assert_point(&f, 0);
    assert_eq!(store.turns("session").unwrap(), turns);
}

#[test]
fn active_turns_are_listed_and_block_rewind_and_undo_across_the_repository() {
    let f = Fixture::new();
    three_turns(&f);
    let undo = f.store.rewind("session", f.cwd(), "three", false).unwrap();
    f.store.begin_turn("session", f.cwd(), "four").unwrap();
    let turns = f.store.turns("session").unwrap();
    assert_eq!(turns.len(), 4);
    assert!(turns[3].active && turns[3].rewindable);
    assert!(f
        .store
        .rewind("session", f.cwd(), "one", false)
        .unwrap_err()
        .contains("active turn"));
    assert!(f
        .store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .is_err());
    f.store.finish_turn("session", f.cwd(), "four").unwrap();
    let nested = f.repo.join("nested");
    std::fs::create_dir(&nested).unwrap();
    f.store
        .begin_turn("other", nested.to_str().unwrap(), "busy")
        .unwrap();
    assert!(f
        .store
        .rewind("session", f.cwd(), "one", false)
        .unwrap_err()
        .contains("another chat"));
    assert!(f
        .store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .is_err());
}

#[test]
fn head_moves_only_on_mc_branches_and_undo_survives_reopen() {
    for (branch, move_head, moves) in [
        ("mc/test", true, true),
        ("regular", true, false),
        ("mc/test", false, false),
    ] {
        let f = Fixture::new();
        run_git(&f.repo, &["checkout", "-b", branch]).unwrap();
        let before = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
        f.store.begin_turn("session", f.cwd(), "one").unwrap();
        f.write("a.txt", "committed\n");
        run_git(&f.repo, &["add", "."]).unwrap();
        run_git(&f.repo, &["commit", "-m", "second"]).unwrap();
        f.store.finish_turn("session", f.cwd(), "one").unwrap();
        let after = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
        let result = f
            .store
            .rewind("session", f.cwd(), "one", move_head)
            .unwrap();
        assert_eq!(result.head_moved, moves);
        assert_eq!(
            run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(),
            if moves { &before } else { &after }.clone()
        );
        assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"original\n");
        let reopened = CheckpointStore::new(f.dir.join("checkpoints"));
        let undone = reopened
            .rewind_undo("session", f.cwd(), &result.undo_id)
            .unwrap();
        assert_eq!(undone.head_moved, moves);
        assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), after);
        assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"committed\n");
    }
}

#[test]
fn invalid_ids_roots_and_failed_turns_are_refused_and_forget_removes_undo_points() {
    let f = Fixture::new();
    three_turns(&f);
    assert!(f.store.turns("../session").is_err());
    assert!(f.store.history_diff("session", "../one").is_err());
    assert!(f
        .store
        .history_file_diff("session", "one", "../a.txt")
        .is_err());
    assert!(f.store.rewind("../session", f.cwd(), "one", false).is_err());
    assert!(f.store.rewind("session", f.cwd(), "../one", false).is_err());
    assert!(f.store.rewind_undo("session", f.cwd(), "../undo").is_err());
    assert!(f
        .store
        .rewind("session", f.dir.to_str().unwrap(), "one", false)
        .is_err());
    let undo = f.store.rewind("session", f.cwd(), "one", false).unwrap();
    assert!(f
        .store
        .rewind_undo("session", f.dir.to_str().unwrap(), &undo.undo_id)
        .is_err());
    let path = f.dir.join("checkpoints/session/turns/two.json");
    let mut saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    saved["turn"]["error"] = "snapshot failed".into();
    std::fs::write(path, serde_json::to_vec(&saved).unwrap()).unwrap();
    assert!(!f.store.turns("session").unwrap()[1].rewindable);
    assert!(f.store.rewind("session", f.cwd(), "two", false).is_err());
    f.store.forget("session").unwrap();
    assert!(!f.dir.join("checkpoints/session").exists());
    for prefix in [
        "refs/monocode/checkpoints/session/",
        "refs/monocode/rewinds/session/",
    ] {
        assert!(run_git(&f.repo, &["for-each-ref", prefix])
            .unwrap()
            .is_empty());
    }
}

#[test]
fn legacy_turns_without_times_sort_after_timestamped_turns_by_mtime() {
    let f = Fixture::new();
    three_turns(&f);
    for (name, seconds) in [("one", 20), ("two", 10)] {
        let path = f.dir.join(format!("checkpoints/session/turns/{name}.json"));
        let mut saved: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        for field in ["startedAt", "finishedAt"] {
            saved["turn"].as_object_mut().unwrap().remove(field);
        }
        std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds))
            .unwrap();
    }
    let turns = f.store.turns("session").unwrap();
    assert_eq!(
        turns
            .iter()
            .map(|turn| turn.turn_id.as_str())
            .collect::<Vec<_>>(),
        ["three", "two", "one"]
    );
    assert_eq!(turns[1].started_at, None);
}

#[test]
fn historical_file_diffs_keep_size_and_binary_limits() {
    let f = Fixture::new();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("binary", "\0binary");
    f.write("large", &"a".repeat(MAX_TEXT_FILE_BYTES as usize + 1));
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let binary = f
        .store
        .history_file_diff("session", "one", "binary")
        .unwrap();
    assert!(binary.binary && binary.current.is_empty());
    let large = f
        .store
        .history_file_diff("session", "one", "large")
        .unwrap();
    assert!(large.too_large && large.current.is_empty());
}

#[test]
fn rewind_preserves_staged_content_when_head_is_not_moved() {
    let f = Fixture::new();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "staged\n");
    run_git(&f.repo, &["add", "a.txt"]).unwrap();
    f.write("a.txt", "unstaged\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    f.store.rewind("session", f.cwd(), "one", false).unwrap();
    assert_eq!(run_git(&f.repo, &["show", ":a.txt"]).unwrap(), b"staged\n");
}

#[test]
fn undo_snapshot_keeps_the_displaced_head_reachable() {
    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/test"]).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "committed\n");
    run_git(&f.repo, &["add", "."]).unwrap();
    run_git(&f.repo, &["commit", "-m", "second"]).unwrap();
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let head = String::from_utf8(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap()).unwrap();
    let result = f.store.rewind("session", f.cwd(), "one", true).unwrap();
    run_git(
        &f.repo,
        &[
            "merge-base",
            "--is-ancestor",
            head.trim(),
            &format!("refs/monocode/rewinds/session/{}", result.undo_id),
        ],
    )
    .unwrap();
}

#[test]
fn rewind_handles_file_directory_transitions_and_nested_empty_directories() {
    let f = Fixture::new();
    f.write("z", "before\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    std::fs::remove_file(f.repo.join("z")).unwrap();
    std::fs::create_dir_all(f.repo.join("z/empty/nested")).unwrap();
    f.write("a.txt", "after\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    f.store.rewind("session", f.cwd(), "one", false).unwrap();
    assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"original\n");
    assert_eq!(std::fs::read(f.repo.join("z")).unwrap(), b"before\n");

    f.store.begin_turn("session", f.cwd(), "two").unwrap();
    std::fs::remove_file(f.repo.join("z")).unwrap();
    f.write("z/nested/file", "directory bytes\n");
    f.store.finish_turn("session", f.cwd(), "two").unwrap();
    let undo = f.store.rewind("session", f.cwd(), "two", false).unwrap();
    assert_eq!(std::fs::read(f.repo.join("z")).unwrap(), b"before\n");
    f.store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .unwrap();
    assert_eq!(
        std::fs::read(f.repo.join("z/nested/file")).unwrap(),
        b"directory bytes\n"
    );
}

#[test]
fn rewind_refuses_to_overwrite_a_file_that_became_ignored() {
    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/test"]).unwrap();
    f.write("config.local", "old tracked bytes\n");
    run_git(&f.repo, &["add", "."]).unwrap();
    run_git(&f.repo, &["commit", "-m", "tracked config"]).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    run_git(&f.repo, &["rm", "config.local"]).unwrap();
    f.write(".gitignore", "config.local\n");
    run_git(&f.repo, &["add", "."]).unwrap();
    run_git(&f.repo, &["commit", "-m", "ignore config"]).unwrap();
    f.write("config.local", "private ignored bytes\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
    assert!(f.store.rewind("session", f.cwd(), "one", true).is_err());
    assert_eq!(
        std::fs::read(f.repo.join("config.local")).unwrap(),
        b"private ignored bytes\n"
    );
    assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
}

#[test]
fn rewind_refuses_to_create_an_ignored_file_that_undo_could_not_capture() {
    for (change_rules, recreate) in [(false, false), (true, false), (true, true)] {
        let f = Fixture::new();
        f.write(".gitignore", "config.local\n");
        f.write("config.local", "forced tracked bytes\n");
        run_git(&f.repo, &["add", "."]).unwrap();
        run_git(&f.repo, &["add", "-f", "config.local"]).unwrap();
        run_git(&f.repo, &["commit", "-m", "force tracked config"]).unwrap();
        f.store.begin_turn("session", f.cwd(), "one").unwrap();
        run_git(&f.repo, &["rm", "config.local"]).unwrap();
        if change_rules {
            f.write(".gitignore", "");
        }
        run_git(&f.repo, &["add", "."]).unwrap();
        run_git(&f.repo, &["commit", "-m", "remove config"]).unwrap();
        if recreate {
            // Identical bytes mean this path is absent from diff-tree, but the
            // restored ignore rules would still hide it from the next undo.
            f.write("config.local", "forced tracked bytes\n");
        }
        f.store.finish_turn("session", f.cwd(), "one").unwrap();
        assert!(f.store.rewind("session", f.cwd(), "one", false).is_err());
        assert_eq!(f.repo.join("config.local").exists(), recreate);
    }
}

#[test]
fn rewind_refuses_to_expose_private_files_by_removing_ignore_rules() {
    let f = Fixture::new();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write(".gitignore", ".env\n");
    f.write(".env", "private\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    assert!(f.store.rewind("session", f.cwd(), "one", false).is_err());
    assert_eq!(std::fs::read(f.repo.join(".env")).unwrap(), b"private\n");
    assert!(f.repo.join(".gitignore").exists());
}

#[test]
fn rewind_checks_ignored_leaves_when_a_child_rule_changes() {
    let f = Fixture::new();
    f.write(".gitignore", "private/*\n!private/keep.log\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write(".gitignore", "private/*\n");
    f.write("private/keep.log", "private\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    assert!(f.store.rewind("session", f.cwd(), "one", false).is_err());
    assert_eq!(
        std::fs::read(f.repo.join("private/keep.log")).unwrap(),
        b"private\n"
    );
}

#[test]
fn rewind_leaves_a_nested_ignored_file_alone_when_its_rules_stay_the_same() {
    let f = Fixture::new();
    f.write(".gitignore", "*.log\n");
    f.write("private/keep.log", "private\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "after\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let undo = f.store.rewind("session", f.cwd(), "one", false).unwrap();
    f.store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .unwrap();
    assert_eq!(
        std::fs::read(f.repo.join("private/keep.log")).unwrap(),
        b"private\n"
    );
}

#[test]
fn rewind_does_not_let_a_force_staged_file_hide_ignored_private_edits() {
    let f = Fixture::new();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write(".gitignore", ".env\n");
    f.write(".env", "placeholder\n");
    run_git(&f.repo, &["add", ".gitignore"]).unwrap();
    run_git(&f.repo, &["add", "-f", ".env"]).unwrap();
    f.write(".env", "unstaged private bytes\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    assert!(f.store.rewind("session", f.cwd(), "one", false).is_err());
    assert_eq!(
        std::fs::read(f.repo.join(".env")).unwrap(),
        b"unstaged private bytes\n"
    );
    assert_eq!(
        run_git(&f.repo, &["show", ":.env"]).unwrap(),
        b"placeholder\n"
    );
}

#[test]
fn rewind_refuses_to_make_an_ignored_private_file_tracked_by_moving_head() {
    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/test"]).unwrap();
    f.write(".gitignore", ".env\n");
    f.write(".env", "placeholder\n");
    run_git(&f.repo, &["add", "."]).unwrap();
    run_git(&f.repo, &["add", "-f", ".env"]).unwrap();
    run_git(&f.repo, &["commit", "-m", "force tracked env"]).unwrap();
    std::fs::remove_file(f.repo.join(".env")).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    run_git(&f.repo, &["rm", ".env"]).unwrap();
    run_git(&f.repo, &["commit", "-m", "stop tracking env"]).unwrap();
    f.write(".env", "private\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
    assert!(f.store.rewind("session", f.cwd(), "one", true).is_err());
    assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
    assert_eq!(std::fs::read(f.repo.join(".env")).unwrap(), b"private\n");
}

#[test]
fn nested_rewind_uses_live_ignore_rules_outside_its_scope() {
    let f = Fixture::new();
    f.write("sub/cache", "before\n");
    let root = f.repo.join("sub");
    let cwd = root.to_str().unwrap();
    f.store.begin_turn("session", cwd, "one").unwrap();
    std::fs::remove_file(root.join("cache")).unwrap();
    f.store.finish_turn("session", cwd, "one").unwrap();
    f.write(".gitignore", "sub/cache\n");
    assert!(f.store.rewind("session", cwd, "one", false).is_err());
    assert!(!root.join("cache").exists());
}

#[test]
fn rewind_respects_an_ignored_ignore_file_that_remains_on_disk() {
    let f = Fixture::new();
    f.write(".git/info/exclude", ".gitignore\n");
    f.write("cache", "before\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    std::fs::remove_file(f.repo.join("cache")).unwrap();
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    f.write(".gitignore", "cache\n");
    assert!(f.store.rewind("session", f.cwd(), "one", false).is_err());
    assert!(!f.repo.join("cache").exists());
}

#[cfg(unix)]
#[test]
fn rewind_restores_untracked_names_that_look_like_git_pathspecs() {
    let f = Fixture::new();
    for path in [":(glob)x", ":x", "tab\tname\n", " space .txt "] {
        f.write(path, "literal\n");
    }
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    for path in [":(glob)x", ":x", "tab\tname\n", " space .txt "] {
        std::fs::remove_file(f.repo.join(path)).unwrap();
    }
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    f.store.rewind("session", f.cwd(), "one", false).unwrap();
    for path in [":(glob)x", ":x", "tab\tname\n", " space .txt "] {
        assert_eq!(std::fs::read(f.repo.join(path)).unwrap(), b"literal\n");
    }
}

#[test]
fn rewind_refuses_gitlinks_before_changing_files_or_head() {
    let f = Fixture::new();
    let head = String::from_utf8(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap()).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    // A real nested repository is snapshotted as a gitlink by git add -A.
    let nested = f.repo.join("submodule");
    std::fs::create_dir(&nested).unwrap();
    run_git(&nested, &["init"]).unwrap();
    run_git(&nested, &["fetch", f.cwd(), head.trim()]).unwrap();
    run_git(&nested, &["checkout", "FETCH_HEAD"]).unwrap();
    f.write("a.txt", "after\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    assert!(f
        .store
        .rewind("session", f.cwd(), "one", true)
        .unwrap_err()
        .contains("submodule"));
    assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"after\n");
    assert!(nested.join(".git").exists());
}

#[cfg(unix)]
#[test]
fn rewind_restores_symlink_blobs_without_writing_through_them() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    symlink("a.txt", f.repo.join("link")).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    std::fs::remove_file(f.repo.join("link")).unwrap();
    f.write("link", "ordinary file\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let undo = f.store.rewind("session", f.cwd(), "one", false).unwrap();
    assert_eq!(
        std::fs::read_link(f.repo.join("link")).unwrap(),
        PathBuf::from("a.txt")
    );
    f.store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .unwrap();
    assert_eq!(
        std::fs::read(f.repo.join("link")).unwrap(),
        b"ordinary file\n"
    );
    assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"original\n");
}

#[cfg(unix)]
#[test]
fn rewind_refuses_symlinked_parent_and_preserves_ignored_directory_children() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    f.write("dir/file", "before\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("dir/file", "after\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    std::fs::remove_dir_all(f.repo.join("dir")).unwrap();
    let outside = f.dir.join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("file"), "safe\n").unwrap();
    symlink(&outside, f.repo.join("dir")).unwrap();
    assert!(f.store.rewind("session", f.cwd(), "one", false).is_err());
    assert_eq!(std::fs::read(outside.join("file")).unwrap(), b"safe\n");
    std::fs::remove_file(f.repo.join("dir")).unwrap();
    f.write(".gitignore", "*.log\n");
    f.write("a.txt", "now a directory next turn\n");
    f.store.begin_turn("second", f.cwd(), "one").unwrap();
    std::fs::remove_file(f.repo.join("a.txt")).unwrap();
    f.write("a.txt/keep.log", "ignored\n");
    f.store.finish_turn("second", f.cwd(), "one").unwrap();
    assert!(f.store.rewind("second", f.cwd(), "one", false).is_err());
    assert_eq!(
        std::fs::read(f.repo.join("a.txt/keep.log")).unwrap(),
        b"ignored\n"
    );
}

#[test]
fn turns_from_a_removed_worktree_stay_listed_but_cannot_be_read_or_rewound() {
    let f = Fixture::new();
    three_turns(&f);
    let before = f.store.turns("session").unwrap();
    std::fs::rename(&f.repo, f.dir.join("moved")).unwrap();
    let after = f.store.turns("session").unwrap();
    assert_eq!(after.len(), 3);
    for (old, new) in before.iter().zip(&after) {
        assert_eq!(old.files, new.files);
        assert_eq!(old.additions, new.additions);
        assert!(!new.rewindable);
    }
    assert!(f
        .store
        .history_diff("session", "two")
        .unwrap_err()
        .contains("removed"));
    assert!(f
        .store
        .history_file_diff("session", "two", "b.txt")
        .unwrap_err()
        .contains("removed"));
}
