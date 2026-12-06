use super::*;

/// Filter with saved attributes inside the project and live rules outside it.
pub(super) struct RestoreAttributes {
    repo: PathBuf,
    tree: String,
}

impl RestoreAttributes {
    pub(super) fn new(
        root: &Path,
        current: &str,
        target: &str,
        stage: &Path,
    ) -> Result<Self, String> {
        let repo = repository_root(root)?;
        let index = stage.join("attributes-index");
        let run =
            |args: &[&str]| checked_output(git_command(&repo, args).env("GIT_INDEX_FILE", &index));
        run(&["read-tree", target])?;
        let include_live = |relative: &Path| -> Result<(), String> {
            let source = repo.join(relative);
            if std::fs::symlink_metadata(&source)
                .map_err(|e| e.to_string())?
                .is_file()
            {
                let oid = String::from_utf8(run(&[
                    "hash-object",
                    "-w",
                    "--no-filters",
                    "--",
                    &path_to_js(&source),
                ])?)
                .map_err(|e| e.to_string())?;
                run(&[
                    "update-index",
                    "--add",
                    "--cacheinfo",
                    "100644",
                    oid.trim(),
                    &path_to_js(relative),
                ])?;
            }
            Ok(())
        };
        // Ignored attributes are used by snapshot clean filters but omitted
        // from both snapshots. Keep their rules when the restore leaves them.
        let current_paths = run_git(&repo, &["ls-tree", "-r", "--name-only", "-z", current])?;
        let target_paths = run(&["ls-files", "-z"])?;
        let known: HashSet<_> = current_paths
            .split(|byte| *byte == 0)
            .chain(target_paths.split(|byte| *byte == 0))
            .collect();
        let ignored = checked_output(
            git_command(
                &repo,
                &[
                    "ls-files",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                    "-z",
                    "--",
                    ":(glob)**/.gitattributes",
                ],
            )
            .env_remove("GIT_LITERAL_PATHSPECS"),
        )?;
        for relative in ignored
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
        {
            if !known.contains(relative) {
                let relative = Path::new(std::str::from_utf8(relative).map_err(|e| e.to_string())?);
                if repo.join(relative).starts_with(root) {
                    include_live(relative)?;
                }
            }
        }
        // Ancestors outside a nested project are not being restored; their
        // live rules still govern that project's working bytes.
        let mut parent = root.parent();
        while let Some(dir) = parent.filter(|dir| dir.starts_with(&repo)) {
            let relative = dir
                .strip_prefix(&repo)
                .map_err(|e| e.to_string())?
                .join(".gitattributes");
            let source = repo.join(&relative);
            match std::fs::symlink_metadata(&source) {
                Ok(meta) if meta.is_file() => {
                    include_live(&relative)?;
                }
                Ok(_) => {
                    run(&[
                        "update-index",
                        "--force-remove",
                        "--",
                        &path_to_js(&relative),
                    ])?;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    run(&[
                        "update-index",
                        "--force-remove",
                        "--",
                        &path_to_js(&relative),
                    ])?;
                }
                Err(error) => return Err(format!("Could not read Git attributes: {error}")),
            }
            parent = dir.parent();
        }
        let tree = String::from_utf8(run(&["write-tree"])?)
            .map_err(|e| e.to_string())?
            .trim()
            .to_string();
        Ok(Self { repo, tree })
    }

    pub(super) fn command(&self, args: &[&str]) -> Command {
        let mut command = git_command(&self.repo, args);
        command.env("GIT_ATTR_SOURCE", &self.tree);
        command
    }
}
