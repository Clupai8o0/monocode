//! Slot 11c: the window's quota snapshot, written beside the Operator policy so
//! the engine's background role picks skip a harness that is out.

use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const MAX_SNAPSHOT_BYTES: usize = 64 * 1024;

fn snapshot_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("harness-quota.json"))
}

#[tauri::command]
pub fn harness_quota_save(app: AppHandle, text: String) -> Result<(), String> {
    save_at(&snapshot_path(&app)?, &text)
}

#[tauri::command]
pub fn harness_quota_load(app: AppHandle) -> Result<Option<String>, String> {
    Ok(std::fs::read_to_string(snapshot_path(&app)?)
        .ok()
        .filter(|text| text.len() <= MAX_SNAPSHOT_BYTES))
}

fn save_at(path: &Path, text: &str) -> Result<(), String> {
    if text.len() > MAX_SNAPSHOT_BYTES {
        return Err("Quota snapshot exceeds 64 KB".into());
    }
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|error| format!("Quota snapshot is malformed: {error}"))?;
    if value.get("v").and_then(|v| v.as_u64()) != Some(1) {
        return Err("Quota snapshot must have v 1".into());
    }
    let parent = path.parent().ok_or("Quota snapshot has no parent directory")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temp = parent.join(format!(".harness-quota-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = std::fs::File::create(&temp).map_err(|error| error.to_string())?;
        file.write_all(text.as_bytes()).map_err(|error| error.to_string())?;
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
    fn harness_quota_snapshot_saves_and_refuses_bad_input() {
        let dir = std::env::temp_dir().join(format!("monocode-quota-{}", uuid::Uuid::new_v4()));
        let path = dir.join("harness-quota.json");
        save_at(&path, r#"{"v":1,"savedAt":1,"until":{},"pools":{}}"#).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("savedAt"));
        assert!(save_at(&path, "nope").is_err());
        assert!(save_at(&path, r#"{"v":2}"#).is_err());
        assert!(std::fs::read_to_string(&path).unwrap().contains("\"v\":1"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
