//! Slot 11b: Cursor Agent's Auto and API plan meters from its dashboard API.
//! The Agent CLI's access token stays in the native process.

use std::io::Read;
use std::time::Duration;

use serde::Serialize;

const MAX_OUTPUT: u64 = 256 * 1024;
const CURSOR_USAGE_URL: &str =
    "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage";

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum CursorUsageResult {
    Ok { body: String },
    Unavailable { message: String },
    Error { message: String },
}

/// Cursor Agent's plan meters. The CLI stores the same Bearer token the
/// dashboard uses; on macOS that secret usually lives only in the Keychain.
#[tauri::command]
pub async fn cursor_usage() -> CursorUsageResult {
    // Smoke runs never read real Cursor credentials or call Cursor.
    if crate::harness::smoke_agent_dir().is_some() {
        return unavailable("Off in smoke runs");
    }
    tauri::async_runtime::spawn_blocking(|| {
        let tokens = cursor_access_tokens();
        if tokens.is_empty() {
            return unavailable("Cursor Agent is not signed in");
        }
        // A stale auth.json must not hide a live Keychain login: on 401/403,
        // try the next stored token before calling the sign-in expired.
        let mut last = unavailable("Cursor Agent sign-in expired; run `agent login`");
        for token in tokens {
            let response = ureq::post(CURSOR_USAGE_URL)
                .set("Authorization", &format!("Bearer {token}"))
                .set("Content-Type", "application/json")
                .set("Connect-Protocol-Version", "1")
                .timeout(Duration::from_secs(15))
                .send_string("{}");
            match response {
                Ok(response) => {
                    let mut body = String::new();
                    return match response
                        .into_reader()
                        .take(MAX_OUTPUT)
                        .read_to_string(&mut body)
                    {
                        Ok(_) => CursorUsageResult::Ok { body },
                        Err(_) => error("Cursor's usage could not be read"),
                    };
                }
                Err(ureq::Error::Status(401 | 403, _)) => {
                    last = unavailable("Cursor Agent sign-in expired; run `agent login`");
                }
                Err(ureq::Error::Status(code, _)) => {
                    return error(&format!("Cursor answered HTTP {code}"));
                }
                Err(_) => return error("Could not reach Cursor"),
            }
        }
        last
    })
    .await
    .unwrap_or_else(|_| error("Could not read usage"))
}

/// Every stored Cursor token, Keychain first on macOS (the CLI's live login),
/// then auth.json files, without duplicates.
fn cursor_access_tokens() -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    #[cfg(target_os = "macos")]
    {
        if let Some(token) = crate::rate_limits::security_output(&[
            "find-generic-password".into(),
            "-s".into(),
            "cursor-access-token".into(),
            "-a".into(),
            "cursor-user".into(),
            "-w".into(),
        ])
        .map(|token| token.trim().to_owned())
        .filter(|token| !token.is_empty())
        {
            tokens.push(token);
        }
    }
    for path in cursor_auth_paths() {
        if let Some(token) = read_cursor_auth_file(&path) {
            if !tokens.contains(&token) {
                tokens.push(token);
            }
        }
    }
    tokens
}

fn cursor_auth_paths() -> Vec<std::path::PathBuf> {
    let mut paths = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        paths.push(std::path::PathBuf::from(xdg).join("cursor/auth.json"));
    }
    if let Some(home) = crate::dirs_home() {
        let home = std::path::PathBuf::from(home);
        paths.push(home.join(".config/cursor/auth.json"));
        paths.push(home.join(".cursor/auth.json"));
    }
    paths
}

fn read_cursor_auth_file(path: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(raw.trim()).ok()?;
    let token = value
        .get("accessToken")
        .and_then(|token| token.as_str())?
        .trim();
    if token.is_empty() {
        None
    } else {
        Some(token.to_string())
    }
}

fn unavailable(message: &str) -> CursorUsageResult {
    CursorUsageResult::Unavailable {
        message: message.into(),
    }
}

fn error(message: &str) -> CursorUsageResult {
    CursorUsageResult::Error {
        message: message.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_cursor_access_token_from_auth_json() {
        let dir =
            std::env::temp_dir().join(format!("monocode-cursor-auth-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("auth.json");
        std::fs::write(&path, r#"{"accessToken":" cursor-token-1 "}"#).unwrap();
        assert_eq!(
            read_cursor_auth_file(&path).as_deref(),
            Some("cursor-token-1")
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_empty_missing_and_invalid_cursor_auth() {
        let dir =
            std::env::temp_dir().join(format!("monocode-cursor-auth-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("auth.json");
        assert_eq!(read_cursor_auth_file(&path), None);
        for body in [
            "",
            "invalid",
            "{}",
            r#"{"accessToken":""}"#,
            r#"{"accessToken":"  "}"#,
            r#"{"accessToken":null}"#,
            r#"{"accessToken":7}"#,
        ] {
            std::fs::write(&path, body).unwrap();
            assert_eq!(read_cursor_auth_file(&path), None);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn serializes_lowercase_status_tags() {
        for (result, expected) in [
            (
                CursorUsageResult::Ok { body: "{}".into() },
                json!({ "status": "ok", "body": "{}" }),
            ),
            (
                unavailable("not signed in"),
                json!({ "status": "unavailable", "message": "not signed in" }),
            ),
            (
                error("failed"),
                json!({ "status": "error", "message": "failed" }),
            ),
        ] {
            assert_eq!(serde_json::to_value(result).unwrap(), expected);
        }
    }
}
