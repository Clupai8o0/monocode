//! Outside-agent credentials and audit trail. Only hashes are persisted.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

mod commands;
pub(crate) mod endpoint;
mod learn;
mod stdio;
pub use commands::*;
pub use stdio::{handle_line, run_stdio};

const ACCESS_FILE: &str = "mcp-access.json";
const LOG_FILE: &str = "mcp-access-log.jsonl";
pub const ENDPOINT_FILE: &str = "mcp-endpoint";
const MAX_LOG_LINES: usize = 500;
pub const WHOAMI: &str = "mcp.whoami";
pub(crate) const MAX_LEARN_INPUT: usize = 256 * 1024;
pub(crate) const REQUEST_TIMEOUT: &str = "Control request timed out. Retry with the same request ID.";
pub const ACCESS_OFF: &str =
    "Outside agent access is off in MonoCode. Turn it on in Settings > MCP.";
static LOG_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    Read,
    Supervised,
    Full,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Learn {
    #[default]
    Off,
    Read,
    Edit,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub id: String,
    pub name: String,
    pub level: Level,
    #[serde(default)]
    pub learn: Learn,
    pub projects: Vec<String>,
    pub token_hash: String,
    pub created_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Access {
    pub enabled: bool,
    pub clients: Vec<Client>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caller {
    pub id: String,
    pub name: String,
    pub level: Level,
    pub learn: Learn,
    pub projects: Vec<String>,
}

impl From<&Client> for Caller {
    fn from(client: &Client) -> Self {
        Self {
            id: client.id.clone(),
            name: client.name.clone(),
            level: client.level,
            learn: client.learn,
            projects: client.projects.clone(),
        }
    }
}

/// Public settings never include the credential hash.
pub fn public_client(client: &Client) -> Value {
    json!({"id": client.id, "name": client.name, "level": client.level, "learn": client.learn,
        "projects": client.projects, "createdAt": client.created_at})
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LogEntry {
    pub at: u64,
    pub client: String,
    pub action: String,
    pub target: Option<String>,
    pub ok: bool,
    pub error: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

pub fn hash_token(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

/// A unique, private temporary file prevents partial reads and symlink writes.
pub fn write_private(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temporary = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&temporary, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

pub fn load_access(dir: &Path) -> Result<Access, String> {
    match std::fs::read(dir.join(ACCESS_FILE)) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Invalid MCP access settings".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Access::default()),
        Err(_) => Err("Could not read MCP access settings".into()),
    }
}

fn save_access(dir: &Path, access: &Access) -> Result<(), String> {
    write_private(
        &dir.join(ACCESS_FILE),
        &serde_json::to_string_pretty(access).map_err(|e| e.to_string())?,
    )
}

fn lock_access(dir: &Path) -> Result<crate::file_lock::FileLock, String> {
    // The settings file is replaced by rename, so lock a stable sibling.
    crate::file_lock::FileLock::require(
        &dir.join("mcp-access.lock"),
        std::time::Duration::from_secs(5),
    )
}

pub fn set_enabled(dir: &Path, enabled: bool) -> Result<(), String> {
    let _guard = lock_access(dir)?;
    let mut access = load_access(dir)?;
    access.enabled = enabled;
    save_access(dir, &access)
}

pub fn create_client(
    dir: &Path,
    name: &str,
    level: Level,
    projects: Vec<String>,
    learn: Learn,
) -> Result<(Client, String), String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err("Give the client a name of 1–64 characters".into());
    }
    if (projects.is_empty() && learn == Learn::Off)
        || projects.iter().any(|project| project.trim().is_empty())
    {
        return Err("Choose at least one project".into());
    }
    let _guard = lock_access(dir)?;
    let mut access = load_access(dir)?;
    if access.clients.iter().any(|client| client.name == name) {
        return Err("A client with that name already exists".into());
    }
    let token = format!(
        "mcm_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let client = Client {
        id: uuid::Uuid::new_v4().simple().to_string(),
        name: name.into(),
        level,
        learn,
        projects,
        token_hash: hash_token(&token),
        created_at: now_ms(),
    };
    access.clients.push(client.clone());
    save_access(dir, &access)?;
    Ok((client, token))
}

pub fn revoke_client(dir: &Path, id: &str) -> Result<(), String> {
    let _guard = lock_access(dir)?;
    let mut access = load_access(dir)?;
    access.clients.retain(|client| client.id != id);
    save_access(dir, &access)
}

const KNOWN_ACTIONS: [&str; 9] = [
    WHOAMI,
    "sessions.list",
    "sessions.read",
    "sessions.send",
    "sessions.start",
    "sessions.stop",
    "learn.status",
    "learn.pack.read",
    "learn.roadmap.save",
];

pub fn action_allowed(level: Level, learn: Learn, action: &str) -> bool {
    matches!(action, WHOAMI | "sessions.list" | "sessions.read")
        || (level != Level::Read
            && matches!(action, "sessions.send" | "sessions.start" | "sessions.stop"))
        || (learn != Learn::Off && matches!(action, "learn.status" | "learn.pack.read"))
        || (learn == Learn::Edit && action == "learn.roadmap.save")
}

/// Reloaded on every call; disabled access and corrupt settings fail closed.
/// The callback includes identity even for refusals, for a useful audit trail.
pub fn dispatch(
    dir: &Path,
    token: &str,
    action: &str,
    input: &Value,
    execute: impl FnOnce(&Client) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut name = "unknown".to_string();
    let result = (|| {
        let access = load_access(dir)?;
        let hash = hash_token(token);
        let client = access
            .clients
            .iter()
            .find(|client| client.token_hash == hash);
        if let Some(client) = client {
            name = client.name.clone();
        }
        if !access.enabled {
            return Err(ACCESS_OFF.into());
        }
        let client = client.ok_or("This MCP client was revoked or its token is wrong")?;
        if !action_allowed(client.level, client.learn, action) {
            if action.starts_with("learn.") {
                return Err("This client's Learning setting does not allow that action".into());
            }
            return Err(format!(
                "Action is not allowed for this MCP client's {:?} level",
                client.level
            ));
        }
        if action == WHOAMI {
            return Ok(json!({"ok": true, "result": {
                "level": client.level, "learn": learn::effective(dir, client),
                "projects": client.projects, "name": client.name}}));
        }
        if action.starts_with("learn.") {
            if learn::effective(dir, client) == Learn::Off {
                return Err(
                    "Learning is unavailable for a client project or unreadable policy".into(),
                );
            }
            stdio::validate_learn(action, input)?;
        }
        execute(client)
    })();
    log_call(
        dir,
        &name,
        token,
        action,
        input,
        result.as_ref().map_err(String::as_str),
    );
    result
}

pub fn log_target(input: &Value) -> Option<String> {
    ["sessionId", "project"]
        .iter()
        .find_map(|key| input.get(key).and_then(Value::as_str))
        .map(str::to_string)
}

fn log_call(
    dir: &Path,
    client: &str,
    token: &str,
    action: &str,
    input: &Value,
    result: Result<&Value, &str>,
) {
    // Errors can echo JSON arguments; cover raw and JSON-escaped secrets.
    let mut secrets = Vec::new();
    for secret in [
        token,
        input.get("prompt").and_then(Value::as_str).unwrap_or(""),
    ] {
        // A few characters reveal nothing, and replacing them would mangle
        // ordinary words in the log.
        if secret.chars().count() < 8 {
            continue;
        }
        secrets.push(secret.to_string());
        if let Ok(encoded) = serde_json::to_string(secret) {
            secrets.push(encoded[1..encoded.len() - 1].to_string());
        }
    }
    // Replace the complete prompt before a token contained within it.
    secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    let redact = |value: &str| {
        let mut value = value.to_string();
        for secret in &secrets {
            value = value.replace(secret, "[redacted]");
        }
        value
    };
    let ok = matches!(result, Ok(reply) if reply.get("ok").and_then(Value::as_bool) == Some(true));
    let error = match result {
        Err(error) => Some(redact(error)),
        Ok(reply) if !ok => Some(redact(
            reply
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Request failed"),
        )),
        _ => None,
    };
    let entry = LogEntry {
        at: now_ms(),
        client: redact(client),
        action: if KNOWN_ACTIONS.contains(&action) {
            action.to_string()
        } else {
            "invalid-action".to_string()
        },
        target: log_target(input).map(|target| redact(&target)),
        ok,
        error,
    };
    let _guard = LOG_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let path = dir.join(LOG_FILE);
    let mut lines: Vec<String> = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect();
    if let Ok(line) = serde_json::to_string(&entry) {
        lines.push(line);
    }
    let start = lines.len().saturating_sub(MAX_LOG_LINES);
    let _ = write_private(&path, &(lines[start..].join("\n") + "\n"));
}

pub fn read_log(dir: &Path, limit: usize) -> Vec<LogEntry> {
    std::fs::read_to_string(dir.join(LOG_FILE))
        .unwrap_or_default()
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str(line).ok())
        .take(limit.min(MAX_LOG_LINES))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_prompts_and_tokens_do_not_mangle_the_log()
    {
        let dir = std::env::temp_dir().join(format!("mcp-log-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        log_call(&dir, "codex", "e", "sessions.send", &json!({"prompt": "s"}), Err("sessions failed"));
        let log = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
        assert!(log.contains("\"action\":\"sessions.send\""), "{log}");
        assert!(log.contains("sessions failed"), "{log}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unknown_action_never_logs_its_text()
    {
        let dir = std::env::temp_dir().join(format!("mcp-log-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let token = "tok-SECRET-0123456789";
        log_call(&dir, "codex", token, &format!("do {token}"), &json!({}), Err("nope"));
        let log = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
        assert!(!log.contains(token), "{log}");
        assert!(log.contains("\"action\":\"invalid-action\""), "{log}");
        let _ = std::fs::remove_dir_all(&dir);
    }
    use std::path::PathBuf;

    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("monocode-mcp-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn client(&self, level: Level) -> (Client, String) {
            create_client(&self.0, "codex", level, vec!["/repo".into()], Learn::Off).unwrap()
        }
        fn call(&self, token: &str, action: &str) -> Result<Value, String> {
            dispatch(&self.0, token, action, &json!({}), |_| {
                Ok(json!({"ok": true}))
            })
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn default_is_off_and_creating_a_client_does_not_enable_access() {
        let dir = Dir::new();
        let access = load_access(&dir.0).unwrap();
        assert!(!access.enabled);
        assert!(access.clients.is_empty());
        let (_, token) = dir.client(Level::Full);
        assert_eq!(dir.call(&token, WHOAMI).unwrap_err(), ACCESS_OFF);
        assert_eq!(read_log(&dir.0, 1)[0].client, "codex");
    }

    #[test]
    fn stores_only_a_hash_and_public_settings_have_no_hash() {
        let dir = Dir::new();
        let (client, token) = dir.client(Level::Read);
        assert!(token.starts_with("mcm_"));
        assert_eq!(token.len(), 68);
        assert!(token[4..].bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(client.token_hash, hash_token(&token));
        let stored = std::fs::read_to_string(dir.0.join(ACCESS_FILE)).unwrap();
        assert!(!stored.contains(&token));
        assert!(stored.contains(&client.token_hash));
        assert!(public_client(&client).get("tokenHash").is_none());
        assert_eq!(public_client(&client)["createdAt"], client.created_at);
    }

    #[test]
    fn validates_name_projects_and_uniqueness() {
        let dir = Dir::new();
        let create =
            |name: &str, level, projects| create_client(&dir.0, name, level, projects, Learn::Off);
        for name in ["".to_string(), " ".to_string(), "x".repeat(65)] {
            assert!(create(&name, Level::Read, vec!["/repo".into()]).is_err());
        }
        assert!(create("c", Level::Read, vec![]).is_err());
        assert!(create("c", Level::Read, vec![" ".into()]).is_err());
        dir.client(Level::Read);
        assert!(create(" codex ", Level::Full, vec!["/a".into()]).is_err());
        assert!(create(&"é".repeat(64), Level::Read, vec!["/a".into()]).is_ok());
    }

    #[test]
    fn revocation_and_disabling_take_effect_on_the_next_call() {
        let dir = Dir::new();
        let (client, token) = dir.client(Level::Full);
        set_enabled(&dir.0, true).unwrap();
        assert!(dir.call(&token, "sessions.send").is_ok());
        set_enabled(&dir.0, false).unwrap();
        assert_eq!(dir.call(&token, "sessions.send").unwrap_err(), ACCESS_OFF);
        set_enabled(&dir.0, true).unwrap();
        assert!(dir.call(&token, "sessions.send").is_ok());
        revoke_client(&dir.0, &client.id).unwrap();
        assert!(load_access(&dir.0).unwrap().enabled);
        assert!(dir.call(&token, WHOAMI).unwrap_err().contains("revoked"));
        assert!(!read_log(&dir.0, 1)[0].ok);
    }

    #[test]
    fn levels_gate_all_actions_and_never_expose_device_or_delete() {
        for level in [Level::Read, Level::Supervised, Level::Full] {
            for action in [WHOAMI, "sessions.list", "sessions.read"] {
                assert!(action_allowed(level, Learn::Off, action));
            }
            for action in ["sessions.send", "sessions.start", "sessions.stop"] {
                assert_eq!(
                    action_allowed(level, Learn::Edit, action),
                    level != Level::Read
                );
            }
            for action in [
                "sessions.delete",
                "sessions.archive",
                "device.list",
                "unknown",
                "",
            ] {
                assert!(!action_allowed(level, Learn::Edit, action));
            }
        }
    }

    #[test]
    fn refusals_are_logged_and_whoami_does_not_execute() {
        let dir = Dir::new();
        let (_, token) = dir.client(Level::Read);
        set_enabled(&dir.0, true).unwrap();
        let who = dispatch(&dir.0, &token, WHOAMI, &json!({}), |_| {
            panic!("must not execute")
        })
        .unwrap();
        assert_eq!(
            who["result"],
            json!({"name": "codex", "level": "read", "learn": "off", "projects": ["/repo"]})
        );
        assert!(dir
            .call(&token, "sessions.start")
            .unwrap_err()
            .contains("level"));
        assert!(dir
            .call("guess", "sessions.list")
            .unwrap_err()
            .contains("token"));
        let log = read_log(&dir.0, 3);
        assert_eq!(log[0].client, "unknown");
        assert!(!log[0].ok);
        assert!(!log[1].ok);
        assert!(log[2].ok);
    }

    #[test]
    fn corrupt_settings_fail_closed() {
        let dir = Dir::new();
        let (_, token) = dir.client(Level::Full);
        std::fs::write(dir.0.join(ACCESS_FILE), "{broken").unwrap();
        assert!(dir.call(&token, WHOAMI).is_err());
        assert!(set_enabled(&dir.0, true).is_err());
    }

    #[test]
    fn log_target_only_keeps_a_session_or_project() {
        assert_eq!(
            log_target(&json!({"sessionId": "s1", "project": "/repo", "prompt": "secret"})),
            Some("s1".into())
        );
        assert_eq!(
            log_target(&json!({"project": "/repo", "prompt": "secret"})),
            Some("/repo".into())
        );
        assert_eq!(
            log_target(&json!({"prompt": "secret", "device": "x"})),
            None
        );
    }

    #[test]
    fn log_never_contains_a_prompt_or_token_even_in_executor_errors() {
        let dir = Dir::new();
        let (_, token) = dir.client(Level::Full);
        set_enabled(&dir.0, true).unwrap();
        let input = json!({"project": "/repo", "sessionId": "s1", "prompt": "private prompt"});
        let _ = dispatch(&dir.0, &token, "sessions.send", &input, |_| {
            Ok(json!({"ok": false, "error": format!("private prompt {token}")}))
        });
        let stored = std::fs::read_to_string(dir.0.join(LOG_FILE)).unwrap();
        assert!(!stored.contains("private prompt"));
        assert!(!stored.contains(&token));
        let log = read_log(&dir.0, 1);
        assert!(!log[0].ok);
        assert_eq!(log[0].target.as_deref(), Some("s1"));
        assert!(log[0].error.as_ref().unwrap().contains("[redacted]"));
    }

    #[test]
    fn log_redacts_json_escaped_multiline_prompts_and_overlapping_tokens() {
        let dir = Dir::new();
        let (_, token) = dir.client(Level::Full);
        set_enabled(&dir.0, true).unwrap();
        let prompt = format!("private\n\"plan\" {token} end");
        let input = json!({"project": "/repo", "prompt": prompt});
        let _ = dispatch(&dir.0, &token, "sessions.send", &input, |_| {
            Err(format!("Invalid arguments: {input}"))
        });
        let log = read_log(&dir.0, 1);
        let error = log[0].error.as_ref().unwrap();
        assert!(!error.contains("private"));
        assert!(!error.contains(&token));
        assert!(!error.contains("end"));
        assert!(error.contains("[redacted]"));
    }

    #[test]
    fn log_is_bounded_and_newest_first_even_when_failure_has_no_error() {
        let dir = Dir::new();
        for index in 0..505 {
            log_call(
                &dir.0,
                &format!("c{index}"),
                "",
                "sessions.read",
                &json!({}),
                Ok(&json!({"ok": false})),
            );
        }
        assert_eq!(
            std::fs::read_to_string(dir.0.join(LOG_FILE))
                .unwrap()
                .lines()
                .count(),
            500
        );
        let log = read_log(&dir.0, 3);
        assert_eq!(log.len(), 3);
        assert_eq!(log[0].client, "c504");
        assert!(!log[0].ok);
        assert!(read_log(&dir.0, 0).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn all_files_are_private_including_endpoint() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Dir::new();
        let (_, token) = dir.client(Level::Read);
        dir.call(&token, WHOAMI).unwrap_err();
        write_private(&dir.0.join(ENDPOINT_FILE), "127.0.0.1:1").unwrap();
        for file in [ACCESS_FILE, LOG_FILE, ENDPOINT_FILE] {
            assert_eq!(
                std::fs::metadata(dir.0.join(file))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn access_updates_require_a_stable_exclusive_lock() {
        let dir = Dir::new();
        let path = dir.0.join("mcp-access.lock");
        let guard = lock_access(&dir.0).unwrap();
        assert!(crate::file_lock::FileLock::require(&path, std::time::Duration::ZERO).is_err());
        drop(guard);
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(set_enabled(&dir.0, true).is_err());
        assert!(create_client(&dir.0, "outside", Level::Full, vec![], Learn::Read).is_err());
        assert!(revoke_client(&dir.0, "old").is_err());
        assert!(!dir.0.join(ACCESS_FILE).exists());
    }

    #[test]
    fn concurrent_creates_cannot_resurrect_a_revoked_client_or_disable_access() {
        let dir = Dir::new();
        let (client, token) = dir.client(Level::Full);
        set_enabled(&dir.0, true).unwrap();
        std::thread::scope(|scope| {
            for index in 0..8 {
                let path = &dir.0;
                scope.spawn(move || {
                    create_client(
                        path,
                        &format!("c{index}"),
                        Level::Read,
                        vec!["/repo".into()],
                        Learn::Off,
                    )
                    .unwrap()
                });
            }
            scope.spawn(|| revoke_client(&dir.0, &client.id).unwrap());
        });
        assert_eq!(load_access(&dir.0).unwrap().clients.len(), 8);
        assert!(dir.call(&token, WHOAMI).is_err());
        assert!(load_access(&dir.0).unwrap().enabled);
    }

    fn rpc(method: &str, params: Value, forward: &mut stdio::Forward<'_>) -> Value {
        handle_line(
            &json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).to_string(),
            forward,
        )
        .unwrap()
    }

    #[test]
    fn initializes_and_never_answers_or_forwards_notifications() {
        let mut forward = |_: &str, _: Value, _: &str| panic!("must not forward");
        let init = rpc(
            "initialize",
            json!({"protocolVersion": "2025-03-26"}),
            &mut forward,
        );
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "monocode");
        for method in ["notifications/initialized", "tools/call", "ping"] {
            assert!(handle_line(
                &json!({"jsonrpc": "2.0", "method": method}).to_string(),
                &mut forward
            )
            .is_none());
        }
    }

    #[test]
    fn tools_are_filtered_by_level_and_projects_are_always_available() {
        for (level, count) in [("read", 3), ("supervised", 6), ("full", 6)] {
            let mut forward = |action: &str, _: Value, _: &str| {
                assert_eq!(action, WHOAMI);
                Ok(json!({"level": level}))
            };
            let reply = rpc("tools/list", json!({}), &mut forward);
            let tools = reply["result"]["tools"].as_array().unwrap();
            assert_eq!(tools.len(), count);
            assert!(tools.iter().any(|t| t["name"] == "monocode_projects_list"));
            assert!(!tools
                .iter()
                .any(|t| t["name"].as_str().unwrap().contains("device")));
        }
    }

    #[test]
    fn old_client_files_default_to_learning_off() {
        let dir = Dir::new();
        let file = dir.0.join(ACCESS_FILE);
        let (_, token) = dir.client(Level::Full);
        set_enabled(&dir.0, true).unwrap();
        let mut old: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        old["clients"][0].as_object_mut().unwrap().remove("learn");
        std::fs::write(file, old.to_string()).unwrap();
        let client = &load_access(&dir.0).unwrap().clients[0];
        assert_eq!(public_client(client)["learn"], "off");
        assert_eq!(json!(Caller::from(client))["learn"], "off");
        assert!(dir.call(&token, "learn.status").is_err());
    }

    #[test]
    fn discovery_and_calls_recheck_client_projects_even_for_a_single_project() {
        let dir = Dir::new();
        let projects = vec!["/clients/demo".into()];
        let (_, token) = create_client(&dir.0, "c", Level::Full, projects, Learn::Edit).unwrap();
        set_enabled(&dir.0, true).unwrap();
        let policy = dir.0.join("operator-policy.json");
        let visible = || dir.call(&token, WHOAMI).unwrap()["result"]["learn"].clone();
        assert_eq!(visible(), "edit");
        for blocked in [
            r#"{"version":1,"clientFolders":["/CLIENTS"]}"#,
            r#"{"projects":{"/clients/demo":{"client":true}}}"#,
            "{broken",
        ] {
            std::fs::write(&policy, blocked).unwrap();
            assert_eq!(visible(), "off");
            assert!(dir.call(&token, "learn.status").is_err());
            assert!(dir.call(&token, "sessions.list").is_ok());
        }
        std::fs::write(
            policy,
            r#"{"clientFolders":["/clients"],"projects":{"/clients/demo":{"client":false}}}"#,
        )
        .unwrap();
        assert_eq!(visible(), "edit");
        assert!(dir.call(&token, "learn.status").is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn learning_checks_a_mixed_list_at_its_real_paths() {
        let dir = Dir::new();
        let clients = dir.0.join("clients");
        let link = dir.0.join("link");
        std::fs::create_dir_all(clients.join("demo")).unwrap();
        std::os::unix::fs::symlink(&clients, &link).unwrap();
        let projects = vec![
            "/repo".into(),
            link.join("demo").to_string_lossy().into_owned(),
        ];
        let (_, token) = create_client(&dir.0, "c", Level::Read, projects, Learn::Read).unwrap();
        set_enabled(&dir.0, true).unwrap();
        std::fs::write(
            dir.0.join("operator-policy.json"),
            json!({"clientFolders": [clients]}).to_string(),
        )
        .unwrap();
        assert_eq!(dir.call(&token, WHOAMI).unwrap()["result"]["learn"], "off");
        assert!(dir.call(&token, "learn.status").is_err());
    }

    #[test]
    fn discovery_and_dispatch_apply_learning_independently_of_session_level() {
        for (learn, count) in [(Learn::Off, 0), (Learn::Read, 2), (Learn::Edit, 3)] {
            let dir = Dir::new();
            let (_, token) = if learn == Learn::Off {
                dir.client(Level::Read)
            } else {
                create_client(&dir.0, "study", Level::Read, vec![], learn).unwrap()
            };
            set_enabled(&dir.0, true).unwrap();
            let mut forward = |action: &str, input: Value, id: &str| {
                dispatch(&dir.0, &token, action, &input, |client| {
                    assert_eq!(json!(Caller::from(client))["learn"], json!(learn));
                    assert!(input.get("requestId").is_none());
                    assert!(input.get("project").is_none());
                    if action == "learn.roadmap.save" {
                        assert_eq!(id, "retry-1");
                    }
                    Ok(json!({"ok":true,"result":action}))
                })
                .map(|reply| reply["result"].clone())
            };
            let list = rpc("tools/list", json!({}), &mut forward);
            let tools = list["result"]["tools"].as_array().unwrap();
            // The learning clients have no project, so they see learning tools only.
            assert_eq!(tools.len(), if learn == Learn::Off { 3 } else { count });
            for (index, (action, arguments)) in [
                ("learn.status", json!({})),
                ("learn.pack.read", json!({"pack":"demo","cards":true})),
                (
                    "learn.roadmap.save",
                    json!({"pack":{"slug":"demo","units":[]},
                    "mode":"merge","requestId":"retry-1"}),
                ),
            ]
            .into_iter()
            .enumerate()
            {
                let name = format!("monocode_{}", action.replace('.', "_"));
                let allowed = index < count;
                assert_eq!(tools.iter().any(|t| t["name"] == name), allowed);
                let call = rpc(
                    "tools/call",
                    json!({"name":name,"arguments":arguments}),
                    &mut forward,
                );
                assert_eq!(call["result"]["isError"], !allowed);
                if allowed {
                    assert_eq!(
                        call["result"]["content"][0]["text"],
                        json!(action).to_string()
                    );
                }
                let log = read_log(&dir.0, 1);
                assert_eq!(log[0].action, action);
                assert_eq!(log[0].ok, allowed);
            }
        }
    }

    #[test]
    fn unavailable_identity_does_not_advertise_tools() {
        let mut forward = |_: &str, _: Value, _: &str| Err(ACCESS_OFF.into());
        assert_eq!(
            rpc("tools/list", json!({}), &mut forward)["error"]["message"],
            ACCESS_OFF
        );
    }

    #[test]
    fn unknown_tool_and_tool_failures_are_is_error_results() {
        let mut forward = |_: &str, _: Value, _: &str| Err("not allowed".into());
        for name in ["unknown", "monocode_sessions_stop"] {
            let reply = rpc(
                "tools/call",
                json!({"name": name, "arguments": {"project": "/repo", "sessionId": "s1"}}),
                &mut forward,
            );
            assert!(reply.get("error").is_none());
            assert_eq!(reply["result"]["isError"], true);
        }
        let mut forward = |_: &str, _: Value, _: &str| Ok(json!({"ok": false, "error": "denied"}));
        assert_eq!(
            rpc(
                "tools/call",
                json!({"name": "monocode_sessions_list", "arguments": {"project": "/repo"}}),
                &mut forward
            )["result"]["isError"],
            true
        );
    }

    #[test]
    fn projects_are_answered_from_whoami_and_drafts_forward_unchanged() {
        let mut forward = |action: &str, input: Value, _: &str| {
            if action == WHOAMI {
                return Ok(json!({"projects": ["/repo"], "name": "c", "level": "read"}));
            }
            assert_eq!(action, "sessions.start");
            assert_eq!(input["draft"], true);
            Ok(json!({"sessionId": "new"}))
        };
        let projects = rpc(
            "tools/call",
            json!({"name": "monocode_projects_list"}),
            &mut forward,
        );
        assert_eq!(
            projects["result"]["content"][0]["text"],
            r#"{"projects":["/repo"]}"#
        );
        let draft = rpc(
            "tools/call",
            json!({"name": "monocode_sessions_start", "arguments": {"project": "/repo", "prompt": "hello", "draft": true}}),
            &mut forward,
        );
        assert_eq!(draft["result"]["isError"], false);
    }

    #[test]
    fn rejects_malformed_arguments_without_forwarding() {
        let mut forward = |_: &str, _: Value, _: &str| panic!("must not forward invalid arguments");
        for arguments in [
            json!({}),
            json!([]),
            json!({"project": "/repo", "sessionId": "s1", "limit": -1}),
        ] {
            assert_eq!(
                rpc(
                    "tools/call",
                    json!({"name": "monocode_sessions_read", "arguments": arguments}),
                    &mut forward
                )["result"]["isError"],
                true
            );
        }
        assert_eq!(
            handle_line("{bad", &mut forward).unwrap()["error"]["code"],
            -32700
        );
        assert_eq!(
            rpc("unknown", json!({}), &mut forward)["error"]["code"],
            -32601
        );
    }

    #[test]
    fn rejects_missing_invalid_or_non_loopback_endpoints() {
        let dir = Dir::new();
        let endpoint = dir.0.join(ENDPOINT_FILE);
        assert!(stdio::forward_to_app(&endpoint, "test-token", WHOAMI, json!({}), "one").is_err());
        write_private(&endpoint, "not-an-address").unwrap();
        assert!(stdio::forward_to_app(&endpoint, "test-token", WHOAMI, json!({}), "one").is_err());
        write_private(&endpoint, "192.0.2.1:1234").unwrap();
        assert!(
            stdio::forward_to_app(&endpoint, "test-token", WHOAMI, json!({}), "one")
                .unwrap_err()
                .contains("loopback")
        );
    }
}
