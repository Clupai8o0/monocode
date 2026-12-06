use super::*;

#[test]
fn undo_without_head_movement_keeps_later_commits_and_legacy_undo_is_files_only() {
    for legacy in [false, true] {
        let f = Fixture::new();
        run_git(&f.repo, &["checkout", "-b", "mc/test"]).unwrap();
        f.store.begin_turn("session", f.cwd(), "one").unwrap();
        f.write("a.txt", "after\n");
        f.store.finish_turn("session", f.cwd(), "one").unwrap();
        let undo = f.store.rewind("session", f.cwd(), "one", false).unwrap();
        if legacy {
            let path = f
                .dir
                .join(format!("checkpoints/session/rewinds/{}.json", undo.undo_id));
            let mut point: serde_json::Value =
                serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            for key in ["headMoved", "branch", "indexTree"] {
                point.as_object_mut().unwrap().remove(key);
            }
            std::fs::write(path, serde_json::to_vec(&point).unwrap()).unwrap();
        }
        f.write("later.txt", "later commit\n");
        run_git(&f.repo, &["add", "later.txt"]).unwrap();
        run_git(&f.repo, &["commit", "-m", "later"]).unwrap();
        let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
        let undone = CheckpointStore::new(f.dir.join("checkpoints"))
            .rewind_undo("session", f.cwd(), &undo.undo_id)
            .unwrap();
        assert!(!undone.head_moved);
        assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
        assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"after\n");
    }
}

#[test]
fn undo_after_branch_switch_restores_files_without_moving_new_branch() {
    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/original"]).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "committed\n");
    run_git(&f.repo, &["add", "a.txt"]).unwrap();
    run_git(&f.repo, &["commit", "-m", "turn"]).unwrap();
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let undo = f.store.rewind("session", f.cwd(), "one", true).unwrap();
    assert!(undo.head_moved);
    run_git(&f.repo, &["checkout", "-b", "mc/other"]).unwrap();
    let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
    let undone = f
        .store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .unwrap();
    assert!(!undone.head_moved);
    assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
    assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), b"committed\n");
}

#[test]
fn undo_restores_staged_only_bytes_and_pins_index_tree_across_gc() {
    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/test"]).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "committed\n");
    run_git(&f.repo, &["add", "a.txt"]).unwrap();
    run_git(&f.repo, &["commit", "-m", "turn"]).unwrap();
    f.write("a.txt", "staged only\n");
    f.write("new.txt", "staged new\n");
    run_git(&f.repo, &["add", "a.txt", "new.txt"]).unwrap();
    run_git(&f.repo, &["rm", "delete.txt"]).unwrap();
    let index = run_git(&f.repo, &["write-tree"]).unwrap();
    f.write("a.txt", "working bytes\n");
    std::fs::remove_file(f.repo.join("new.txt")).unwrap();
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let undo = f.store.rewind("session", f.cwd(), "one", true).unwrap();
    assert!(undo.head_moved);
    run_git(&f.repo, &["reflog", "expire", "--expire=now", "--all"]).unwrap();
    run_git(&f.repo, &["gc", "--prune=now"]).unwrap();
    let undone = CheckpointStore::new(f.dir.join("checkpoints"))
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .unwrap();
    assert!(undone.head_moved);
    assert_eq!(run_git(&f.repo, &["write-tree"]).unwrap(), index);
    assert_eq!(
        run_git(&f.repo, &["show", ":a.txt"]).unwrap(),
        b"staged only\n"
    );
    assert_eq!(
        std::fs::read(f.repo.join("a.txt")).unwrap(),
        b"working bytes\n"
    );
    assert!(!f.repo.join("new.txt").exists());
    assert!(!f.repo.join("delete.txt").exists());
}

#[test]
fn rewind_with_unmerged_index_is_refused_without_changing_files_or_head() {
    let f = Fixture::new();
    run_git(&f.repo, &["checkout", "-b", "mc/test"]).unwrap();
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write("a.txt", "chat\n");
    run_git(&f.repo, &["add", "a.txt"]).unwrap();
    run_git(&f.repo, &["commit", "-m", "chat"]).unwrap();
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    run_git(&f.repo, &["checkout", "-b", "conflict", "HEAD~1"]).unwrap();
    f.write("a.txt", "conflicting\n");
    run_git(&f.repo, &["add", "a.txt"]).unwrap();
    run_git(&f.repo, &["commit", "-m", "conflict"]).unwrap();
    run_git(&f.repo, &["checkout", "mc/test"]).unwrap();
    assert!(run_git(&f.repo, &["merge", "conflict"]).is_err());
    let index = run_git(&f.repo, &["ls-files", "--stage"]).unwrap();
    let head = run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap();
    let bytes = std::fs::read(f.repo.join("a.txt")).unwrap();
    let error = f.store.rewind("session", f.cwd(), "one", true).unwrap_err();
    assert!(error.contains("unmerged"), "{error}");
    assert_eq!(run_git(&f.repo, &["ls-files", "--stage"]).unwrap(), index);
    assert_eq!(run_git(&f.repo, &["rev-parse", "HEAD"]).unwrap(), head);
    assert_eq!(std::fs::read(f.repo.join("a.txt")).unwrap(), bytes);
}

#[cfg(unix)]
#[test]
fn rewind_and_undo_restore_smudged_working_bytes_in_nested_project() {
    for nested in [false, true] {
        let f = Fixture::new();
        f.write(
            ".gitattributes",
            if nested {
                "sub/*.txt filter=upper\n"
            } else {
                "*.txt filter=upper\n"
            },
        );
        run_git(&f.repo, &["config", "filter.upper.clean", "tr a-z A-Z"]).unwrap();
        run_git(&f.repo, &["config", "filter.upper.smudge", "tr A-Z a-z"]).unwrap();
        let relative = if nested {
            "sub/filtered.txt"
        } else {
            "filtered.txt"
        };
        f.write(relative, "before bytes\n");
        let root = if nested {
            f.repo.join("sub")
        } else {
            f.repo.clone()
        };
        let cwd = root.to_str().unwrap();
        f.store.begin_turn("session", cwd, "one").unwrap();
        f.write(relative, "after bytes\n");
        f.store.finish_turn("session", cwd, "one").unwrap();
        let undo = f.store.rewind("session", cwd, "one", false).unwrap();
        assert_eq!(
            std::fs::read(f.repo.join(relative)).unwrap(),
            b"before bytes\n"
        );
        f.store.rewind_undo("session", cwd, &undo.undo_id).unwrap();
        assert_eq!(
            std::fs::read(f.repo.join(relative)).unwrap(),
            b"after bytes\n"
        );
    }
}

#[cfg(unix)]
#[test]
fn rewind_and_undo_use_saved_attributes_when_filter_rules_change() {
    let f = Fixture::new();
    f.write(".gitattributes", "*.txt filter=upper\n");
    run_git(&f.repo, &["config", "filter.upper.clean", "tr a-z A-Z"]).unwrap();
    run_git(&f.repo, &["config", "filter.upper.smudge", "tr A-Z a-z"]).unwrap();
    f.write("a.txt", "before bytes\n");
    f.store.begin_turn("session", f.cwd(), "one").unwrap();
    f.write(".gitattributes", "*.txt -filter\n");
    f.write("a.txt", "After Bytes\n");
    f.store.finish_turn("session", f.cwd(), "one").unwrap();
    let undo = f.store.rewind("session", f.cwd(), "one", false).unwrap();
    assert_eq!(
        std::fs::read(f.repo.join("a.txt")).unwrap(),
        b"before bytes\n"
    );
    f.store
        .rewind_undo("session", f.cwd(), &undo.undo_id)
        .unwrap();
    assert_eq!(
        std::fs::read(f.repo.join("a.txt")).unwrap(),
        b"After Bytes\n"
    );
}

#[cfg(unix)]
#[test]
fn rewind_and_undo_keep_live_ignored_attribute_rules() {
    for dir in ["", "dir/"] {
        let f = Fixture::new();
        f.write(".gitignore", ".gitattributes\n");
        let attributes = format!("{dir}.gitattributes");
        let path = format!("{dir}filtered.txt");
        f.write(&attributes, "*.txt filter=upper\n");
        run_git(&f.repo, &["config", "filter.upper.clean", "tr a-z A-Z"]).unwrap();
        run_git(&f.repo, &["config", "filter.upper.smudge", "tr A-Z a-z"]).unwrap();
        f.write(&path, "before bytes\n");
        f.store.begin_turn("session", f.cwd(), "one").unwrap();
        f.write(&path, "after bytes\n");
        f.store.finish_turn("session", f.cwd(), "one").unwrap();
        let undo = f.store.rewind("session", f.cwd(), "one", false).unwrap();
        assert_eq!(
            std::fs::read(f.repo.join(&path)).unwrap(),
            b"before bytes\n"
        );
        f.store
            .rewind_undo("session", f.cwd(), &undo.undo_id)
            .unwrap();
        assert_eq!(std::fs::read(f.repo.join(&path)).unwrap(), b"after bytes\n");
        assert_eq!(
            std::fs::read(f.repo.join(attributes)).unwrap(),
            b"*.txt filter=upper\n"
        );
    }
}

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
    let saved = std::fs::read_to_string(f.dir.join("checkpoints/session/turns/one.json")).unwrap();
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

#[path = "history_restore_tests.rs"]
mod existing_tests;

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
