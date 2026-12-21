//! Local sign-in evidence only. The window decides when to remind the user.
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::{account_identity, harness, rate_limits};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    ends_at_ms: Option<i64>,
    renewable: bool,
}

impl CredentialStatus {
    const UNKNOWN: Self = Self {
        state: "unknown",
        ends_at_ms: None,
        renewable: false,
    };
    const ABSENT: Self = Self {
        state: "absent",
        ..Self::UNKNOWN
    };

    fn present(renewable: bool, ends_at_ms: Option<i64>) -> Self {
        Self {
            state: "present",
            ends_at_ms,
            renewable,
        }
    }
}

#[tauri::command]
pub async fn provider_credential_status(
    app: AppHandle,
    provider: String,
    account_id: Option<String>,
) -> CredentialStatus {
    if harness::smoke_agent_dir().is_some() {
        return CredentialStatus::UNKNOWN;
    }
    tauri::async_runtime::spawn_blocking(move || match provider.as_str() {
        "claude" | "codex" => {
            // Look only: provider_account_dir would create the folder during this check.
            let named = account_id
                .as_deref()
                .filter(|id| !id.is_empty() && *id != "default");
            let dir = match named {
                Some(id) => match harness::provider_account_path(&app, &provider, id) {
                    Ok(path) => Some(path),
                    Err(_) => return CredentialStatus::UNKNOWN,
                },
                None => None,
            };
            if provider == "claude" {
                return claude_status(rate_limits::claude_sign_in(dir.as_deref()));
            }
            let Some(path) = account_identity::codex_auth_path(dir) else {
                return CredentialStatus::UNKNOWN;
            };
            read_auth(&path, codex_status)
        }
        "grok" => {
            let Some(home) = crate::dirs_home() else {
                return CredentialStatus::UNKNOWN;
            };
            read_auth(&Path::new(&home).join(".grok/auth.json"), grok_status)
        }
        _ => CredentialStatus::UNKNOWN,
    })
    .await
    .unwrap_or(CredentialStatus::UNKNOWN)
}

fn claude_status(read: Result<Option<rate_limits::ClaudeCredentials>, ()>) -> CredentialStatus {
    let credentials = match read {
        Ok(Some(credentials)) => credentials,
        Ok(None) => return CredentialStatus::ABSENT,
        // A read that failed is not a sign-out.
        Err(()) => return CredentialStatus::UNKNOWN,
    };
    let end = if credentials.refreshable {
        credentials.refresh_token_expires_at_ms
    } else {
        credentials.expires_at_ms
    };
    // Unix milliseconds only: a value in seconds would read as long past and so as signed out.
    let end = end.filter(|ms| *ms >= 1_000_000_000_000);
    CredentialStatus::present(credentials.refreshable, end)
}

fn read_auth(path: &Path, parse: fn(&Value) -> CredentialStatus) -> CredentialStatus {
    // An unreadable or partially written file is not evidence of sign-out.
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return CredentialStatus::ABSENT,
        Err(_) => return CredentialStatus::UNKNOWN,
    };
    match serde_json::from_slice(&bytes) {
        Ok(auth @ Value::Object(_)) => parse(&auth),
        _ => CredentialStatus::UNKNOWN,
    }
}

fn nonblank(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn codex_status(auth: &Value) -> CredentialStatus {
    let tokens = &auth["tokens"];
    let renewable = nonblank(&tokens["refresh_token"]).is_some();
    if nonblank(&auth["OPENAI_API_KEY"]).is_some() {
        return CredentialStatus::present(renewable, None);
    }
    let Some(access) = nonblank(&tokens["access_token"]) else {
        return CredentialStatus::ABSENT;
    };
    let end = if renewable {
        None
    } else {
        account_identity::jwt_claims(access)
            .and_then(|claims| claims["exp"].as_i64())
            .and_then(|seconds| seconds.checked_mul(1000))
    };
    CredentialStatus::present(renewable, end)
}

fn grok_status(auth: &Value) -> CredentialStatus {
    let Some(entries) = auth.as_object() else {
        return CredentialStatus::UNKNOWN;
    };
    // With multiple logins, only report an end if every usable key has one.
    let mut latest = None;
    let mut undated = false;
    for entry in entries.values() {
        if nonblank(&entry["refresh_token"]).is_some() {
            return CredentialStatus::present(true, None);
        }
        if nonblank(&entry["key"]).is_none() {
            continue;
        }
        let end = nonblank(&entry["expires_at"])
            .and_then(|text| OffsetDateTime::parse(text, &Rfc3339).ok())
            .and_then(|date| i64::try_from(date.unix_timestamp_nanos() / 1_000_000).ok());
        undated |= end.is_none();
        latest = latest.max(end);
    }
    if undated {
        CredentialStatus::present(false, None)
    } else if latest.is_some() {
        CredentialStatus::present(false, latest)
    } else {
        CredentialStatus::ABSENT
    }
}

#[derive(Deserialize)]
pub struct AccountRef {
    provider: String,
    id: String,
}

#[derive(Debug, Serialize)]
pub struct AccountFolder {
    provider: String,
    id: String,
    state: &'static str,
    path: String,
}

#[tauri::command]
pub async fn provider_account_folders(
    app: AppHandle,
    accounts: Vec<AccountRef>,
) -> Vec<AccountFolder> {
    tauri::async_runtime::spawn_blocking(move || {
        accounts
            .into_iter()
            .map(|account| {
                // provider_account_dir would create the folder during this check.
                let path = harness::provider_account_path(&app, &account.provider, &account.id);
                account_folder(account, path.ok().as_deref())
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

fn account_folder(account: AccountRef, path: Option<&Path>) -> AccountFolder {
    let state = match path {
        _ if account.id.is_empty() || account.id == "default" => "ok",
        Some(path) => folder_state(path),
        None => "missing",
    };
    AccountFolder {
        provider: account.provider,
        id: account.id,
        state,
        path: path.map(crate::fs::path_to_js).unwrap_or_default(),
    }
}

fn folder_state(path: &Path) -> &'static str {
    let link = match fs::symlink_metadata(path) {
        Ok(info) => info.file_type().is_symlink(),
        // The harness creates named account folders on first use. A folder that can't be looked at
        // (permissions) is not known to be broken either.
        Err(_) => return "ok",
    };
    match fs::metadata(path) {
        Ok(info) if info.is_dir() => "ok",
        Ok(_) => "notFolder",
        Err(error) if link && error.kind() == ErrorKind::NotFound => "brokenLink",
        Err(_) => "ok",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use serde_json::json;
    use tempfile::tempdir;

    const FAKE: &str = "fake-private-text";
    const ACCESS_END: i64 = 1_800_000_000_000;
    const REFRESH_END: i64 = 1_900_000_000_000;

    fn claude_file(dir: &Path, oauth: Value) -> CredentialStatus {
        let blob = json!({"claudeAiOauth": oauth});
        fs::write(dir.join(".credentials.json"), blob.to_string()).unwrap();
        // Exercise the file fallback directly to keep tests out of the Keychain.
        claude_file_status(dir)
    }

    fn claude_file_status(dir: &Path) -> CredentialStatus {
        claude_status(rate_limits::claude_file_sign_in(Some(dir)))
    }

    #[test]
    fn claude_says_absent_only_when_nothing_is_there() {
        let dir = tempdir().unwrap();
        assert_eq!(claude_file_status(dir.path()), CredentialStatus::ABSENT);
        // Half-written or damaged: could not tell, never "signed out".
        fs::write(dir.path().join(".credentials.json"), "{\"claudeAiOauth\": {\"acc").unwrap();
        assert_eq!(claude_file_status(dir.path()), CredentialStatus::UNKNOWN);
        fs::write(dir.path().join(".credentials.json"), "[]").unwrap();
        assert_eq!(claude_file_status(dir.path()), CredentialStatus::UNKNOWN);
        fs::write(dir.path().join(".credentials.json"), "{}").unwrap();
        assert_eq!(claude_file_status(dir.path()), CredentialStatus::ABSENT);
    }

    fn auth_file(
        path: &Path,
        auth: Value,
        parse: fn(&Value) -> CredentialStatus,
    ) -> CredentialStatus {
        fs::write(path, auth.to_string()).unwrap();
        read_auth(path, parse)
    }

    #[test]
    fn claude_requires_access_and_uses_its_end_without_refresh() {
        let dir = tempdir().unwrap();
        assert_eq!(
            claude_file(dir.path(), json!({"refreshToken": FAKE})),
            CredentialStatus::ABSENT
        );
        let status = claude_file(
            dir.path(),
            json!({
                "accessToken": FAKE, "expiresAt": ACCESS_END, "refreshTokenExpiresAt": REFRESH_END
            }),
        );
        assert_eq!(status, CredentialStatus::present(false, Some(ACCESS_END)));
    }

    #[test]
    fn claude_uses_only_the_refresh_end_when_renewable() {
        let dir = tempdir().unwrap();
        let mut oauth = json!({"accessToken": FAKE, "refreshToken": FAKE, "expiresAt": ACCESS_END});
        assert_eq!(
            claude_file(dir.path(), oauth.clone()),
            CredentialStatus::present(true, None)
        );
        for end in [json!(REFRESH_END), json!(format!(" {REFRESH_END} ")), json!(2000)] {
            let seconds = end == json!(2000);
            oauth["refreshTokenExpiresAt"] = end;
            assert_eq!(
                claude_file(dir.path(), oauth.clone()),
                // A value that is not Unix milliseconds is dropped, never read as an end long past.
                CredentialStatus::present(true, (!seconds).then_some(REFRESH_END))
            );
        }
    }

    #[test]
    fn codex_needs_an_access_token_or_api_key() {
        let dir = tempdir().unwrap();
        let path = account_identity::codex_auth_path(Some(dir.path().into())).unwrap();
        assert_eq!(path, dir.path().join("auth.json"));
        assert_eq!(read_auth(&path, codex_status), CredentialStatus::ABSENT);
        assert_eq!(
            auth_file(
                &path,
                json!({"tokens": {"refresh_token": FAKE, "access_token": " "}}),
                codex_status
            ),
            CredentialStatus::ABSENT
        );
        assert_eq!(
            auth_file(&path, json!({"OPENAI_API_KEY": FAKE}), codex_status),
            CredentialStatus::present(false, None)
        );
    }

    #[test]
    fn codex_only_uses_jwt_exp_when_the_access_token_cannot_renew() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let payload = URL_SAFE_NO_PAD.encode(r#"{"exp":1700000000}"#);
        let mut auth = json!({"tokens": {"access_token": format!("header.{payload}.{FAKE}")}});
        assert_eq!(
            auth_file(&path, auth.clone(), codex_status),
            CredentialStatus::present(false, Some(1_700_000_000_000))
        );
        auth["tokens"]["refresh_token"] = json!(FAKE);
        assert_eq!(
            auth_file(&path, auth, codex_status),
            CredentialStatus::present(true, None)
        );
    }

    #[test]
    fn codex_opaque_token_and_overflow_have_no_known_end() {
        let dir = tempdir().unwrap();
        let payload = URL_SAFE_NO_PAD.encode(json!({"exp": i64::MAX}).to_string());
        for access in [FAKE.to_string(), format!("h.{payload}.s")] {
            let auth = json!({"tokens": {"access_token": access}});
            assert_eq!(
                auth_file(&dir.path().join("auth.json"), auth, codex_status),
                CredentialStatus::present(false, None)
            );
        }
    }

    #[test]
    fn grok_requires_at_least_one_key_or_refresh_token() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("auth.json");
        assert_eq!(read_auth(&path, grok_status), CredentialStatus::ABSENT);
        for auth in [json!({}), json!({"a": {"key": " ", "refresh_token": ""}})] {
            assert_eq!(
                auth_file(&path, auth, grok_status),
                CredentialStatus::ABSENT
            );
        }
        let auth = json!({"a": {"refresh_token": FAKE, "expires_at": "2026-01-01T00:00:00Z"}});
        assert_eq!(
            auth_file(&path, auth, grok_status),
            CredentialStatus::present(true, None)
        );
    }

    #[test]
    fn grok_reads_rfc3339_milliseconds_and_prefers_a_renewable_login() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let mut auth = json!({"a": {"key": FAKE, "expires_at": "2024-01-01T00:00:00.123Z"}});
        assert_eq!(
            auth_file(&path, auth.clone(), grok_status),
            CredentialStatus::present(false, Some(1_704_067_200_123))
        );
        auth["b"] = json!({"refresh_token": FAKE});
        assert_eq!(
            auth_file(&path, auth, grok_status),
            CredentialStatus::present(true, None)
        );
    }

    fn account(id: &str) -> AccountRef {
        AccountRef {
            provider: "codex".into(),
            id: id.into(),
        }
    }

    #[test]
    fn folders_allow_defaults_and_do_not_create_unused_profiles() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("work");
        for id in ["", "default"] {
            assert_eq!(account_folder(account(id), None).state, "ok");
        }
        assert_eq!(account_folder(account("work"), Some(&path)).state, "ok");
        assert!(!path.exists());
        fs::write(&path, b"").unwrap();
        assert_eq!(folder_state(&path), "notFolder");
        assert_eq!(folder_state(dir.path()), "ok");
    }

    #[cfg(unix)]
    #[test]
    fn folders_follow_links_but_report_the_link_path() {
        let dir = tempdir().unwrap();
        let link = dir.path().join("work");
        let target = dir.path().join("target");
        std::os::unix::fs::symlink("target", &link).unwrap();
        let folder = account_folder(account("work"), Some(&link));
        assert_eq!(folder.state, "brokenLink");
        assert_eq!(folder.path, crate::fs::path_to_js(&link));
        fs::create_dir(&target).unwrap();
        assert_eq!(folder_state(&link), "ok");
    }

    #[test]
    fn window_receives_camel_case_status_and_folder_fields() {
        let status = CredentialStatus::present(false, Some(1234));
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            json!({"state": "present", "endsAtMs": 1234, "renewable": false})
        );
        let input = json!({"provider": "claude", "id": "default"});
        let folder = account_folder(serde_json::from_value(input).unwrap(), None);
        assert_eq!(
            serde_json::to_value(folder).unwrap(),
            json!({"provider": "claude", "id": "default", "state": "ok", "path": ""})
        );
    }

    #[test]
    fn debug_and_window_outputs_never_include_credentials_even_on_errors() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let claude = claude_file(
            dir.path(),
            json!({"accessToken": FAKE, "refreshToken": FAKE}),
        );
        let codex = auth_file(&path, json!({"OPENAI_API_KEY": FAKE}), codex_status);
        let grok = auth_file(&path, json!({"login": {"key": FAKE}}), grok_status);
        // Read and parse errors become a status, never an error string.
        fs::write(&path, format!("{{\"{FAKE}\"")).unwrap();
        let malformed = read_auth(&path, codex_status);
        let unreadable = read_auth(dir.path(), grok_status);
        assert_eq!(malformed, CredentialStatus::UNKNOWN);
        assert_eq!(unreadable, CredentialStatus::UNKNOWN);
        for status in [
            claude,
            codex,
            grok,
            malformed,
            unreadable,
            CredentialStatus::ABSENT,
        ] {
            assert!(!format!("{status:?}").contains(FAKE));
            assert!(!serde_json::to_string(&status).unwrap().contains(FAKE));
        }
        let folders = vec![account_folder(account("work"), Some(dir.path()))];
        assert!(!format!("{folders:?}").contains(FAKE));
        assert!(!serde_json::to_string(&folders).unwrap().contains(FAKE));
    }
}
