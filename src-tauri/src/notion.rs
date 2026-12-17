use std::fs;
use std::io::{ErrorKind, Write};
use std::path::PathBuf;
use std::time::Duration;

use reqwest::{header::RETRY_AFTER, Client, Method, StatusCode};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

const VERSION: &str = "2026-03-11";
const INVALID_TOKEN: &str = "Notion token is not valid. Connect again in Settings.";
const OFFLINE: &str = "Notion is offline. Showing the last copy.";
// A later disconnect must win even when validation is still in flight.
static TOKEN_CHANGE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize)]
pub struct NotionStatus {
    connected: bool,
}

#[derive(Serialize)]
pub struct NotionResponse {
    status: u16,
    body: Value,
}

fn token_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("notion-token"))
}

fn read_token(app: &AppHandle) -> Result<Option<String>, String> {
    match fs::read_to_string(token_path(app)?) {
        Ok(raw) if !raw.trim().is_empty() => Ok(Some(raw.trim().to_owned())),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn write_token(app: &AppHandle, token: &str) -> Result<(), String> {
    let path = token_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // A failed replacement should leave the previous token and its permissions intact.
    let temp = path.with_extension(uuid::Uuid::new_v4().to_string());
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp).map_err(|e| e.to_string())?;
    let result = file.write_all(token.as_bytes());
    drop(file);
    if let Err(e) = result.and_then(|_| fs::rename(&temp, path)) {
        let _ = fs::remove_file(temp);
        return Err(e.to_string());
    }
    Ok(())
}

fn allowed_path(path: &str) -> bool {
    if path == "/v1/users/me" {
        return true;
    }
    if path.contains("..")
        || path.contains("//")
        || path.contains([':', '\\', '#'])
        || path.bytes().any(|b| !b.is_ascii_graphic())
    {
        return false;
    }
    // A cursor can be URL-encoded. Path segments never need encoding, so reject
    // escapes there before the HTTP client can normalize traversal segments.
    let route = path.split('?').next().unwrap_or_default();
    if !route
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
    {
        return false;
    }
    matches!(
        route.strip_prefix("/v1/").and_then(|s| s.split('/').next()),
        Some("databases" | "data_sources" | "pages" | "views" | "search")
    )
}

fn client() -> Result<Client, String> {
    // Share the ring provider with Tauri's updater, even before its first check.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| OFFLINE.to_owned())
}

async fn send(
    token: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
    saved_in: Option<&AppHandle>,
) -> Result<NotionResponse, String> {
    let client = client()?;
    let url = format!("https://api.notion.com{path}");
    let mut retries = 0;
    loop {
        let mut request = client
            .request(method.clone(), &url)
            .bearer_auth(token)
            .header("Notion-Version", VERSION);
        if let Some(value) = &body {
            request = request.json(value);
        }
        let response = request.send().await.map_err(|_| OFFLINE.to_owned())?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS && retries < 3 {
            let seconds = response
                .headers()
                .get(RETRY_AFTER)
                .and_then(|h| h.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(1);
            retries += 1;
            tokio::time::sleep(Duration::from_secs(seconds)).await;
            if let Some(app) = saved_in {
                if read_token(app)?.as_deref() != Some(token) {
                    return Err("The Notion connection changed.".into());
                }
            }
            continue;
        }
        let body = match response.json::<Value>().await {
            Ok(body) => body,
            Err(_) if !status.is_success() => Value::Null,
            Err(_) => return Err("Notion sent an unreadable response.".into()),
        };
        return Ok(NotionResponse {
            status: status.as_u16(),
            body,
        });
    }
}

#[tauri::command(async)]
pub fn notion_status(app: AppHandle) -> Result<NotionStatus, String> {
    Ok(NotionStatus {
        connected: read_token(&app)?.is_some(),
    })
}

#[tauri::command]
pub async fn notion_set_token(app: AppHandle, token: String) -> Result<NotionStatus, String> {
    let _change = TOKEN_CHANGE.lock().await;
    let token = token.trim();
    if token.is_empty() {
        return Err(INVALID_TOKEN.into());
    }
    let response = send(token, Method::GET, "/v1/users/me", None, None).await?;
    match response.status {
        200 if response.body["id"].is_string() => write_token(&app, token)?,
        401 | 403 => return Err(INVALID_TOKEN.into()),
        _ => return Err("Could not check the Notion connection. Try again.".into()),
    }
    Ok(NotionStatus { connected: true })
}

#[tauri::command]
pub async fn notion_clear_token(app: AppHandle) -> Result<NotionStatus, String> {
    let _change = TOKEN_CHANGE.lock().await;
    match fs::remove_file(token_path(&app)?) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(NotionStatus { connected: false })
}

#[tauri::command]
pub async fn notion_request(
    app: AppHandle,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<NotionResponse, String> {
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PATCH" => Method::PATCH,
        _ => return Err("Unsupported Notion request method.".into()),
    };
    if !allowed_path(&path) {
        return Err("Unsupported Notion request path.".into());
    }
    let token = read_token(&app)?.ok_or_else(|| "Connect Notion in Settings.".to_owned())?;
    send(&token, method, &path, body, Some(&app)).await
}

#[cfg(test)]
mod tests {
    use super::allowed_path;

    #[test]
    fn accepts_learn_routes_and_view_paging() {
        for path in [
            "/v1/databases",
            "/v1/databases/abcd-ef",
            "/v1/data_sources/abcd-ef/query",
            "/v1/pages",
            "/v1/pages/abcd",
            "/v1/views?database_id=abcd&start_cursor=a%2Fb%3D",
            "/v1/search",
            "/v1/users/me",
        ] {
            assert!(allowed_path(path), "{path}");
        }
    }

    #[test]
    fn rejects_other_routes_origins_and_traversal() {
        for path in [
            "https://api.notion.com/v1/pages",
            "//example.com/v1/pages",
            "/v1/users/me/profile",
            "/v1/users/me?other",
            "/v1/blocks/abcd/children",
            "/v1/pages-other",
            "/v1/pages/../users",
            "/v1/pages/%2E%2e/users",
            "/v1/pages/%252e%252e/users",
            "/v1/pages/%2f%2fhost",
            "/v1/pages//host",
            "/v1/pages/https:host",
            "/v1/pages\\host",
            "/v1/pages\nhost",
            "/v1/pages#fragment",
        ] {
            assert!(!allowed_path(path), "{path}");
        }
    }
}
