use super::*;
use crate::fs::git_checked;
use std::fs;
use std::path::PathBuf;

struct Repo {
    _dir: tempfile::TempDir,
    root: PathBuf,
    path: PathBuf,
    store: SessionStore,
}

impl Repo {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main");
        let path = dir.path().join("chat folder");
        fs::create_dir(&root).unwrap();
        git_checked(&root, &["init", "-b", "main"]).unwrap();
        git_checked(&root, &["config", "user.name", "Test"]).unwrap();
        git_checked(&root, &["config", "user.email", "test@example.com"]).unwrap();
        git_checked(&root, &["config", "commit.gpgsign", "false"]).unwrap();
        fs::write(root.join("tracked"), "original").unwrap();
        fs::write(
            root.join(".gitignore"),
            ".env\nnotes/\nnode_modules/\ntarget/\n*.pyc\n*.tsbuildinfo\nlink\n",
        )
        .unwrap();
        git_checked(&root, &["add", "."]).unwrap();
        git_checked(&root, &["commit", "-m", "initial"]).unwrap();
        git_checked(
            &root,
            &["worktree", "add", "-b", "topic", "--", &path_to_js(&path)],
        )
        .unwrap();
        Self {
            _dir: dir,
            root,
            path,
            store: SessionStore::open_in_memory().unwrap(),
        }
    }

    fn removal(&self) -> Removal<'_> {
        Removal {
            root: &self.root,
            path: &self.path,
            merge_target: None,
            except_session_ids: &[],
        }
    }

    fn check(&self) -> RemovalCheck {
        self.removal()
            .check(&self.store, |_| false)
            .map(drop)
            .into()
    }

    fn remove(&self) -> Result<WorktreeRemoval, String> {
        self.removal().remove(&self.store, |_| false)
    }

    fn restore(&self) -> Result<Worktree, String> {
        restore(&self.store, &self.root, &self.path, "topic")
    }

    fn refused(&self, reason: &str) {
        let check = self.check();
        assert!(!check.removable);
        assert_eq!(check.reason.as_deref(), Some(reason));
    }

    fn session(&self, id: &str, archived: bool) {
        self.store
            .lock_conn()
            .unwrap()
            .execute(
                "INSERT INTO sessions (id, cwd, worktree_cwd, archived, harness, model,
                runtime_mode, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'codex', 'test', 'supervised', 'Test', 10, 20)",
                rusqlite::params![id, path_to_js(&self.root), path_to_js(&self.path), archived],
            )
            .unwrap();
    }

    fn removed_sessions(&self) -> i64 {
        self.store
            .lock_conn()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE worktree_removed = 1",
                [],
                |row| row.get(0),
            )
            .unwrap()
    }
}

#[test]
fn refuses_the_main_checkout() {
    let mut repo = Repo::new();
    repo.path = repo.root.clone();
    repo.refused("main checkout");
}

#[test]
fn refuses_a_worktree_of_another_project() {
    let mut repo = Repo::new();
    let other = Repo::new();
    repo.path = other.path.clone();
    repo.refused("not a worktree of this project");
}

#[test]
fn locked_precedes_dirty() {
    let repo = Repo::new();
    git_checked(
        &repo.root,
        &["worktree", "lock", "--", &path_to_js(&repo.path)],
    )
    .unwrap();
    fs::write(repo.path.join("tracked"), "edited").unwrap();
    repo.refused("locked");
}

#[test]
fn refuses_operations_in_the_linked_git_directory() {
    let repo = Repo::new();
    let dir = git(&repo.path, &["rev-parse", "--absolute-git-dir"]).unwrap();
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
        let file = Path::new(dir.trim_end()).join(marker);
        fs::write(&file, "").unwrap();
        repo.refused("a merge or rebase is in progress");
        fs::remove_file(file).unwrap();
    }
}

#[test]
fn counts_edits_untracked_files_and_a_rename_once_before_ignored_files() {
    let repo = Repo::new();
    git_checked(&repo.path, &["config", "status.renames", "true"]).unwrap();
    git_checked(&repo.path, &["mv", "tracked", "renamed"]).unwrap();
    fs::write(repo.path.join(".gitignore"), ".env\n").unwrap();
    fs::write(repo.path.join(".env"), "private").unwrap();
    fs::write(repo.path.join("new file"), "draft").unwrap();
    repo.refused("3 uncommitted files");
}

#[test]
fn refuses_files_hidden_from_git_status() {
    let repo = Repo::new();
    git_checked(
        &repo.path,
        &["update-index", "--assume-unchanged", "tracked"],
    )
    .unwrap();
    fs::write(repo.path.join("tracked"), "hidden edit").unwrap();
    repo.refused("could not check: Git skips some tracked files");
    assert!(repo.remove().is_err());
    assert_eq!(
        fs::read_to_string(repo.path.join("tracked")).unwrap(),
        "hidden edit"
    );
}

#[test]
fn refuses_ignored_files_except_known_build_output() {
    let repo = Repo::new();
    for name in ["notes", "node_modules", "target"] {
        fs::create_dir(repo.path.join(name)).unwrap();
        fs::write(repo.path.join(name).join("data"), "keep?").unwrap();
    }
    fs::write(repo.path.join("target/CACHEDIR.TAG"), "cache").unwrap();
    fs::write(repo.path.join(".env"), "private").unwrap();
    fs::write(repo.path.join("output.pyc"), "cache").unwrap();
    fs::write(repo.path.join("app.tsbuildinfo"), "cache").unwrap();
    repo.refused("ignored files worth keeping: .env, notes/");
    fs::remove_file(repo.path.join("notes/data")).unwrap();
    fs::remove_file(repo.path.join(".env")).unwrap();
    assert!(repo.check().removable);
    fs::remove_file(repo.path.join("target/CACHEDIR.TAG")).unwrap();
    repo.refused("ignored files worth keeping: target/");
}

#[test]
fn refuses_unmerged_commits_and_honours_an_explicit_target() {
    let repo = Repo::new();
    git_checked(&repo.path, &["commit", "--allow-empty", "-m", "on topic"]).unwrap();
    repo.refused("branch not merged into main");
    git_checked(&repo.path, &["branch", "integration"]).unwrap();
    let mut removal = repo.removal();
    removal.merge_target = Some("integration");
    assert!(removal.check(&repo.store, |_| false).is_ok());
    removal.merge_target = Some("gone");
    assert!(removal
        .check(&repo.store, |_| false)
        .err()
        .unwrap()
        .starts_with("could not check: "));
}

#[test]
fn refuses_detached_head() {
    let repo = Repo::new();
    git_checked(&repo.path, &["switch", "--detach"]).unwrap();
    repo.refused("no branch");
}

#[test]
fn refuses_an_app_process_using_the_folder() {
    let repo = Repo::new();
    let check: RemovalCheck = repo
        .removal()
        .check(&repo.store, |p| p == repo.path)
        .map(drop)
        .into();
    assert!(!check.removable);
    assert_eq!(
        check.reason.as_deref(),
        Some("a terminal or agent is using it")
    );
}

#[test]
fn refuses_other_open_chats_but_keeps_archived_and_excepted_sessions() {
    let repo = Repo::new();
    repo.session("other", false);
    repo.session("archived", true);
    repo.refused("another open chat uses it");
    assert_eq!(repo.remove().err().unwrap(), "another open chat uses it");
    assert!(repo.path.is_dir());
    let except = vec!["other".to_string()];
    let mut removal = repo.removal();
    removal.except_session_ids = &except;
    removal.remove(&repo.store, |_| false).unwrap();
    assert_eq!(repo.removed_sessions(), 2);
}

#[test]
fn git_errors_fail_closed_and_leave_the_folder() {
    let repo = Repo::new();
    let dir = git(&repo.path, &["rev-parse", "--absolute-git-dir"]).unwrap();
    fs::write(Path::new(dir.trim_end()).join("index"), "broken").unwrap();
    let check = repo.check();
    assert!(!check.removable);
    assert!(check.reason.unwrap().starts_with("could not check: "));
    assert!(repo.remove().is_err());
    assert!(repo.path.join("tracked").exists());
}

#[test]
fn a_clean_merged_worktree_can_be_removed_and_the_branch_stays() {
    let repo = Repo::new();
    let check = repo.check();
    assert!(check.removable, "{:?}", check.reason);
    assert!(check.reason.is_none());
    let result = serde_json::to_value(repo.remove().unwrap()).unwrap();
    assert_eq!(result["sessionIds"], serde_json::json!([]));
    assert!(!repo.path.exists());
    git_checked(&repo.root, &["show-ref", "--verify", "refs/heads/topic"]).unwrap();
}

#[test]
fn removal_rechecks_after_preview_and_keeps_a_dirty_folder() {
    let repo = Repo::new();
    assert!(repo.check().removable);
    fs::write(repo.path.join("draft"), "do not lose").unwrap();
    assert_eq!(repo.remove().err().unwrap(), "1 uncommitted file");
    assert_eq!(
        fs::read_to_string(repo.path.join("draft")).unwrap(),
        "do not lose"
    );
}

#[test]
fn removal_respects_an_in_flight_spawn() {
    let repo = Repo::new();
    let _spawn = crate::worktree_lifecycle::reserve_spawn(&repo.path).unwrap();
    assert!(repo.remove().is_err());
    assert!(repo.path.is_dir());
}

#[cfg(unix)]
#[test]
fn removal_refuses_a_path_redirected_after_the_git_checks() {
    use std::os::unix::fs::symlink;
    let repo = Repo::new();
    let other = repo.root.with_file_name("other");
    git_checked(
        &repo.root,
        &["worktree", "add", "-b", "other", "--", &path_to_js(&other)],
    )
    .unwrap();
    fs::write(other.join(".env"), "private").unwrap();
    let alias = repo.root.with_file_name("alias");
    symlink(&repo.path, &alias).unwrap();
    let mut removal = repo.removal();
    removal.path = &alias;
    let result = removal.remove(&repo.store, |_| {
        fs::remove_file(&alias).unwrap();
        symlink(&other, &alias).unwrap();
        false
    });
    assert!(result.is_err());
    assert!(repo.path.is_dir());
    assert_eq!(fs::read_to_string(other.join(".env")).unwrap(), "private");
}

#[test]
fn restore_leaves_separately_removed_nested_chats_alone() {
    let repo = Repo::new();
    repo.session("outer", true);
    repo.session("nested", true);
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET worktree_cwd = ?1, worktree_removed = 1 WHERE id = 'nested'",
            [path_to_js(&repo.path.join("nested"))],
        )
        .unwrap();
    repo.remove().unwrap();
    let tree = repo.restore().unwrap();
    assert_eq!(tree.session_ids, ["outer"]);
    assert_eq!(repo.removed_sessions(), 1);
}

#[test]
fn restore_recreates_the_folder_and_reattaches_its_sessions() {
    let repo = Repo::new();
    repo.session("archived", true);
    repo.remove().unwrap();
    assert_eq!(repo.removed_sessions(), 1);
    let path = path_to_js(&repo.path);
    let sizes = tauri::async_runtime::block_on(worktree_sizes(vec![path.clone()])).unwrap();
    assert!(sizes[0].bytes.is_none());
    let tree = repo.restore().unwrap();
    let sizes = tauri::async_runtime::block_on(worktree_sizes(vec![path])).unwrap();
    assert!(sizes[0].bytes.unwrap() > 0);
    assert_eq!(tree.branch.as_deref(), Some("topic"));
    assert!(same_path(Path::new(&tree.path), &repo.path));
    assert_eq!(
        fs::read_to_string(repo.path.join("tracked")).unwrap(),
        "original"
    );
    assert_eq!(repo.removed_sessions(), 0);
}

#[test]
fn restore_accepts_an_empty_folder() {
    let repo = Repo::new();
    repo.remove().unwrap();
    fs::create_dir(&repo.path).unwrap();
    repo.restore().unwrap();
    assert!(repo.path.join("tracked").exists());
}

#[test]
fn restore_does_not_touch_a_nonempty_folder() {
    let repo = Repo::new();
    repo.remove().unwrap();
    fs::create_dir(&repo.path).unwrap();
    fs::write(repo.path.join("existing"), "keep").unwrap();
    assert!(repo.restore().is_err());
    assert_eq!(
        fs::read_to_string(repo.path.join("existing")).unwrap(),
        "keep"
    );
    assert!(!repo.path.join(".git").exists());
}

#[test]
fn restore_requires_an_existing_free_local_branch() {
    let repo = Repo::new();
    repo.remove().unwrap();
    git_checked(&repo.root, &["switch", "topic"]).unwrap();
    assert!(repo.restore().is_err());
    git_checked(&repo.root, &["branch", "-m", "renamed"]).unwrap();
    git_checked(&repo.root, &["tag", "topic"]).unwrap();
    assert!(repo.restore().is_err());
    assert!(!repo.path.exists());
}

#[test]
fn sizes_are_ordered_and_distinguish_errors_from_allocated_bytes() {
    let repo = Repo::new();
    let path = path_to_js(&repo.path);
    let missing = path_to_js(&repo.path.join("missing"));
    let sizes = tauri::async_runtime::block_on(worktree_sizes(vec![missing.clone(), path.clone()]))
        .unwrap();
    assert_eq!(sizes[0].path, missing);
    assert!(sizes[0].bytes.is_none());
    assert!(sizes[0].error.is_some());
    assert_eq!(sizes[1].path, path);
    assert!(sizes[1].bytes.unwrap() > 0);
    assert!(sizes[1].error.is_none());
    fs::write(repo.path.join("large"), vec![1u8; 1024 * 1024]).unwrap();
    let cached = tauri::async_runtime::block_on(worktree_sizes(vec![path])).unwrap();
    assert_eq!(cached[0].bytes, sizes[1].bytes);
}

#[cfg(unix)]
#[test]
fn ignores_symlink_targets_in_status_and_allocated_size() {
    use std::os::unix::fs::{symlink, MetadataExt};
    let repo = Repo::new();
    let link = repo.path.join("link");
    symlink(&repo.root, &link).unwrap();
    assert!(repo.check().removable);
    let sizes = tauri::async_runtime::block_on(worktree_sizes(vec![path_to_js(&link)])).unwrap();
    assert_eq!(
        sizes[0].bytes,
        Some(fs::symlink_metadata(link).unwrap().blocks() * 512)
    );
    repo.remove().unwrap();
    assert!(repo.root.join("tracked").exists());
}
