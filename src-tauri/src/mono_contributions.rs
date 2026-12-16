//! Code contributions found in successful, saved tool blocks; no GitHub requests.
use regex::Regex;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, LazyLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const SIX_MONTHS_MS: u64 = 180 * 24 * 60 * 60 * 1000;
static COMMIT_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\[([^\]\n]+?) (?:\(root-commit\) )?([0-9a-f]{7,40})\] ").expect("valid commit output regex"));
static QUIET_COMMIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^([0-9a-f]{7,40})(?: |\r?$)").expect("valid quiet commit regex"));
static PR_URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bgithub\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/pull/([0-9]+)").expect("valid PR URL regex"));
static PR_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)#([0-9]+)\b").expect("valid PR name regex"));

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonoContributions {
    contributions: Vec<Contribution>,
    sessions: Vec<SessionStamp>,
}
#[derive(Default, Deserialize, Serialize)]
struct CachedScan {
    contributions: Vec<Contribution>,
    verified: HashSet<String>,
    // Keep ancestry even for superseded hashes after a worktree is removed.
    #[serde(default)]
    parents: Option<HashMap<String, String>>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Contribution {
    session_id: String,
    kind: String,
    reference: String,
    at: u64,
    additions: u64,
    deletions: u64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionStamp {
    id: String,
    updated_at: i64,
}
struct Session {
    id: String,
    cwd: PathBuf,
    worktree_cwd: Option<PathBuf>,
    created_at: u64,
    updated_at: i64,
}

#[tauri::command]
pub async fn mono_contributions(app: AppHandle, session_ids: Vec<String>) -> Result<MonoContributions, String> {
    validate_ids(&session_ids)?;
    if session_ids.is_empty() {
        return Ok(MonoContributions::default());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis() as u64;
        scan_dir(&dir, &session_ids, now.saturating_sub(SIX_MONTHS_MS))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// When the Mono's own turns started, from its whole saved transcript (not
/// just the loaded page), for the last six months.
#[tauri::command]
pub async fn mono_turn_times(app: AppHandle, session_id: String) -> Result<Vec<u64>, String> {
    validate_ids(std::slice::from_ref(&session_id))?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis() as u64;
        let store = Connection::open_with_flags(dir.join("monocode.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
        store.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
        turn_times(&store, &session_id, now.saturating_sub(SIX_MONTHS_MS))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn turn_times(store: &Connection, session_id: &str, since: u64) -> Result<Vec<u64>, String> {
    let has_table: bool = store
        .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='mono_blocks')", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if !has_table {
        return Ok(Vec::new());
    }
    let mut statement = store
        .prepare("SELECT block_json FROM mono_blocks WHERE session_id = ?1 AND is_user = 1 AND is_draft = 0 ORDER BY seq")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([session_id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut times = Vec::new();
    for row in rows {
        let Ok(block) = serde_json::from_str::<Value>(&row.map_err(|e| e.to_string())?) else {
            continue;
        };
        if block["role"] != "user" || block["internal"] == true || block["draft"] == true {
            continue;
        }
        let at = block["startedAt"].as_f64().or_else(|| block["sentAt"].as_f64());
        if let Some(at) = at.filter(|at| at.is_finite() && *at >= since as f64) {
            times.push(at as u64);
        }
    }
    Ok(times)
}

fn validate_ids(ids: &[String]) -> Result<(), String> {
    if ids.len() > 2000 {
        return Err("At most 2000 session ids are allowed".into());
    }
    if ids.iter().any(|id| id.is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')) {
        return Err("Invalid session id: use only A-Z, a-z, 0-9, _ and -".into());
    }
    Ok(())
}

fn scan_dir(dir: &Path, ids: &[String], since: u64) -> Result<MonoContributions, String> {
    let mut store = Connection::open_with_flags(dir.join("monocode.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    store.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    let mut cache = Connection::open(dir.join("mono-contributions.db")).map_err(|e| e.to_string())?;
    init_cache(&cache)?;
    collect(&mut store, &mut cache, ids, since)
}

fn init_cache(cache: &Connection) -> Result<(), String> {
    let sql = "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS scanned(session_id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, contributions_json TEXT NOT NULL);";
    cache.execute_batch(sql).map_err(|e| e.to_string())
}

fn load_blocks(store: &Connection, id: &str) -> Result<Vec<Value>, String> {
    let mut texts = vec![store.query_row("SELECT blocks_json FROM sessions WHERE id=?1", [id], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?];
    let has_mono: bool =
        store.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='mono_blocks')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if has_mono {
        // Keep user rows too: their timestamps date subsequent tool output.
        let sql = "SELECT block_json FROM mono_blocks WHERE session_id=?1 AND
            (instr(block_json,'git')>0 OR instr(block_json,'gh')>0 OR instr(block_json,'pull_request')>0 OR instr(block_json,'\"user\"')>0) ORDER BY seq";
        let mut query = store.prepare(sql).map_err(|e| e.to_string())?;
        for row in query.query_map([id], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())? {
            texts.push(row.map_err(|e| e.to_string())?);
        }
    }
    let mut blocks = Vec::new();
    for text in texts {
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Array(array)) => blocks.extend(array),
            Ok(value @ Value::Object(_)) => blocks.push(value),
            _ => {} // One malformed transcript must not hide another session.
        }
    }
    Ok(blocks)
}

fn collect(store: &mut Connection, cache: &mut Connection, ids: &[String], since: u64) -> Result<MonoContributions, String> {
    let mut result = MonoContributions::default();
    let (mut seen_ids, mut seen_items) = (HashSet::new(), HashSet::new());
    for id in ids.iter().filter(|id| seen_ids.insert(id.as_str())) {
        // Read one snapshot so concurrent saves cannot cache old blocks under a newer timestamp.
        let tx = store.transaction().map_err(|e| e.to_string())?;
        let session = tx
            .query_row("SELECT cwd,worktree_cwd,created_at,updated_at FROM sessions WHERE id=?1", [id], |r| {
                Ok(Session {
                    id: id.clone(),
                    cwd: PathBuf::from(r.get::<_, String>(0)?),
                    worktree_cwd: r.get::<_, Option<String>>(1)?.filter(|s| !s.is_empty()).map(PathBuf::from),
                    created_at: r.get::<_, i64>(2)?.max(0) as u64,
                    updated_at: r.get(3)?,
                })
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(session) = session else {
            cache.execute("DELETE FROM scanned WHERE session_id=?1", [id]).map_err(|e| e.to_string())?;
            continue;
        };
        let previous: Option<(i64, String)> = cache
            .query_row("SELECT updated_at,contributions_json FROM scanned WHERE session_id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(|e| e.to_string())?;
        let cached = previous.as_ref().and_then(|(_, text)| serde_json::from_str::<CachedScan>(text).ok());
        let unchanged = previous.as_ref().is_some_and(|(at, _)| *at == session.updated_at)
            && cached.as_ref().is_some_and(|scan| scan.parents.is_some());
        let blocks = if unchanged { Vec::new() } else { load_blocks(&tx, id)? };
        tx.commit().map_err(|e| e.to_string())?;
        let items = if unchanged {
            cached.unwrap_or_default()
        } else {
            // SQLite has no open transaction while the local git subprocess runs.
            let items = scan(&session, &blocks, cached.as_ref().unwrap_or(&CachedScan::default()));
            let json = serde_json::to_string(&items).map_err(|e| e.to_string())?;
            let sql = "INSERT INTO scanned VALUES(?1,?2,?3) ON CONFLICT(session_id) DO UPDATE
                SET updated_at=excluded.updated_at,contributions_json=excluded.contributions_json
                WHERE scanned.updated_at IS ?4";
            cache.execute(sql, params![id, session.updated_at, json, previous.as_ref().map(|(at, _)| *at)]).map_err(|e| e.to_string())?;
            items
        };
        for item in items.contributions {
            if item.at >= since && seen_items.insert((item.kind.clone(), item.reference.clone())) {
                result.contributions.push(item);
            }
        }
        result.sessions.push(SessionStamp { id: session.id, updated_at: session.updated_at });
    }
    result.contributions.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.reference.cmp(&b.reference)));
    Ok(result)
}

fn pull_request(text: &str) -> Option<String> {
    let capture = PR_URL.captures(text).or_else(|| PR_NAME.captures(text))?;
    let (repo, number) = (&capture[1], &capture[2]);
    if number.parse::<u64>().ok()? == 0 || repo.split('/').any(|s| s.starts_with('-') || s == "." || s == "..") {
        return None;
    }
    Some(format!("{repo}#{number}"))
}

fn github_kind(name: &str) -> Option<&'static str> {
    if !name.contains("github") {
        return None;
    }
    match name.rsplit("__").next()?.trim_start_matches("github_") {
        "create_pull_request" => Some("opened"),
        "merge_pull_request" => Some("merged"),
        "create_pull_request_review" | "submit_pull_request_review" | "submit_pending_pull_request_review" | "add_review_to_pr" => Some("review"),
        _ => None,
    }
}

// Tokenize literal shell words without executing saved text or expanding variables.
// Keep a parsed prefix even if a heredoc/message has unmatched shell quotes.
fn shell_segments(command: &str, depth: u8) -> Vec<Vec<String>> {
    let (mut segments, mut words, mut word) = (Vec::new(), Vec::new(), String::new());
    let (mut quote, mut escaped, mut started) = (None, false, false);
    for ch in command.chars().chain(std::iter::once(';')) {
        if escaped {
            if ch != '\n' {
                word.push(ch);
            }
            escaped = false;
        } else if ch == '\\' && quote != Some('\'') {
            escaped = true;
            started = true;
        } else if quote == Some(ch) {
            quote = None;
        } else if quote.is_none() && matches!(ch, '\'' | '"') {
            quote = Some(ch);
            started = true;
        } else if quote.is_none() && (ch.is_whitespace() || ";&|()".contains(ch)) {
            if started {
                words.push(std::mem::take(&mut word));
                started = false;
            }
            if ";&|()\n".contains(ch) && !words.is_empty() {
                segments.push(std::mem::take(&mut words));
            }
        } else {
            word.push(ch);
            started = true;
        }
    }
    if started {
        words.push(word);
    }
    if !words.is_empty() {
        segments.push(words);
    }
    segments
        .into_iter()
        .flat_map(|words| {
            let shell = words.first().and_then(|s| Path::new(s).file_name()).and_then(|s| s.to_str());
            let script = words.iter().position(|s| matches!(s.as_str(), "-c" | "-lc" | "-cl")).and_then(|i| words.get(i + 1));
            if depth < 4 && matches!(shell, Some("sh" | "bash" | "zsh" | "fish")) {
                if let Some(script) = script {
                    return shell_segments(script, depth + 1);
                }
            }
            vec![words]
        })
        .collect()
}

struct CommitCommand {
    amend: bool,
    dry_run: bool,
    checkout: Option<PathBuf>,
    checkouts: Vec<PathBuf>,
}

fn commit_commands(segments: &[Vec<String>], session: &Session) -> Vec<CommitCommand> {
    let mut paths: Vec<_> = session.worktree_cwd.iter().chain(std::iter::once(&session.cwd)).cloned().collect();
    let fallback = paths.clone();
    let (mut commands, mut known) = (Vec::new(), true);
    for words in segments {
        if words.first().is_some_and(|s| s == "cd") {
            if let Some(path) = words.last().filter(|s| words.len() >= 2 && !s.contains(['$', '`'])) {
                paths = paths.iter().map(|base| base.join(path)).collect();
            } else {
                known = false;
            }
            continue;
        }
        if words.first().is_none_or(|s| s != "git") {
            known = false;
            continue;
        }
        let mut checkouts = paths.clone();
        let mut args = words.iter().skip(1);
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "-C" => {
                    let Some(path) = args.next() else { break };
                    known &= !path.contains(['$', '`']);
                    checkouts = checkouts.iter().map(|base| base.join(path)).collect();
                }
                "-c" => {
                    let _ = args.next();
                }
                arg if arg.starts_with("-C") => {
                    known &= !arg.contains(['$', '`']);
                    checkouts = checkouts.iter().map(|base| base.join(&arg[2..])).collect();
                }
                arg if arg.starts_with("-c") => {}
                "commit" => {
                    let (mut amend, mut dry_run) = (false, false);
                    while let Some(option) = args.next() {
                        match option.as_str() {
                            "--amend" => amend = true,
                            "--dry-run" => dry_run = true,
                            "-m" | "--message" | "-F" | "--file" => {
                                let _ = args.next();
                            }
                            "--" => break,
                            _ => {}
                        }
                    }
                    let checkout = known.then(|| checkouts.first().cloned()).flatten();
                    for path in &fallback {
                        if !checkouts.contains(path) {
                            checkouts.push(path.clone());
                        }
                    }
                    commands.push(CommitCommand { amend, dry_run, checkout, checkouts });
                    break;
                }
                _ => break,
            }
        }
    }
    commands.into_iter().filter(|c| !c.dry_run).collect()
}

fn item(session: &Session, kind: &str, reference: String, at: u64) -> Contribution {
    Contribution { session_id: session.id.clone(), kind: kind.into(), reference, at, additions: 0, deletions: 0 }
}

fn scan(session: &Session, blocks: &[Value], previous: &CachedScan) -> CachedScan {
    let mut items: Vec<(Contribution, Option<(PathBuf, String)>, String)> = Vec::new();
    let mut verified = HashSet::new();
    let mut parents = HashMap::new();
    let mut unresolved_amends = Vec::new();
    let mut at = session.updated_at.max(0) as u64;
    for block in blocks {
        if block["role"] == "user" {
            at = ["startedAt", "sentAt"].iter().filter_map(|key| block[key].as_u64()).max().unwrap_or(at);
        }
        let tool = &block["tool"];
        if block["role"] != "tool" || tool["status"] != "completed" {
            continue;
        }
        let output = tool["detail"].as_str().unwrap_or_default();
        let lower = output.to_ascii_lowercase();
        let preview = (tool["preview"]["kind"] == "shell").then(|| tool["preview"]["title"].as_str()).flatten();
        let command = tool["command"].as_str().or(preview).or_else(|| block["text"].as_str()).unwrap_or_default().trim().trim_matches('`');
        let segments = shell_segments(command, 0);
        let action = github_kind(&tool["kind"].as_str().unwrap_or_default().to_ascii_lowercase()).or_else(|| {
            segments.iter().find_map(|words| {
                if words.len() < 3 || words[0] != "gh" || words[1] != "pr" {
                    return None;
                }
                match words[2].as_str() {
                    "create" => Some("opened"),
                    "review" => Some("review"),
                    "merge" if !words.iter().any(|s| s == "--auto") && !lower.contains("automatically merge") && lower.contains("merged") => Some("merged"),
                    _ => None,
                }
            })
        });
        if let (Some(kind), Some(mut reference)) = (action, pull_request(output)) {
            if kind == "review" {
                let call = tool["callId"].as_str().or_else(|| block["id"].as_str()).unwrap_or_default();
                reference = format!("{reference}@{call}");
            }
            items.push((item(session, kind, reference, at), None, String::new()));
        }
        let commands = commit_commands(&segments, session);
        let Some(last) = commands.last() else { continue };
        let mut hashes: Vec<_> = COMMIT_LINE.captures_iter(output).map(|c| (c[2].to_string(), Some(c[1].to_string()))).collect();
        let quiet = hashes.is_empty();
        if quiet {
            if lower.contains("nothing to commit") {
                continue;
            }
            hashes.extend(QUIET_COMMIT.captures(output).map(|c| (c[1].to_string(), None)));
        }
        let count = hashes.len();
        for (index, (hash, branch)) in hashes.into_iter().enumerate() {
            let command = if count == commands.len() { &commands[index] } else { last };
            let resolved = resolve(&hash, &command.checkouts).map(|(sha, at, added, deleted, base)| {
                parents.insert(hash.clone(), base);
                (sha, at, added, deleted)
            });
            if resolved.is_none() {
                if let Some(base) = previous.parents.as_ref().and_then(|map| map.get(&hash)) {
                    parents.insert(hash.clone(), base.clone());
                }
            }
            let locally_verified = resolved.is_some();
            let resolved = resolved.or_else(|| {
                // Preserve credited commits after checkout removal, without trusting ambiguous or unverified quiet hashes.
                let mut matches = previous
                    .contributions
                    .iter()
                    .filter(|c| c.kind == "commit" && c.reference.starts_with(&hash) && (!quiet || previous.verified.contains(&c.reference)));
                match (matches.next(), matches.next()) {
                    (Some(c), None) => Some((c.reference.clone(), c.at, c.additions, c.deletions)),
                    _ => None,
                }
            });
            if quiet
                && !resolved.as_ref().is_some_and(|(_, timestamp, _, _)| {
                    *timestamp >= session.created_at.saturating_sub(60_000) && *timestamp <= (session.updated_at.max(0) as u64).saturating_add(60_000)
                })
            {
                continue;
            }
            let mut item = item(session, "commit", hash.clone(), at);
            if let Some((sha, timestamp, additions, deletions)) = resolved {
                if locally_verified || previous.verified.contains(&sha) {
                    verified.insert(sha.clone());
                }
                item.reference = sha;
                item.at = timestamp;
                item.additions = additions;
                item.deletions = deletions;
            }
            if items.iter().any(|(c, _, _)| c.kind == "commit" && c.reference == item.reference) {
                continue;
            }
            let checkout = command.checkout.clone().zip(branch.filter(|b| b != "detached HEAD")).filter(|_| count == commands.len());
            if command.amend && checkout.is_some() {
                if let Some(prior) = items.iter().rposition(|(c, path, _)| c.kind == "commit" && *path == checkout) {
                    // An amend preserves the complete parent list. A later commit
                    // by another session makes the earlier contribution an ancestor.
                    let replaces = match (parents.get(&items[prior].2), parents.get(&hash)) {
                        (Some(old), Some(new)) => old == new,
                        _ => {
                            unresolved_amends.push((items[prior].0.reference.clone(), item.reference.clone()));
                            index > 0 && prior + 1 == items.len()
                        }
                    };
                    if replaces {
                        items.remove(prior);
                    }
                }
            }
            items.push((item, checkout, hash));
        }
    }
    // Older caches kept only the last contribution in an amend chain.
    // Walk back from that credit, stopping at any independently credited commit.
    let credited = |sha: &str| previous.contributions.iter().any(|c| c.kind == "commit" && c.reference == sha);
    let mut superseded = HashSet::new();
    for (old, new) in unresolved_amends.into_iter().rev() {
        if (superseded.contains(&new) || credited(&new)) && !credited(&old) {
            superseded.insert(old);
        }
    }
    items.retain(|(item, _, _)| !superseded.contains(&item.reference));
    CachedScan { contributions: items.into_iter().map(|(item, _, _)| item).collect(), verified, parents: Some(parents) }
}

fn resolve(sha: &str, checkouts: &[PathBuf]) -> Option<(String, u64, u64, u64, String)> {
    if !(7..=40).contains(&sha.len()) || !sha.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        return None;
    }
    for dir in checkouts.iter().filter(|dir| dir.is_dir()) {
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(dir).args(["show", "--no-ext-diff", "--no-textconv", "--numstat", "--no-renames", "--format=%H %ct %P", sha, "--"]);
        cmd.env("PATH", crate::harness::cached_gui_search_path()).envs([("GIT_TERMINAL_PROMPT", "0"), ("GIT_OPTIONAL_LOCKS", "0"), ("GIT_NO_LAZY_FETCH", "1")]);
        let Some(output) = output_before(cmd, Duration::from_secs(2)) else { continue };
        let text = String::from_utf8_lossy(&output);
        let mut lines = text.lines();
        let Some((id, rest)) = lines.next().and_then(|line| line.split_once(' ')) else { continue };
        let (timestamp, parents) = rest.split_once(' ').unwrap_or((rest, ""));
        let Some(at) = timestamp.parse::<u64>().ok().and_then(|n| n.checked_mul(1000)) else { continue };
        if id.len() != 40 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let (mut additions, mut deletions) = (0u64, 0u64);
        for line in lines {
            let mut parts = line.split('\t');
            if let (Some(a), Some(d)) = (parts.next(), parts.next()) {
                additions = additions.saturating_add(a.parse::<u64>().unwrap_or(0));
                deletions = deletions.saturating_add(d.parse::<u64>().unwrap_or(0));
            }
        }
        return Some((id.into(), at, additions, deletions, parents.into()));
    }
    None
}

fn output_before(mut cmd: Command, timeout: Duration) -> Option<Vec<u8>> {
    crate::background_work::configure_child(&mut cmd);
    crate::hide_window_console(&mut cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = stdout.take(4 * 1024 * 1024 + 1).read_to_end(&mut bytes);
        let _ = tx.send((read.is_ok() && bytes.len() <= 4 * 1024 * 1024).then_some(bytes));
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => break None,
        }
    };
    let output = status.filter(|s| s.success()).and_then(|_| rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok().flatten());
    if output.is_none() {
        #[cfg(unix)]
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        let _ = child.kill();
    }
    let _ = child.wait();
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn turn_times_reads_every_user_turn_in_the_window() {
        let store = Connection::open_in_memory().unwrap();
        store
            .execute_batch("CREATE TABLE mono_blocks(session_id TEXT, seq INTEGER, block_json TEXT, is_user INTEGER, is_draft INTEGER);")
            .unwrap();
        let rows = [
            (1, json!({"role":"user","startedAt":5000}), 1, 0),
            (2, json!({"role":"assistant","startedAt":6000}), 0, 0),
            (3, json!({"role":"user","sentAt":7000}), 1, 0),
            (4, json!({"role":"user","startedAt":8000,"internal":true}), 1, 0),
            (5, json!({"role":"user","startedAt":9000}), 1, 1),
            (6, json!({"role":"user","startedAt":100}), 1, 0),
        ];
        for (seq, block, user, draft) in rows {
            store
                .execute(
                    "INSERT INTO mono_blocks VALUES ('m', ?1, ?2, ?3, ?4)",
                    rusqlite::params![seq, block.to_string(), user, draft],
                )
                .unwrap();
        }
        assert_eq!(turn_times(&store, "m", 1000).unwrap(), vec![5000, 7000]);
        assert!(turn_times(&store, "other", 0).unwrap().is_empty());
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let fixture = Self(std::env::temp_dir().join(format!("mono-contributions-{}", uuid::Uuid::new_v4())));
            std::fs::create_dir_all(&fixture.0).unwrap();
            fixture
        }
        fn git(&self, args: &[&str]) -> String {
            let output = Command::new("git").arg("-C").arg(&self.0).args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8(output.stdout).unwrap().trim().into()
        }
        fn repo() -> Self {
            let repo = Self::new();
            repo.git(&["init", "-q"]);
            repo.git(&["config", "user.name", "Mono"]);
            repo.git(&["config", "user.email", "mono@example.com"]);
            repo.git(&["config", "commit.gpgsign", "false"]);
            repo.git(&["config", "core.hooksPath", "/dev/null"]);
            std::fs::write(repo.0.join("a.txt"), "one\ntwo\n").unwrap();
            repo.git(&["add", "a.txt"]);
            repo.git(&["commit", "-qm", "initial"]);
            repo
        }
        fn session(&self) -> Session {
            let at = self.git(&["show", "-s", "--format=%ct", "HEAD"]).parse::<u64>().unwrap() * 1000;
            Session { id: "s1".into(), cwd: self.0.clone(), worktree_cwd: None, created_at: at, updated_at: at as i64 }
        }
        fn db(&self) -> Connection {
            drop(crate::session_store::SessionStore::open(self.0.join("monocode.db")).unwrap());
            Connection::open(self.0.join("monocode.db")).unwrap()
        }
        fn cache(&self) -> Connection {
            let cache = Connection::open(self.0.join("contributions.db")).unwrap();
            init_cache(&cache).unwrap();
            cache
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn block(command: &str, output: &str) -> Value {
        json!({"id":"block-1", "role":"tool", "text":format!("`{command}`"),
            "tool":{"callId":"call-1", "kind":"execute", "status":"completed", "detail":output}})
    }
    fn session() -> Session {
        Session { id: "s1".into(), cwd: "/missing".into(), worktree_cwd: None, created_at: 0, updated_at: 20 }
    }
    fn detect(session: &Session, command: &str, output: &str) -> Vec<Contribution> {
        scan_blocks(session, &[block(command, output)])
    }
    fn scan_blocks(session: &Session, blocks: &[Value]) -> Vec<Contribution> {
        super::scan(session, blocks, &CachedScan::default()).contributions
    }
    fn save(conn: &Connection, id: &str, at: i64, blocks: Value) {
        let sql = "INSERT OR REPLACE INTO sessions(id,cwd,harness,model,runtime_mode,title,created_at,updated_at,blocks_json)
            VALUES(?1,'/missing','codex','test','chat','test',0,?2,?3)";
        conn.execute(sql, params![id, at, blocks.to_string()]).unwrap();
    }
    fn collect_test(store: &mut Connection, cache: &mut Connection, ids: &[&str], since: u64) -> MonoContributions {
        collect(store, cache, &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>(), since).unwrap()
    }
    #[test]
    fn request_validation_is_strict() {
        for id in ["", "../bad", "x y", "a/b", "é", "x\n"] {
            assert!(validate_ids(&[id.into()]).is_err(), "{id:?}");
        }
        assert!(validate_ids(&["good-id_1".into()]).is_ok());
        assert!(validate_ids(&vec!["s1".into(); 2000]).is_ok());
        assert!(validate_ids(&vec!["s1".into(); 2001]).is_err());
    }
    #[test]
    fn confirmed_commits_resolve_numstat_and_survive_missing_checkout() {
        let repo = Fixture::repo();
        let mut session = repo.session();
        let sha = repo.git(&["rev-parse", "HEAD"]);
        let output = format!("[main (root-commit) {}] initial", &sha[..7]);
        let found = detect(&session, "git commit -m initial", &output);
        assert_eq!((found[0].reference.as_str(), found[0].additions, found[0].deletions), (sha.as_str(), 2, 0));
        std::fs::write(repo.0.join("a.txt"), "one\n").unwrap();
        repo.git(&["commit", "-qam", "delete"]);
        let next = repo.git(&["rev-parse", "HEAD"]);
        assert_eq!(detect(&session, "git commit -am delete", &format!("[main {}] delete", &next[..7]))[0].deletions, 1);
        session.cwd = repo.0.join("gone");
        let found = detect(&session, "git commit -m initial", &output);
        assert_eq!((found[0].reference.as_str(), found[0].additions, found[0].at), (&sha[..7], 0, session.updated_at as u64));
    }
    #[test]
    fn quiet_commit_requires_first_hash_in_session_window() {
        let repo = Fixture::repo();
        let mut session = repo.session();
        let sha = repo.git(&["rev-parse", "HEAD"]);
        let command = "git commit -q && git log --oneline -1";
        let found = detect(&session, command, &format!("notice\n{} initial\n{sha}", &sha[..7]));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].reference, sha);
        assert!(detect(&session, command, &format!("deadbee first\n{sha} second")).is_empty());
        session.created_at += 60_001;
        session.updated_at += 60_001;
        assert!(detect(&session, command, &sha).is_empty());
    }
    #[test]
    fn unsuccessful_noop_dry_run_and_noncommit_commands_are_ignored() {
        let session = session();
        for (command, output) in [("git status", "[main abcdef0] x"), ("git commit --dry-run", "[main abcdef0] x"), ("git commit", "nothing to commit")] {
            assert!(detect(&session, command, output).is_empty());
        }
        for status in ["failed", "running", "cancelled"] {
            let mut tool = block("git commit", "[main abcdef0] x");
            tool["tool"]["status"] = json!(status);
            assert!(scan_blocks(&session, &[tool]).is_empty());
        }
        let mut tool = block("git status", "[main abcdef0] x");
        tool["tool"]["command"] = json!("git commit");
        assert_eq!(scan_blocks(&session, &[tool]).len(), 1);
        assert_eq!(detect(&session, "git commit", "[main abcdef0] Fix nothing to commit warning").len(), 1);
    }
    #[test]
    fn explicit_and_worktree_checkouts_are_used() {
        let repo = Fixture::repo();
        let mut session = repo.session();
        let sha = repo.git(&["rev-parse", "HEAD"]);
        session.cwd = repo.0.join("gone");
        for command in [format!("git -C '{}' -c commit.gpgsign=false commit -q", repo.0.display()), format!("cd '{}' && git commit -q", repo.0.display())] {
            assert_eq!(detect(&session, &command, &sha)[0].reference, sha);
        }
        session.worktree_cwd = Some(repo.0.clone());
        assert_eq!(detect(&session, "git commit -q", &sha)[0].reference, sha);
    }
    #[test]
    fn gh_actions_urls_named_tools_and_review_ids_are_detected() {
        for (cmd, out, kind) in [
            ("gh pr create --fill", "https://github.com/acme/app/pull/42", "opened"),
            ("gh pr merge 42 --squash", "Merged pull request acme/app#42", "merged"),
            ("gh pr review 42 --approve", "Approved pull request acme/app#42", "review"),
        ] {
            let found = detect(&session(), cmd, out);
            assert_eq!(found[0].kind, kind);
            assert!(found[0].reference.starts_with("acme/app#42"));
        }
        let mut review = block("", "https://github.com/acme/app/pull/42");
        review["tool"]["kind"] = json!("mcp__codex_apps__github_add_review_to_pr");
        let first = scan_blocks(&session(), &[review.clone()]);
        review["tool"]["callId"] = json!("call-2");
        assert_ne!(first[0].reference, scan_blocks(&session(), &[review])[0].reference);
    }
    #[test]
    fn auto_merge_and_read_only_github_tools_are_ignored() {
        assert!(detect(&session(), "gh pr merge 42 --auto", "Merged acme/app#42").is_empty());
        assert!(detect(&session(), "gh pr merge 42", "Will automatically merge acme/app#42").is_empty());
        assert!(detect(&session(), "gh pr view 42", "https://github.com/acme/app/pull/42").is_empty());
    }
    #[test]
    fn command_messages_do_not_create_additional_commits() {
        let blocks =
            [block("git commit -m a", "[main aaaaaaa] a"), block("git commit -m \"Explain git commit --amend usage\"", "[main bbbbbbb] Explain usage")];
        assert_eq!(scan_blocks(&session(), &blocks).len(), 2);
        assert_eq!(detect(&session(), "git commit -m \"$(cat <<'EOF'\nHandle \"won't fix\" state\nEOF\n)\"", "[main abcdef0] fix").len(), 1);
    }
    #[test]
    fn saved_shell_previews_and_shell_launchers_are_parsed_without_execution() {
        for command in ["git commit -m fix", "/usr/bin/zsh -lc 'git commit -m fix'", "/bin/bash -l -c 'git commit -m fix'"] {
            let mut saved = block("Shell", "[main abcdef0] fix");
            saved["tool"]["preview"] = json!({"kind":"shell","title":command});
            assert_eq!(scan_blocks(&session(), &[saved]).len(), 1, "{command}");
        }
        let mut saved = block("Create pull request", "https://github.com/acme/app/pull/42");
        saved["tool"]["preview"] = json!({"kind":"shell","title":"/bin/zsh -lc 'gh pr create --fill'"});
        assert_eq!(scan_blocks(&session(), &[saved])[0].kind, "opened");
    }
    #[test]
    fn amend_after_an_intervening_commit_keeps_the_earlier_contribution() {
        let blocks = [
            block("git commit -m a", "[main aaaaaaa] a"),
            block("git commit --amend", "[main ccccccc] revised b"),
        ];
        let mut previous = CachedScan::default();
        for (base, expected) in [("aaaaaaa", 2), ("0000000", 1)] {
            previous.parents = Some(HashMap::from([
                ("aaaaaaa".into(), "0000000".into()),
                ("ccccccc".into(), base.into()),
            ]));
            let found = scan(&session(), &blocks, &previous);
            assert_eq!(found.contributions.len(), expected);
            assert_eq!(found.contributions.last().unwrap().reference, "ccccccc");
        }
        assert_eq!(scan_blocks(&session(), &blocks).len(), 2);
    }
    #[test]
    fn legacy_cache_keeps_separate_amendments_after_checkout_removal() {
        let blocks = [
            block("git commit -m a", "[main aaaaaaa] a"),
            block("git commit --amend", "[main bbbbbbb] revised a"),
            block("git commit --amend", "[main ccccccc] final a"),
        ];
        for (count, amended) in [(2, "b".repeat(40)), (3, "c".repeat(40))] {
            let mut previous = CachedScan {
                contributions: vec![item(&session(), "commit", amended.clone(), 10)],
                verified: HashSet::from(["a".repeat(40), "b".repeat(40), amended.clone()]),
                parents: None,
            };
            for _ in 0..2 {
                previous = scan(&session(), &blocks[..count], &previous);
                assert_eq!(previous.contributions.len(), 1);
                assert_eq!(previous.contributions[0].reference, amended);
            }
            previous.contributions.push(item(&session(), "commit", "a".repeat(40), 1));
            assert_eq!(scan(&session(), &blocks[..count], &previous).contributions.len(), 2);
        }
    }
    #[test]
    fn amend_chains_and_batched_flags_are_idempotent() {
        let fixture = Fixture::new();
        let mut store = fixture.db();
        let mut cache = fixture.cache();
        let blocks = json!([
            block("git commit -m a", "[main aaaaaaa] a"),
            block("git commit -m b && git commit --amend --no-edit", "[main bbbbbbb] b\n[main ccccccc] b"),
            block("git commit --dry-run; git commit -m d", "[main ddddddd] d")
        ]);
        for at in [1, 2] {
            save(&store, "s1", at, blocks.clone());
            let result = collect_test(&mut store, &mut cache, &["s1"], 0);
            assert_eq!(result.contributions.iter().map(|c| c.reference.as_str()).collect::<Vec<_>>(), ["aaaaaaa", "ccccccc", "ddddddd"]);
        }
        let blocks = [
            block("git commit -m a", "[branch-a aaaaaaa] a"),
            block("git switch branch-b", "Switched to branch-b"),
            block("git commit --amend", "[branch-b bbbbbbb] b"),
        ];
        assert_eq!(scan_blocks(&session(), &blocks).len(), 2);
    }
    #[test]
    fn cache_skips_unchanged_blocks_and_rescans_changed_sessions() {
        let fixture = Fixture::new();
        let mut store = fixture.db();
        let mut cache = fixture.cache();
        save(&store, "s1", 10, json!([]));
        assert!(collect_test(&mut store, &mut cache, &["s1"], 0).contributions.is_empty());
        let blocks = json!([block("gh pr create", "acme/app#1")]);
        save(&store, "s1", 10, blocks.clone());
        assert!(collect_test(&mut store, &mut cache, &["s1"], 0).contributions.is_empty());
        save(&store, "s1", 11, blocks);
        let result = collect_test(&mut store, &mut cache, &["s1", "s1", "missing"], 0);
        assert_eq!((result.contributions.len(), result.sessions.len(), result.sessions[0].updated_at), (1, 1, 11));
        assert!(collect_test(&mut store, &mut cache, &["s1"], 12).contributions.is_empty());
        store.execute("DELETE FROM sessions WHERE id='s1'", []).unwrap();
        assert!(collect_test(&mut store, &mut cache, &["s1"], 0).contributions.is_empty());
    }
    #[test]
    fn both_block_formats_follow_user_timestamps_and_serialize_camel_case() {
        for mono in [false, true] {
            let fixture = Fixture::new();
            let mut store = fixture.db();
            let mut cache = fixture.cache();
            let blocks = json!([
                block("gh pr create", "acme/app#1"),
                json!({"role":"user","startedAt":10,"sentAt":11}),
                block("git -c commit.gpgsign=false commit -m a", "[main aaaaaaa] a")
            ]);
            save(&store, "s1", 20, if mono { json!([]) } else { blocks.clone() });
            if mono {
                store.execute("INSERT INTO mono_transcripts VALUES('s1')", []).unwrap();
                for (seq, block) in blocks.as_array().unwrap().iter().enumerate() {
                    store
                        .execute(
                            "INSERT INTO mono_blocks(session_id,seq,block_id,block_json,search_text,is_user,is_draft)
                        VALUES('s1',?1,?2,?3,'',0,0)",
                            params![seq as i64, format!("b{seq}"), block.to_string()],
                        )
                        .unwrap();
                }
            }
            let result = collect_test(&mut store, &mut cache, &["s1"], 0);
            assert_eq!(result.contributions.len(), 2);
            assert_eq!((result.contributions[0].at, result.contributions[1].at), (20, 11));
            let value = serde_json::to_value(result).unwrap();
            assert_eq!(value["contributions"][0]["sessionId"], "s1");
            assert_eq!(value["sessions"][0]["updatedAt"], 20);
        }
    }
    #[test]
    fn malformed_session_does_not_hide_other_contributions() {
        let fixture = Fixture::new();
        let mut store = fixture.db();
        let mut cache = fixture.cache();
        save(&store, "bad", 20, json!([]));
        store.execute("UPDATE sessions SET blocks_json='[broken git commit' WHERE id='bad'", []).unwrap();
        save(&store, "s1", 20, json!([block("gh pr create", "acme/app#1")]));
        assert_eq!(collect_test(&mut store, &mut cache, &["bad", "s1"], 0).contributions.len(), 1);
    }
    #[test]
    fn disk_cache_survives_reopen_and_the_store_remains_read_only() {
        let fixture = Fixture::new();
        let store = fixture.db();
        let now = SIX_MONTHS_MS + 100;
        save(&store, "s1", 100, json!([block("gh pr create", "acme/app#1")]));
        let ids = vec!["s1".into()];
        assert_eq!(scan_dir(&fixture.0, &ids, now - SIX_MONTHS_MS).unwrap().contributions.len(), 1);
        save(&store, "s1", 99, json!([block("gh pr create", "acme/app#2")]));
        store.execute_batch("DROP TABLE mono_blocks").unwrap();
        assert_eq!(scan_dir(&fixture.0, &ids, 0).unwrap().contributions[0].reference, "acme/app#2");
        // No mono table is required, and an unchanged session must not read its JSON again.
        store.execute_batch("ALTER TABLE sessions RENAME COLUMN blocks_json TO hidden_blocks").unwrap();
        let result = scan_dir(&fixture.0, &ids, 0).unwrap();
        assert_eq!(result.contributions[0].reference, "acme/app#2");
        assert!(scan_dir(&fixture.0, &ids, 100).unwrap().contributions.is_empty());
        let readonly = Connection::open_with_flags(fixture.0.join("monocode.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert!(readonly.execute("DELETE FROM sessions", []).is_err());
        let count: i64 = readonly.query_row("SELECT count(*) FROM sqlite_master WHERE name='scanned'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }
    #[test]
    fn resolved_commits_keep_their_stats_when_checkout_disappears() {
        let repo = Fixture::repo();
        let mut store = repo.db();
        let sha = repo.git(&["rev-parse", "HEAD"]);
        let at = repo.session().updated_at;
        for output in [format!("[main {}] initial", &sha[..7]), format!("[main {sha}] initial"), sha.clone()] {
            let mut cache = repo.cache();
            save(&store, "s1", at, json!([block("git commit", &output)]));
            store.execute("UPDATE sessions SET cwd=?1", [repo.0.to_str().unwrap()]).unwrap();
            assert_eq!(collect_test(&mut store, &mut cache, &["s1"], 0).contributions[0].reference, sha);
            drop(cache);
            let mut cache = repo.cache();
            store.execute("UPDATE sessions SET cwd='/missing',updated_at=updated_at+1", []).unwrap();
            let found = collect_test(&mut store, &mut cache, &["s1"], 0);
            assert_eq!((found.contributions.len(), found.contributions[0].additions), (1, 2), "{output}");
            assert_eq!(found.contributions[0].reference, sha);
        }
        let mut cache = repo.cache();
        let unknown = "f".repeat(40);
        save(&store, "s1", at + 10, json!([block("git commit", &format!("[main {unknown}] unverified"))]));
        assert_eq!(collect_test(&mut store, &mut cache, &["s1"], 0).contributions.len(), 1);
        save(&store, "s1", at + 11, json!([block("git commit -q", &unknown)]));
        assert!(collect_test(&mut store, &mut cache, &["s1"], 0).contributions.is_empty());
    }
    #[cfg(unix)]
    #[test]
    fn child_output_is_drained_and_deadline_is_enforced() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "head -c 200000 /dev/zero"]);
        assert_eq!(output_before(command, Duration::from_secs(2)).unwrap().len(), 200000);
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 5"]);
        let start = Instant::now();
        assert!(output_before(command, Duration::from_millis(50)).is_none());
        assert!(start.elapsed() < Duration::from_secs(2));
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 1"]);
        assert!(output_before(command, Duration::from_secs(1)).is_none());
    }
}
