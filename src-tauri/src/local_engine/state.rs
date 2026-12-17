use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{LOCAL_ENGINE_MACHINE_ID, LOCAL_ENGINE_MACHINE_NAME, MIN_NODE_VERSION};
use crate::remote::{self, StoredMachine};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct HostRunning {
    pub pid: u32,
    pub port: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AppEngineRecord {
    pub bundle_hash: String,
    pub port: u16,
    pub node_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AppCredential {
    pub token: String,
    pub environment_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum ReuseDecision {
    Reuse { pid: u32, port: u16 },
    Restart { reason: String },
}

pub(super) fn is_disabled_by_env(value: Option<&str>) -> bool {
    value.map(str::trim) == Some("0")
}

pub(super) fn parse_node_version(raw: &str) -> Result<(u32, u32, u32), String> {
    let token = raw
        .split_whitespace()
        .next()
        .ok_or_else(|| "Node.js returned an empty version string".to_string())?;
    let stripped = token.strip_prefix(['v', 'V']).unwrap_or(token);
    let core = stripped.split(['-', '+']).next().unwrap_or(stripped);
    let mut parts = core.split('.');
    let parse_part = |part: Option<&str>| -> Option<u32> {
        let text = part?;
        if !text.is_empty() && text.chars().all(|c| c.is_ascii_digit()) {
            text.parse::<u32>().ok()
        } else {
            None
        }
    };
    let (Some(major), Some(minor), Some(patch), None) = (
        parse_part(parts.next()),
        parse_part(parts.next()),
        parse_part(parts.next()),
        parts.next(),
    ) else {
        return Err(format!("Could not parse Node.js version from {token:?}"));
    };
    if (major, minor) < MIN_NODE_VERSION {
        return Err(format!(
            "Node.js {}.{} or newer is required for the background engine (found {token})",
            MIN_NODE_VERSION.0, MIN_NODE_VERSION.1
        ));
    }
    Ok((major, minor, patch))
}

pub(crate) fn resolve_host_script(
    resource_dir: Option<&Path>,
    debug_build: bool,
) -> Result<PathBuf, String> {
    if let Some(bundled) = resource_dir
        .map(|dir| dir.join("host").join("monocode-host.mjs"))
        .filter(|path| path.is_file())
    {
        return Ok(bundled);
    }
    if debug_build {
        if let Some(built) = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|repo| repo.join("build").join("host").join("monocode-host.mjs"))
            .filter(|path| path.is_file())
        {
            return Ok(built);
        }
        return Err("Host bundle not found (run `npm run host:build`).".into());
    }
    Err("Bundled host script host/monocode-host.mjs is missing.".into())
}

pub(super) fn sha256_file(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path)
        .map_err(|error| format!("Could not read host script {}: {error}", path.display()))?;
    let digest = Sha256::digest(&bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

pub(super) fn running_path(data_dir: &Path) -> PathBuf {
    data_dir.join("running.json")
}

pub(super) fn app_engine_path(data_dir: &Path) -> PathBuf {
    data_dir.join("app-engine.json")
}

pub(super) fn credential_path(data_dir: &Path) -> PathBuf {
    data_dir.join("app-credential.json")
}

pub(super) fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub(super) fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    Ok(())
}

pub(super) fn write_private_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{} has no parent directory", path.display()))?;
    ensure_private_dir(parent)?;
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let temp = parent.join(format!(".local-engine-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|e| e.to_string())?;
        }
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(&temp, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

pub(super) fn decide_reuse(
    data_dir: &Path,
    bundle_hash: &str,
    is_pid_alive: impl Fn(u32) -> bool,
) -> ReuseDecision {
    let Some(running) = read_json::<HostRunning>(&running_path(data_dir)) else {
        return ReuseDecision::Restart {
            reason: "running.json missing or invalid".into(),
        };
    };
    if running.pid == 0 || running.port == 0 {
        return ReuseDecision::Restart {
            reason: "running.json has invalid pid or port".into(),
        };
    }
    let Some(app_engine) = read_json::<AppEngineRecord>(&app_engine_path(data_dir)) else {
        return ReuseDecision::Restart {
            reason: "app-engine.json missing or invalid".into(),
        };
    };
    if !is_pid_alive(running.pid) {
        return ReuseDecision::Restart {
            reason: format!("pid {} is not alive", running.pid),
        };
    }
    if app_engine.bundle_hash != bundle_hash {
        return ReuseDecision::Restart {
            reason: "host bundle hash changed".into(),
        };
    }
    ReuseDecision::Reuse {
        pid: running.pid,
        port: running.port,
    }
}

pub(super) fn upsert_local_engine_machine(
    store_lock: &Mutex<()>,
    store_file: &Path,
    port: u16,
    environment_id: &str,
    token: &str,
) -> Result<StoredMachine, String> {
    let _guard = store_lock
        .lock()
        .map_err(|_| "Connection store is locked".to_string())?;
    // The app writes this file too; re-read under the file lock before merging.
    let _file_lock = remote::lock_store_file(store_file)?;
    let mut machines = remote::read(store_file)?;
    let next = StoredMachine {
        id: LOCAL_ENGINE_MACHINE_ID.to_string(),
        name: LOCAL_ENGINE_MACHINE_NAME.to_string(),
        endpoint: format!("http://127.0.0.1:{port}"),
        environment_id: environment_id.to_string(),
        token: token.to_string(),
        ssh: None,
    };
    let mut replaced = false;
    machines.retain_mut(|entry| {
        if entry.id == LOCAL_ENGINE_MACHINE_ID || entry.environment_id == environment_id {
            if !replaced {
                *entry = next.clone();
                replaced = true;
                true
            } else {
                false
            }
        } else {
            true
        }
    });
    if !replaced {
        machines.push(next.clone());
    }
    remote::write(store_file, &machines)?;
    Ok(next)
}
