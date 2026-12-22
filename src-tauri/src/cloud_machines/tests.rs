use super::*;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

#[test]
fn cloud_api_override_requires_debug_and_smoke() {
    let base = || Some("http://127.0.0.1:4321/v1".into());
    assert_eq!(cloud_api_base(false, true, base), HETZNER_DEFAULT_BASE);
    assert_eq!(cloud_api_base(true, false, base), HETZNER_DEFAULT_BASE);
}

#[test]
fn a_smoke_run_without_a_test_server_has_no_cloud_api() {
    assert_eq!(cloud_api_base(true, true, || None), NO_CLOUD_API);
    let client = HetznerClient::new(NO_CLOUD_API, "token");
    let error = client.request("GET", "/servers", None).unwrap_err();
    assert!(error.contains("off in this test run"), "{error}");
}

#[test]
fn a_server_folder_name_is_a_plain_id() {
    assert_eq!(
        server_dir_name("0b9f2c1e-7d3a-4a55-9c0e-1f2a3b4c5d6e"),
        Ok("0b9f2c1e-7d3a-4a55-9c0e-1f2a3b4c5d6e")
    );
    for bad in ["", ".", "..", "a/b", "/tmp", "a b"] {
        assert!(server_dir_name(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn cloud_api_override_rejects_other_hosts_and_invalid_ports() {
    for base in [
        "http://example.org:4321",
        "http://127.0.0.1:4321@example.org/v1",
        "http://localhost:4321",
        "https://127.0.0.1:4321",
        "http://127.0.0.1/v1",
        "http://127.0.0.1:0",
        "http://127.0.0.1:65536",
        "http://127.0.0.1:+80",
        "http://127.0.0.1:4321/v1?query",
        "http://127.0.0.1:4321/v1#fragment",
    ] {
        assert_eq!(
            cloud_api_base(true, true, || Some(base.into())),
            NO_CLOUD_API
        );
    }
}

#[test]
fn cloud_api_override_accepts_loopback_with_optional_path() {
    for base in ["http://127.0.0.1:4321", "http://127.0.0.1:4321/test/v1"] {
        assert_eq!(cloud_api_base(true, true, || Some(base.into())), base);
    }
}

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
        authorized: bool,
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
                    let mut authorized = false;
                    loop {
                        line.clear();
                        if reader.read_line(&mut line).is_err() {
                            break;
                        }
                        if line == "\r\n" {
                            break;
                        }
                        if let Some(value) = line.strip_prefix("Authorization: ") {
                            authorized = value.trim() == "Bearer testtoken";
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
                            authorized,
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
                        (
                            "404 Not Found",
                            r#"{"error":{"code":"not_found","message":"no server for testtoken"}}"#
                                .to_string(),
                        )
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
    assert!(entries.iter().all(|e| e.authorized));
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
    let labels: Value = serde_json::from_str::<Value>(&post_server.body).unwrap()["labels"].clone();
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
    let dir = std::env::temp_dir().join(format!("monocode-cloud-test-{}", uuid::Uuid::new_v4()));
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
    assert!(loaded.hetzner_token == store.hetzner_token);
    assert!(loaded.claude_token == store.claude_token);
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
        remote_port: remote_ssh::DEFAULT_PORT,
        engine: None,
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
    let out = remote_ssh::run_script(&target, HostPlatform::Unix, check, &job, &askpass).unwrap();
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
            remote_ssh::bootstrap_script(HostPlatform::Unix, None).unwrap(),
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
        assert_eq!(pair["token"].as_str().map(str::len), Some(43));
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
systemctl --user is-active monocode-next-host.service\n\
pid=$(systemctl --user show -p MainPID --value monocode-next-host.service)\n\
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
