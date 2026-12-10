//! OpenRouter key usage. Credentials stay in the native process.

use std::io::Read;
use std::time::Duration;

const MAX_OUTPUT: u64 = 256 * 1024;

fn openrouter_body(response: ureq::Response) -> Result<String, String> {
    let code = response.status();
    if !(200..300).contains(&code) {
        return Err(format!("OpenRouter returned {code}"));
    }
    let mut body = String::new();
    response
        .into_reader()
        .take(MAX_OUTPUT)
        .read_to_string(&mut body)
        .map_err(|_| "Could not read OpenRouter usage".to_owned())?;
    Ok(body)
}

fn openrouter_key(env: Option<&str>, auth: Option<&str>) -> Option<String> {
    if let Some(key) = env.map(str::trim).filter(|key| !key.is_empty()) {
        return Some(key.to_owned());
    }
    let auth: serde_json::Value = serde_json::from_str(auth?).ok()?;
    let key = auth.get("openrouter")?.get("key")?.as_str()?.trim();
    if key.is_empty() {
        None
    } else {
        Some(key.to_owned())
    }
}

#[tauri::command]
pub async fn openrouter_key_status() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        // A Finder-launched app has launchd's bare env: fall back to the
        // login shell, like harness launches do.
        let env = std::env::var("OPENROUTER_API_KEY")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| crate::harness::login_shell_env("OPENROUTER_API_KEY"));
        // OpenCode's data dir (OPENCODE_DATA_DIR, XDG_DATA_HOME, default),
        // then the legacy macOS location.
        let auth = crate::rate_limits::opencode_data_dir()
            .and_then(|dir| std::fs::read_to_string(dir.join("auth.json")).ok())
            .or_else(|| {
                crate::dirs_home().and_then(|home| {
                    std::fs::read_to_string(
                        std::path::PathBuf::from(home)
                            .join("Library/Application Support/opencode/auth.json"),
                    )
                    .ok()
                })
            });
        let key = openrouter_key(env.as_deref(), auth.as_deref()).ok_or("no key")?;
        let response = ureq::get("https://openrouter.ai/api/v1/key")
            .set("Authorization", &format!("Bearer {key}"))
            .timeout(Duration::from_secs(15))
            .call();
        match response {
            Ok(response) => openrouter_body(response),
            Err(ureq::Error::Status(code, _)) => Err(format!("OpenRouter returned {code}")),
            Err(_) => Err("Could not reach OpenRouter".to_owned()),
        }
    })
    .await
    .map_err(|_| "Could not read OpenRouter usage".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openrouter_accepts_only_success_statuses_without_a_network() {
        for code in [200, 204, 299] {
            let response = ureq::Response::new(code, "test", "body").unwrap();
            assert_eq!(
                openrouter_body(response).unwrap(),
                if code == 204 { "" } else { "body" }
            );
        }
        for code in [302, 304, 401, 429, 500] {
            let response = ureq::Response::new(code, "test", "body").unwrap();
            assert_eq!(
                openrouter_body(response),
                Err(format!("OpenRouter returned {code}"))
            );
        }
    }

    #[test]
    fn openrouter_prefers_environment_key() {
        let auth = r#"{"openrouter":{"type":"api","key":"fake-auth-key"}}"#;
        assert_eq!(
            openrouter_key(Some(" fake-env-key "), Some(auth)).as_deref(),
            Some("fake-env-key")
        );
    }

    #[test]
    fn openrouter_falls_back_to_auth_json() {
        let auth = r#"{"openrouter":{"type":"api","key":" fake-auth-key "}}"#;
        for env in [None, Some(""), Some("  ")] {
            assert_eq!(
                openrouter_key(env, Some(auth)).as_deref(),
                Some("fake-auth-key")
            );
        }
    }

    #[test]
    fn openrouter_rejects_missing_and_invalid_keys() {
        for auth in [
            None,
            Some("broken"),
            Some("{}"),
            Some(r#"{"openrouter":{"key":" "}}"#),
            Some(r#"{"openrouter":{"key":1}}"#),
        ] {
            assert_eq!(openrouter_key(None, auth), None);
        }
    }
}
