use super::*;

pub(super) fn prepare_restore(
    root: &Path,
    target: &str,
    head: Option<&str>,
    current: &str,
    head_moved: bool,
) -> Result<(RestoreStage, Vec<RestoreFile>), String> {
    let stage = RestoreStage::new()?;
    let plan = restore_plan(root, current, target, &stage.0)?;
    preflight(root, &plan)?;
    check_ignored_restores(root, target, head, current, &plan, &stage.0, head_moved)?;
    Ok((stage, plan))
}

/// Shared by Rewind, Undo, and failure rollback: restore the same files, HEAD,
/// and staged tree without creating another Undo operation on rollback failure.
pub(super) fn apply_restore(
    root: &Path,
    plan: &[RestoreFile],
    head: Option<&str>,
    index: Option<&str>,
    touched: &mut HashSet<String>,
) -> Result<(), String> {
    if let Some(head) = head {
        run_git(root, &["reset", "--mixed", "-q", head])?;
    }
    apply_plan(root, plan, touched)?;
    if let Some(tree) = index {
        run_git(root, &["read-tree", tree])?;
    }
    // This only refreshes cached stat info. Dirty entries return a nonzero exit code.
    let _ = run_git(root, &["update-index", "-q", "--refresh"]);
    Ok(())
}

pub(super) struct Rollback {
    stage: RestoreStage,
    plan: Vec<RestoreFile>,
    index_path: PathBuf,
    index_saved: bool,
}

impl Rollback {
    pub(super) fn new(root: &Path) -> Result<Self, String> {
        let stage = RestoreStage::new()?;
        let index = String::from_utf8(run_git(root, &["rev-parse", "--git-path", "index"])?)
            .map_err(|e| e.to_string())?;
        let index_path = root.join(index.trim_end_matches(['\r', '\n']));
        let index_saved = match std::fs::copy(&index_path, stage.0.join("index-backup")) {
            Ok(_) => true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.to_string()),
        };
        Ok(Self {
            stage,
            plan: Vec::new(),
            index_path,
            index_saved,
        })
    }

    pub(super) fn prepare_files(
        &mut self,
        root: &Path,
        plan: &[RestoreFile],
    ) -> Result<(), String> {
        for (index, file) in plan.iter().enumerate() {
            // Back up only validated plan paths, without Git filters or any
            // traversal of ignored files. Keep exact bytes and permissions.
            let path = root.join(&file.relative);
            let source = self.stage.0.join(format!("original-{index}"));
            let mut permissions = None;
            let mode = match std::fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => {
                    std::fs::copy(&path, &source).map_err(|e| e.to_string())?;
                    permissions = file_mode(&path);
                    Some(
                        if permissions.is_some_and(|mode| mode & 0o111 != 0) {
                            "100755"
                        } else {
                            "100644"
                        }
                        .into(),
                    )
                }
                Ok(meta) if meta.file_type().is_symlink() => {
                    let link = std::fs::read_link(&path).map_err(|e| e.to_string())?;
                    std::fs::write(&source, link.as_os_str().as_encoded_bytes())
                        .map_err(|e| e.to_string())?;
                    Some("120000".into())
                }
                Ok(meta) if meta.is_dir() => {
                    permissions = directory_mode(&path);
                    Some("040000".into())
                }
                Ok(_) => return Err("Cannot back up a special filesystem entry.".into()),
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                    ) =>
                {
                    None
                }
                Err(error) => return Err(error.to_string()),
            };
            let mut parent_modes = Vec::new();
            let mut parent = path.parent();
            while let Some(dir) = parent.filter(|dir| *dir != root && dir.starts_with(root)) {
                if let Some(mode) = directory_mode(dir) {
                    parent_modes.push((dir.to_path_buf(), mode));
                }
                parent = dir.parent();
            }
            self.plan.push(RestoreFile {
                relative: file.relative.clone(),
                snapshotted: true,
                mode,
                source,
                permissions,
                parent_modes,
            });
        }
        Ok(())
    }

    pub(super) fn restore(
        mut self,
        root: &Path,
        point: &UndoPoint,
        touched: &HashSet<String>,
    ) -> Result<(), String> {
        if current_branch(root) != point.branch {
            return Err("The checked-out branch changed during rewind.".into());
        }
        // Never snapshot a partially restored checkout: missing ignore rules
        // could expose secrets. Only restore paths we actually mutated.
        self.plan.retain(|file| touched.contains(&file.relative));
        preflight(root, &self.plan)?;
        apply_restore(
            root,
            &self.plan,
            point.head.as_deref().filter(|_| point.head_moved),
            point.index_tree.as_deref(),
            &mut HashSet::new(),
        )?;
        self.restore_index()
    }

    fn restore_index(&self) -> Result<(), String> {
        // read-tree restores staged content; the saved index also preserves
        // intent-to-add, skip-worktree, assume-unchanged, and cached metadata.
        let lock = self.index_path.with_extension("lock");
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
            .map_err(|e| e.to_string())?;
        let result = (|| {
            if self.index_saved {
                let mut source = std::fs::File::open(self.stage.0.join("index-backup"))
                    .map_err(|e| e.to_string())?;
                std::io::copy(&mut source, &mut output).map_err(|e| e.to_string())?;
                output.sync_all().map_err(|e| e.to_string())?;
                std::fs::rename(&lock, &self.index_path).map_err(|e| e.to_string())
            } else {
                std::fs::remove_file(&self.index_path).map_err(|e| e.to_string())
            }
        })();
        if result.is_err() || !self.index_saved {
            let _ = std::fs::remove_file(lock);
        }
        result
    }
}

fn directory_mode(path: &Path) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::symlink_metadata(path)
            .ok()
            .filter(|meta| meta.is_dir())
            .map(|meta| meta.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}
