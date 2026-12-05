//! Whole-workspace rewind with durable, reversible undo points.
use super::history::*;
use super::turn::resolve_turn_path;
use super::*;

mod attributes;
use attributes::RestoreAttributes;
mod recovery;
use recovery::{apply_restore, prepare_restore};

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RewindResult {
    pub undo_id: String,
    pub files: Vec<String>,
    pub head_moved: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UndoPoint {
    cwd: String,
    repo: String,
    head: Option<String>,
    snapshot: String,
    #[serde(default)]
    head_moved: bool,
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    index_tree: Option<String>,
}

struct RestoreFile {
    relative: String,
    snapshotted: bool,
    mode: Option<String>,
    source: PathBuf,
    permissions: Option<u32>,
    parent_modes: Vec<(PathBuf, u32)>,
}

struct RestoreStage(PathBuf);

impl RestoreStage {
    fn new() -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("monocode-rewind-{}", uuid::Uuid::new_v4()));
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }
}

impl Drop for RestoreStage {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl CheckpointStore {
    pub(super) fn rewind(
        &self,
        session_id: &str,
        cwd: &str,
        turn_id: &str,
        move_head: bool,
    ) -> Result<RewindResult, String> {
        let saved = self.saved_turn(session_id, turn_id)?;
        let root = self.rewind_root(session_id, cwd, &saved.cwd)?;
        let before = self.turn_baseline(session_id, &saved.turn)?;
        if saved.turn.error.is_some() || before.is_none() {
            return Err("This turn does not have a usable before snapshot to rewind to.".into());
        }
        self.restore_with_undo(
            session_id,
            &root,
            before.as_deref().unwrap(),
            saved.turn.head.as_deref(),
            move_head,
            None,
        )
    }

    pub(super) fn rewind_undo(
        &self,
        session_id: &str,
        cwd: &str,
        undo_id: &str,
    ) -> Result<RewindResult, String> {
        validate_id(session_id, "session")?;
        validate_id(undo_id, "undo")?;
        let saved: UndoPoint = read_json(
            &self
                .session_dir(session_id)
                .join("rewinds")
                .join(format!("{undo_id}.json")),
        )?;
        let root = self.rewind_root(session_id, cwd, &saved.cwd)?;
        let move_head =
            saved.head_moved && saved.branch.is_some() && saved.branch == current_branch(&root);
        self.restore_with_undo(
            session_id,
            &root,
            &saved.snapshot,
            saved.head.as_deref(),
            move_head,
            saved.index_tree.as_deref(),
        )
    }

    fn rewind_root(&self, session_id: &str, cwd: &str, saved: &str) -> Result<PathBuf, String> {
        let root = std::fs::canonicalize(project_root(cwd)?).map_err(|e| e.to_string())?;
        if path_to_js(&root) != saved {
            return Err("The project folder does not match the saved turn's folder.".into());
        }
        if read_review(&self.session_dir(session_id))?.is_some_and(|review| review.active.is_some())
        {
            return Err("Cannot rewind while this chat has an active turn.".into());
        }
        let repo = repository_root(&root)?;
        if !self.active_turns(&repo, session_id)?.is_empty() {
            return Err(
                "Cannot rewind while another chat has an active turn in this repository.".into(),
            );
        }
        Ok(root)
    }

    fn restore_with_undo(
        &self,
        session_id: &str,
        root: &Path,
        target: &str,
        head: Option<&str>,
        move_head: bool,
        restore_index: Option<&str>,
    ) -> Result<RewindResult, String> {
        let mut rollback = recovery::Rollback::new(root)?;
        let undo_id = uuid::Uuid::new_v4().to_string();
        let reference = format!("refs/monocode/rewinds/{session_id}/{undo_id}");
        let current_head = current_head(root);
        let branch = current_branch(root);
        let head_moved = move_head
            && head.is_some()
            && head != current_head.as_deref()
            && branch
                .as_deref()
                .is_some_and(|branch| branch.starts_with("mc/"));
        let index_tree = String::from_utf8(run_git(root, &["write-tree"]).map_err(|error| {
            format!(
                "Cannot save staged changes for Undo; resolve any unmerged files first: {error}"
            )
        })?)
        .map_err(|e| e.to_string())?
        .trim()
        .to_string();
        // A staged-only blob may be absent from HEAD and the workspace snapshot.
        // Pin its tree too, so garbage collection cannot discard Undo's index.
        run_git(
            root,
            &["update-ref", &format!("{reference}-index"), &index_tree],
        )?;
        let snapshot = capture_workspace(root, &reference)?;
        let point = UndoPoint {
            cwd: path_to_js(root),
            repo: path_to_js(&repository_root(root)?),
            head: current_head.clone(),
            snapshot,
            head_moved,
            branch,
            index_tree: Some(index_tree),
        };
        // Persist before any file or branch mutation, including on preflight failure.
        write_json(
            &self
                .session_dir(session_id)
                .join("rewinds")
                .join(format!("{undo_id}.json")),
            &point,
        )?;
        let (_stage, plan) = prepare_restore(
            root,
            target,
            if head_moved {
                head
            } else {
                current_head.as_deref()
            },
            &point.snapshot,
            head_moved,
        )?;
        rollback.prepare_files(root, &plan)?;
        let mut touched = HashSet::new();
        if let Err(error) = apply_restore(
            root,
            &plan,
            head.filter(|_| head_moved),
            restore_index,
            &mut touched,
        ) {
            return Err(match rollback.restore(root, &point, &touched) {
                Ok(()) => format!("Could not rewind: {error}. Nothing was changed."),
                Err(undo_error) => format!(
                    "Could not rewind: {error}. Undo also failed ({undo_error}); the previous state is saved as undo point {undo_id}."
                ),
            });
        }
        Ok(RewindResult {
            undo_id,
            files: plan.into_iter().map(|file| file.relative).collect(),
            head_moved,
        })
    }

    pub(super) fn forget_rewinds(&self, session_id: &str) -> Result<(), String> {
        validate_id(session_id, "session")?;
        let dir = self.session_dir(session_id).join("rewinds");
        let mut repos = BTreeSet::new();
        if let Some(review) = read_review(&self.session_dir(session_id))? {
            repos.insert(review.repo);
        }
        if dir.exists() {
            for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
                let path = entry.map_err(|e| e.to_string())?.path();
                if path.extension().is_some_and(|ext| ext == "json") {
                    let saved: UndoPoint = read_json(&path)?;
                    repos.insert(saved.repo);
                }
            }
        }
        let prefix = format!("refs/monocode/rewinds/{session_id}/");
        for repo in repos {
            if !Path::new(&repo).is_dir() {
                continue;
            }
            let refs = run_git(
                Path::new(&repo),
                &["for-each-ref", "--format=%(refname)", &prefix],
            )?;
            for reference in String::from_utf8_lossy(&refs)
                .lines()
                .filter(|reference| reference.starts_with(&prefix))
            {
                run_git(Path::new(&repo), &["update-ref", "-d", reference])?;
            }
        }
        if dir.exists() {
            std::fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

fn repository_root(root: &Path) -> Result<PathBuf, String> {
    let path = String::from_utf8(run_git(root, &["rev-parse", "--show-toplevel"])?)
        .map_err(|e| e.to_string())?;
    std::fs::canonicalize(path.trim_end_matches(['\r', '\n'])).map_err(|e| e.to_string())
}

fn current_head(root: &Path) -> Option<String> {
    run_git(root, &["rev-parse", "--verify", "HEAD"])
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_string())
}

fn current_branch(root: &Path) -> Option<String> {
    run_git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_string())
}

fn restore_plan(
    root: &Path,
    current: &str,
    target: &str,
    stage: &Path,
) -> Result<Vec<RestoreFile>, String> {
    let raw = run_git(
        root,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--no-commit-id",
            "--no-abbrev",
            "--relative",
            current,
            target,
            "--",
            ".",
        ],
    )?;
    let mut records = raw.split(|byte| *byte == 0).filter(|row| !row.is_empty());
    let mut plan = Vec::new();
    let repo = repository_root(root)?;
    let prefix = root.strip_prefix(&repo).map_err(|e| e.to_string())?;
    let attributes = RestoreAttributes::new(root, current, target, stage)?;
    while let Some(header) = records.next() {
        let relative = std::str::from_utf8(records.next().ok_or("Invalid rewind path.")?)
            .map_err(|e| e.to_string())?;
        let relative = resolve_turn_path(relative)?;
        let fields: Vec<_> = std::str::from_utf8(header)
            .map_err(|e| e.to_string())?
            .split_whitespace()
            .collect();
        if fields.len() != 5 || !fields[0].starts_with(':') {
            return Err("Invalid rewind file status.".into());
        }
        for mode in [&fields[0][1..], fields[1]] {
            if mode == "160000" {
                return Err("Cannot rewind changes to a submodule.".into());
            }
            if !matches!(mode, "000000" | "100644" | "100755" | "120000") {
                return Err("Cannot rewind this kind of file.".into());
            }
        }
        let mode = (fields[1] != "000000").then(|| fields[1].to_string());
        let source = stage.join(format!("blob-{}", plan.len()));
        if let Some(mode) = &mode {
            let file = std::fs::File::create(&source).map_err(|e| e.to_string())?;
            let filter_path = format!("--path={}", path_to_js(&prefix.join(&relative)));
            let args = if mode == "120000" {
                vec!["cat-file", "blob", fields[3]]
            } else {
                vec!["cat-file", "--filters", &filter_path, fields[3]]
            };
            let mut command = if mode == "120000" {
                git_command(root, &args)
            } else {
                attributes.command(&args)
            };
            checked_output(command.stdout(file))?;
        }
        plan.push(RestoreFile {
            relative,
            snapshotted: fields[0] != ":000000",
            mode,
            source,
            permissions: None,
            parent_modes: Vec::new(),
        });
    }
    plan.sort_by(|a, b| a.relative.cmp(&b.relative));
    Ok(plan)
}

/// A restored path must remain visible to the next snapshot, otherwise Undo
/// could report success while leaving an ignored, untracked file behind.
fn check_ignored_restores(
    root: &Path,
    target: &str,
    head: Option<&str>,
    current: &str,
    plan: &[RestoreFile],
    stage: &Path,
    head_moved: bool,
) -> Result<(), String> {
    let repo = repository_root(root)?;
    let prefix = root.strip_prefix(&repo).map_err(|e| e.to_string())?;
    let tracked: HashSet<Vec<u8>> = if let Some(head) = head {
        run_git(
            root,
            &["ls-tree", "-r", "--full-tree", "-z", "--name-only", head],
        )?
        .split(|byte| *byte == 0)
        .filter(|row| !row.is_empty())
        .map(|row| row.to_vec())
        .collect()
    } else {
        HashSet::new()
    };
    let listing = run_git(root, &["ls-tree", "-r", "--full-tree", "-z", target])?;
    let mut candidates = HashSet::new();
    for row in listing
        .split(|byte| *byte == 0)
        .filter(|row| !row.is_empty())
    {
        let path = row
            .splitn(2, |byte| *byte == b'\t')
            .nth(1)
            .ok_or("Invalid snapshot path.")?;
        let relative = std::str::from_utf8(path).map_err(|e| e.to_string())?;
        // Include unchanged files: restoring .gitignore alone can hide one.
        if Path::new(relative).strip_prefix(prefix).is_ok() && !tracked.contains(path) {
            candidates.insert(path.to_vec());
        }
    }
    // Only rule or HEAD changes can expose currently ignored files. Use the
    // captured tree's index, since a user's force-staged path may be ignored by
    // capture_workspace. Inspect leaves: a directory's children can have
    // different ignore rules. Ordinary code rewinds avoid this traversal.
    let ignored = if head_moved
        || plan.iter().any(|file| {
            Path::new(&file.relative)
                .file_name()
                .is_some_and(|name| name == ".gitignore")
        }) {
        let index = stage.join("ignore-index");
        checked_output(git_command(root, &["read-tree", current]).env("GIT_INDEX_FILE", &index))?;
        checked_output(
            git_command(
                root,
                &[
                    "ls-files",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                    "-z",
                    "--",
                    ".",
                ],
            )
            .env("GIT_INDEX_FILE", &index),
        )?
    } else {
        Vec::new()
    };
    let ignored: HashSet<_> = ignored
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| {
            std::str::from_utf8(path)
                .map(|path| path_to_js(&prefix.join(path)).into_bytes())
                .map_err(|e| e.to_string())
        })
        .collect::<Result<_, _>>()?;
    if !ignored.is_disjoint(&tracked) {
        return Err(
            "Cannot move the branch to a commit that would track an ignored private file.".into(),
        );
    }
    if candidates.is_empty() && ignored.is_empty() {
        return Ok(());
    }
    let paths: BTreeSet<_> = candidates.union(&ignored).cloned().collect();
    let worktree = stage.join("ignore-worktree");
    std::fs::create_dir(&worktree).map_err(|e| e.to_string())?;
    project_ignore_files(&repo, prefix, plan, &paths, &worktree)?;
    let input = stage.join("ignore-candidates");
    let mut bytes = Vec::new();
    for path in paths {
        // Leading colons in real filenames must not become pathspec magic.
        bytes.extend_from_slice(b"./");
        bytes.extend_from_slice(&path);
        bytes.push(0);
    }
    std::fs::write(&input, bytes).map_err(|e| e.to_string())?;
    let git_dir = String::from_utf8(run_git(root, &["rev-parse", "--absolute-git-dir"])?)
        .map_err(|e| e.to_string())?;
    let result = git_command(&worktree, &["check-ignore", "--no-index", "-z", "--stdin"])
        .env_remove("GIT_LITERAL_PATHSPECS")
        .env("GIT_DIR", git_dir.trim_end_matches(['\r', '\n']))
        .env("GIT_WORK_TREE", &worktree)
        .stdin(std::fs::File::open(input).map_err(|e| e.to_string())?)
        .output()
        .map_err(|e| e.to_string())?;
    if !matches!(result.status.code(), Some(0 | 1)) {
        return Err(format!(
            "Could not check ignored rewind paths: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    let projected: HashSet<Vec<u8>> = result
        .stdout
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| path.strip_prefix(b"./").unwrap_or(path).to_vec())
        .collect();
    if !candidates.is_disjoint(&projected) {
        return Err("Cannot restore an ignored file that a later undo could not capture.".into());
    }
    if !ignored.is_subset(&projected) {
        return Err(
            "Cannot change ignore rules that would expose private files to a later undo.".into(),
        );
    }
    Ok(())
}

/// Materialize only the ignore files that apply to the candidate paths. Each
/// comes from the live checkout unless the restore plan replaces or deletes it;
/// this includes ignored ignore files and ancestors of a nested workspace.
fn project_ignore_files(
    repo: &Path,
    prefix: &Path,
    plan: &[RestoreFile],
    paths: &BTreeSet<Vec<u8>>,
    worktree: &Path,
) -> Result<(), String> {
    let planned: BTreeMap<_, _> = plan
        .iter()
        .map(|file| (file.relative.as_str(), file))
        .collect();
    let mut rules = BTreeSet::new();
    for path in paths {
        let path = Path::new(std::str::from_utf8(path).map_err(|e| e.to_string())?);
        let mut parent = path.parent();
        while let Some(dir) = parent {
            rules.insert(dir.join(".gitignore"));
            parent = dir.parent();
        }
    }
    for rule in rules {
        let change = rule
            .strip_prefix(prefix)
            .ok()
            .and_then(|relative| planned.get(path_to_js(relative).as_str()));
        let source = if let Some(file) = change {
            match file.mode.as_deref() {
                Some("100644" | "100755") => file.source.clone(),
                _ => continue,
            }
        } else {
            let path = repo.join(&rule);
            match std::fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => path,
                Ok(_) => continue,
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                    ) =>
                {
                    continue
                }
                Err(error) => return Err(format!("Could not read an ignore file: {error}")),
            }
        };
        let relative = resolve_turn_path(&path_to_js(&rule))?;
        let destination = worktree.join(relative);
        std::fs::create_dir_all(destination.parent().ok_or("Invalid ignore file path.")?)
            .map_err(|e| e.to_string())?;
        std::fs::copy(source, destination).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn symlink_bytes(file: &RestoreFile) -> Result<Vec<u8>, String> {
    if std::fs::metadata(&file.source)
        .map_err(|e| e.to_string())?
        .len()
        > MAX_TEXT_FILE_BYTES
    {
        return Err("The saved symlink target is too long.".into());
    }
    let bytes = std::fs::read(&file.source).map_err(|e| e.to_string())?;
    validate_symlink(&bytes)?;
    Ok(bytes)
}

fn preflight(root: &Path, plan: &[RestoreFile]) -> Result<(), String> {
    let removals: HashSet<_> = plan.iter().map(|file| file.relative.as_str()).collect();
    for file in plan {
        check_parents(root, &file.relative, &removals)?;
        let path = root.join(&file.relative);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() => check_directory(root, &path, &removals)?,
            Ok(meta) if meta.is_file() || meta.file_type().is_symlink() => {
                if !file.snapshotted {
                    return Err(
                        "Cannot overwrite an ignored or unsnapshotted file while rewinding.".into(),
                    );
                }
            }
            Ok(_) => return Err("Cannot rewind a special filesystem entry.".into()),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) => {}
            Err(error) => return Err(format!("Could not check a rewind path: {error}")),
        }
        if file.mode.as_deref() == Some("120000") {
            let bytes = symlink_bytes(file)?;
            // Check OS symlink constraints before mutating any project path.
            write_symlink(&file.source.with_extension("link"), &bytes)?;
        }
    }
    Ok(())
}

fn check_parents(root: &Path, relative: &str, removals: &HashSet<&str>) -> Result<(), String> {
    let mut path = root.to_path_buf();
    let parts: Vec<_> = relative.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err("Cannot rewind through a symlinked parent directory.".into())
            }
            Ok(meta) if !meta.is_dir() => {
                if removals.contains(
                    path.strip_prefix(root)
                        .map_err(|e| e.to_string())?
                        .to_str()
                        .ok_or("Invalid rewind path.")?,
                ) {
                    break;
                }
                return Err("A file blocks a rewind directory.".into());
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(format!("Could not check a rewind directory: {error}")),
        }
    }
    Ok(())
}

fn check_directory(root: &Path, path: &Path, removals: &HashSet<&str>) -> Result<(), String> {
    for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            check_directory(root, &entry.path(), removals)?;
        } else if !removals.contains(
            path_to_js(entry.path().strip_prefix(root).map_err(|e| e.to_string())?).as_str(),
        ) {
            return Err(
                "Cannot replace a directory containing ignored or unsnapshotted files.".into(),
            );
        }
    }
    Ok(())
}

fn apply_plan(
    root: &Path,
    plan: &[RestoreFile],
    touched: &mut HashSet<String>,
) -> Result<(), String> {
    let mut order: Vec<_> = plan.iter().collect();
    order.sort_by_key(|file| std::cmp::Reverse(file.relative.matches('/').count()));
    for file in &order {
        let path = root.join(&file.relative);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() => {
                remove_empty_directories(&path)?;
                touched.insert(file.relative.clone());
            }
            Ok(_) => {
                std::fs::remove_file(&path).map_err(|e| e.to_string())?;
                touched.insert(file.relative.clone());
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) => {}
            Err(error) => return Err(error.to_string()),
        }
        prune_parents(root, &path)?;
    }
    for file in plan {
        let Some(mode) = &file.mode else { continue };
        check_parents(root, &file.relative, &HashSet::new())?;
        let path = root.join(&file.relative);
        for (parent, mode) in file.parent_modes.iter().rev() {
            if !parent.exists() {
                #[cfg_attr(not(unix), allow(unused_mut))]
                let mut builder = std::fs::DirBuilder::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::DirBuilderExt;
                    builder.mode(*mode & 0o777);
                }
                builder.create(parent).map_err(|e| e.to_string())?;
                set_file_mode(parent, Some(*mode))?;
            }
        }
        std::fs::create_dir_all(path.parent().ok_or("Invalid rewind path.")?)
            .map_err(|e| e.to_string())?;
        if mode == "040000" {
            std::fs::create_dir(&path).map_err(|e| e.to_string())?;
            touched.insert(file.relative.clone());
            set_file_mode(&path, file.permissions)?;
        } else if mode == "120000" {
            write_symlink(&path, &symlink_bytes(file)?)?;
            touched.insert(file.relative.clone());
        } else {
            // create_new also refuses a symlink that appeared after preflight.
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(file.permissions.unwrap_or(0o666) & 0o777);
            }
            let mut output = options.open(&path).map_err(|e| e.to_string())?;
            touched.insert(file.relative.clone());
            set_file_mode(
                &path,
                file.permissions
                    .or(Some(if mode == "100755" { 0o755 } else { 0o644 })),
            )?;
            let mut source = std::fs::File::open(&file.source).map_err(|e| e.to_string())?;
            std::io::copy(&mut source, &mut output).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn remove_empty_directories(path: &Path) -> Result<(), String> {
    for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            return Err("A file appeared in a directory being rewound.".into());
        }
        remove_empty_directories(&entry.path())?;
    }
    std::fs::remove_dir(path).map_err(|e| e.to_string())
}

fn prune_parents(root: &Path, path: &Path) -> Result<(), String> {
    let mut parent = path.parent();
    while let Some(dir) = parent.filter(|dir| *dir != root && dir.starts_with(root)) {
        match std::fs::remove_dir(dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::DirectoryNotEmpty | std::io::ErrorKind::NotADirectory
                ) =>
            {
                break
            }
            Err(error) => {
                return Err(format!(
                    "Could not remove an empty rewind directory: {error}"
                ))
            }
        }
        parent = dir.parent();
    }
    Ok(())
}

fn validate_symlink(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() || bytes.contains(&0) {
        return Err("The saved symlink target is invalid.".into());
    }
    #[cfg(not(unix))]
    return Err("Rewinding symlinks is not supported on this platform.".into());
    #[cfg(unix)]
    Ok(())
}

fn write_symlink(path: &Path, bytes: &[u8]) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        std::os::unix::fs::symlink(std::ffi::OsStr::from_bytes(bytes), path)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(unix))]
    {
        let _ = (path, bytes);
        Err("Rewinding symlinks is not supported on this platform.".into())
    }
}
