use super::*;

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
