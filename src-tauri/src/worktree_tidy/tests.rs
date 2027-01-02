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
        Self::named("chat folder")
    }

    fn named(name: &str) -> Self {
        Self::init(name, &["init", "-b", "main"])
    }

    fn init(name: &str, init: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main");
        let path = dir.path().join(name);
        fs::create_dir(&root).unwrap();
        git_checked(&root, init).unwrap();
        git_checked(&root, &["config", "user.name", "Test"]).unwrap();
        git_checked(&root, &["config", "user.email", "test@example.com"]).unwrap();
        git_checked(&root, &["config", "commit.gpgsign", "false"]).unwrap();
        fs::write(root.join("tracked"), "original").unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src/file"), "source").unwrap();
        fs::write(
            root.join(".gitignore"),
            ".env*\nnotes/\nnode_modules\ntarget/\n*.pyc\n*.tsbuildinfo\nlink\n",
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
            marker: None,
        }
    }

    fn check(&self) -> RemovalCheck {
        self.removal().check(&self.store, |_| Ok(false)).into()
    }

    fn remove(&self) -> Result<WorktreeRemoval, String> {
        self.removal().remove(&self.store, |_| Ok(false))
    }

    fn remove_with_unfinished_journal(&self) {
        self.store
            .lock_conn()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER fail_cleanup BEFORE DELETE ON worktree_removals
                 BEGIN SELECT RAISE(ABORT, 'cannot finish'); END;",
            )
            .unwrap();
        self.remove().unwrap();
        self.store
            .lock_conn()
            .unwrap()
            .execute_batch("DROP TRIGGER fail_cleanup")
            .unwrap();
    }

    fn restore(&self, ids: &[String]) -> Result<Worktree, String> {
        restore(&self.store, &self.root, &self.path, "topic", ids)
    }

    fn sibling(&self) -> PathBuf {
        let path = self.path.with_file_name("sibling");
        git_checked(
            &self.root,
            &["worktree", "add", "-b", "other", "--", &path_to_js(&path)],
        )
        .unwrap();
        path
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

    fn conversation(&self, id: &str) {
        self.session(id, true);
        self.store
            .lock_conn()
            .unwrap()
            .execute(
                "UPDATE sessions SET provider_session_id = 'thread-' || id,
                 context_used = 12, context_window = 100 WHERE id = ?1",
                [id],
            )
            .unwrap();
    }

    fn chat(&self, id: &str) -> crate::session_store::SessionRecord {
        crate::session_store::get_session(&self.store.lock_conn().unwrap(), id)
            .unwrap()
            .unwrap()
    }

    fn resumes(&self) -> i64 {
        self.store
            .lock_conn()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM worktree_resumes", [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    fn commit_ahead(&self) {
        git_checked(&self.path, &["commit", "--allow-empty", "-m", "ahead"]).unwrap();
    }

    fn branch_tip(&self) -> String {
        git(&self.path, &["rev-parse", "refs/heads/topic"])
            .unwrap()
            .trim()
            .to_string()
    }

    /// `state` is the stored pull-request snapshot (`merged`, `open`, `closed`).
    /// The chat is linked to that pull request, which merged into `main`.
    fn watch(&self, id: &str, state: &str, head: &str) {
        self.watch_into(id, state, head, "main");
    }

    fn watch_into(&self, id: &str, state: &str, head: &str, base: &str) {
        let json = serde_json::json!({
            "state": state,
            "head": head,
            "base": base,
            "title": "Landed",
            "url": "",
            "checks": [],
            "reviews": [],
        })
        .to_string();
        self.link(id, 7);
        self.store
            .lock_conn()
            .unwrap()
            .execute(
                "INSERT INTO pr_watches (
                    session_id, repo, number, watching, set_at, wakes, last_json, polled_at
                 ) VALUES (?1, 'acme/web', 7, 0, 1, 0, ?2, 1)",
                rusqlite::params![id, json],
            )
            .unwrap();
    }

    fn link(&self, id: &str, number: u64) {
        let link = serde_json::json!({
            "kind": "pr",
            "repo": "acme/web",
            "number": number,
            "url": "",
        })
        .to_string();
        self.store
            .lock_conn()
            .unwrap()
            .execute(
                "UPDATE sessions SET linked_work_item_json = ?1 WHERE id = ?2",
                rusqlite::params![link, id],
            )
            .unwrap();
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
fn removes_a_sibling_when_the_project_is_a_linked_checkout() {
    let mut repo = Repo::new();
    repo.root = repo.sibling();
    repo.remove().unwrap();
    assert!(!repo.path.exists());
    assert!(repo.root.join("tracked").is_file());
    git_checked(&repo.root, &["show-ref", "--verify", "refs/heads/topic"]).unwrap();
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
fn rejects_old_git_output_instead_of_reporting_a_foreign_worktree() {
    let dir = tempfile::tempdir().unwrap();
    let absolute = path_to_js(dir.path());
    for output in [
        format!("--path-format=absolute\n{absolute}\n"),
        format!("{absolute}\nextra\n"),
        ".git\n".into(),
    ] {
        assert_eq!(
            parse_common_dir(&output).unwrap_err(),
            "could not check: Git is too old"
        );
    }
}

#[test]
fn refuses_private_git_refs_but_allows_empty_ref_directories() {
    let repo = Repo::new();
    let dir = linked_git_dir(&repo.root, &repo.path).unwrap();
    let file = dir.join("refs/worktree/saved/topic");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    assert!(repo.check().removable);
    git_checked(
        &repo.path,
        &["update-ref", "refs/worktree/saved/topic", "HEAD"],
    )
    .unwrap();
    repo.refused("could not check: Git keeps private refs or settings here");
    assert!(repo.remove().is_err());
    assert!(file.is_file());
}

#[test]
fn reftable_checks_real_private_refs_in_live_and_stale_worktrees() {
    let help = std::process::Command::new("git")
        .args(["init", "-h"])
        .output()
        .unwrap();
    if !String::from_utf8_lossy(&help.stdout).contains("ref-format") {
        return; // Older Git cannot create a reftable repository.
    }
    let repo = Repo::init("chat", &["init", "--ref-format=reftable", "-b", "main"]);
    assert!(repo.check().removable);
    let reason = "could not check: Git keeps private refs or settings here";
    git_checked(&repo.path, &["update-ref", "refs/worktree/saved", "HEAD"]).unwrap();
    repo.refused(reason);
    let dir = linked_git_dir(&repo.root, &repo.path).unwrap();
    fs::remove_dir_all(&repo.path).unwrap();
    assert_eq!(repo.restore(&[]).unwrap_err(), reason);
    git_checked(
        &dir,
        &["--git-dir=.", "update-ref", "-d", "refs/worktree/saved"],
    )
    .unwrap();
    repo.restore(&[]).unwrap();
}

#[test]
fn a_restored_folder_shows_its_branch_at_once() {
    let repo = Repo::new();
    let branch = crate::fs::git_info_for(&repo.path).branch;
    assert!(branch.is_some());
    crate::fs::forget_git_info();
    fs::remove_dir_all(&repo.path).unwrap();
    assert_eq!(crate::fs::git_info_for(&repo.path).branch, None);
    repo.restore(&[]).unwrap();
    assert_eq!(crate::fs::git_info_for(&repo.path).branch, branch);
}

#[test]
fn restoring_a_deleted_folder_brings_ignored_setup_files() {
    let repo = Repo::new();
    fs::write(repo.root.join(".git/info/exclude"), ".env\n").unwrap();
    fs::write(repo.root.join(".env"), "KEY=main\n").unwrap();
    fs::remove_dir_all(&repo.path).unwrap();
    repo.restore(&[]).unwrap();
    assert_eq!(
        fs::read_to_string(repo.path.join(".env")).unwrap(),
        "KEY=main\n"
    );
}

#[test]
fn copied_worktree_config_is_safe_only_while_identical_even_on_restore() {
    let repo = Repo::new();
    git_checked(&repo.root, &["config", "extensions.worktreeConfig", "true"]).unwrap();
    let main = repo.root.join(".git/config.worktree");
    let local = linked_git_dir(&repo.root, &repo.path)
        .unwrap()
        .join("config.worktree");
    fs::write(&main, "[core]\n\tfilemode = false\n").unwrap();
    fs::copy(&main, &local).unwrap();
    assert!(repo.check().removable);
    fs::write(&local, "[core]\n\tfilemode = false\n\n").unwrap();
    let reason = "could not check: Git keeps private refs or settings here";
    repo.refused(reason);
    fs::remove_dir_all(&repo.path).unwrap();
    assert_eq!(repo.restore(&[]).unwrap_err(), reason);
    fs::copy(&main, &local).unwrap();
    repo.restore(&[]).unwrap();
    repo.remove().unwrap();
}

#[test]
fn removal_rechecks_private_git_settings_after_the_process_scan() {
    let repo = Repo::new();
    let file = linked_git_dir(&repo.root, &repo.path)
        .unwrap()
        .join("config.worktree");
    let result = repo.removal().remove(&repo.store, |_| {
        fs::write(&file, "[core]\n\tfilemode = false\n").unwrap();
        Ok(false)
    });
    assert_eq!(
        result.err().as_deref(),
        Some("could not check: Git keeps private refs or settings here")
    );
    assert!(file.is_file());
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
fn only_collapses_directories_that_are_themselves_ignored() {
    let repo = Repo::new();
    fs::create_dir(repo.path.join("node_modules")).unwrap();
    fs::write(repo.path.join("node_modules/package.js"), "build").unwrap();
    assert!(repo.check().removable);
    fs::create_dir(repo.path.join("dist")).unwrap();
    let secret = repo.path.join("dist/.env.production");
    fs::write(&secret, "private").unwrap();
    repo.refused("ignored files worth keeping: dist/.env.production");
    assert!(repo.remove().is_err());
    assert!(secret.exists());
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
    assert!(removal.check(&repo.store, |_| Ok(false)).is_ok());
    removal.merge_target = Some("gone");
    assert!(removal
        .check(&repo.store, |_| Ok(false))
        .err()
        .unwrap()
        .starts_with("could not check: "));
}

#[test]
fn protects_a_commit_only_in_the_head_reflog_even_after_the_process_scan() {
    let repo = Repo::new();
    let result = repo.removal().remove(&repo.store, |path| {
        git_checked(path, &["switch", "--detach"])?;
        git_checked(path, &["commit", "--allow-empty", "-m", "detached"])?;
        git_checked(path, &["switch", "topic"])?;
        Ok(false)
    });
    assert_eq!(result.err().as_deref(), Some("commits not on any branch"));
    repo.refused("commits not on any branch");
    git_checked(&repo.path, &["tag", "saved", "HEAD@{1}"]).unwrap();
    repo.remove().unwrap();
}

#[test]
fn branch_reflog_preserves_amended_and_rebased_commits_after_merge() {
    let repo = Repo::new();
    fs::write(repo.path.join("tracked"), "topic").unwrap();
    git_checked(&repo.path, &["commit", "-am", "topic"]).unwrap();
    git_checked(&repo.path, &["commit", "--amend", "-m", "amended"]).unwrap();
    git_checked(&repo.root, &["commit", "--allow-empty", "-m", "upstream"]).unwrap();
    git_checked(&repo.path, &["rebase", "main"]).unwrap();
    fs::write(repo.root.join("src/file"), "main").unwrap();
    git_checked(&repo.root, &["commit", "-am", "main"]).unwrap();
    git_checked(&repo.path, &["merge", "--no-edit", "main"]).unwrap();
    git_checked(&repo.root, &["merge", "--ff-only", "topic"]).unwrap();
    repo.remove().unwrap();
}

#[test]
fn allows_empty_or_missing_reflogs() {
    let repo = Repo::new();
    git_checked(&repo.root, &["reflog", "expire", "--expire=all", "--all"]).unwrap();
    assert!(repo.check().removable);
    let dir = linked_git_dir(&repo.root, &repo.path).unwrap();
    fs::remove_file(dir.join("logs/HEAD")).unwrap();
    fs::remove_file(repo.root.join(".git/logs/refs/heads/topic")).unwrap();
    repo.remove().unwrap();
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
        .check(&repo.store, |p| Ok(p == repo.path))
        .into();
    assert!(!check.removable);
    assert_eq!(
        check.reason.as_deref(),
        Some("a terminal or agent is using it")
    );
    let result = repo.removal().remove(&repo.store, |_| Ok(true));
    assert_eq!(result.err().unwrap(), "a terminal or agent is using it");
    assert!(repo.path.is_dir());
}

#[cfg(unix)]
#[test]
fn process_preview_is_shared_but_removal_always_checks_again() {
    let repo = Repo::new();
    let preview = |p: &Path| processes::in_use(p, true, || Ok(vec![repo.root.clone()]));
    assert!(repo.removal().check(&repo.store, preview).is_ok());
    assert!(!processes::in_use(&repo.path, true, || panic!("expected cached preview")).unwrap());
    let result = repo.removal().remove(&repo.store, |p| {
        processes::in_use(p, false, || Ok(vec![repo.path.clone()]))
    });
    assert_eq!(result.err().unwrap(), "a terminal or agent is using it");
    let result = repo.removal().remove(&repo.store, |p| {
        processes::in_use(p, false, || Err("lsof missing".into()))
    });
    assert_eq!(result.err().unwrap(), "could not check: lsof missing");
    assert!(repo.path.exists());
}

#[cfg(unix)]
#[test]
fn lsof_accepts_exit_one_only_with_usable_output() {
    let output = b"p23\nfcwd\nn/tmp/chat folder\np30\nn/tmp/chat folder\n";
    assert_eq!(
        processes::parse(Some(1), output).unwrap(),
        [PathBuf::from("/tmp/chat folder")]
    );
    assert!(processes::parse(Some(1), b"").is_err());
    assert!(processes::parse(Some(0), b"p23\n").is_err());
    assert!(processes::parse(Some(1), b"p23\nn/tmp\np34\n").is_err());
    assert!(processes::parse(Some(1), b"p23\nn/tmp/cha").is_err());
    assert!(processes::parse(Some(2), output).is_err());
}

#[cfg(unix)]
#[test]
fn lsof_decodes_escaped_bytes_before_matching() {
    use std::os::unix::ffi::OsStrExt;

    let output = b"p23\nn/tmp/caf\\xc3\\xa9/\\\\x31\\n\\t\\b\\f\\r\\e^[^A^?\\xff\n";
    let dirs = processes::parse(Some(0), output).unwrap();
    assert_eq!(
        dirs[0].as_os_str().as_bytes(),
        b"/tmp/caf\xc3\xa9/\\x31\n\t\x08\x0c\r\x1b\x1b\x01\x7f\xff"
    );
    let root = Path::new("/tmp/line\nbreak");
    let listing = || processes::parse(Some(0), b"p23\nn/tmp/line\\nbreak\n");
    assert!(processes::in_use(root, false, listing).unwrap());
}

#[cfg(unix)]
#[test]
fn lsof_refuses_unknown_or_incomplete_escapes() {
    for escape in ["\\", "\\x", "\\x1", "\\xz3", "\\q", "\\x00"] {
        let output = format!("p23\nn/tmp/{escape}\n");
        assert!(
            processes::parse(Some(0), output.as_bytes()).is_err(),
            "{escape}"
        );
    }
    let literal = Path::new("/tmp/name^A");
    let listing = || processes::parse(Some(0), b"p23\nn/tmp/name^A\n");
    assert!(processes::in_use(literal, false, listing).is_err());
}

#[cfg(unix)]
#[test]
fn removal_detects_an_external_child_inside_the_worktree() {
    let repo = Repo::named("café");
    let subdir = repo.path.join("child");
    fs::create_dir(&subdir).unwrap();
    let mut child = std::process::Command::new("sleep")
        .arg("30")
        .current_dir(&subdir)
        .spawn()
        .unwrap();
    let result = repo.removal().remove(&repo.store, |p| {
        processes::in_use(p, false, processes::list)
    });
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(result.err().unwrap(), "a terminal or agent is using it");
    assert!(subdir.is_dir());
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
    removal.remove(&repo.store, |_| Ok(false)).unwrap();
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
    fs::write(repo.path.join(".env.local"), "do not lose").unwrap();
    assert_eq!(
        repo.remove().err().unwrap(),
        "ignored files worth keeping: .env.local"
    );
    assert_eq!(
        fs::read_to_string(repo.path.join(".env.local")).unwrap(),
        "do not lose"
    );
}

#[test]
fn removal_rechecks_ignored_files_after_the_last_process_check() {
    let repo = Repo::new();
    repo.session("archived", true);
    let result = repo.removal().remove(&repo.store, |p| {
        fs::write(p.join(".env.local"), "private").unwrap();
        Ok(false)
    });
    assert_eq!(
        result.err().unwrap(),
        "ignored files worth keeping: .env.local"
    );
    assert!(repo.path.join(".env.local").exists());
    assert_eq!(repo.removed_sessions(), 0);
}

#[test]
fn removal_rechecks_operations_after_the_process_scan() {
    let repo = Repo::new();
    repo.session("archived", true);
    let result = repo.removal().remove(&repo.store, |path| {
        let dir = git(path, &["rev-parse", "--absolute-git-dir"])?;
        let head = git(path, &["rev-parse", "HEAD"])?;
        fs::write(Path::new(dir.trim_end()).join("CHERRY_PICK_HEAD"), head).unwrap();
        Ok(false)
    });
    assert_eq!(
        result.err().as_deref(),
        Some("a merge or rebase is in progress")
    );
    assert_eq!(repo.removed_sessions(), 0);
    assert!(repo.path.is_dir());
}

#[test]
fn removal_releases_the_store_with_sessions_prepared_and_prevents_new_attachments() {
    let repo = Repo::new();
    repo.session("archived", true);
    let result = repo.removal().remove(&repo.store, |p| {
        assert_eq!(repo.removed_sessions(), 1);
        assert!(crate::worktree_lifecycle::reserve_spawn(p).is_err());
        let conn = repo.store.lock_conn().unwrap();
        let mut chat: crate::session_store::SessionUpsert =
            serde_json::from_value(serde_json::json!({
                "id": "new", "cwd": path_to_js(&repo.root), "harness": "codex", "model": "test",
                "modelSettings": {}, "runtimeMode": "supervised", "title": "Test", "blocks": []
            }))
            .unwrap();
        crate::session_store::upsert_session(&conn, &chat).unwrap();
        chat.worktree_cwd = Some(path_to_js(&p.join("sub")));
        assert!(crate::session_store::upsert_session(&conn, &chat).is_err());
        #[cfg(unix)]
        {
            let alias = repo.root.with_file_name("alias");
            std::os::unix::fs::symlink(p, &alias).unwrap();
            chat.worktree_cwd = Some(path_to_js(&alias.join("already-gone")));
            assert!(crate::session_store::upsert_session(&conn, &chat).is_err());
        }
        chat.id = "archived".into();
        chat.worktree_cwd = Some(path_to_js(p));
        assert!(crate::session_store::upsert_session(&conn, &chat).is_err());
        Ok(true)
    });
    assert_eq!(result.err().unwrap(), "a terminal or agent is using it");
    assert_eq!(repo.removed_sessions(), 0);
}

#[test]
fn removal_refuses_a_branch_change_during_the_process_scan() {
    let repo = Repo::new();
    let result = repo.removal().remove(&repo.store, |path| {
        git_checked(path, &["branch", "-m", "replacement"])?;
        Ok(false)
    });
    assert!(result.is_err());
    assert!(repo.path.is_dir());
}

#[test]
fn guard_restores_the_chat_when_the_checkout_branch_is_renamed() {
    let repo = Repo::new();
    repo.session("chat", true);
    repo.store
        .lock_conn()
        .unwrap()
        .execute("UPDATE sessions SET provider_session_id = 'provider'", [])
        .unwrap();
    let result = repo.removal().remove(&repo.store, |path| {
        git_checked(path, &["branch", "-m", "replacement"])?;
        Ok(false)
    });
    assert!(repo.path.is_dir());
    assert_eq!(
        result.err().as_deref(),
        Some("could not check: the working copy changed")
    );
    let chat = crate::session_store::get_session(&repo.store.lock_conn().unwrap(), "chat")
        .unwrap()
        .unwrap();
    assert!(!chat.worktree_removed);
    assert_eq!(chat.provider_session_id.as_deref(), Some("provider"));
    assert!(chat.branch.is_none());
}

#[test]
fn guard_restores_the_chat_when_head_detaches_during_removal() {
    let repo = Repo::new();
    repo.session("chat", true);
    let result = repo.removal().remove(&repo.store, |path| {
        git_checked(path, &["switch", "--detach"])?;
        Ok(false)
    });
    assert!(repo.path.is_dir());
    assert_eq!(repo.removed_sessions(), 0);
    assert!(result.err().unwrap().contains("detached worktree"));
}

#[test]
fn refuses_a_stale_restore_marker_before_detaching() {
    let repo = Repo::new();
    repo.session("chat", true);
    let mut removal = repo.removal();
    let ids = ["chat".to_string()];
    removal.marker = Some(("old", &ids));
    assert!(removal.remove(&repo.store, |_| Ok(false)).is_err());
    removal.marker = Some(("topic", &[]));
    assert!(removal.remove(&repo.store, |_| Ok(false)).is_err());
    assert_eq!(repo.removed_sessions(), 0);
    removal.marker = Some(("topic", &ids));
    removal.remove(&repo.store, |_| Ok(false)).unwrap();
    assert_eq!(repo.removed_sessions(), 1);
}

#[test]
fn git_refusal_after_preparation_restores_sessions() {
    let repo = Repo::new();
    repo.conversation("chat");
    let (tree, main) = repo.removal().check_git().unwrap();
    let result = remove_tidy_with_sessions(
        &repo.store,
        &tree,
        main,
        |_, _| Ok(()),
        || {
            git_checked(&repo.root, &["worktree", "lock", "--", &tree.path])?;
            git_checked(&repo.root, &["worktree", "remove", "--", &tree.path])
        },
    );
    assert!(result.is_err());
    assert_eq!(repo.removed_sessions(), 0);
    assert_eq!(
        repo.chat("chat").provider_session_id.unwrap(),
        "thread-chat"
    );
    assert_eq!(repo.resumes(), 0);
    assert!(repo.path.is_dir());
}

#[test]
fn a_prunable_record_does_not_reattach_a_chat_after_failed_removal() {
    let repo = Repo::new();
    repo.conversation("chat");
    let result = repo.removal().remove(&repo.store, |path| {
        fs::remove_dir_all(path).unwrap();
        Err("could not remove registration".into())
    });
    assert_eq!(repo.removed_sessions(), 1);
    assert!(result.is_ok());
    repo.restore(&["chat".into()]).unwrap();
    assert_eq!(
        repo.chat("chat").provider_session_id.unwrap(),
        "thread-chat"
    );
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn removal_retries_an_unchecked_journal_before_collecting_chats() {
    let repo = Repo::new();
    repo.session("chat", true);
    let offline = repo.root.with_file_name("offline");
    let result = repo.removal().remove(&repo.store, |_| {
        fs::rename(&repo.root, &offline).unwrap();
        Err("project offline".into())
    });
    fs::rename(offline, &repo.root).unwrap();
    assert!(result.is_ok());
    assert_eq!(repo.removed_sessions(), 1);

    let removed = serde_json::to_value(repo.remove().unwrap()).unwrap();
    assert_eq!(removed["sessionIds"], serde_json::json!(["chat"]));
    assert_eq!(repo.removed_sessions(), 1);
    assert_eq!(
        repo.restore(&["chat".into()]).unwrap().session_ids,
        ["chat"]
    );
}

#[test]
fn partial_removal_keeps_chats_detached_and_reports_leftovers() {
    let repo = Repo::new();
    repo.session("chat", true);
    let (tree, main) = repo.removal().check_git().unwrap();
    let result = remove_tidy_with_sessions(
        &repo.store,
        &tree,
        main,
        |_, _| Ok(()),
        || {
            let link = fs::read(repo.path.join(".git")).unwrap();
            git_checked(&repo.root, &["worktree", "remove", "--", &tree.path])?;
            fs::create_dir(&repo.path).unwrap();
            fs::write(repo.path.join(".git"), link).unwrap();
            fs::write(repo.path.join("leftover"), "keep").unwrap();
            Err("permission denied\nmore details".into())
        },
    );
    assert_eq!(repo.removed_sessions(), 1);
    let result = serde_json::to_value(result.unwrap()).unwrap();
    assert_eq!(result["partialReason"], "partly removed: permission denied");
    let error = repo.restore(&["chat".into()]).unwrap_err();
    assert!(error.contains("partly removed") && error.contains(&path_to_js(&repo.path)));
    assert_eq!(fs::read(repo.path.join("leftover")).unwrap(), b"keep");
    assert_eq!(repo.removed_sessions(), 1);
}

#[test]
fn panic_during_removal_finishes_the_journal_based_on_registration() {
    for removed in [false, true] {
        let repo = Repo::new();
        repo.session("chat", true);
        let result = repo.removal().remove(&repo.store, |path| {
            if removed {
                git_checked(&repo.root, &["worktree", "remove", "--", &path_to_js(path)])?;
            }
            panic!("interrupted delete");
        });
        if removed {
            let reply = serde_json::to_value(result.unwrap()).unwrap();
            assert_eq!(
                reply["partialReason"],
                "partly removed: Worktree removal interrupted"
            );
        } else {
            assert_eq!(
                result.err().as_deref(),
                Some("Worktree removal interrupted")
            );
        }
        assert_eq!(repo.removed_sessions(), i64::from(removed));
        let conn = repo.store.lock_conn().unwrap();
        let pending: i64 = conn
            .query_row("SELECT COUNT(*) FROM worktree_removals", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(pending, 0);
    }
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
        Ok(false)
    });
    assert!(result.is_err());
    assert!(repo.path.is_dir());
    assert_eq!(fs::read_to_string(other.join(".env")).unwrap(), "private");
}

#[test]
fn stale_save_cannot_reattach_to_leftovers_in_the_linked_project() {
    use crate::session_store::{get_session, upsert_session, SessionUpsert};

    let repo = Repo::new();
    let leftover = repo.path.join("src/leftover");
    fs::create_dir(&leftover).unwrap();
    let conn = repo.store.lock_conn().unwrap();
    for project in [&repo.path, &repo.path.join("src")] {
        let mut chat: SessionUpsert = serde_json::from_value(serde_json::json!({
            "id": "chat", "cwd": path_to_js(project), "worktreeCwd": path_to_js(&leftover),
            "worktreeRemoved": true, "harness": "codex", "model": "test", "modelSettings": {},
            "runtimeMode": "supervised", "title": "Test", "blocks": []
        }))
        .unwrap();
        upsert_session(&conn, &chat).unwrap();
        chat.worktree_removed = false;
        chat.provider_session_id = Some("stale".into());
        assert!(upsert_session(&conn, &chat).unwrap().worktree_removed);
        let saved = get_session(&conn, "chat").unwrap().unwrap();
        assert!(saved.provider_session_id.is_none());
    }
}

#[test]
fn restore_ignores_chats_from_an_older_branch_at_the_same_path() {
    let repo = Repo::new();
    repo.session("first", true);
    repo.remove().unwrap();
    git_checked(
        &repo.root,
        &[
            "worktree",
            "add",
            "-b",
            "next",
            "--",
            &path_to_js(&repo.path),
        ],
    )
    .unwrap();
    repo.session("second", true);
    repo.remove().unwrap();
    let tree = restore(
        &repo.store,
        &repo.root,
        &repo.path,
        "next",
        &["second".into()],
    )
    .unwrap();
    assert_eq!(tree.session_ids, ["second"]);
    assert_eq!(repo.removed_sessions(), 1);
}

#[test]
fn restore_resumes_the_conversation_across_restart_and_stale_saves() {
    use crate::session_store::{upsert_session, SessionUpsert};

    let mut repo = Repo::new();
    let db = repo.root.with_file_name("sessions.db");
    repo.store = SessionStore::open(db.clone()).unwrap();
    repo.conversation("chat");
    let save = |chat| -> SessionUpsert {
        serde_json::from_value(serde_json::to_value(chat).unwrap()).unwrap()
    };
    let mut stale = save(repo.chat("chat"));
    stale.provider_session_id = Some("stale".into());
    repo.remove().unwrap();
    upsert_session(&repo.store.lock_conn().unwrap(), &stale).unwrap();
    assert!(repo.chat("chat").provider_session_id.is_none());
    repo.store = SessionStore::open(db).unwrap();
    repo.restore(&["chat".into()]).unwrap();
    let chat = repo.chat("chat");
    assert_eq!(chat.provider_session_id.as_deref(), Some("thread-chat"));
    assert_eq!(
        (chat.context_used, chat.context_window),
        (Some(12), Some(100))
    );
    assert_eq!(repo.resumes(), 0);
    upsert_session(&repo.store.lock_conn().unwrap(), &save(chat)).unwrap();
    assert_eq!(
        repo.chat("chat").provider_session_id.unwrap(),
        "thread-chat"
    );
}

#[test]
fn restore_discards_the_conversation_after_a_detached_harness_switch() {
    use crate::session_store::{upsert_session, SessionUpsert};

    let repo = Repo::new();
    repo.conversation("chat");
    repo.remove().unwrap();
    git_checked(&repo.root, &["switch", "topic"]).unwrap();
    assert!(repo.restore(&["chat".into()]).is_err());
    assert_eq!(repo.resumes(), 1);

    let mut chat: SessionUpsert =
        serde_json::from_value(serde_json::to_value(repo.chat("chat")).unwrap()).unwrap();
    chat.harness = "claude".into();
    upsert_session(&repo.store.lock_conn().unwrap(), &chat).unwrap();
    assert_eq!(repo.resumes(), 0);
    git_checked(&repo.root, &["switch", "main"]).unwrap();
    repo.restore(&["chat".into()]).unwrap();
    let chat = repo.chat("chat");
    assert_eq!(chat.harness, "claude");
    assert!(!chat.worktree_removed);
    assert!(chat.provider_session_id.is_none());
    assert_eq!((chat.context_used, chat.context_window), (None, None));
}

#[test]
fn restore_distinguishes_a_new_account_from_an_explicit_default() {
    let repo = Repo::new();
    repo.conversation("changed");
    repo.conversation("same");
    repo.remove().unwrap();
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET provider_account_id = CASE id WHEN 'same' THEN 'default' ELSE 'work' END",
            [],
        )
        .unwrap();
    assert_eq!(repo.resumes(), 1);
    repo.restore(&["changed".into(), "same".into()]).unwrap();
    assert!(repo.chat("changed").provider_session_id.is_none());
    assert_eq!(
        repo.chat("same").provider_session_id.unwrap(),
        "thread-same"
    );
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn closing_an_interrupted_removal_skips_changed_harnesses_and_accounts() {
    let repo = Repo::new();
    repo.conversation("agent");
    repo.conversation("account");
    repo.remove_with_unfinished_journal();
    let conn = repo.store.lock_conn().unwrap();
    conn.execute_batch(
        "UPDATE sessions SET harness = 'claude' WHERE id = 'agent';
         UPDATE sessions SET provider_account_id = 'work' WHERE id = 'account';",
    )
    .unwrap();
    crate::worktrees::reconcile_removals(&conn).unwrap();
    drop(conn);
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn recovery_reattaches_an_intact_checkout_without_restoring_a_different_harness() {
    let repo = Repo::new();
    repo.conversation("chat");
    repo.remove_with_unfinished_journal();
    git_checked(
        &repo.root,
        &["worktree", "add", "--", &path_to_js(&repo.path), "topic"],
    )
    .unwrap();
    let conn = repo.store.lock_conn().unwrap();
    conn.execute("UPDATE sessions SET harness = 'claude'", [])
        .unwrap();
    crate::worktrees::reconcile_removals(&conn).unwrap();
    drop(conn);
    let chat = repo.chat("chat");
    assert!(!chat.worktree_removed);
    assert!(chat.provider_session_id.is_none());
    assert_eq!((chat.context_used, chat.context_window), (None, None));
}

#[test]
fn restore_does_not_resume_from_a_journal_without_the_harness() {
    // An older build's journal cannot say whose conversation it holds.
    let repo = Repo::new();
    repo.conversation("chat");
    repo.remove_with_unfinished_journal();
    let conn = repo.store.lock_conn().unwrap();
    conn.execute_batch(
        "UPDATE sessions SET harness = 'claude', provider_account_id = 'work';
         UPDATE worktree_removals SET sessions_json =
         json_remove(sessions_json, '$[0].harness', '$[0].provider_account_id')",
    )
    .unwrap();
    crate::worktrees::reconcile_removals(&conn).unwrap();
    drop(conn);
    repo.restore(&["chat".into()]).unwrap();
    assert!(repo.chat("chat").provider_session_id.is_none());
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn restore_keeps_a_new_conversation_started_while_detached() {
    let repo = Repo::new();
    repo.conversation("chat");
    repo.remove().unwrap();
    assert_eq!(repo.resumes(), 1);
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET provider_session_id = 'new', context_used = 3, context_window = NULL",
            [],
        )
        .unwrap();
    repo.restore(&["chat".into()]).unwrap();
    let chat = repo.chat("chat");
    assert_eq!(chat.provider_session_id.unwrap(), "new");
    assert_eq!((chat.context_used, chat.context_window), (Some(3), None));
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn restore_skips_missing_and_empty_conversation_ids() {
    let repo = Repo::new();
    repo.session("missing", true);
    repo.session("empty", true);
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET provider_session_id = '' WHERE id = 'empty'",
            [],
        )
        .unwrap();
    repo.remove().unwrap();
    assert_eq!(repo.resumes(), 0);
    repo.restore(&["missing".into(), "empty".into()]).unwrap();
    assert!(repo.chat("missing").provider_session_id.is_none());
    assert!(repo.chat("empty").provider_session_id.is_none());
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn restore_resumes_only_the_requested_chats_in_a_shared_folder() {
    let repo = Repo::new();
    repo.conversation("one");
    repo.conversation("two");
    repo.remove().unwrap();
    assert_eq!(repo.restore(&["one".into()]).unwrap().session_ids, ["one"]);
    assert_eq!(repo.chat("one").provider_session_id.unwrap(), "thread-one");
    assert!(repo.chat("two").provider_session_id.is_none());
    assert_eq!(repo.resumes(), 1);
    fs::write(repo.path.join("tracked"), "edited").unwrap();
    assert_eq!(repo.restore(&["two".into()]).unwrap().session_ids, ["two"]);
    assert_eq!(fs::read(repo.path.join("tracked")).unwrap(), b"edited");
    assert_eq!(repo.chat("one").provider_session_id.unwrap(), "thread-one");
    assert_eq!(repo.chat("two").provider_session_id.unwrap(), "thread-two");
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn restore_discards_a_different_root_working_folder_harness_or_account() {
    let repo = Repo::new();
    repo.conversation("root");
    repo.conversation("cwd");
    repo.conversation("agent");
    repo.conversation("account");
    repo.remove().unwrap();
    let conn = repo.store.lock_conn().unwrap();
    conn.execute(
        "UPDATE worktree_resumes SET path = 'other' WHERE session_id = 'root'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE sessions SET worktree_cwd = ?1 WHERE id = 'cwd'",
        [path_to_js(&repo.path.join("src"))],
    )
    .unwrap();
    conn.execute_batch(
        "UPDATE worktree_resumes SET harness = 'claude' WHERE session_id = 'agent';
         UPDATE worktree_resumes SET provider_account_id = 'work' WHERE session_id = 'account';",
    )
    .unwrap();
    drop(conn);
    let ids = ["root", "cwd", "agent", "account"].map(String::from);
    repo.restore(&ids).unwrap();
    for id in ids {
        assert!(repo.chat(&id).provider_session_id.is_none());
    }
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn recovery_of_an_old_removal_does_not_replace_a_newer_conversation() {
    let mut repo = Repo::new();
    repo.conversation("chat");
    repo.remove_with_unfinished_journal();
    repo.path = repo.sibling();
    let conn = repo.store.lock_conn().unwrap();
    conn.execute(
        "UPDATE sessions SET worktree_removed = 0, worktree_cwd = ?1, provider_session_id = 'new'",
        [path_to_js(&repo.path)],
    )
    .unwrap();
    drop(conn);
    repo.remove().unwrap();
    crate::worktrees::reconcile_removals(&repo.store.lock_conn().unwrap()).unwrap();
    restore(
        &repo.store,
        &repo.root,
        &repo.path,
        "other",
        &["chat".into()],
    )
    .unwrap();
    assert_eq!(
        repo.chat("chat").provider_session_id.as_deref(),
        Some("new")
    );
}

#[test]
fn worktree_resumes_are_removed_on_delete_reattachment_and_startup() {
    let repo = Repo::new();
    repo.conversation("gone");
    repo.conversation("moved");
    repo.remove().unwrap();
    assert_eq!(repo.resumes(), 2);
    let conn = repo.store.lock_conn().unwrap();
    conn.execute("DELETE FROM sessions WHERE id = 'gone'", [])
        .unwrap();
    drop(conn);
    assert_eq!(repo.resumes(), 1);
    let mut moved: crate::session_store::SessionUpsert =
        serde_json::from_value(serde_json::to_value(repo.chat("moved")).unwrap()).unwrap();
    moved.worktree_removed = false;
    moved.worktree_cwd = None;
    crate::session_store::upsert_session(&repo.store.lock_conn().unwrap(), &moved).unwrap();
    assert_eq!(repo.resumes(), 0);
    let conn = repo.store.lock_conn().unwrap();
    conn.execute(
        "INSERT INTO worktree_resumes (session_id, path, cwd, harness, provider_account_id, provider_session_id)
         VALUES ('moved', 'old', 'old', 'codex', 'default', 'orphan')",
        [],
    )
    .unwrap();
    crate::worktrees::reconcile_removals(&conn).unwrap();
    drop(conn);
    assert_eq!(repo.resumes(), 0);
}

#[test]
fn worktree_resumes_are_created_for_an_old_database() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("old.db");
    SessionStore::open_connection(&db)
        .unwrap()
        .execute_batch("DROP TABLE IF EXISTS worktree_resumes")
        .unwrap();
    let store = SessionStore::open(db).unwrap();
    let conn = store.lock_conn().unwrap();
    assert!(conn.table_exists(None, "worktree_resumes").unwrap());
}

#[test]
fn restore_reopens_a_nested_session_in_its_saved_worktree_directory() {
    let repo = Repo::new();
    repo.conversation("nested");
    let subdir = repo.path.join("src");
    let cwd = path_to_js(&subdir);
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET worktree_cwd = ?1 WHERE id = 'nested'",
            [&cwd],
        )
        .unwrap();
    repo.remove().unwrap();
    let tree = repo.restore(&["nested".into()]).unwrap();
    assert_eq!(tree.session_ids, ["nested"]);
    let chat = crate::session_store::get_session(&repo.store.lock_conn().unwrap(), "nested")
        .unwrap()
        .unwrap();
    assert!(!chat.worktree_removed);
    assert_eq!(chat.worktree_cwd.as_deref(), Some(cwd.as_str()));
    assert_eq!(chat.branch.as_deref(), Some("topic"));
    assert_eq!(chat.provider_session_id.unwrap(), "thread-nested");
    assert!(subdir.join("file").exists());
}

#[test]
fn restore_uses_the_worktree_root_if_git_did_not_recreate_an_empty_subdirectory() {
    let repo = Repo::new();
    repo.conversation("empty");
    let empty = repo.path.join("empty");
    fs::create_dir(&empty).unwrap();
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET worktree_cwd = ?1 WHERE id = 'empty'",
            [path_to_js(&empty)],
        )
        .unwrap();
    repo.remove().unwrap();
    assert_eq!(repo.resumes(), 1);
    let tree = repo.restore(&["empty".into()]).unwrap();
    assert_eq!(tree.session_ids, ["empty"]);
    let chat = crate::session_store::get_session(&repo.store.lock_conn().unwrap(), "empty")
        .unwrap()
        .unwrap();
    assert!(chat.provider_session_id.is_none());
    assert_eq!(repo.resumes(), 0);
    assert!(same_path(
        Path::new(&chat.worktree_cwd.unwrap()),
        &repo.path
    ));
}

#[test]
fn restore_skips_marker_ids_that_moved_or_reattached() {
    let repo = Repo::new();
    repo.session("moved", true);
    repo.session("attached", true);
    repo.remove().unwrap();
    let other = repo.path.with_file_name("chat folder-other");
    let conn = repo.store.lock_conn().unwrap();
    conn.execute(
        "UPDATE sessions SET worktree_cwd = ?1 WHERE id = 'moved'",
        [path_to_js(&other)],
    )
    .unwrap();
    conn.execute(
        "UPDATE sessions SET worktree_removed = 0 WHERE id = 'attached'",
        [],
    )
    .unwrap();
    drop(conn);
    let tree = repo.restore(&["moved".into(), "attached".into()]).unwrap();
    assert!(tree.session_ids.is_empty());
    assert_eq!(repo.removed_sessions(), 1);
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
    let tree = repo.restore(&["outer".into()]).unwrap();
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
    let tree = repo.restore(&["archived".into()]).unwrap();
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
    repo.restore(&[]).unwrap();
    assert!(repo.path.join("tracked").exists());
}

#[test]
fn restore_replaces_only_its_own_stale_registration() {
    let repo = Repo::new();
    let sibling = repo.sibling();
    fs::write(sibling.join("tracked"), "staged").unwrap();
    git_checked(&sibling, &["add", "tracked"]).unwrap();
    let offline = sibling.with_file_name("offline");
    fs::rename(&sibling, &offline).unwrap();
    repo.session("chat", true);
    repo.remove().unwrap();
    git_checked(
        &repo.root,
        &["worktree", "add", "--", &path_to_js(&repo.path), "topic"],
    )
    .unwrap();
    fs::remove_dir_all(&repo.path).unwrap();
    assert_eq!(
        repo.restore(&["chat".into()]).unwrap().session_ids,
        ["chat"]
    );
    fs::rename(offline, &sibling).unwrap();
    assert_eq!(git(&sibling, &["show", ":tracked"]).unwrap(), "staged");
}

#[test]
fn restore_keeps_a_stale_registration_for_a_different_branch() {
    let repo = Repo::new();
    repo.session("chat", true);
    repo.remove().unwrap();
    let path = path_to_js(&repo.path);
    git_checked(&repo.root, &["worktree", "add", "-b", "other", "--", &path]).unwrap();
    let dir = linked_git_dir(&repo.root, &repo.path).unwrap();
    fs::remove_dir_all(&repo.path).unwrap();
    let error = repo.restore(&["chat".into()]).unwrap_err();
    assert!(error.contains("different working copy"), "{error}");
    assert!(!repo.path.exists());
    assert!(dir.join("index").exists());
    assert_eq!(repo.removed_sessions(), 1);
}

#[test]
fn restore_keeps_a_clean_stale_registration_with_private_refs() {
    let repo = Repo::new();
    let dir = linked_git_dir(&repo.root, &repo.path).unwrap();
    git_checked(&repo.path, &["update-ref", "refs/worktree/saved", "HEAD"]).unwrap();
    fs::remove_dir_all(&repo.path).unwrap();
    assert_eq!(
        repo.restore(&[]).unwrap_err(),
        "could not check: Git keeps private refs or settings here"
    );
    assert!(dir.join("refs/worktree/saved").is_file());
    assert!(!repo.path.exists());
}

#[test]
fn restore_keeps_a_stale_registration_with_staged_content() {
    let repo = Repo::new();
    fs::write(repo.path.join("tracked"), "staged").unwrap();
    git_checked(&repo.path, &["add", "tracked"]).unwrap();
    let offline = repo.path.with_file_name("offline");
    fs::rename(&repo.path, &offline).unwrap();
    assert!(repo.restore(&[]).is_err());
    assert!(!repo.path.exists());
    fs::rename(offline, &repo.path).unwrap();
    assert_eq!(git(&repo.path, &["show", ":tracked"]).unwrap(), "staged");
}

#[test]
fn restore_refuses_when_it_cannot_read_the_stale_index() {
    let repo = Repo::new();
    let index = linked_git_dir(&repo.root, &repo.path)
        .unwrap()
        .join("index");
    fs::write(&index, "broken").unwrap();
    fs::remove_dir_all(&repo.path).unwrap();
    assert!(repo.restore(&[]).is_err());
    assert!(!repo.path.exists());
    assert_eq!(fs::read(index).unwrap(), b"broken");
}

#[test]
fn restore_respects_a_prunable_branch_registration_elsewhere() {
    let mut repo = Repo::new();
    fs::remove_dir_all(&repo.path).unwrap();
    repo.path = repo.path.with_file_name("elsewhere");
    assert_eq!(
        repo.restore(&[]).unwrap_err(),
        "This branch already has a working copy"
    );
    assert!(!repo.path.exists());
}

#[test]
fn restore_refuses_a_replacement_checkout_on_another_branch() {
    let repo = Repo::new();
    repo.session("chat", true);
    repo.remove().unwrap();
    let path = path_to_js(&repo.path);
    git_checked(&repo.root, &["worktree", "add", "-b", "other", "--", &path]).unwrap();
    let error = repo.restore(&["chat".into()]).unwrap_err();
    assert!(error.contains("different working copy"), "{error}");
    assert_eq!(repo.removed_sessions(), 1);
    assert_eq!(
        git(&repo.path, &["branch", "--show-current"])
            .unwrap()
            .trim(),
        "other"
    );
}

#[test]
fn restore_retries_attachment_after_sql_failure_without_replacing_files() {
    let mut repo = Repo::new();
    // A second chat can use another linked checkout as its project.
    let sibling = repo.sibling();
    repo.session("chat", true);
    repo.remove().unwrap();
    repo.root = sibling;
    let sql = |statement| {
        repo.store
            .lock_conn()
            .unwrap()
            .execute_batch(statement)
            .unwrap()
    };
    sql("CREATE TRIGGER fail_attach BEFORE UPDATE ON sessions
         BEGIN SELECT RAISE(ABORT, 'cannot attach'); END;");
    let ids = ["chat".into()];
    assert!(repo.restore(&ids).unwrap_err().contains("cannot attach"));
    assert_eq!(repo.removed_sessions(), 1);
    fs::write(repo.path.join("tracked"), "edited").unwrap();
    sql("DROP TRIGGER fail_attach");
    assert_eq!(repo.restore(&ids).unwrap().session_ids, ids);
    assert_eq!(fs::read(repo.path.join("tracked")).unwrap(), b"edited");
    assert_eq!(repo.removed_sessions(), 0);
}

#[test]
fn restore_clears_only_its_own_unfinished_removal() {
    let repo = Repo::new();
    repo.conversation("chat");
    repo.remove_with_unfinished_journal();
    let other = path_to_js(&repo.path.join("nested"));
    {
        let conn = repo.store.lock_conn().unwrap();
        conn.execute("INSERT INTO worktree_removals VALUES (?1, '[]')", [&other])
            .unwrap();
    }
    repo.restore(&["chat".into()]).unwrap();
    assert_eq!(
        repo.chat("chat").provider_session_id.unwrap(),
        "thread-chat"
    );
    let conn = repo.store.lock_conn().unwrap();
    let remaining: String = conn
        .query_row(
            "SELECT group_concat(path) FROM worktree_removals",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(remaining, other);
}

#[test]
fn restore_does_not_touch_a_nonempty_folder() {
    let repo = Repo::new();
    repo.remove().unwrap();
    fs::create_dir(&repo.path).unwrap();
    fs::write(repo.path.join("existing"), "keep").unwrap();
    assert!(repo.restore(&[]).is_err());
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
    assert!(repo.restore(&[]).is_err());
    git_checked(&repo.root, &["branch", "-m", "renamed"]).unwrap();
    git_checked(&repo.root, &["tag", "topic"]).unwrap();
    assert!(repo.restore(&[]).is_err());
    assert!(!repo.path.exists());
}

#[test]
fn size_errors_are_retried_immediately() {
    let repo = Repo::new();
    let path = repo.path.join("new");
    assert!(sizes::measure(vec![path_to_js(&path)])[0].error.is_some());
    fs::create_dir(&path).unwrap();
    assert!(sizes::measure(vec![path_to_js(&path)])[0].bytes.is_some());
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

#[test]
fn allows_removal_when_a_squash_merged_head_matches_the_branch_tip() {
    let repo = Repo::new();
    repo.commit_ahead();
    repo.session("chat", true);
    repo.watch("chat", "merged", &repo.branch_tip());
    let check = repo.check();
    assert!(check.removable, "{:?}", check.reason);
    repo.remove().unwrap();
    assert!(!repo.path.exists());
}

#[test]
fn refuses_a_squash_merged_head_after_one_more_commit() {
    let repo = Repo::new();
    repo.commit_ahead();
    let merged = repo.branch_tip();
    repo.commit_ahead();
    repo.session("chat", true);
    repo.watch("chat", "merged", &merged);
    repo.refused("branch not merged into main");
    assert!(repo.path.exists());
}

#[test]
fn refuses_a_squash_merged_worktree_that_has_an_uncommitted_file() {
    let repo = Repo::new();
    repo.commit_ahead();
    repo.session("chat", true);
    repo.watch("chat", "merged", &repo.branch_tip());
    fs::write(repo.path.join("scratch.txt"), "unsaved").unwrap();
    repo.refused("1 uncommitted file");
    assert!(repo.path.join("scratch.txt").exists());
}

#[test]
fn refuses_a_squash_merged_head_stored_for_another_folder() {
    let repo = Repo::new();
    repo.commit_ahead();
    let other = repo.sibling();
    repo.session("other", true);
    repo.store
        .lock_conn()
        .unwrap()
        .execute(
            "UPDATE sessions SET cwd = ?1, worktree_cwd = ?1 WHERE id = 'other'",
            [path_to_js(&other)],
        )
        .unwrap();
    repo.watch("other", "merged", &repo.branch_tip());
    repo.refused("branch not merged into main");
    assert!(repo.path.exists());
}

#[test]
fn refuses_an_open_or_closed_pull_request_with_the_same_head() {
    for state in ["open", "closed"] {
        let repo = Repo::new();
        repo.commit_ahead();
        repo.session("chat", true);
        repo.watch("chat", state, &repo.branch_tip());
        repo.refused("branch not merged into main");
        assert!(repo.path.exists());
    }
}

#[test]
fn refuses_a_squash_merged_head_that_is_only_a_prefix() {
    let repo = Repo::new();
    repo.commit_ahead();
    let tip = repo.branch_tip();
    assert!(tip.len() == 40 || tip.len() == 64, "{tip}");
    repo.session("chat", true);
    repo.watch("chat", "merged", &tip[..7]);
    repo.refused("branch not merged into main");
    assert!(repo.path.exists());
}

#[test]
fn allows_a_normally_merged_branch_without_a_squash_lookup() {
    let repo = Repo::new();
    repo.commit_ahead();
    git_checked(&repo.root, &["merge", "--ff-only", "topic"]).unwrap();
    let lookups = std::cell::Cell::new(0);
    repo.removal()
        .check_git_with(
            &|| {
                lookups.set(lookups.get() + 1);
                Ok(Vec::new())
            },
            Ignored::Kept,
        )
        .unwrap();
    assert_eq!(lookups.get(), 0);
    let check = repo.check();
    assert!(check.removable, "{:?}", check.reason);
    repo.remove().unwrap();
    assert!(!repo.path.exists());
}

#[test]
fn squash_proof_still_refuses_another_open_chat() {
    let repo = Repo::new();
    repo.commit_ahead();
    repo.session("chat", false);
    repo.watch("chat", "merged", &repo.branch_tip());
    repo.refused("another open chat uses it");
    assert!(repo.path.exists());
}

#[test]
fn a_chat_relinked_to_another_pull_request_gives_no_proof() {
    let repo = Repo::new();
    repo.commit_ahead();
    repo.session("chat", true);
    repo.watch("chat", "merged", &repo.branch_tip());
    repo.link("chat", 8);
    repo.refused("branch not merged into main");
    assert!(repo.path.exists());
}

#[test]
fn refuses_a_head_merged_into_another_branch_or_with_no_stored_base() {
    for base in ["mc/a", ""] {
        let repo = Repo::new();
        repo.commit_ahead();
        repo.session("chat", true);
        repo.watch_into("chat", "merged", &repo.branch_tip(), base);
        repo.refused("branch not merged into main");
        assert!(repo.path.exists());
    }
}

#[test]
fn the_merged_check_ignores_the_open_chat_but_not_the_folder() {
    let repo = Repo::new();
    repo.commit_ahead();
    repo.session("chat", false);
    repo.watch("chat", "merged", &repo.branch_tip());
    let check = || RemovalCheck::from(repo.removal().check_merged(&repo.store));
    assert!(check().removable, "{:?}", check().reason);

    fs::write(repo.path.join("scratch.txt"), "unsaved").unwrap();
    assert_eq!(check().reason.as_deref(), Some("1 uncommitted file"));
    fs::remove_file(repo.path.join("scratch.txt")).unwrap();

    repo.commit_ahead();
    assert!(!check().removable);
    assert_eq!(check().reason.as_deref(), Some("branch not merged into main"));
}

#[test]
fn the_merged_check_passes_with_ignored_files_the_removal_would_keep() {
    let repo = Repo::new();
    repo.commit_ahead();
    repo.session("chat", false);
    repo.watch("chat", "merged", &repo.branch_tip());
    // New worktrees get a copy of .env: it says nothing about the merge.
    fs::write(repo.path.join(".env"), "private").unwrap();
    let check = RemovalCheck::from(repo.removal().check_merged(&repo.store));
    assert!(check.removable, "{:?}", check.reason);
    // The folder itself still stays.
    repo.refused("ignored files worth keeping: .env");
    assert!(repo.path.exists());
}
