//! Read-only view of local agent sessions and recent project hand-overs.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const WEEK_MS: i64 = 7 * 86_400_000;
const CHUNK: usize = 512 * 1024;
const SCAN_MAX: usize = 16 * 1024 * 1024;
const PAGE_MAX: usize = 200 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRef {
    project_id: String,
    cwd: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ElsewhereList {
    sessions: Vec<ElsewhereSession>,
    took_ms: u64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct ElsewhereSession {
    id: String,
    project_id: String,
    agent: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    account: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch: Option<String>,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    handoff_path: Option<String>,
    has_transcript: bool,
    #[serde(skip)]
    transcript: Option<PathBuf>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    turns: Vec<Turn>,
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    handoff: Option<Handoff>,
    #[serde(skip_serializing_if = "Option::is_none")]
    truncated: Option<bool>,
    took_ms: u64,
}

#[derive(Serialize)]
struct Turn {
    role: &'static str,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<i64>,
}

#[derive(Serialize)]
struct Handoff {
    path: String,
    text: String,
}

#[tauri::command]
pub async fn elsewhere_list(
    app: AppHandle,
    projects: Vec<ProjectRef>,
    only: Vec<String>,
    own_ids: Vec<String>,
) -> Result<ElsewhereList, String> {
    let start = Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::system(&app, own_ids)?;
        let sessions = list(&env, &projects, &only);
        Ok(ElsewhereList {
            sessions,
            took_ms: start.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn elsewhere_read(
    app: AppHandle,
    projects: Vec<ProjectRef>,
    project_id: String,
    session_id: String,
    before: Option<u64>,
    limit: Option<u32>,
    own_ids: Vec<String>,
) -> Result<TranscriptPage, String> {
    let start = Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::system(&app, own_ids)?;
        let mut page = read(&env, &projects, &project_id, &session_id, before, limit)?;
        page.took_ms = start.elapsed().as_millis() as u64;
        Ok(page)
    })
    .await
    .map_err(|e| e.to_string())?
}

struct Process {
    parent: u32,
    start_ms: i64,
    args: String,
}

struct Env {
    home: PathBuf,
    now: i64,
    processes: HashMap<u32, Process>,
    own_pids: HashSet<u32>,
    engine_marker: String,
    own_ids: HashSet<String>,
    clients: Vec<PathBuf>,
}

fn canonical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_owned())
}

fn json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn client_folders(real_home: &Path, policy: &Value) -> Vec<PathBuf> {
    let mut folders = vec![canonical(&real_home.join("Documents/projects/upwork"))];
    if let Some(paths) = policy["clientFolders"].as_array() {
        folders.extend(
            paths
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|s| canonical(Path::new(s))),
        );
    }
    if let Some(projects) = policy["projects"].as_object() {
        for (path, rule) in projects {
            if !path.is_empty() && rule["client"] == true {
                folders.push(canonical(Path::new(path)));
            }
        }
    }
    folders
}

impl Env {
    fn system(app: &AppHandle, own_ids: Vec<String>) -> Result<Self, String> {
        let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let real_home = app.path().home_dir().map_err(|e| e.to_string())?;
        let policy = json(&data.join("operator-policy.json")).unwrap_or_default();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let output = Command::new("ps")
            .args(["-Ao", "pid=,ppid=,etime=,args="])
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("Could not list local processes".into());
        }
        Ok(Self {
            processes: parse_ps(&String::from_utf8_lossy(&output.stdout), now),
            now,
            clients: client_folders(&real_home, &policy),
            home: std::env::var_os("MONOCODE_ELSEWHERE_HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .unwrap_or(real_home),
            own_pids: HashSet::from([std::process::id()]),
            engine_marker: data.join("engine").to_string_lossy().into_owned(),
            own_ids: own_ids.into_iter().collect(),
        })
    }

    fn client(&self, path: &Path) -> bool {
        self.clients.iter().any(|root| path.starts_with(root))
    }

    fn own_process(&self, mut pid: u32) -> bool {
        for _ in 0..=64 {
            if self.own_pids.contains(&pid) {
                return true;
            }
            let Some(process) = self.processes.get(&pid) else {
                break;
            };
            if !self.engine_marker.is_empty() && process.args.contains(&self.engine_marker) {
                return true;
            }
            pid = process.parent;
        }
        false
    }

    fn live(&self, pid: u32, stamp: &Value) -> bool {
        let Some(process) = self.processes.get(&pid) else {
            return false;
        };
        let start = stamp.as_str().unwrap_or_default().trim();
        // Absent stamps and Linux clock ticks have no UTC time to compare on macOS.
        start.is_empty()
            || start.bytes().all(|c| c.is_ascii_digit())
            || proc_start(start).is_some_and(|ms| {
                ms.abs_diff(process.start_ms) <= 5_000 && agent_args(&process.args)
            })
    }
}

fn parse_ps(text: &str, now: i64) -> HashMap<u32, Process> {
    text.lines()
        .filter_map(|line| {
            let (pid, rest) = line.trim_start().split_once(char::is_whitespace)?;
            let (parent, rest) = rest.trim_start().split_once(char::is_whitespace)?;
            let rest = rest.trim_start();
            let (elapsed, args) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            let (days, clock) = elapsed.split_once('-').unwrap_or(("0", elapsed));
            let seconds = clock
                .split(':')
                .try_fold(0i64, |n, part| Some(n * 60 + part.parse::<i64>().ok()?))?;
            let elapsed = days.parse::<i64>().ok()? * 86400 + seconds;
            Some((
                pid.parse().ok()?,
                Process {
                    parent: parent.parse().ok()?,
                    start_ms: now - elapsed * 1000,
                    args: args.trim_start().to_owned(),
                },
            ))
        })
        .collect()
}

fn proc_start(stamp: &str) -> Option<i64> {
    let format = time::format_description::parse_borrowed::<2>(
        "[weekday repr:short] [month repr:short] [day padding:none] [hour]:[minute]:[second] [year]",
    ).ok()?;
    // ctime uses an extra space before a single-digit day. Some registries omit it.
    let time = time::PrimitiveDateTime::parse(&stamp.replace("  ", " "), &format).ok()?;
    Some(time.assume_utc().unix_timestamp() * 1000)
}

fn agent_args(args: &str) -> bool {
    let agent = |name: &str| {
        matches!(
            name,
            "claude" | "codex" | "opencode" | "dsh" | "kimi" | "grok" | "agy"
        ) || name
            .strip_prefix("grok-macos-")
            .is_some_and(|suffix| !suffix.is_empty())
    };
    let words: Vec<&str> = args.split_whitespace().collect();
    // `ps` joins argv with spaces, so a program path may itself contain spaces.
    // A run of several words only counts when it names a real file.
    let program = |from: usize| -> Option<(usize, String)> {
        (from + 1..=words.len()).find_map(|end| {
            let joined = words[from..end].join(" ");
            if end > from + 1 && !Path::new(&joined).is_file() {
                return None;
            }
            let name = joined.rsplit('/').next().unwrap_or_default().to_owned();
            (name == "node" || agent(&name)).then_some((end, name))
        })
    };
    match program(0) {
        Some((end, name)) if name == "node" => {
            let Some(i) = (end..words.len()).find(|&i| !words[i].starts_with('-')) else {
                return false;
            };
            // npm installs run as `node <package>/cli.js`.
            const PACKAGES: &[&str] = &["/@anthropic-ai/claude-code/", "/@openai/codex/", "/opencode-ai/"];
            PACKAGES.iter().any(|p| words[i].contains(p))
                || program(i).is_some_and(|(_, script)| script != "node")
        }
        Some(_) => true,
        None => false,
    }
}

const REGISTRIES: &[(&str, &str, Option<&str>)] = &[
    (".claude/sessions", "claude", Some("main")),
    (".claude-exec/sessions", "claude", Some("cx")),
    (".claude-cx/sessions", "claude", Some("cx")),
    (".codex/agent-sessions", "codex", Some("main")),
    (".codex-plus/agent-sessions", "codex", Some("plus")),
    (".codex-3/agent-sessions", "codex", Some("codex-3")),
    (".local/state/opencode/agent-sessions", "opencode", None),
    (".dsh/agent-sessions", "dsh", None),
    (".kimi-code/agent-sessions", "kimi", None),
    (".grok/agent-sessions", "grok", None),
    (".gemini/agent-sessions", "agy", None),
];

fn valid_id(id: &str) -> bool {
    (8..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn text(value: &Value) -> Option<String> {
    value.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn millis(value: &Value) -> Option<i64> {
    value.as_f64().map(|v| v as i64)
}

struct Record {
    pid: u32,
    id: String,
    cwd: String,
    agent: &'static str,
    account: Option<&'static str>,
    updated: Option<i64>,
    data: Value,
}

fn records(env: &Env) -> Vec<Record> {
    let mirror = json(&env.home.join(".local/state/session-mirror.json")).unwrap_or_default();
    let mut records = Vec::new();
    for &(dir, agent, account) in REGISTRIES {
        let Ok(entries) = fs::read_dir(env.home.join(dir)) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != "json")
                || mirror.get(path.to_string_lossy().as_ref()).is_some()
            {
                continue;
            }
            let Some(data) = json(&path) else { continue };
            let (Some(pid), Some(id), Some(cwd)) = (
                data["pid"].as_u64().and_then(|p| u32::try_from(p).ok()),
                text(&data["sessionId"]),
                text(&data["cwd"]),
            ) else {
                continue;
            };
            if pid != 0 && valid_id(&id) && data["relay"] != true && data.get("machine").is_none() {
                records.push(Record {
                    pid,
                    id,
                    cwd,
                    agent,
                    account,
                    updated: millis(&data["updatedAt"]),
                    data,
                });
            }
        }
    }
    // Consume the newest record for each pid even when its session has a newer pid.
    records.sort_by_key(|r| Reverse(r.updated));
    let (mut pids, mut ids) = (HashSet::new(), HashSet::new());
    records.retain(|r| {
        pids.insert(r.pid) && ids.insert(r.id.clone()) && env.live(r.pid, &r.data["procStart"])
    });
    records
}

#[derive(Clone)]
struct Git {
    dir: PathBuf,
    common: PathBuf,
}

fn discover_git(folder: &Path) -> Option<Git> {
    let dot = folder
        .ancestors()
        .map(|p| p.join(".git"))
        .find(|p| p.exists())?;
    if dot.is_dir() {
        return Some(Git {
            common: canonical(&dot),
            dir: dot,
        });
    }
    let link = fs::read_to_string(&dot).ok()?;
    let dir = dot.parent()?.join(link.strip_prefix("gitdir:")?.trim());
    // Submodules and `--separate-git-dir` repos have no commondir: the dir is the common dir.
    let common = match fs::read_to_string(dir.join("commondir")) {
        Ok(common) => canonical(&dir.join(common.trim())),
        Err(_) => canonical(&dir),
    };
    Some(Git { common, dir })
}

fn git(folder: &Path) -> Option<Git> {
    static CACHE: LazyLock<Mutex<HashMap<PathBuf, Option<Git>>>> = LazyLock::new(Default::default);
    if let Some(hit) = CACHE.lock().ok()?.get(folder) {
        return hit.clone();
    }
    let found = discover_git(folder);
    CACHE.lock().ok()?.insert(folder.to_owned(), found.clone());
    found
}

fn branch(folder: &Path) -> Option<String> {
    let head = fs::read_to_string(git(folder)?.dir.join("HEAD")).ok()?;
    head.trim()
        .strip_prefix("ref: refs/heads/")
        .map(str::to_owned)
}

struct Project<'a> {
    source: &'a ProjectRef,
    root: PathBuf,
    common: Option<PathBuf>,
    wanted: bool,
}

/// The project a folder belongs to, before the wall and the `only` filter.
fn owning<'a>(projects: &'a [Project<'_>], cwd: &Path) -> Option<&'a Project<'a>> {
    projects
        .iter()
        .filter(|p| cwd.starts_with(&p.root))
        // Two paths can resolve to one folder: prefer the one being asked about.
        .max_by_key(|p| (p.root.components().count(), p.wanted))
        .or_else(|| {
            let common = git(cwd)?.common;
            projects.iter().find(|p| p.common.as_ref() == Some(&common))
        })
}

fn owner<'a>(env: &Env, projects: &'a [Project<'_>], cwd: &Path) -> Option<&'a Project<'a>> {
    let project = owning(projects, cwd)?;
    (project.wanted && (!env.client(cwd) || env.client(&project.root))).then_some(project)
}

#[derive(Deserialize)]
struct Note {
    event: String,
    session: String,
    at: f64,
    name: Option<String>,
    branch: Option<String>,
    worktree: Option<String>,
    text: String,
}

fn latest_notes(common: &Path, now: i64) -> io::Result<HashMap<String, Note>> {
    const TAIL: u64 = 1024 * 1024;
    let mut file = File::open(common.join("claude-claims-history.jsonl"))?;
    let start = file.metadata()?.len().saturating_sub(TAIL);
    // Read one byte early: the tail only starts mid-line when that byte is not a newline.
    file.seek(SeekFrom::Start(start.saturating_sub(1)))?;
    let mut data = Vec::new();
    file.take(TAIL + 1).read_to_end(&mut data)?;
    let mut notes: HashMap<String, Note> = HashMap::new();
    for line in data.split(|&b| b == b'\n').skip(usize::from(start > 0)) {
        let Ok(note) = serde_json::from_slice::<Note>(line) else {
            continue;
        };
        if note.event == "note"
            && valid_id(&note.session)
            && note.at * 1000.0 >= (now - WEEK_MS) as f64
            && notes.get(&note.session).is_none_or(|old| old.at <= note.at)
        {
            notes.insert(note.session.clone(), note);
        }
    }
    Ok(notes)
}

fn note_agent(name: Option<&str>) -> &'static str {
    let suffix = name
        .and_then(|n| n.rsplit_once('-'))
        .map(|(_, tail)| tail.as_bytes());
    match suffix {
        Some([a, b, x, y]) if x.is_ascii_hexdigit() && y.is_ascii_hexdigit() => match &[*a, *b] {
            b"cx" => "codex",
            b"oc" => "opencode",
            b"ds" => "dsh",
            b"km" => "kimi",
            b"gk" => "grok",
            _ => "claude",
        },
        _ => "claude",
    }
}

fn handoff_name(path: &Path) -> bool {
    path.parent()
        .and_then(Path::file_name)
        .is_some_and(|s| s == ".claude")
        && path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|name| name.starts_with("handoff") && name.ends_with(".md"))
}

// Check both names so a symlink can neither leave the project nor expose another kind of file.
fn handoff_file(env: &Env, root: &Path, path: &Path) -> Option<PathBuf> {
    if !handoff_name(path) {
        return None;
    }
    let real = path.canonicalize().ok()?;
    (real.starts_with(root)
        && handoff_name(&real)
        && real.is_file()
        && (!env.client(&real) || env.client(root)))
    .then_some(real)
}

fn note_path(env: &Env, root: &Path, cwd: &Path, note: &str) -> Option<String> {
    let raw = note
        .trim_start()
        .get("handed over".len()..)?
        .strip_prefix(':')?
        .trim()
        .trim_end_matches('.');
    let end = raw.match_indices(".md").map(|(i, _)| i + 3).find(|&end| {
        raw[end..]
            .chars()
            .next()
            .is_none_or(|c| c.is_whitespace() || ",;:!?)]}>\"'`".contains(c))
    })?;
    let raw = &raw[..end];
    let path = match raw.strip_prefix("~/") {
        Some(rel) => env.home.join(rel),
        None => cwd.join(raw),
    };
    let real = handoff_file(env, root, &path)?;
    Some(real.strip_prefix(root).ok()?.to_str()?.to_owned())
}

fn add_handoffs(env: &Env, project: &Project<'_>, rows: &mut Vec<ElsewhereSession>) {
    let Ok(entries) = fs::read_dir(project.root.join(".claude")) else {
        return;
    };
    let mut named: HashSet<_> = rows
        .iter()
        .filter(|r| r.project_id == project.source.project_id)
        .filter_map(|r| r.handoff_path.clone())
        .collect();
    for entry in entries.flatten() {
        let Some(file) = handoff_file(env, &project.root, &entry.path()) else {
            continue;
        };
        let Some(rel) = file.strip_prefix(&project.root).ok().and_then(Path::to_str) else {
            continue;
        };
        let Some(time) = file
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        else {
            continue;
        };
        let updated = time.as_millis() as i64;
        if updated < env.now - WEEK_MS || !named.insert(rel.to_owned()) {
            continue;
        }
        rows.push(ElsewhereSession {
            id: format!("handoff:{rel}"),
            project_id: project.source.project_id.clone(),
            agent: "claude",
            state: "handed-over",
            name: Some(entry.file_name().to_string_lossy().into_owned()),
            cwd: project.source.cwd.clone(),
            updated_at: Some(updated),
            handoff_path: Some(rel.to_owned()),
            ..Default::default()
        });
    }
}

fn transcript_key(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// `/work/acme` blocks `/work/acme/x` (and lookalikes such as `/work/acme-x`), not `/work/acme2`.
fn same_or_inside(name: &str, blocked: &str) -> bool {
    name.strip_prefix(blocked)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
}

/// `blocked` holds the transcript folder names of client folders this row may not read.
/// A transcript may be read when it really lives in the account's projects folder
/// (no symlink out of it) and, for a non-client project, never recorded a client cwd.
fn transcript_allowed(env: &Env, base: &Path, file: &Path, client_ok: bool) -> Option<PathBuf> {
    let real = file.canonicalize().ok()?;
    if !real.starts_with(base.canonicalize().ok()?) || !real.is_file() {
        return None;
    }
    if client_ok {
        return Some(real);
    }
    let mut head = Vec::new();
    File::open(&real)
        .and_then(|f| f.take(64 * 1024).read_to_end(&mut head))
        .ok()?;
    let client = head
        .split(|&b| b == b'\n')
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .filter_map(|v| v["cwd"].as_str().map(|c| canonical(Path::new(c))))
        .any(|cwd| env.client(&cwd));
    (!client).then_some(real)
}

fn find_transcript(
    env: &Env,
    row: &ElsewhereSession,
    blocked: &[String],
    client_ok: bool,
) -> Option<(PathBuf, &'static str)> {
    let home = &env.home;
    let key = transcript_key(&row.cwd);
    let file = format!("{}.jsonl", row.id);
    let mut accounts = [
        (".claude", "main"),
        (".claude-exec", "cx"),
        (".claude-cx", "cx"),
    ];
    if row.account == Some("cx") {
        accounts.rotate_left(1);
    }
    for (folder, account) in accounts {
        let base = home.join(folder).join("projects");
        let direct = base.join(&key).join(&file);
        // Folder names are lossy, so a non-client path can share a client folder's name.
        if !blocked.iter().any(|b| same_or_inside(&key, b)) {
            if let Some(real) = transcript_allowed(env, &base, &direct, client_ok) {
                return Some((real, account));
            }
        }
        if let Ok(dirs) = fs::read_dir(&base) {
            if let Some(path) = dirs
                .flatten()
                .filter(|d| {
                    let name = d.file_name().to_string_lossy().into_owned();
                    !blocked.iter().any(|b| same_or_inside(&name, b))
                })
                .map(|d| d.path().join(&file))
                .filter(|p| p.exists())
                .find_map(|p| transcript_allowed(env, &base, &p, client_ok))
            {
                return Some((path, account));
            }
        }
    }
    None
}

fn list(env: &Env, sources: &[ProjectRef], only: &[String]) -> Vec<ElsewhereSession> {
    let projects: Vec<_> = sources
        .iter()
        .filter(|p| !p.cwd.is_empty())
        .map(|source| {
            let root = canonical(Path::new(&source.cwd));
            Project {
                source,
                common: git(&root).map(|g| g.common),
                root,
                wanted: only.contains(&source.project_id),
            }
        })
        .collect();
    let mut histories = HashMap::new();
    for project in projects.iter().filter(|p| p.wanted) {
        if let Some(common) = &project.common {
            histories.entry(common).or_insert_with(|| {
                // Notes without a worktree belong to the repository's first known project,
                // so a shared history shows under one project only.
                let first = projects
                    .iter()
                    .find(|p| p.common.as_ref() == Some(common))
                    .unwrap_or(project);
                (first, latest_notes(common, env.now).unwrap_or_default())
            });
        }
    }

    let mut rows = Vec::new();
    let mut live = env.own_ids.clone();
    for record in records(env) {
        // Even hidden live sessions must not reappear as hand-overs.
        if !live.insert(record.id.clone()) || env.own_process(record.pid) {
            continue;
        }
        let cwd = canonical(Path::new(&record.cwd));
        let Some(project) = owner(env, &projects, &cwd) else {
            continue;
        };
        let note = project
            .common
            .as_ref()
            .and_then(|common| histories.get(common))
            .and_then(|(_, notes)| notes.get(&record.id))
            // A note written in a client worktree stays behind the wall.
            .filter(|n| {
                env.client(&project.root)
                    || !n
                        .worktree
                        .as_deref()
                        .is_some_and(|w| !w.is_empty() && env.client(&canonical(Path::new(w))))
            });
        rows.push(ElsewhereSession {
            id: record.id,
            project_id: project.source.project_id.clone(),
            agent: record.agent,
            account: record.account,
            name: text(&record.data["name"]),
            cwd: record.cwd,
            branch: branch(&cwd).or_else(|| note.and_then(|n| n.branch.clone())),
            state: if record.data["status"] == "idle" {
                "idle"
            } else {
                "running"
            },
            started_at: millis(&record.data["startedAt"]),
            updated_at: record.updated,
            note: note.map(|n| n.text.clone()).filter(|s| !s.is_empty()),
            ..Default::default()
        });
    }
    for (fallback, notes) in histories.into_values() {
        for (id, note) in notes {
            if live.contains(&id)
                || !note
                    .text
                    .trim_start()
                    .get(.."handed over".len())
                    .is_some_and(|s| s.eq_ignore_ascii_case("handed over"))
            {
                continue;
            }
            let cwd = note
                .worktree
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| fallback.source.cwd.clone());
            let path = canonical(Path::new(&cwd));
            let Some(project) = owner(env, &projects, &path).or_else(|| {
                // The worktree may be gone; its note still came from this history.
                (!path.exists() && owning(&projects, &path).is_none()).then_some(fallback).filter(|p| {
                    p.wanted && (!env.client(&path) || env.client(&p.root))
                })
            }) else {
                continue;
            };
            rows.push(ElsewhereSession {
                id,
                project_id: project.source.project_id.clone(),
                agent: note_agent(note.name.as_deref()),
                state: "handed-over",
                name: note.name.filter(|s| s != "?" && !s.is_empty()),
                cwd,
                branch: note.branch,
                updated_at: Some((note.at * 1000.0) as i64),
                handoff_path: note_path(env, &project.root, &path, &note.text),
                note: Some(note.text),
                ..Default::default()
            });
        }
    }
    for project in projects.iter().filter(|p| p.wanted) {
        add_handoffs(env, project, &mut rows);
    }
    rows.sort_by_key(|row| (row.state == "handed-over", Reverse(row.updated_at)));
    let mut counts = HashMap::new();
    rows.retain(|row| {
        if row.state != "handed-over" {
            return true;
        }
        let count = counts.entry(row.project_id.clone()).or_insert(0);
        *count += 1;
        *count <= 20
    });
    let blocked: Vec<String> = env
        .clients
        .iter()
        .map(|c| transcript_key(&c.to_string_lossy()))
        .collect();
    for row in &mut rows {
        if row.agent == "claude" && valid_id(&row.id) {
            let root = projects
                .iter()
                .find(|p| p.source.project_id == row.project_id)
                .map(|p| p.root.as_path());
            let client_ok = root.is_some_and(|r| env.client(r));
            let blocked = if client_ok { &[][..] } else { &blocked[..] };
            if let Some((path, account)) = find_transcript(env, row, blocked, client_ok) {
                row.account.get_or_insert(account);
                row.has_transcript = true;
                row.transcript = Some(path);
            }
        }
    }
    rows
}

/// Every cwd a transcript records. Transcripts only grow, so each is scanned once
/// and then only from where the last scan stopped.
/// Scans `file` up to `len` only, so the caller can read exactly what was checked.
fn recorded_cwds(path: &Path, file: &mut File, len: u64) -> io::Result<HashSet<String>> {
    // Keyed by path, and only reused while the file is the same one with the same start.
    type Entry = (Vec<u8>, u64, HashSet<String>);
    static CACHE: LazyLock<Mutex<HashMap<PathBuf, Entry>>> = LazyLock::new(Default::default);
    static CWD: LazyLock<regex::bytes::Regex> = LazyLock::new(|| {
        regex::bytes::Regex::new(r#""cwd"\s*:\s*"((?:[^"\\]|\\.)*)""#).expect("cwd pattern")
    });
    fn collect(bytes: &[u8], into: &mut HashSet<String>) {
        for m in CWD.captures_iter(bytes) {
            let quoted = [&b"\""[..], &m[1], &b"\""[..]].concat();
            into.insert(
                serde_json::from_slice(&quoted)
                    .unwrap_or_else(|_| String::from_utf8_lossy(&m[1]).into_owned()),
            );
        }
    }
    let meta = file.metadata()?;
    let mut identity = Vec::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        identity.extend(meta.dev().to_le_bytes());
        identity.extend(meta.ino().to_le_bytes());
    }
    file.seek(SeekFrom::Start(0))?;
    let mut head = vec![0; 4096.min(len as usize)];
    file.read_exact(&mut head)?;
    identity.extend(&head);
    // Scan without the lock held, so one big transcript never stalls another read.
    let (mut done, mut cwds) = match CACHE.lock().unwrap_or_else(|e| e.into_inner()).get(path) {
        Some((id, done, cwds)) if *id == identity && *done <= len => (*done, cwds.clone()),
        _ => (0, HashSet::new()),
    };
    file.seek(SeekFrom::Start(done))?;
    let mut file = (&*file).take(len - done);
    let mut buf = Vec::new();
    let mut chunk = vec![0; 4 << 20];
    loop {
        let n = file.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        // Cache whole lines only; a huge line is scanned in slices that overlap a little.
        let cut = match buf.iter().rposition(|&b| b == b'\n') {
            Some(i) => i + 1,
            None if buf.len() > 32 << 20 => buf.len() - 4096,
            None => continue,
        };
        collect(&buf[..cut], &mut cwds);
        done += cut as u64;
        buf.drain(..cut);
    }
    let mut all = cwds.clone();
    CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(path.to_owned(), (identity, done, cwds));
    // The line being written now is read by the page too.
    collect(&buf, &mut all);
    Ok(all)
}

fn read(
    env: &Env,
    projects: &[ProjectRef],
    project_id: &str,
    session_id: &str,
    before: Option<u64>,
    limit: Option<u32>,
) -> Result<TranscriptPage, String> {
    let row = list(env, projects, &[project_id.to_owned()])
        .into_iter()
        .find(|row| row.id == session_id)
        .ok_or("Session not found")?;
    let client_project = projects
        .iter()
        .find(|p| p.project_id == project_id)
        .is_some_and(|p| env.client(&canonical(Path::new(&p.cwd))));
    let mut page = match row.transcript {
        Some(path) => {
            // Check and read one open file up to one length, so nothing appended or
            // swapped in between is shown unchecked.
            let mut file = File::open(&path).map_err(|e| e.to_string())?;
            let len = file.metadata().map_err(|e| e.to_string())?.len();
            if !client_project {
                // The list only checks the start; a session may have moved into a client folder later.
                let cwds = recorded_cwds(&path, &mut file, len).map_err(|e| e.to_string())?;
                if cwds.iter().any(|c| env.client(&canonical(Path::new(c)))) {
                    return Err("Session not found".into());
                }
            }
            read_page(&mut file, len, before, limit.unwrap_or(60).clamp(1, 200) as usize)
                .map_err(|e| e.to_string())?
        }
        None => TranscriptPage::default(),
    };
    if before.is_none() {
        if let Some(path) = row.handoff_path {
            let project = projects
                .iter()
                .find(|p| p.project_id == project_id)
                .ok_or("Session not found")?;
            let root = canonical(Path::new(&project.cwd));
            if let Some(file) = handoff_file(env, &root, &root.join(&path)) {
                let mut bytes = Vec::new();
                File::open(file)
                    .and_then(|f| f.take(64 * 1024 + 1).read_to_end(&mut bytes))
                    .map_err(|e| e.to_string())?;
                if bytes.len() > 64 * 1024 {
                    bytes.truncate(64 * 1024);
                    page.truncated = Some(true);
                }
                let mut text = String::from_utf8_lossy(&bytes).into_owned();
                if bytes.len() == 64 * 1024 && text.ends_with('\u{fffd}') {
                    text.pop();
                }
                page.handoff = Some(Handoff { path, text });
            }
        }
    }
    Ok(page)
}

// Process lines newest first. A line crossing chunks accumulates in reverse so a
// very long line costs one pass, without repeatedly copying or scanning its tail.
fn read_page(file: &mut File, len: u64, before: Option<u64>, limit: usize) -> io::Result<TranscriptPage> {
    let mut pos = before.unwrap_or(len).min(len);
    let floor = pos.saturating_sub(SCAN_MAX as u64);
    let mut buf = vec![0; CHUNK];
    let mut partial = Vec::new();
    let mut page = TranscriptPage::default();
    let mut bytes = 0;
    let mut skip_fragment = pos < len;
    let start = pos;
    // Start of the earliest whole line read, so a scan-limit cursor lands on a line start.
    let mut line_start = None;
    'chunks: while pos > floor {
        let size = (pos - floor).min(CHUNK as u64) as usize;
        let mut end = pos;
        pos -= size as u64;
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut buf[..size])?;
        for part in buf[..size].rsplit(|&b| b == b'\n') {
            let offset = end - part.len() as u64;
            if offset == pos && pos != 0 {
                partial.extend(part.iter().rev());
                break;
            }
            end = offset.saturating_sub(1);
            // A scan-limit cursor may point inside a line. Ignore its prefix.
            if skip_fragment {
                skip_fragment = false;
                partial.clear();
                continue;
            }
            let line = if partial.is_empty() {
                part
            } else {
                partial.extend(part.iter().rev());
                partial.reverse();
                partial.as_slice()
            };
            let mut truncated = false;
            let turns = parse_line(line, &mut truncated);
            partial.clear();
            line_start = Some(offset);
            if turns.is_empty() {
                continue;
            }
            let size: usize = turns.iter().map(|t| t.text.len()).sum();
            if !page.turns.is_empty()
                && (page.turns.len() + turns.len() > limit || bytes + size > PAGE_MAX)
            {
                break 'chunks;
            }
            page.before = (offset > 0).then_some(offset);
            if truncated {
                page.truncated = Some(true);
            }
            // A record is never split by turn count; only one too large for a page by bytes is.
            for turn in turns.into_iter().rev() {
                if bytes + turn.text.len() > PAGE_MAX || page.turns.len() >= 200 {
                    page.truncated = Some(true);
                    break 'chunks;
                }
                bytes += turn.text.len();
                page.turns.push(turn);
            }
            if page.turns.len() >= limit || bytes == PAGE_MAX {
                break 'chunks;
            }
        }
        if pos == 0 {
            page.before = None;
        } else if pos == floor && page.turns.is_empty() {
            // Resume at the line that crosses the scan limit, unless it is the only line.
            page.before = Some(line_start.filter(|&s| s < start && s > floor).unwrap_or(pos));
            page.truncated = Some(true);
        }
    }
    page.turns.reverse();
    Ok(page)
}

fn cut(value: &str, limit: usize, truncated: &mut bool) -> String {
    if value.chars().nth(limit).is_none() {
        return value.to_owned();
    }
    *truncated = true;
    value.chars().take(limit - 1).chain(['…']).collect()
}

fn user_text(content: &Value) -> Option<String> {
    let joined = match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter(|p| p["type"] == "text")
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let mut clean = String::new();
    let mut rest = joined.as_str();
    while let Some((start, after)) = rest.split_once("<system-reminder>") {
        clean.push_str(start);
        rest = after
            .split_once("</system-reminder>")
            .map_or("", |(_, tail)| tail);
    }
    clean.push_str(rest);
    let text = clean.trim();
    let skip = [
        "<local-command-stdout>",
        "<local-command-caveat>",
        "<command-name>",
        "<command-message>",
        "<command-args>",
        "<task-notification>",
    ];
    (!text.is_empty() && !skip.iter().any(|prefix| text.starts_with(prefix)))
        .then(|| text.to_owned())
}

fn parse_line(raw: &[u8], truncated: &mut bool) -> Vec<Turn> {
    let Ok(v) = serde_json::from_slice::<Value>(raw) else {
        return Vec::new();
    };
    if v["isSidechain"] == true || v["isMeta"] == true {
        return Vec::new();
    }
    let at = v["timestamp"].as_str().and_then(|s| {
        time::OffsetDateTime::parse(s, &time::format_description::well_known::Rfc3339)
            .ok()
            .map(|t| (t.unix_timestamp_nanos() / 1_000_000) as i64)
    });
    let mut turns = Vec::new();
    let content = &v["message"]["content"];
    if v["type"] == "user" {
        if let Some(s) = user_text(content) {
            turns.push(Turn {
                role: "user",
                text: cut(&s, 4000, truncated),
                at,
            });
        }
    } else if v["type"] == "assistant" {
        for part in content.as_array().into_iter().flatten() {
            if part["type"] == "text" {
                let s = part["text"].as_str().unwrap_or_default().trim();
                if !s.is_empty() {
                    turns.push(Turn {
                        role: "assistant",
                        text: cut(s, 4000, truncated),
                        at,
                    });
                }
            } else if part["type"] == "tool_use" {
                let name = part["name"].as_str().unwrap_or("tool");
                let detail = [
                    "command",
                    "file_path",
                    "path",
                    "pattern",
                    "description",
                    "prompt",
                ]
                .into_iter()
                .find_map(|key| part["input"][key].as_str())
                .and_then(|s| s.lines().next());
                let line = detail.map_or_else(|| name.to_owned(), |d| format!("{name}: {d}"));
                turns.push(Turn {
                    role: "tool",
                    text: cut(&line, 200, &mut false),
                    at,
                });
            }
        }
    }
    turns
}

#[cfg(test)]
mod tests;
