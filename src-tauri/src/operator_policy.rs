use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

const MAX_POLICY_BYTES: usize = 256 * 1024;
mod verify;
pub(crate) use verify::run_command;
pub use verify::{VerifyOutcome, VerifyRuns};

#[tauri::command]
pub async fn operator_verify_run(
    app: AppHandle,
    state: tauri::State<'_, VerifyRuns>,
    project: String,
    cwd: String,
    run_id: String,
) -> Result<VerifyOutcome, String> {
    let (policy_root, command) = verify::command_at(&operator_policy_path(&app)?, &project)?;
    let lease = state.start(run_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let cwd = verify_checkout(&policy_root, Path::new(&cwd))?;
        verify::run_command(
            &cwd,
            &command,
            lease,
            std::time::Duration::from_secs(600),
            std::env::vars_os().collect(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn verify_checkout(project: &Path, cwd: &Path) -> Result<PathBuf, String> {
    let project = project.canonicalize().map_err(|e| e.to_string())?;
    let cwd = cwd.canonicalize().map_err(|e| e.to_string())?;
    if cwd != project {
        // Ask the trusted repository, never the proposed checkout's Git config.
        let trees = crate::worktrees::list(&project)?;
        // A project can be a monorepo subfolder. The proposed worker must
        // still be an exact registered root, never an arbitrary descendant.
        let project_registered = trees.iter().any(|tree| {
            !tree.prunable && crate::worktrees::contains_working_dir(Path::new(&tree.path), &project)
        });
        let key = verify::policy_key(&cwd.to_string_lossy());
        let checkout_registered = trees
            .iter()
            .any(|tree| !tree.prunable && verify::policy_key(&tree.path) == key);
        if !project_registered || !checkout_registered {
            return Err("Verify must run in the project or one of its Git worktrees".into());
        }
    }
    Ok(cwd)
}

#[tauri::command]
pub fn operator_verify_cancel(state: tauri::State<'_, VerifyRuns>, run_id: String) {
    state.cancel(&run_id);
}

pub fn operator_policy_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("operator-policy.json"))
}

#[tauri::command]
pub fn operator_policy_load(app: AppHandle) -> Result<Option<String>, String> {
    load_at(&operator_policy_path(&app)?)
}

/// Sent to every window after a save, so each drops its cached copy.
pub const OPERATOR_POLICY_CHANGED: &str = "operator-policy-changed";

#[tauri::command]
pub fn operator_policy_save(app: AppHandle, text: String) -> Result<(), String> {
    save_at(&operator_policy_path(&app)?, &text)?;
    let _ = app.emit(OPERATOR_POLICY_CHANGED, ());
    Ok(())
}

/// The path as it is on disk: symlinks resolved and, on macOS, the true
/// letter case. A path that does not exist (or is not local) comes back
/// unchanged. The Operator wall checks this so a symlink or a retyped
/// path cannot slip a session past a client project's wall.
#[tauri::command]
pub fn operator_path_canonical(path: String) -> String {
    canonical(&path)
}

fn canonical(path: &str) -> String {
    if path.is_empty() || path.starts_with("remote://") {
        return path.to_string();
    }
    resolve(Path::new(path)).to_string_lossy().into_owned()
}

/// A deleted folder or a broken link still belongs to the place it points into,
/// so resolve as much of the path as exists, one name at a time.
fn resolve(path: &Path) -> PathBuf {
    if let Ok(real) = path.canonicalize() {
        return real;
    }
    fn parts(path: &Path) -> impl Iterator<Item = std::ffi::OsString> + '_ {
        path.components().rev().map(|part| part.as_os_str().into())
    }
    let mut todo: Vec<_> = parts(path).collect();
    let mut real = PathBuf::new();
    // As many as macOS follows itself, so a loop ends.
    let mut links = 32;
    while let Some(part) = todo.pop() {
        match Path::new(&part).components().next() {
            Some(Component::ParentDir) => {
                if real.as_os_str().is_empty() {
                    real = std::env::current_dir().unwrap_or_default();
                }
                real.pop();
            }
            Some(Component::Normal(name)) => {
                let next = real.join(name);
                match next.read_link() {
                    Ok(target) if links > 0 => {
                        links -= 1;
                        todo.extend(parts(&target));
                    }
                    _ => real = next.canonicalize().unwrap_or(next),
                }
            }
            _ => real.push(part),
        }
    }
    real
}

fn load_at(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("{}: {error}", path.display())),
    }
}

fn save_at(path: &Path, text: &str) -> Result<(), String> {
    if text.len() > MAX_POLICY_BYTES {
        return Err("Operator policy exceeds 256 KB".into());
    }
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|error| format!("Operator policy is malformed: {error}"))?;
    if !value.is_object() || value.get("version").and_then(|v| v.as_u64()) != Some(1) {
        return Err("Operator policy must be an object with version 1".into());
    }
    let parent = path
        .parent()
        .ok_or("Operator policy has no parent directory")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temp = parent.join(format!(".operator-policy-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp).map_err(|error| error.to_string())?;
        file.write_all(text.as_bytes())
            .map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        std::fs::rename(&temp, path).map_err(|error| error.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_resolves_symlinks_and_keeps_unknown_paths() {
        let dir = std::env::temp_dir().join(format!("monocode-canonical-{}", uuid::Uuid::new_v4()));
        let real = dir.join("clients").join("acme");
        std::fs::create_dir_all(&real).unwrap();
        let real = std::fs::canonicalize(&real).unwrap();
        let link = dir.join("link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &link).unwrap();
        #[cfg(unix)]
        assert_eq!(canonical(link.to_str().unwrap()), real.to_string_lossy());
        #[cfg(target_os = "macos")]
        assert_eq!(
            canonical(
                &real
                    .to_string_lossy()
                    .replace("clients/acme", "CLIENTS/Acme")
            ),
            real.to_string_lossy()
        );
        assert_eq!(
            canonical("/no/such/monocode/path"),
            "/no/such/monocode/path"
        );
        assert_eq!(canonical("remote://host/x"), "remote://host/x");
        assert_eq!(
            canonical("../no-such/tree"),
            std::env::current_dir()
                .unwrap()
                .parent()
                .unwrap()
                .join("no-such/tree")
                .to_string_lossy()
        );
        #[cfg(unix)]
        {
            let gone = real.join("gone").join("tree");
            assert_eq!(
                canonical(link.join("gone/tree").to_str().unwrap()),
                gone.to_string_lossy()
            );
            assert_eq!(
                canonical(link.join("gone/../tree").to_str().unwrap()),
                real.join("tree").to_string_lossy()
            );
            assert_eq!(
                canonical(dir.join("missing/../link/tree").to_str().unwrap()),
                real.join("tree").to_string_lossy()
            );
            let broken = dir.join("broken");
            std::os::unix::fs::symlink("link/gone/tree", &broken).unwrap();
            assert_eq!(canonical(broken.to_str().unwrap()), gone.to_string_lossy());
            let looped = dir.join("looped");
            std::os::unix::fs::symlink("looped", &looped).unwrap();
            assert!(canonical(looped.to_str().unwrap()).ends_with("looped"));
            let growing = dir.join("growing");
            std::os::unix::fs::symlink("growing/x", &growing).unwrap();
            assert!(canonical(growing.to_str().unwrap()).contains("growing/x"));
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    struct PolicyFile(PathBuf);

    impl PolicyFile {
        fn new() -> Self {
            Self(
                std::env::temp_dir()
                    .join(format!("monocode-operator-policy-{}", uuid::Uuid::new_v4()))
                    .join("operator-policy.json"),
            )
        }
    }

    impl Drop for PolicyFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.0.parent().unwrap());
        }
    }

    #[test]
    fn operator_policy_round_trip_and_replacement() {
        let file = PolicyFile::new();
        let first = r#"{"version":1,"clientFolders":["/clients"]}"#;
        save_at(&file.0, first).unwrap();
        assert_eq!(load_at(&file.0).unwrap().as_deref(), Some(first));
        let second = r#"{"version":1,"projects":{"/personal":{"operator":true}}}"#;
        save_at(&file.0, second).unwrap();
        assert_eq!(load_at(&file.0).unwrap().as_deref(), Some(second));
        assert_eq!(
            std::fs::read_dir(file.0.parent().unwrap()).unwrap().count(),
            1
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&file.0).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn operator_policy_refuses_non_object_and_invalid_json() {
        let file = PolicyFile::new();
        for text in ["[]", "null", "1", "true", "\"text\"", "{"] {
            assert!(save_at(&file.0, text).is_err(), "accepted {text}");
            assert!(!file.0.exists());
        }
    }

    #[test]
    fn operator_policy_refuses_wrong_or_missing_version() {
        let file = PolicyFile::new();
        for text in [
            r#"{}"#,
            r#"{"version":2}"#,
            r#"{"version":"1"}"#,
            r#"{"version":true}"#,
        ] {
            assert!(save_at(&file.0, text).is_err(), "accepted {text}");
        }
    }

    #[test]
    fn operator_policy_limits_bytes_and_preserves_previous_file() {
        let file = PolicyFile::new();
        let prefix = r#"{"version":1,"extra":""#;
        let at_limit = format!(
            "{prefix}{}\"}}",
            "x".repeat(MAX_POLICY_BYTES - prefix.len() - 2)
        );
        assert_eq!(at_limit.len(), MAX_POLICY_BYTES);
        save_at(&file.0, &at_limit).unwrap();
        let too_large = format!("{prefix}{}\"}}", "é".repeat(MAX_POLICY_BYTES / 2));
        assert!(save_at(&file.0, &too_large).is_err());
        assert_eq!(load_at(&file.0).unwrap(), Some(at_limit));
    }

    #[test]
    fn operator_policy_missing_file_is_none() {
        let file = PolicyFile::new();
        assert_eq!(load_at(&file.0).unwrap(), None);
    }
}
