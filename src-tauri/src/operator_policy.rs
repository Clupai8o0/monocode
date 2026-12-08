use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const MAX_POLICY_BYTES: usize = 256 * 1024;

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

#[tauri::command]
pub fn operator_policy_save(app: AppHandle, text: String) -> Result<(), String> {
    save_at(&operator_policy_path(&app)?, &text)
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
