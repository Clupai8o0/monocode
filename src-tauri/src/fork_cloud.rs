//! Fork: Hetzner cloud machines and SSH config host aliases for quick connect.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use crate::remote::{self, PrepareTarget};
use crate::remote_ssh::{self, HostPlatform, Job, SshIdentity, SshTarget};

const HETZNER_DEFAULT_BASE: &str = "https://api.hetzner.cloud/v1";
/// Label holding the local id of the create that made a server.
const OWNER_LABEL: &str = "monocode-id";
const HTTP_TIMEOUT: Duration = Duration::from_secs(60);
const DELETE_CONFIRM_TIMEOUT: Duration = Duration::from_secs(90);
#[cfg(not(test))]
const DELETE_POLL: Duration = Duration::from_secs(1);
#[cfg(test)]
const DELETE_POLL: Duration = Duration::from_millis(10);
const REMOTE_PORT: u16 = 3774;
const CLOUD_USER: &str = "monocode";
const CLOUD_READY_MARKER: &str = "/var/lib/monocode-cloud-ready";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredServer {
    local_id: String,
    server_id: i64,
    ssh_key_id: i64,
    name: String,
    ip: String,
    server_type: String,
    location: String,
    created_at: u64,
    price_hourly: f64,
    currency: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CloudStore {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hetzner_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude_token: Option<String>,
    #[serde(default)]
    servers: Vec<StoredServer>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudServerView {
    server_id: i64,
    name: String,
    ip: String,
    server_type: String,
    location: String,
    created_at: u64,
    price_hourly: f64,
    currency: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    machine_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnknownCloudServer {
    server_id: i64,
    name: String,
    ip: String,
    server_type: String,
    location: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    has_hetzner_token: bool,
    has_claude_token: bool,
    servers: Vec<CloudServerView>,
    unknown: Vec<UnknownCloudServer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    api_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub name: String,
    pub cores: u64,
    pub memory_gb: u64,
    pub disk_gb: u64,
    pub architecture: String,
    pub price_hourly: f64,
    pub price_monthly: f64,
    pub currency: String,
}

fn cloud_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("cloud"))
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(cloud_root(app)?.join("cloud.json"))
}

fn server_dir(app: &AppHandle, local_id: &str) -> Result<PathBuf, String> {
    Ok(cloud_root(app)?.join(local_id))
}

fn read_store(path: &Path) -> Result<CloudStore, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Cloud store is invalid".to_string())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(CloudStore::default()),
        Err(error) => Err(error.to_string()),
    }
}

fn write_store(path: &Path, store: &CloudStore) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing cloud directory")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if parent.exists() {
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
        }
    }
    let temporary = parent.join(format!("cloud-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(&serde_json::to_vec(store).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&temporary, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn load_store(app: &AppHandle) -> Result<CloudStore, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "Cloud store is locked")?;
    read_store(&store_path(app)?)
}

/// Every read-modify-write of `cloud.json` goes through this one lock and
/// starts from the file as it is now, so concurrent creates, deletes and token
/// saves cannot overwrite each other. Never hold it across network calls.
static STORE_LOCK: Mutex<()> = Mutex::new(());

/// Creates that may still add a server to the store. A Hetzner token change
/// waits for them: a server made with the old token and recorded after the new
/// token was checked would look deleted to the new one while it still bills.
static CREATES_IN_FLIGHT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

struct CreateInFlight;

impl CreateInFlight {
    /// Call with `STORE_LOCK` held, together with reading the token.
    fn start() -> Self {
        CREATES_IN_FLIGHT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Self
    }
}

impl Drop for CreateInFlight {
    fn drop(&mut self) {
        CREATES_IN_FLIGHT.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

fn update_store<T>(
    app: &AppHandle,
    change: impl FnOnce(&mut CloudStore) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "Cloud store is locked")?;
    let path = store_path(app)?;
    let mut store = read_store(&path)?;
    let value = change(&mut store)?;
    write_store(&path, &store)?;
    Ok(value)
}

fn validate_hetzner_token(token: &str) -> Result<(), String> {
    let token = token.trim();
    if token.is_empty() || token.len() > 200 {
        return Err("Hetzner API token must be 1–200 characters".into());
    }
    if !token.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("Hetzner API token may only contain letters and digits".into());
    }
    Ok(())
}

fn validate_claude_token(token: &str) -> Result<(), String> {
    let token = token.trim();
    if token.is_empty() || token.len() > 400 {
        return Err("Claude token must be 1–400 characters".into());
    }
    if !token
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(
            "Claude token may only contain letters, digits, underscores, and hyphens".into(),
        );
    }
    Ok(())
}

fn validate_repo(repo: &str) -> Result<(), String> {
    let repo = repo.trim();
    if repo.len() > 300 {
        return Err("Repository URL is too long".into());
    }
    if repo.contains("..") {
        return Err("Repository URL is not valid".into());
    }
    let re = regex_simple_https_repo(repo);
    if !re {
        return Err("Repository URL must be a public HTTPS Git URL".into());
    }
    Ok(())
}

fn regex_simple_https_repo(repo: &str) -> bool {
    if !repo.starts_with("https://") {
        return false;
    }
    let rest = &repo[8..];
    let slash = match rest.find('/') {
        Some(index) => index,
        None => return false,
    };
    let host = &rest[..slash];
    let path = &rest[slash + 1..];
    if host.is_empty() || path.is_empty() {
        return false;
    }
    if !host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return false;
    }
    path.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'/' || b == b'-')
}

fn repo_work_name(repo: &str) -> String {
    let trimmed = repo.trim_end_matches('/');
    let last = trimmed.rsplit('/').next().unwrap_or("repo");
    last.strip_suffix(".git").unwrap_or(last).to_string()
}

struct HetznerClient {
    base: String,
    token: String,
    agent: ureq::Agent,
}

impl HetznerClient {
    fn new(base: &str, token: &str) -> Self {
        let agent = ureq::AgentBuilder::new().timeout(HTTP_TIMEOUT).build();
        Self {
            base: base.trim_end_matches('/').to_string(),
            token: token.to_string(),
            agent,
        }
    }

    fn request(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let url = format!("{}{}", self.base, path);
        let mut request = match method {
            "GET" => self.agent.get(&url),
            "POST" => self.agent.post(&url),
            "DELETE" => self.agent.delete(&url),
            other => return Err(format!("Unsupported HTTP method: {other}")),
        };
        request = request.set("Authorization", &format!("Bearer {}", self.token));
        request = request.set("Content-Type", "application/json");
        let response = match body {
            Some(payload) => request.send_string(&payload.to_string()),
            None => request.call(),
        };
        match response {
            Ok(response) => {
                let mut text = String::new();
                response
                    .into_reader()
                    .read_to_string(&mut text)
                    .map_err(|e| format!("{HETZNER_UNREADABLE}{e}"))?;
                if text.is_empty() {
                    Ok(Value::Null)
                } else {
                    serde_json::from_str(&text)
                        .map_err(|_| format!("{HETZNER_UNREADABLE}invalid JSON"))
                }
            }
            Err(ureq::Error::Status(status, response)) => {
                let mut text = String::new();
                let _ = response.into_reader().read_to_string(&mut text);
                Err(self.redact(&hetzner_error(status, &text)))
            }
            Err(ureq::Error::Transport(error)) => {
                Err(self.redact(&format!("{HETZNER_UNREACHABLE}{error}")))
            }
        }
    }

    /// Error text shown in Settings must never carry the token.
    fn redact(&self, text: &str) -> String {
        if self.token.is_empty() {
            text.to_string()
        } else {
            text.replace(&self.token, "[token]")
        }
    }

    /// Every item of a paged list endpoint (Hetzner pages at 25 by default).
    fn get_all(&self, path: &str, key: &str) -> Result<Value, String> {
        let mut items = Vec::new();
        let separator = if path.contains('?') { '&' } else { '?' };
        let mut page = 1;
        for _ in 0..40 {
            let response = self.request(
                "GET",
                &format!("{path}{separator}per_page=50&page={page}"),
                None,
            )?;
            if let Some(list) = response.get(key).and_then(Value::as_array) {
                items.extend(list.iter().cloned());
            }
            match response
                .get("meta")
                .and_then(|m| m.get("pagination"))
                .and_then(|p| p.get("next_page"))
                .and_then(Value::as_i64)
            {
                Some(next) if next > page => page = next,
                _ => break,
            }
        }
        Ok(json!({ key: items }))
    }

    fn get_locations(&self) -> Result<Value, String> {
        self.request("GET", "/locations", None)
    }

    fn get_server_types(&self) -> Result<Value, String> {
        self.get_all("/server_types", "server_types")
    }

    fn list_cloud_servers(&self) -> Result<Value, String> {
        self.get_all("/servers?label_selector=monocode%3Dcloud", "servers")
    }

    /// The id of the server a create made, found by its own label, so a
    /// server that only shares the name is never picked.
    fn find_own_server(&self, local_id: &str) -> Result<Option<i64>, String> {
        let response = self.request(
            "GET",
            &format!("/servers?label_selector={OWNER_LABEL}%3D{local_id}"),
            None,
        )?;
        Ok(response
            .get("servers")
            .and_then(Value::as_array)
            .and_then(|list| list.first())
            .and_then(|server| server.get("id"))
            .and_then(Value::as_i64))
    }

    fn get_server(&self, id: i64) -> Result<Value, String> {
        self.request("GET", &format!("/servers/{id}"), None)
    }

    fn create_ssh_key(&self, name: &str, public_key: &str) -> Result<i64, String> {
        let body = json!({
            "name": name,
            "public_key": public_key.trim(),
            "labels": { "monocode": "cloud" }
        });
        let response = self.request("POST", "/ssh_keys", Some(&body))?;
        response
            .get("ssh_key")
            .and_then(|k| k.get("id"))
            .and_then(Value::as_i64)
            .ok_or_else(|| "Hetzner did not return an SSH key id".into())
    }

    #[allow(clippy::too_many_arguments)]
    fn create_server(
        &self,
        name: &str,
        local_id: &str,
        server_type: &str,
        location: &str,
        ssh_key_id: i64,
        user_data: &str,
    ) -> Result<Value, String> {
        let body = json!({
            "name": name,
            "server_type": server_type,
            "location": location,
            "image": "ubuntu-24.04",
            "ssh_keys": [ssh_key_id],
            "user_data": user_data,
            "labels": { "monocode": "cloud", OWNER_LABEL: local_id },
            "start_after_create": true,
            "public_net": {
                "enable_ipv4": true,
                "enable_ipv6": true
            }
        });
        self.request("POST", "/servers", Some(&body))
    }

    /// Deletes a server and returns only once Hetzner no longer has it: a
    /// DELETE starts an action that can still fail, and the server bills
    /// until it is really gone.
    fn delete_server(&self, id: i64) -> Result<(), String> {
        match self.request("DELETE", &format!("/servers/{id}"), None) {
            Ok(_) => {}
            Err(error) if is_not_found(&error) => return Ok(()),
            Err(error) => return Err(error),
        }
        let deadline = Instant::now() + DELETE_CONFIRM_TIMEOUT;
        loop {
            match self.get_server(id) {
                Err(error) if is_not_found(&error) => return Ok(()),
                Err(error) => return Err(error),
                Ok(_) if Instant::now() >= deadline => {
                    return Err(
                        "Hetzner has not finished deleting the server yet. Try Delete again in a minute."
                            .into(),
                    );
                }
                Ok(_) => std::thread::sleep(DELETE_POLL),
            }
        }
    }

    /// Whether this token can see the SSH key. Keys belong to one project,
    /// so a visible key proves the token is from that project.
    fn ssh_key_exists(&self, id: i64) -> Result<bool, String> {
        match self.request("GET", &format!("/ssh_keys/{id}"), None) {
            Ok(_) => Ok(true),
            Err(error) if is_not_found(&error) => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn delete_ssh_key(&self, id: i64) -> Result<(), String> {
        match self.request("DELETE", &format!("/ssh_keys/{id}"), None) {
            Ok(_) => Ok(()),
            Err(error) if is_not_found(&error) => Ok(()),
            Err(error) => Err(error),
        }
    }
}

/// No HTTP answer at all (DNS, TLS, timeout before a status).
const HETZNER_UNREACHABLE: &str = "Couldn't reach the Hetzner API: ";
/// Hetzner answered 2xx but the body was cut off or not JSON.
const HETZNER_UNREADABLE: &str = "Hetzner API answered, but its reply couldn't be read: ";
const NO_HETZNER_TOKEN: &str = "No Hetzner API token is saved.";

/// Hetzner gave no answer about the server: no token, no connection, or an
/// error status. A 2xx with a bad body may mean it exists, so it never counts.
fn hetzner_gave_no_answer(error: &str) -> bool {
    error == NO_HETZNER_TOKEN
        || error.starts_with(HETZNER_UNREACHABLE)
        || (error.starts_with("Hetzner API error (HTTP ") && !is_not_found(error))
}

/// Start of the `cloud_forget` error the UI answers with "Remove anyway".
const FORGET_UNCHECKED: &str = "Couldn't confirm with Hetzner that the server is gone,";

/// Hetzner itself said the resource does not exist: HTTP 404 with the
/// `not_found` code from its JSON error body, not a 404 page from a proxy.
fn is_not_found(error: &str) -> bool {
    error.starts_with("Hetzner API error (HTTP 404, not_found): ")
}

/// `Hetzner API error (HTTP 404, not_found): message`. The code in brackets
/// comes only from Hetzner's JSON error body, so no other page can fake it.
fn hetzner_error(status: u16, body: &str) -> String {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let error = parsed.as_ref().and_then(|v| v.get("error"));
    // Hetzner codes are snake_case words; anything else is not trusted as one.
    let code = error
        .and_then(|e| e.get("code"))
        .and_then(Value::as_str)
        .filter(|c| !c.is_empty() && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
    let message = error.and_then(|e| e.get("message")).and_then(Value::as_str);
    match code {
        Some(code) => format!(
            "Hetzner API error (HTTP {status}, {code}): {}",
            message.unwrap_or("")
        ),
        None => format!(
            "Hetzner API error (HTTP {status}): {}",
            body.trim().chars().take(300).collect::<String>()
        ),
    }
}

fn parse_price_gross(price: Option<&Value>) -> Option<f64> {
    price.and_then(|p| {
        p.get("gross").and_then(|g| {
            g.as_str()
                .and_then(|s| s.parse().ok())
                .or_else(|| g.as_f64())
        })
    })
}

/// Server types that can be ordered in `location`, cheapest first.
///
/// Hetzner removed `GET /datacenters` on 1 Oct 2026; availability now lives in
/// `server_types[].locations[]` (`name`, `available`, `deprecation`).
fn join_offers(server_types: &Value, location: &str) -> Result<Vec<Offer>, String> {
    let mut offers = Vec::new();
    let Some(types) = server_types.get("server_types").and_then(Value::as_array) else {
        return Ok(offers);
    };
    for entry in types {
        if entry.get("deprecated").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if !orderable_in(entry, location) {
            continue;
        }
        let name = entry
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if name.is_empty() {
            continue;
        }
        let matched = entry
            .get("prices")
            .and_then(Value::as_array)
            .and_then(|prices| {
                prices
                    .iter()
                    .find(|price| price.get("location").and_then(Value::as_str) == Some(location))
            });
        let Some(price) = matched else {
            continue;
        };
        let hourly = parse_price_gross(price.get("price_hourly"));
        let monthly = parse_price_gross(price.get("price_monthly"));
        let (Some(price_hourly), Some(price_monthly)) = (hourly, monthly) else {
            continue;
        };
        offers.push(Offer {
            name,
            cores: entry.get("cores").and_then(Value::as_u64).unwrap_or(0),
            memory_gb: entry
                .get("memory")
                .and_then(Value::as_f64)
                .unwrap_or(0.0)
                .round() as u64,
            disk_gb: entry.get("disk").and_then(Value::as_u64).unwrap_or(0),
            architecture: entry
                .get("architecture")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string(),
            price_hourly,
            price_monthly,
            currency: "EUR".to_string(),
        });
    }
    offers.sort_by(|a, b| {
        a.price_hourly
            .partial_cmp(&b.price_hourly)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(offers)
}

/// True when the type lists `location` as available and not deprecated there.
/// Types without a `locations` list (older API) count as orderable wherever
/// they have a price.
fn orderable_in(server_type: &Value, location: &str) -> bool {
    let Some(locations) = server_type.get("locations").and_then(Value::as_array) else {
        return true;
    };
    locations.iter().any(|entry| {
        let name = entry.get("name").and_then(Value::as_str).or_else(|| {
            entry
                .get("location")
                .and_then(|l| l.get("name"))
                .and_then(Value::as_str)
        });
        name == Some(location)
            && entry.get("available").and_then(Value::as_bool) != Some(false)
            && entry.get("deprecation").is_none_or(Value::is_null)
    })
}

fn offer_price(
    client: &HetznerClient,
    server_type: &str,
    location: &str,
) -> Result<(f64, String), String> {
    let types = client.get_server_types()?;
    let offers = join_offers(&types, location)?;
    offers
        .into_iter()
        .find(|o| o.name == server_type)
        .map(|o| (o.price_hourly, o.currency))
        .ok_or_else(|| format!("Server type {server_type} is not available in {location}"))
}

fn indent_block(text: &str, spaces: usize) -> String {
    let pad = " ".repeat(spaces);
    text.lines()
        .map(|line| format!("{pad}{line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// `#cloud-config` for a new MonoCode cloud server. Never embeds API tokens.
///
/// Setup runs as one `&&` chain so the ready marker only appears when every
/// step worked; `wait_cloud_ready` reports a failure as soon as cloud-init
/// finishes without it.
pub(crate) fn cloud_init(
    user_pub: &str,
    host_priv: &str,
    host_pub: &str,
    repo: Option<&str>,
) -> String {
    let host_priv_block = indent_block(host_priv.trim(), 4);
    let as_user =
        |command: &str| format!("su - {CLOUD_USER} -c {}", remote_ssh::shell_quote(command));
    let mut steps = vec![
        format!("loginctl enable-linger {CLOUD_USER}"),
        as_user(
            "set -o pipefail && curl -fsSL https://claude.ai/install.sh | bash && ~/.local/bin/claude --version",
        ),
        as_user("mkdir -p ~/work"),
    ];
    if let Some(repo) = repo {
        let quoted_repo = remote_ssh::shell_quote(repo.trim());
        let quoted_name = remote_ssh::shell_quote(&repo_work_name(repo));
        steps.push(as_user(&format!(
            "git clone --depth 50 {quoted_repo} ~/work/{quoted_name}"
        )));
    }
    steps.push(format!("touch {CLOUD_READY_MARKER}"));
    // A JSON string is a valid YAML scalar, so no shell character can change
    // the YAML structure.
    let runcmd = serde_json::to_string(&steps.join(" && ")).unwrap_or_default();

    // Plain lines joined by "\n": a `\` line continuation in a Rust string
    // would strip the YAML indentation.
    let lines = [
        "#cloud-config".to_string(),
        "users:".to_string(),
        format!("  - name: {CLOUD_USER}"),
        "    shell: /bin/bash".to_string(),
        // "*" = no password can match, but the account is not locked: sshd
        // refuses key logins to locked ("!") accounts when UsePAM is off.
        "    lock_passwd: false".to_string(),
        "    hashed_passwd: \"*\"".to_string(),
        "    ssh_authorized_keys:".to_string(),
        format!("      - {}", user_pub.trim()),
        "disable_root: true".to_string(),
        "ssh_pwauth: false".to_string(),
        "ssh_deletekeys: true".to_string(),
        // The ed25519 key is supplied below, so nothing is generated.
        "ssh_genkeytypes: [ed25519]".to_string(),
        "ssh_keys:".to_string(),
        "  ed25519_private: |".to_string(),
        host_priv_block,
        format!("  ed25519_public: {}", host_pub.trim()),
        "packages:".to_string(),
        "  - git".to_string(),
        "  - curl".to_string(),
        "  - ca-certificates".to_string(),
        "  - tar".to_string(),
        "runcmd:".to_string(),
        format!("  - {runcmd}"),
    ];
    let mut text = lines.join("\n");
    text.push('\n');
    text
}

fn run_ssh_keygen(key_path: &Path) -> Result<(), String> {
    if let Some(parent) = key_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
        }
    }
    let status = Command::new("ssh-keygen")
        .args([
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-C",
            "monocode-cloud",
            "-f",
        ])
        .arg(key_path)
        .status()
        .map_err(|e| format!("Could not run ssh-keygen: {e}"))?;
    if !status.success() {
        return Err("ssh-keygen failed".into());
    }
    Ok(())
}

fn read_trimmed(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path)
        .map(|s| s.trim().to_string())
        .map_err(|e| e.to_string())
}

fn known_hosts_line(ip: &str, host_pub_path: &Path) -> Result<String, String> {
    let line = read_trimmed(host_pub_path)?;
    let mut parts = line.split_whitespace();
    let key_type = parts.next().ok_or("Host public key is empty")?;
    let key_data = parts.next().ok_or("Host public key is malformed")?;
    Ok(format!("{ip} {key_type} {key_data}"))
}

fn server_ipv4(server: &Value) -> Option<String> {
    server
        .get("public_net")
        .and_then(|n| n.get("ipv4"))
        .and_then(|v| v.get("ip"))
        .and_then(Value::as_str)
        .map(|s| s.to_string())
}

fn machine_id_for_server(app: &AppHandle, local_id: &str) -> Result<Option<String>, String> {
    let dir = server_dir(app, local_id)?;
    let dir = std::fs::canonicalize(&dir).unwrap_or(dir);
    let targets = remote::ssh_targets(app)?;
    for (id, target) in targets {
        if let Some(identity) = &target.identity {
            let key = PathBuf::from(&identity.key_file);
            let key = std::fs::canonicalize(&key).unwrap_or(key);
            if key.starts_with(&dir) {
                return Ok(Some(id));
            }
        }
    }
    Ok(None)
}

fn token_action(value: Option<Value>) -> Result<TokenAction, String> {
    match value {
        None | Some(Value::Null) => Ok(TokenAction::Keep),
        Some(Value::String(s)) => {
            if s.is_empty() {
                Ok(TokenAction::Clear)
            } else {
                Ok(TokenAction::Set(s))
            }
        }
        _ => Err("Token must be a string or null".into()),
    }
}

enum TokenAction {
    Keep,
    Clear,
    Set(String),
}

fn apply_token(
    field: &mut Option<String>,
    action: TokenAction,
    validate: fn(&str) -> Result<(), String>,
) -> Result<(), String> {
    match action {
        TokenAction::Keep => {}
        TokenAction::Clear => *field = None,
        TokenAction::Set(value) => {
            validate(&value)?;
            *field = Some(value.trim().to_string());
        }
    }
    Ok(())
}

/// Deletes a server this app created and, only once Hetzner confirms it is
/// gone, its SSH key, record, local keys and saved connection. If the delete
/// fails the record stays, so Settings keeps showing a server that still bills.
fn cleanup_server(
    app: &AppHandle,
    client: &HetznerClient,
    local_id: Option<&str>,
    server_id: i64,
    ssh_key_id: Option<i64>,
) -> Result<(), String> {
    client.delete_server(server_id)?;
    if let Some(key) = ssh_key_id {
        let _ = client.delete_ssh_key(key);
    }
    forget_server(app, local_id, server_id)
}

/// Drops the app's own copy of a server: its record, local keys and saved
/// connection. Nothing on Hetzner changes.
fn forget_server(app: &AppHandle, local_id: Option<&str>, server_id: i64) -> Result<(), String> {
    update_store(app, |store| {
        store.servers.retain(|s| s.server_id != server_id);
        Ok(())
    })?;
    if let Some(local_id) = local_id {
        let dir = server_dir(app, local_id)?;
        let _ = remote::forget_machines(app, |target| {
            target
                .identity
                .as_ref()
                .is_some_and(|id| PathBuf::from(&id.key_file).starts_with(&dir))
        });
        let _ = std::fs::remove_dir_all(&dir);
    }
    Ok(())
}

fn wait_server_running(
    client: &HetznerClient,
    server_id: i64,
    job: &Arc<Job>,
) -> Result<Value, String> {
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if job.cancelled.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("Connection cancelled".into());
        }
        if Instant::now() >= deadline {
            return Err("Timed out waiting for the cloud server to start".into());
        }
        let response = client.get_server(server_id)?;
        let server = response
            .get("server")
            .ok_or_else(|| "Unexpected Hetzner response".to_string())?;
        if server.get("status").and_then(Value::as_str) == Some("running") {
            return Ok(server.clone());
        }
        job.message("Waiting for the cloud server to start…");
        std::thread::sleep(Duration::from_secs(2));
    }
}

fn wait_cloud_ready(
    target: &SshTarget,
    job: &Arc<Job>,
    askpass: &crate::ssh_askpass::Askpass,
) -> Result<(), String> {
    let script = format!(
        "if test -f {CLOUD_READY_MARKER}; then echo READY; \
elif test -f /var/lib/cloud/instance/boot-finished; then echo FAILED; \
else echo WAITING; fi\n"
    );
    let deadline = Instant::now() + Duration::from_secs(600);
    loop {
        if job.cancelled.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("Connection cancelled".into());
        }
        if Instant::now() >= deadline {
            return Err("Timed out waiting for the cloud server to finish setup".into());
        }
        match remote_ssh::run_script(target, HostPlatform::Unix, script.clone(), job, askpass) {
            Ok(output) if output.contains("READY") => return Ok(()),
            Ok(output) if output.contains("FAILED") => {
                return Err(
                    "Cloud setup failed on the server (Claude install or repository clone). \
The server was deleted; try again."
                        .into(),
                );
            }
            Ok(_) | Err(_) => {
                job.message("Waiting for cloud setup to finish…");
                std::thread::sleep(Duration::from_secs(5));
            }
        }
    }
}

fn send_claude_token(
    target: &SshTarget,
    token: &str,
    job: &Arc<Job>,
    askpass: &crate::ssh_askpass::Askpass,
) -> Result<(), String> {
    validate_claude_token(token)?;
    // Sent on ssh's stdin, never in argv. The token is [A-Za-z0-9_-] only.
    let token = token.trim();
    let quoted = remote_ssh::shell_quote(token);
    let script = format!(
        "set +x\n\
set -eu\n\
umask 077\n\
export XDG_RUNTIME_DIR=\"${{XDG_RUNTIME_DIR:-/run/user/$(id -u)}}\"\n\
mkdir -p ~/.config/environment.d\n\
cat > ~/.config/environment.d/60-monocode-cloud.conf <<'EOF'\n\
CLAUDE_CODE_OAUTH_TOKEN={token}\n\
EOF\n\
chmod 600 ~/.config/environment.d/60-monocode-cloud.conf\n\
CLAUDE_CODE_OAUTH_TOKEN={quoted} systemctl --user import-environment CLAUDE_CODE_OAUTH_TOKEN\n"
    );
    job.message("Configuring Claude on the server…");
    remote_ssh::run_script(target, HostPlatform::Unix, script, job, askpass)
        .map(|_| ())
        .map_err(|error| {
            format!(
                "Could not configure Claude on the server: {}",
                error.replace(token, "[token]")
            )
        })
}

/// What a cloud create has done so far, for cleanup if it fails.
#[derive(Clone, Default)]
struct Provisioning {
    local_id: String,
    ssh_key_id: Option<i64>,
    server_id: Option<i64>,
    server_requested: bool,
    /// The record to keep if cleanup cannot delete the server.
    pending: Option<StoredServer>,
}

fn ensure_running(job: &Arc<Job>) -> Result<(), String> {
    if job.cancelled.load(std::sync::atomic::Ordering::Relaxed) {
        Err("Connection cancelled".into())
    } else {
        Ok(())
    }
}

fn random_server_name() -> String {
    let hex = uuid::Uuid::new_v4().to_string().replace('-', "");
    format!("monocode-{}", &hex[..12])
}

fn parse_remote_ssh_hosts(home: &Path, config_path: &Path) -> Result<Vec<String>, String> {
    let mut hosts = Vec::new();
    let mut seen = HashSet::new();
    parse_ssh_config_file(home, config_path, &mut hosts, &mut seen, true)?;
    hosts.sort();
    Ok(hosts)
}

/// Git hosting services: an alias pointing at one of these is a git remote
/// shortcut (e.g. `github-work`), not a machine MonoCode can run on.
const GIT_HOSTS: &[&str] = &[
    "github.com",
    "ssh.github.com",
    "gitlab.com",
    "bitbucket.org",
    "codeberg.org",
    "ssh.dev.azure.com",
    "vs-ssh.visualstudio.com",
];

fn parse_ssh_config_file(
    home: &Path,
    path: &Path,
    hosts: &mut Vec<String>,
    seen: &mut HashSet<String>,
    allow_include: bool,
) -> Result<(), String> {
    let contents = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    // Aliases added by the current `Host` line, so a later `HostName` in the
    // same block can drop them.
    let mut block: Vec<String> = Vec::new();
    for line in contents.lines() {
        let line = line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line
            .split(|c: char| c.is_whitespace() || c == '=')
            .filter(|p| !p.is_empty());
        let keyword = parts.next().unwrap_or("").to_ascii_lowercase();
        if keyword == "host" {
            block.clear();
            for alias in parts {
                if alias.contains(['*', '?', '!']) {
                    continue;
                }
                if GIT_HOSTS.contains(&alias.to_ascii_lowercase().as_str()) {
                    continue;
                }
                if seen.insert(alias.to_string()) {
                    hosts.push(alias.to_string());
                    block.push(alias.to_string());
                }
            }
        } else if keyword == "match" {
            block.clear();
        } else if keyword == "hostname" {
            let target = parts.next().unwrap_or("").to_ascii_lowercase();
            if GIT_HOSTS.contains(&target.as_str()) {
                hosts.retain(|h| !block.contains(h));
                block.clear();
            }
        } else if keyword == "include" && allow_include {
            for pattern in parts {
                for included in expand_include(home, pattern) {
                    parse_ssh_config_file(home, &included, hosts, seen, false)?;
                }
            }
        }
    }
    Ok(())
}

/// Files an `Include` names, sorted as ssh reads them. Wildcards are
/// supported in the file name only (e.g. `config.d/*.conf`).
fn expand_include(home: &Path, pattern: &str) -> Vec<PathBuf> {
    let path = expand_ssh_path(home, pattern);
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
        return Vec::new();
    };
    if !name.contains(['*', '?']) {
        return vec![path];
    }
    let Some(parent) = path.parent() else {
        return Vec::new();
    };
    if parent.to_string_lossy().contains(['*', '?']) {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut found: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| {
            wildcard_match(
                name.as_bytes(),
                entry.file_name().to_string_lossy().as_bytes(),
            )
        })
        .map(|entry| entry.path())
        .filter(|p| p.is_file())
        .collect();
    found.sort();
    found
}

/// `*` and `?` matching, as in ssh_config patterns.
fn wildcard_match(pattern: &[u8], text: &[u8]) -> bool {
    match (pattern.first(), text.first()) {
        (None, None) => true,
        (Some(b'*'), _) => {
            wildcard_match(&pattern[1..], text)
                || (!text.is_empty() && wildcard_match(pattern, &text[1..]))
        }
        (Some(b'?'), Some(_)) => wildcard_match(&pattern[1..], &text[1..]),
        (Some(p), Some(t)) if p == t => wildcard_match(&pattern[1..], &text[1..]),
        _ => false,
    }
}

/// `~` expands to home; relative paths are relative to `~/.ssh`, as ssh does
/// for the user config.
fn expand_ssh_path(home: &Path, pattern: &str) -> PathBuf {
    if let Some(rest) = pattern.strip_prefix("~/") {
        home.join(rest)
    } else if pattern == "~" {
        home.to_path_buf()
    } else if Path::new(pattern).is_absolute() {
        PathBuf::from(pattern)
    } else {
        home.join(".ssh").join(pattern)
    }
}

#[tauri::command(async)]
pub async fn cloud_status(app: AppHandle) -> Result<CloudStatus, String> {
    tauri::async_runtime::spawn_blocking(move || cloud_status_sync(&app))
        .await
        .map_err(|e| e.to_string())?
}

fn cloud_status_sync(app: &AppHandle) -> Result<CloudStatus, String> {
    let store = load_store(app)?;
    let mut servers = Vec::new();
    for entry in &store.servers {
        let machine_id = machine_id_for_server(app, &entry.local_id)?;
        servers.push(CloudServerView {
            server_id: entry.server_id,
            name: entry.name.clone(),
            ip: entry.ip.clone(),
            server_type: entry.server_type.clone(),
            location: entry.location.clone(),
            created_at: entry.created_at,
            price_hourly: entry.price_hourly,
            currency: entry.currency.clone(),
            machine_id,
        });
    }

    let mut unknown = Vec::new();
    let mut api_error = None;
    if let Some(token) = store.hetzner_token.as_deref() {
        let client = HetznerClient::new(HETZNER_DEFAULT_BASE, token);
        match client.list_cloud_servers() {
            Ok(response) => {
                let known: HashSet<i64> = store.servers.iter().map(|s| s.server_id).collect();
                if let Some(list) = response.get("servers").and_then(Value::as_array) {
                    for server in list {
                        let id = server.get("id").and_then(Value::as_i64).unwrap_or(0);
                        if known.contains(&id) {
                            continue;
                        }
                        unknown.push(UnknownCloudServer {
                            server_id: id,
                            name: server
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            ip: server_ipv4(server).unwrap_or_default(),
                            server_type: server
                                .get("server_type")
                                .and_then(|t| t.get("name"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            // `datacenter` left the Server object on 1 Jul 2026.
                            location: server
                                .get("location")
                                .or_else(|| {
                                    server.get("datacenter").and_then(|d| d.get("location"))
                                })
                                .and_then(|l| l.get("name"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                        });
                    }
                }
            }
            Err(error) => api_error = Some(error),
        }
    }

    Ok(CloudStatus {
        has_hetzner_token: store.hetzner_token.is_some(),
        has_claude_token: store.claude_token.is_some(),
        servers,
        unknown,
        api_error,
    })
}

#[tauri::command(async)]
pub async fn cloud_save_tokens(
    app: AppHandle,
    hetzner_token: Option<Value>,
    claude_token: Option<Value>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hetzner_action = token_action(hetzner_token)?;
        let claude_action = token_action(claude_token)?;
        if let TokenAction::Set(token) = &claude_action {
            validate_claude_token(token)?;
        }
        // Network checks first, outside the store lock.
        let mut checked = HashSet::new();
        if let TokenAction::Set(token) = &hetzner_action {
            validate_hetzner_token(token)?;
            let client = HetznerClient::new(HETZNER_DEFAULT_BASE, token.trim());
            client.get_locations()?;
            // A token from another Hetzner project cannot see the servers
            // already listed, so it would report them deleted while they bill.
            for server in load_store(&app)?.servers {
                match client.get_server(server.server_id) {
                    Ok(_) => {
                        checked.insert(server.server_id);
                    }
                    // Its SSH key is still there, so the token is from the
                    // same project and the server was deleted outside the app.
                    Err(error) if is_not_found(&error) && client.ssh_key_exists(server.ssh_key_id)? => {
                        checked.insert(server.server_id);
                    }
                    Err(error) if is_not_found(&error) => {
                        return Err(format!(
                            "This token can't see your server {} or its SSH key, so it may be from another Hetzner project. Use a token from the same project as your servers.",
                            server.name
                        ));
                    }
                    Err(error) => return Err(error),
                }
            }
        }
        update_store(&app, |store| {
            if matches!(hetzner_action, TokenAction::Clear) && store.hetzner_token.is_some() {
                if CREATES_IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst) > 0 {
                    return Err("A server is being created. Remove the Hetzner token once it has finished.".into());
                }
                if !store.servers.is_empty() {
                    return Err("Delete your cloud servers first. Without the token MonoCode can't delete them or check they are gone.".into());
                }
            }
            if let TokenAction::Set(token) = &hetzner_action {
                if store.hetzner_token.as_deref() != Some(token.trim()) {
                    if CREATES_IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst) > 0 {
                        return Err("A server is being created. Save the new Hetzner token once it has finished.".into());
                    }
                    if store.servers.iter().any(|s| !checked.contains(&s.server_id)) {
                        return Err("Your servers changed while the token was checked. Save again.".into());
                    }
                }
            }
            apply_token(&mut store.hetzner_token, hetzner_action, validate_hetzner_token)?;
            apply_token(&mut store.claude_token, claude_action, validate_claude_token)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub async fn cloud_offers(app: AppHandle, location: String) -> Result<Vec<Offer>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = load_store(&app)?;
        let token = store
            .hetzner_token
            .as_deref()
            .ok_or("Add a Hetzner API token first")?;
        let client = HetznerClient::new(HETZNER_DEFAULT_BASE, token);
        let types = client.get_server_types()?;
        join_offers(&types, location.trim())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub async fn cloud_create(
    app: AppHandle,
    server_type: String,
    location: String,
    name: Option<String>,
    repo: Option<String>,
) -> Result<String, String> {
    let server_type = server_type.trim().to_string();
    let location = location.trim().to_string();
    let repo = repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    if let Some(ref url) = repo {
        validate_repo(url)?;
    }
    let display_name = name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Hetzner {server_type} · {location}"));

    let (store, in_flight) = {
        let _guard = STORE_LOCK.lock().map_err(|_| "Cloud store is locked")?;
        (read_store(&store_path(&app)?)?, CreateInFlight::start())
    };
    let hetzner = store
        .hetzner_token
        .clone()
        .ok_or("Add a Hetzner API token and a Claude token first.")?;
    let claude = store
        .claude_token
        .clone()
        .ok_or("Add a Hetzner API token and a Claude token first.")?;
    let client = HetznerClient::new(HETZNER_DEFAULT_BASE, &hetzner);
    let (price_hourly, currency) = offer_price(&client, &server_type, &location)?;

    let placeholder = SshTarget {
        target: format!("{CLOUD_USER}@127.0.0.1"),
        port: None,
        remote_port: REMOTE_PORT,
        identity: None,
    };

    let app_prepare = app.clone();
    let app_for_failure = app.clone();
    let hetzner_for_failure = hetzner.clone();
    let cleanup_info = Arc::new(Mutex::new(None::<Provisioning>));
    let cleanup_for_run = cleanup_info.clone();
    let cleanup_for_fail = cleanup_info.clone();

    let prepare = PrepareTarget {
        run: Box::new(move |job| {
            let app = app_prepare.clone();
            let client = HetznerClient::new(HETZNER_DEFAULT_BASE, &hetzner);
            let claude_token = claude.clone();
            let server_type = server_type.clone();
            let location = location.clone();
            let repo = repo.clone();
            let price_hourly = price_hourly;
            let currency = currency.clone();

            let local_id = uuid::Uuid::new_v4().to_string();
            let api_name = random_server_name();
            let record = |change: &dyn Fn(&mut Provisioning)| {
                if let Ok(mut slot) = cleanup_for_run.lock() {
                    let entry = slot.get_or_insert_with(|| Provisioning {
                        local_id: local_id.clone(),
                        ..Provisioning::default()
                    });
                    change(entry);
                }
            };
            record(&|_| {});
            let dir = server_dir(&app, &local_id)?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
                    .map_err(|e| e.to_string())?;
            }

            let user_key = dir.join("id_ed25519");
            let host_key = dir.join("host_ed25519");
            job.message("Creating SSH keys…");
            run_ssh_keygen(&user_key)?;
            run_ssh_keygen(&host_key)?;

            let user_pub = read_trimmed(&dir.join("id_ed25519.pub"))?;
            let host_priv = read_trimmed(&host_key)?;
            let host_pub = read_trimmed(&dir.join("host_ed25519.pub"))?;
            let user_data = cloud_init(&user_pub, &host_priv, &host_pub, repo.as_deref());

            ensure_running(job)?;
            job.message("Registering SSH key with Hetzner…");
            let ssh_key_id = client.create_ssh_key(&api_name, &user_pub)?;
            record(&|p| p.ssh_key_id = Some(ssh_key_id));
            let created_at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_secs();
            let pending = StoredServer {
                local_id: local_id.clone(),
                server_id: 0,
                ssh_key_id,
                name: api_name.clone(),
                ip: String::new(),
                server_type: server_type.clone(),
                location: location.clone(),
                created_at,
                price_hourly,
                currency,
            };
            record(&|p| p.pending = Some(pending.clone()));

            ensure_running(job)?;
            job.message("Creating cloud server…");
            // From here a lost reply may still mean a server exists.
            record(&|p| p.server_requested = true);
            let create_response = match client.create_server(
                &api_name,
                &local_id,
                &server_type,
                &location,
                ssh_key_id,
                &user_data,
            ) {
                Ok(response) => response,
                Err(error) => {
                    if error.starts_with("Hetzner API error (HTTP 4") {
                        // Rejected outright: nothing was created.
                        record(&|p| p.server_requested = false);
                    }
                    return Err(error);
                }
            };
            let server_id = create_response
                .get("server")
                .and_then(|s| s.get("id"))
                .and_then(Value::as_i64)
                .ok_or_else(|| "Hetzner did not return a server id".to_string())?;
            // Record the server for cleanup before anything else can fail.
            record(&|p| p.server_id = Some(server_id));
            let stored = StoredServer {
                server_id,
                ..pending
            };
            update_store(&app, |store| {
                store.servers.push(stored);
                Ok(())
            })?;

            let server = wait_server_running(&client, server_id, job)?;
            let ip = server_ipv4(&server).ok_or("Cloud server has no public IPv4 address")?;
            let _ = update_store(&app, |store| {
                if let Some(entry) = store.servers.iter_mut().find(|s| s.local_id == local_id) {
                    entry.ip = ip.clone();
                }
                Ok(())
            });

            let known_hosts = dir.join("known_hosts");
            std::fs::write(
                &known_hosts,
                format!(
                    "{}\n",
                    known_hosts_line(&ip, &dir.join("host_ed25519.pub"))?
                ),
            )
            .map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&known_hosts, std::fs::Permissions::from_mode(0o600))
                    .map_err(|e| e.to_string())?;
            }

            let target = SshTarget {
                target: format!("{CLOUD_USER}@{ip}"),
                port: None,
                remote_port: REMOTE_PORT,
                identity: Some(SshIdentity {
                    key_file: user_key.to_string_lossy().into_owned(),
                    known_hosts_file: known_hosts.to_string_lossy().into_owned(),
                }),
            };

            let askpass = job.askpass()?;
            wait_cloud_ready(&target, job, &askpass)?;
            send_claude_token(&target, &claude_token, job, &askpass)?;

            Ok(target)
        }),
        on_failure: Box::new(move |_error: &str| -> Result<(), String> {
            // Token changes wait until cleanup is over, too.
            let _in_flight = in_flight;
            let Some(provisioning) = cleanup_for_fail.lock().ok().and_then(|g| g.clone()) else {
                return Ok(());
            };
            let client = HetznerClient::new(HETZNER_DEFAULT_BASE, &hetzner_for_failure);
            let local_id = provisioning.local_id.clone();
            let mut server_id = provisioning.server_id;
            let mut lookup_error = None;
            if server_id.is_none() && provisioning.server_requested {
                // The create request may have worked though its reply was lost.
                for attempt in 0..3 {
                    match client.find_own_server(&local_id) {
                        Ok(Some(id)) => {
                            server_id = Some(id);
                            lookup_error = None;
                            break;
                        }
                        Ok(None) => lookup_error = None,
                        Err(error) => lookup_error = Some(error),
                    }
                    if attempt < 2 {
                        std::thread::sleep(Duration::from_secs(2));
                    }
                }
            }
            let Some(id) = server_id else {
                if let Some(key) = provisioning.ssh_key_id {
                    let _ = client.delete_ssh_key(key);
                }
                if let Ok(dir) = server_dir(&app_for_failure, &local_id) {
                    let _ = std::fs::remove_dir_all(dir);
                }
                if !provisioning.server_requested {
                    return Ok(());
                }
                // Hetzner may still show it later, unlisted but billing.
                let reason = lookup_error.map(|e| format!(" ({e})")).unwrap_or_default();
                return Err(format!(
                    "Hetzner didn't confirm whether the server was made{reason}. If one shows under \"Also on your Hetzner account\" or in the Hetzner console with the label {OWNER_LABEL}={local_id}, delete it."
                ));
            };
            // Listed before deleting, so if the delete fails the record
            // stays and Settings shows a server that still bills.
            let listed = provisioning.pending.clone().is_some_and(|pending| {
                update_store(&app_for_failure, |store| {
                    if !store.servers.iter().any(|s| s.server_id == id) {
                        store.servers.push(StoredServer {
                            server_id: id,
                            ..pending
                        });
                    }
                    Ok(())
                })
                .is_ok()
            });
            match client.delete_server(id) {
                Ok(()) => {
                    if let Some(key) = provisioning.ssh_key_id {
                        let _ = client.delete_ssh_key(key);
                    }
                    forget_server(&app_for_failure, Some(&local_id), id).map_err(|error| {
                        format!("The server was deleted, but MonoCode couldn't remove it from the list ({error}). Use Remove from list.")
                    })
                }
                Err(error) if listed => Err(format!(
                    "MonoCode couldn't confirm the new server (Hetzner id {id}) was deleted, so it may still be billing ({error}). It stays in the list; delete it there."
                )),
                Err(error) => Err(format!(
                    "MonoCode couldn't confirm the new server (Hetzner id {id}) was deleted or add it to the list, so it may still be billing ({error}). Check the Hetzner console."
                )),
            }
        }),
    };

    remote::start_ssh_job_prepared(app, placeholder, display_name, None, false, Some(prepare))
}

#[tauri::command(async)]
pub async fn cloud_delete(app: AppHandle, server_id: i64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || cloud_delete_sync(&app, server_id))
        .await
        .map_err(|e| e.to_string())?
}

fn cloud_delete_sync(app: &AppHandle, server_id: i64) -> Result<(), String> {
    let store = load_store(app)?;
    // Without a token the server cannot be deleted, so keep it listed: dropping
    // it here would leave a server billing with nothing in the app to show it.
    let token = store
        .hetzner_token
        .clone()
        .ok_or("Add your Hetzner API token to delete this server.")?;
    let client = HetznerClient::new(HETZNER_DEFAULT_BASE, &token);
    let entry = store
        .servers
        .iter()
        .find(|s| s.server_id == server_id)
        .cloned();
    if entry.is_none() {
        // Only delete servers this app created (label monocode=cloud).
        let response = client.get_server(server_id)?;
        let label = response
            .get("server")
            .and_then(|s| s.get("labels"))
            .and_then(|l| l.get("monocode"))
            .and_then(Value::as_str);
        if label != Some("cloud") {
            return Err("That server was not created by MonoCode.".into());
        }
    }
    cleanup_server(
        app,
        &client,
        entry.as_ref().map(|e| e.local_id.as_str()),
        server_id,
        entry.as_ref().map(|e| e.ssh_key_id),
    )
}

/// Removes a server from the list without deleting it on Hetzner, for one
/// already deleted in the Hetzner console. Refused while the saved token can
/// still see it, since then it is still billing. `force` (the user confirmed)
/// only skips the check when Hetzner can't answer, e.g. a revoked token.
#[tauri::command(async)]
pub async fn cloud_forget(
    app: AppHandle,
    server_id: i64,
    force: Option<bool>,
) -> Result<(), String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let store = load_store(&app)?;
        let entry = store
            .servers
            .iter()
            .find(|s| s.server_id == server_id)
            .cloned()
            .ok_or("That server is not in your list.")?;
        // Only Hetzner saying "not found" proves it is gone; any other answer
        // (still there, timeout, bad token) keeps it listed.
        let client = store
            .hetzner_token
            .as_deref()
            .map(|token| HetznerClient::new(HETZNER_DEFAULT_BASE, token));
        let check = match &client {
            Some(client) => client.get_server(server_id).map(|_| ()),
            None => Err(NO_HETZNER_TOKEN.to_string()),
        };
        match check {
            Err(error) if is_not_found(&error) => {}
            Ok(()) => {
                return Err(
                    "This server still exists on Hetzner and is billing. Use Delete server.".into(),
                )
            }
            Err(error) if !hetzner_gave_no_answer(&error) => return Err(format!(
                "Hetzner's answer couldn't be read, so the server stays listed. Try again. {error}"
            )),
            Err(_) if force => {}
            Err(error) => return Err(format!("{FORGET_UNCHECKED} so it stays listed. {error}")),
        }
        if let Some(client) = &client {
            let _ = client.delete_ssh_key(entry.ssh_key_id);
        }
        forget_server(&app, Some(&entry.local_id), server_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub async fn remote_ssh_hosts() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = crate::dirs_home()
            .map(PathBuf::from)
            .ok_or("Home directory is not available")?;
        parse_remote_ssh_hosts(&home, &home.join(".ssh/config"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// Runs the runcmd chain under `sh` with `su`, `loginctl` and `touch`
    /// stubbed, and returns what each `su - monocode -c CMD` received as CMD.
    fn su_commands(init: &str) -> Vec<String> {
        let line = init
            .lines()
            .skip_while(|l| *l != "runcmd:")
            .nth(1)
            .expect("runcmd item");
        let json = line.trim_start().strip_prefix("- ").expect("list item");
        let chain: String = serde_json::from_str(json).expect("runcmd is a JSON string");
        let script = format!(
            "su() {{ [ \"$1 $2 $3\" = '- monocode -c' ] || exit 9; printf '%s\\0' \"$4\"; }}\n\
loginctl() {{ :; }}\ntouch() {{ :; }}\n{chain}\n"
        );
        let output = Command::new("sh").arg("-c").arg(script).output().unwrap();
        assert!(output.status.success(), "chain failed: {chain}");
        String::from_utf8(output.stdout)
            .unwrap()
            .split('\0')
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn cloud_init_contains_keys_not_tokens() {
        let init = cloud_init(
            "ssh-ed25519 AAA-user test",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
            "ssh-ed25519 AAA-host test",
            Some("https://github.com/org/repo.git"),
        );
        assert!(init.starts_with("#cloud-config\nusers:\n"));
        // Exact layout: YAML depends on the indentation.
        assert!(init.contains(
            "\nusers:\n  - name: monocode\n    shell: /bin/bash\n    lock_passwd: false\n    hashed_passwd: \"*\"\n    ssh_authorized_keys:\n      - ssh-ed25519 AAA-user test\ndisable_root: true\n"
        ));
        assert!(init.contains(
            "\nssh_keys:\n  ed25519_private: |\n    -----BEGIN OPENSSH PRIVATE KEY-----\n    abc\n    -----END OPENSSH PRIVATE KEY-----\n  ed25519_public: ssh-ed25519 AAA-host test\npackages:\n  - git\n"
        ));
        assert!(init.contains("\nruncmd:\n  - \""));
        assert!(init.ends_with("\"\n"));
        assert!(init.contains("AAA-user"));
        assert!(init.contains("ed25519_public: ssh-ed25519 AAA-host test"));
        assert!(!init.to_lowercase().contains("bearer"));
        assert!(!init.contains("CLAUDE_CODE_OAUTH_TOKEN"));
        assert!(!init.contains("hetzner"));
        assert!(init.contains(CLOUD_READY_MARKER));
        let commands = su_commands(&init);
        assert_eq!(
            commands,
            vec![
                "set -o pipefail && curl -fsSL https://claude.ai/install.sh | bash && ~/.local/bin/claude --version",
                "mkdir -p ~/work",
                "git clone --depth 50 'https://github.com/org/repo.git' ~/work/'repo'",
            ]
        );
    }

    #[test]
    fn cloud_init_repo_quoting_survives_the_shell() {
        // validate_repo rejects these, but cloud_init must stay safe anyway.
        let init = cloud_init(
            "pub",
            "priv",
            "hpub",
            Some("https://x.y/a/b's-repo; rm -rf ~"),
        );
        let commands = su_commands(&init);
        assert_eq!(
            commands[2],
            "git clone --depth 50 'https://x.y/a/b'\\''s-repo; rm -rf ~' ~/work/'b'\\''s-repo; rm -rf ~'"
        );
        let without_repo = cloud_init("pub", "priv", "hpub", None);
        assert_eq!(su_commands(&without_repo).len(), 2);
    }

    #[test]
    fn offer_join_from_fixtures() {
        let location = |name: &str, available: bool| json!({ "id": 1, "name": name, "available": available, "deprecation": null });
        let price = |loc: &str, hourly: &str, monthly: &str| {
            json!({
                "location": loc,
                "price_hourly": { "net": "0", "gross": hourly },
                "price_monthly": { "net": "0", "gross": monthly }
            })
        };
        let server_types = json!({
            "server_types": [
                {
                    "name": "cpx22", "deprecated": false, "cores": 2, "memory": 4.0,
                    "disk": 80, "architecture": "x86",
                    "locations": [location("nbg1", true), location("sin", true)],
                    "prices": [price("nbg1", "0.0119", "7.99"), price("sin", "0.0200", "12.49")]
                },
                {
                    "name": "cax11", "deprecated": false, "cores": 2, "memory": 4.0,
                    "disk": 40, "architecture": "arm",
                    "locations": [location("nbg1", true)],
                    "prices": [price("nbg1", "0.0071", "4.49")]
                },
                {
                    "name": "old", "deprecated": true, "cores": 1, "memory": 2.0,
                    "disk": 20, "architecture": "x86",
                    "locations": [location("nbg1", true)],
                    "prices": [price("nbg1", "0.001", "1")]
                },
                {
                    "name": "sold-out", "deprecated": false, "cores": 1, "memory": 2.0,
                    "disk": 20, "architecture": "x86",
                    "locations": [location("nbg1", false)],
                    "prices": [price("nbg1", "0.002", "2")]
                },
                {
                    "name": "going-away", "deprecated": false, "cores": 1, "memory": 2.0,
                    "disk": 20, "architecture": "x86",
                    "locations": [{
                        "id": 1, "name": "nbg1", "available": true,
                        "deprecation": { "announced": "2026-01-01T00:00:00Z", "unavailable_after": "2027-01-01T00:00:00Z" }
                    }],
                    "prices": [price("nbg1", "0.003", "3")]
                },
                {
                    "name": "priced-not-listed", "deprecated": false, "cores": 1, "memory": 2.0,
                    "disk": 20, "architecture": "x86",
                    "locations": [location("fsn1", true)],
                    "prices": [price("nbg1", "0.004", "4")]
                }
            ]
        });
        let offers = join_offers(&server_types, "nbg1").unwrap();
        let names: Vec<_> = offers.iter().map(|o| o.name.as_str()).collect();
        assert_eq!(names, vec!["cax11", "cpx22"]);
        assert!((offers[1].price_hourly - 0.0119).abs() < f64::EPSILON);
        assert_eq!(offers[1].memory_gb, 4);
        assert_eq!(offers[0].architecture, "arm");
        let sin = join_offers(&server_types, "sin").unwrap();
        assert_eq!(sin.len(), 1);
        assert!((sin[0].price_monthly - 12.49).abs() < f64::EPSILON);
        assert!(join_offers(&server_types, "hel1").unwrap().is_empty());
    }

    #[test]
    fn token_and_repo_validation() {
        assert!(validate_hetzner_token("abc123").is_ok());
        assert!(validate_hetzner_token("").is_err());
        assert!(validate_hetzner_token("bad!").is_err());
        assert!(validate_claude_token("tok_en-1").is_ok());
        assert!(validate_claude_token("x".repeat(401).as_str()).is_err());
        assert!(validate_repo("https://github.com/foo/bar").is_ok());
        assert!(validate_repo("https://github.com/foo/../bar").is_err());
        assert!(validate_repo("http://github.com/foo/bar").is_err());
    }

    #[test]
    fn hetzner_client_fake_server() {
        #[derive(Clone, Default)]
        struct Entry {
            method: String,
            path: String,
            auth: String,
            body: String,
        }
        let logged = Arc::new(Mutex::new(Vec::<Entry>::new()));
        let log_clone = logged.clone();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).expect("set_nonblocking");
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_clone = stop.clone();
        let handle = std::thread::spawn(move || {
            while !stop_clone.load(std::sync::atomic::Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).is_err() {
                            continue;
                        }
                        let mut line = String::new();
                        let mut content_length = 0usize;
                        let mut auth = String::new();
                        loop {
                            line.clear();
                            if reader.read_line(&mut line).is_err() {
                                break;
                            }
                            if line == "\r\n" {
                                break;
                            }
                            if let Some(value) = line.strip_prefix("Authorization: ") {
                                auth = value.trim().to_string();
                            }
                            if let Some(value) = line.strip_prefix("Content-Length: ") {
                                content_length = value.trim().parse().unwrap_or(0);
                            }
                        }
                        let mut body = vec![0u8; content_length];
                        if content_length > 0 {
                            let _ = std::io::Read::read_exact(&mut reader, &mut body);
                        }
                        let parts: Vec<_> = request_line.split_whitespace().collect();
                        let (method, path) = if parts.len() >= 2 {
                            (parts[0].to_string(), parts[1].to_string())
                        } else {
                            (String::new(), String::new())
                        };
                        let deleted = {
                            let mut log = log_clone.lock().unwrap();
                            log.push(Entry {
                                method: method.clone(),
                                path: path.clone(),
                                auth,
                                body: String::from_utf8_lossy(&body).into_owned(),
                            });
                            // Gone after the second GET following DELETE, so the
                            // client must keep polling until then.
                            let gets_after_delete = log
                                .iter()
                                .skip_while(|e| !(e.method == "DELETE" && e.path == "/servers/7"))
                                .filter(|e| e.method == "GET" && e.path == "/servers/7")
                                .count();
                            gets_after_delete >= 2
                        };
                        let (status, response_body) = if method == "GET"
                            && path == "/servers/7"
                            && deleted
                        {
                            ("404 Not Found", r#"{"error":{"code":"not_found","message":"no server for testtoken"}}"#.to_string())
                        } else if method == "DELETE" && path == "/servers/5" {
                            // A proxy's 404 page, not Hetzner's answer.
                            ("404 Not Found", "<html>Not Found</html>".to_string())
                        } else if path == "/servers?label_selector=monocode-id%3Dlocal-1" {
                            ("200 OK", r#"{"servers":[{"id":7,"name":"n"}]}"#.to_string())
                        } else if method == "GET" && path == "/ssh_keys/10" {
                            (
                                "404 Not Found",
                                r#"{"error":{"code":"not_found","message":"no key"}}"#.to_string(),
                            )
                        } else if method == "GET" && path == "/servers/8" {
                            ("403 Forbidden", r#"{"error":{"code":"forbidden","message":"token testtoken lacks write"}}"#.to_string())
                        } else if path.starts_with("/server_types?") && path.contains("page=1") {
                            ("200 OK", r#"{"server_types":[{"name":"a"}],"meta":{"pagination":{"page":1,"next_page":2}}}"#.to_string())
                        } else if path.starts_with("/server_types?") && path.contains("page=2") {
                            ("200 OK", r#"{"server_types":[{"name":"b"}],"meta":{"pagination":{"page":2,"next_page":null}}}"#.to_string())
                        } else {
                            (
                                "200 OK",
                                r#"{"ssh_key":{"id":9},"server":{"id":7},"action":{"id":1}}"#
                                    .to_string(),
                            )
                        };
                        let header = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            response_body.len()
                        );
                        let _ = stream.write_all(header.as_bytes());
                        let _ = stream.write_all(response_body.as_bytes());
                    }
                    Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        let base = format!("http://127.0.0.1:{}", addr.port());
        let client = HetznerClient::new(&base, "testtoken");
        let key_id = client.create_ssh_key("k", "ssh-ed25519 AAA").unwrap();
        assert_eq!(key_id, 9);
        let create = client
            .create_server("n", "local-1", "cpx22", "nbg1", 9, "#cloud-config\n")
            .unwrap();
        assert_eq!(
            create.get("server").and_then(|s| s.get("id")),
            Some(&json!(7))
        );
        assert_eq!(client.find_own_server("local-1").unwrap(), Some(7));
        client.delete_server(7).unwrap();
        client.delete_ssh_key(9).unwrap();
        assert!(
            client.delete_server(5).is_err(),
            "a proxy 404 is not a delete"
        );
        assert!(client.ssh_key_exists(9).unwrap());
        assert!(!client.ssh_key_exists(10).unwrap());
        let types = client.get_server_types().unwrap();
        let names: Vec<_> = types["server_types"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["a", "b"]);
        let error = client.get_server(8).unwrap_err();
        assert_eq!(
            error,
            "Hetzner API error (HTTP 403, forbidden): token [token] lacks write"
        );
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        handle.join().unwrap();

        let entries = logged.lock().unwrap();
        assert!(entries.iter().all(|e| e.auth == "Bearer testtoken"));
        let post_key = entries
            .iter()
            .find(|e| e.method == "POST" && e.path == "/ssh_keys")
            .expect("POST /ssh_keys");
        assert!(post_key.body.contains("public_key"));
        let post_server = entries
            .iter()
            .find(|e| e.method == "POST" && e.path == "/servers")
            .expect("POST /servers");
        assert!(post_server.body.contains("user_data"));
        let labels: Value =
            serde_json::from_str::<Value>(&post_server.body).unwrap()["labels"].clone();
        assert_eq!(
            labels,
            json!({ "monocode": "cloud", "monocode-id": "local-1" })
        );
        assert!(entries
            .iter()
            .any(|e| e.method == "DELETE" && e.path == "/servers/7"));
        // Delete waited until the server was really gone.
        assert_eq!(
            entries
                .iter()
                .filter(|e| e.method == "GET" && e.path == "/servers/7")
                .count(),
            2
        );
        assert!(entries
            .iter()
            .any(|e| e.method == "DELETE" && e.path == "/ssh_keys/9"));
    }

    #[test]
    fn force_forget_only_when_hetzner_gave_no_answer() {
        assert!(hetzner_gave_no_answer(NO_HETZNER_TOKEN));
        assert!(hetzner_gave_no_answer(&format!(
            "{HETZNER_UNREACHABLE}timed out"
        )));
        assert!(hetzner_gave_no_answer(&hetzner_error(
            401,
            r#"{"error":{"code":"unauthorized","message":"bad"}}"#
        )));
        assert!(hetzner_gave_no_answer(&hetzner_error(502, "<html>")));
        // A 2xx with a cut-off body may be a live server.
        assert!(!hetzner_gave_no_answer(&format!(
            "{HETZNER_UNREADABLE}invalid JSON"
        )));
        assert!(!hetzner_gave_no_answer(&hetzner_error(
            404,
            r#"{"error":{"code":"not_found","message":"gone"}}"#
        )));
    }

    #[test]
    fn only_hetzner_not_found_counts_as_gone() {
        let real = hetzner_error(404, r#"{"error":{"code":"not_found","message":"gone"}}"#);
        assert_eq!(real, "Hetzner API error (HTTP 404, not_found): gone");
        assert!(is_not_found(&real));
        assert!(!is_not_found(&hetzner_error(404, "not_found_upstream")));
        assert!(!is_not_found(&hetzner_error(404, "not_found: proxy")));
        assert!(!is_not_found(&hetzner_error(404, "<html>Not Found</html>")));
        assert!(!is_not_found(&hetzner_error(
            404,
            r#"{"error":{"code":"not_found_upstream"}}"#
        )));
        for fake in ["not_found) upstream", "not_found): x", "Not_Found", ""] {
            let body = json!({ "error": { "code": fake, "message": "m" } }).to_string();
            assert!(!is_not_found(&hetzner_error(404, &body)), "{fake}");
        }
        assert!(!is_not_found(&hetzner_error(
            500,
            r#"{"error":{"code":"not_found"}}"#
        )));
    }

    #[test]
    fn store_round_trip_and_mode() {
        let dir =
            std::env::temp_dir().join(format!("monocode-cloud-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("cloud.json");
        let store = CloudStore {
            hetzner_token: Some("secret".into()),
            claude_token: Some("claude".into()),
            servers: vec![StoredServer {
                local_id: "a".into(),
                server_id: 1,
                ssh_key_id: 2,
                name: "monocode-abc123".into(),
                ip: "1.2.3.4".into(),
                server_type: "cpx22".into(),
                location: "nbg1".into(),
                created_at: 1,
                price_hourly: 0.01,
                currency: "EUR".into(),
            }],
        };
        write_store(&path, &store).unwrap();
        let loaded = read_store(&path).unwrap();
        assert_eq!(loaded.hetzner_token, store.hetzner_token);
        assert_eq!(loaded.servers.len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn remote_ssh_hosts_parser() {
        let dir = std::env::temp_dir().join(format!("ssh-config-test-{}", uuid::Uuid::new_v4()));
        let ssh = dir.join(".ssh");
        std::fs::create_dir_all(&ssh).unwrap();
        std::fs::write(
            ssh.join("included"),
            "Host inc1 inc2\nHost * wild\nHost ok\n",
        )
        .unwrap();
        std::fs::write(ssh.join("relative"), "Host rel\n  HostName 10.0.0.9\n").unwrap();
        std::fs::create_dir_all(ssh.join("config.d")).unwrap();
        std::fs::write(ssh.join("config.d/a.conf"), "Host globbed\n").unwrap();
        std::fs::write(ssh.join("config.d/b.txt"), "Host not-included\n").unwrap();
        std::fs::write(
            ssh.join("config"),
            "# comment\nHost vivobook lenovo\n  HostName x\nInclude ~/.ssh/included\nInclude relative\nInclude config.d/*.conf\n\
Host pi?\nHost deep\nHost github-work\n  HostName github.com\n  User git\n\
Host github.com\n  User git\nHost=eqhost\nHost after\n  HostName 1.2.3.4\n",
        )
        .unwrap();
        let hosts = parse_remote_ssh_hosts(&dir, &ssh.join("config")).unwrap();
        for expected in [
            "vivobook", "lenovo", "inc1", "inc2", "ok", "deep", "rel", "eqhost", "after", "globbed",
        ] {
            assert!(
                hosts.contains(&expected.to_string()),
                "missing {expected}: {hosts:?}"
            );
        }
        assert!(!hosts.iter().any(|h| h.contains('*') || h.contains('?')));
        assert!(!hosts.contains(&"github-work".to_string()));
        assert!(!hosts.contains(&"not-included".to_string()));
        assert!(!hosts.contains(&"github.com".to_string()));
        let _ = std::fs::remove_dir_all(dir);
    }

    // Local end-to-end check on a throwaway Linux VM (OrbStack), run by
    // scripts/cloud-e2e-local.sh: phase 1 writes keys and user-data, the
    // script creates the VM, phase 2 drives the real SSH steps against it.

    fn e2e_dir() -> PathBuf {
        PathBuf::from(std::env::var("MONOCODE_CLOUD_E2E_DIR").expect("MONOCODE_CLOUD_E2E_DIR"))
    }

    fn e2e_target(dir: &Path, ip: &str, known_hosts: &Path) -> SshTarget {
        SshTarget {
            target: format!("{CLOUD_USER}@{ip}"),
            port: None,
            remote_port: REMOTE_PORT,
            identity: Some(SshIdentity {
                key_file: dir.join("id_ed25519").to_string_lossy().into_owned(),
                known_hosts_file: known_hosts.to_string_lossy().into_owned(),
            }),
        }
    }

    #[test]
    #[ignore]
    fn e2e_write_cloud_init() {
        let dir = e2e_dir();
        std::fs::create_dir_all(&dir).unwrap();
        run_ssh_keygen(&dir.join("id_ed25519")).unwrap();
        run_ssh_keygen(&dir.join("host_ed25519")).unwrap();
        let repo = std::env::var("MONOCODE_CLOUD_E2E_REPO").ok();
        let init = cloud_init(
            &read_trimmed(&dir.join("id_ed25519.pub")).unwrap(),
            &read_trimmed(&dir.join("host_ed25519")).unwrap(),
            &read_trimmed(&dir.join("host_ed25519.pub")).unwrap(),
            repo.as_deref(),
        );
        // Hetzner's Ubuntu image ships sshd; OrbStack's has none. Installing it
        // as a package runs after cloud-init has written the pinned host key, so
        // the key survives and sshd gets the stricter config cloud-init leaves.
        let init = init.replacen("packages:\n", "packages:\n  - openssh-server\n", 1);
        std::fs::write(dir.join("user-data"), init).unwrap();
    }

    #[test]
    #[ignore]
    fn e2e_connect_and_configure() {
        let dir = e2e_dir();
        let ip = std::env::var("MONOCODE_CLOUD_E2E_IP").expect("MONOCODE_CLOUD_E2E_IP");
        let known_hosts = dir.join("known_hosts");
        let line = known_hosts_line(&ip, &dir.join("host_ed25519.pub")).unwrap();
        std::fs::write(&known_hosts, format!("{line}\n")).unwrap();
        let target = e2e_target(&dir, &ip, &known_hosts);
        let job = Job::new();
        let askpass = job.askpass().unwrap();

        let started = Instant::now();
        wait_cloud_ready(&target, &job, &askpass).unwrap();
        eprintln!("cloud-init ready after {:?}", started.elapsed());

        let token = "sk-ant-oat01-e2e_FAKE-token";
        send_claude_token(&target, token, &job, &askpass).unwrap();
        let check = format!(
            "set -eu\n\
export XDG_RUNTIME_DIR=\"${{XDG_RUNTIME_DIR:-/run/user/$(id -u)}}\"\n\
stat -c 'mode=%a' ~/.config/environment.d/60-monocode-cloud.conf\n\
systemctl --user show-environment | grep -c '^CLAUDE_CODE_OAUTH_TOKEN={token}$'\n\
loginctl show-user {CLOUD_USER} -p Linger\n\
~/.local/bin/claude --version\n"
        );
        let out =
            remote_ssh::run_script(&target, HostPlatform::Unix, check, &job, &askpass).unwrap();
        eprintln!("{out}");
        assert!(out.contains("mode=600"), "{out}");
        assert!(out.contains("Linger=yes"), "{out}");
        assert!(
            out.lines().any(|l| l.trim() == "1"),
            "token not imported: {out}"
        );
        assert!(out.contains("Claude Code"), "{out}");

        // A host key other than the pinned one must be refused.
        let wrong = dir.join("known_hosts_wrong");
        let wrong_line = known_hosts_line(&ip, &dir.join("id_ed25519.pub")).unwrap();
        std::fs::write(&wrong, format!("{wrong_line}\n")).unwrap();
        let spoofed = e2e_target(&dir, &ip, &wrong);
        let refused = remote_ssh::run_script(
            &spoofed,
            HostPlatform::Unix,
            "echo hi\n".into(),
            &job,
            &askpass,
        );
        assert!(refused.is_err(), "connected despite a wrong host key");

        if std::env::var("MONOCODE_CLOUD_E2E_BOOTSTRAP").is_ok() {
            let started = Instant::now();
            let out = remote_ssh::run_script(
                &target,
                HostPlatform::Unix,
                remote_ssh::bootstrap_script(HostPlatform::Unix),
                &job,
                &askpass,
            )
            .unwrap();
            // Same parsing as the real connect flow in remote.rs.
            let info: serde_json::Value =
                serde_json::from_str(out.lines().last().unwrap_or("")).unwrap();
            let port = info["port"].as_u64().filter(|p| *p > 0).expect("host port");
            eprintln!("host bootstrap after {:?}, port {port}", started.elapsed());
            let pair = remote_ssh::run_script(
                &target,
                HostPlatform::Unix,
                remote_ssh::pairing_script(HostPlatform::Unix, "e2e"),
                &job,
                &askpass,
            )
            .unwrap();
            let pair: serde_json::Value =
                serde_json::from_str(pair.lines().last().unwrap_or("")).unwrap();
            assert_eq!(pair["token"].as_str().map(str::len), Some(43), "{pair}");
            assert!(pair["environmentId"]
                .as_str()
                .is_some_and(|s| !s.is_empty()));
            // The host must be running and must have the Claude token, since
            // every Claude session it starts inherits its environment.
            let status = remote_ssh::run_script(
                &target,
                HostPlatform::Unix,
                format!(
                    "set -eu\n\
export XDG_RUNTIME_DIR=\"${{XDG_RUNTIME_DIR:-/run/user/$(id -u)}}\"\n\
systemctl --user is-active monocode-host.service\n\
pid=$(systemctl --user show -p MainPID --value monocode-host.service)\n\
tr '\\0' '\\n' < /proc/$pid/environ | grep -c '^CLAUDE_CODE_OAUTH_TOKEN={token}$'\n\
curl -s -o /dev/null -w 'http=%{{http_code}}\\n' http://127.0.0.1:{port}/ || true\n"
                ),
                &job,
                &askpass,
            )
            .unwrap();
            eprintln!("host service:\n{}", status.trim());
            assert!(status.lines().any(|l| l.trim() == "active"), "{status}");
            assert!(
                status.lines().any(|l| l.trim() == "1"),
                "host lacks token: {status}"
            );
        }
    }
}
