use crate::harness::HarnessHost;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn mach_host_self() -> u32;
}

const DEFAULT_IDLE_NOTICE_HOURS: f64 = 6.0;
const IDLE_SUMMARY_TTL: Duration = Duration::from_secs(30);
const MIN_VALID_EPOCH_MS: f64 = 1_000_000_000_000.0;

const AGENT_REGISTRIES: &[(&str, &str)] = &[
    (".claude/sessions", "main"),
    (".claude-exec/sessions", "cx"),
    (".codex/agent-sessions", "codex"),
    (".codex-plus/agent-sessions", "codex-plus"),
    (".codex-3/agent-sessions", "codex-3"),
    (".local/state/opencode/agent-sessions", "opencode"),
    (".dsh/agent-sessions", "dsh"),
    (".kimi-code/agent-sessions", "kimi"),
    (".grok/agent-sessions", "grok"),
    (".gemini/agent-sessions", "agy"),
];

#[derive(Clone)]
pub(crate) struct ProcessRoot {
    pub session_id: String,
    pub pid: u32,
    pub identity: Option<String>,
    pub cwd: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceUsage {
    cpu_percent: Option<f64>,
    memory_pressure: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    swap_used_percent: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    idle_sessions_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    idle_sessions_bytes: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleAgentSession {
    pid: u32,
    identity: String,
    account: String,
    name: String,
    cwd: String,
    idle_ms: u64,
    memory_bytes: u64,
    session_count: u32,
    owned_by_monocode: bool,
    monocode_session_id: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleCloseTarget {
    pid: u32,
    identity: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseIdleResult {
    closed: u32,
    skipped: u32,
    freed_bytes: u64,
    errors: Vec<String>,
}

#[derive(Default)]
struct IdleSummaryCache {
    updated_at: Option<Instant>,
    count: u32,
    bytes: u64,
    refreshing: bool,
}

static IDLE_SUMMARY: Mutex<IdleSummaryCache> = Mutex::new(IdleSummaryCache {
    updated_at: None,
    count: 0,
    bytes: 0,
    refreshing: false,
});

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnedProcess {
    pid: u32,
    identity: String,
    session_id: String,
    cwd: String,
    command: String,
    cpu_percent: f64,
    memory_bytes: u64,
    agent: bool,
}

#[derive(Clone)]
struct Process {
    pid: u32,
    parent: u32,
    command: String,
    cpu: f64,
    memory: u64,
}

/// Kernel process birth time prevents PID reuse from authorizing a stop.
#[cfg(target_os = "macos")]
fn proc_start_parts(pid: u32) -> Option<(u64, u64)> {
    unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let size = std::mem::size_of_val(&info) as i32;
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            &mut info as *mut _ as *mut _,
            size,
        ) != size
        {
            return None;
        }
        Some((info.pbi_start_tvsec, info.pbi_start_tvusec))
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn identity(pid: u32) -> Option<String> {
    let (sec, usec) = proc_start_parts(pid)?;
    Some(format!("{pid}:{sec}:{usec}"))
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn identity(_pid: u32) -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
fn process_start_sec(pid: u32) -> Option<i64> {
    let (sec, _) = proc_start_parts(pid)?;
    i64::try_from(sec).ok()
}
#[cfg(not(target_os = "macos"))]
fn process_start_sec(_pid: u32) -> Option<i64> {
    None
}

#[cfg(target_os = "macos")]
fn swap_used_percent() -> Option<u32> {
    unsafe {
        let mut swap: libc::xsw_usage = std::mem::zeroed();
        let mut length = std::mem::size_of_val(&swap);
        if libc::sysctlbyname(
            c"vm.swapusage".as_ptr(),
            &mut swap as *mut _ as *mut _,
            &mut length,
            std::ptr::null_mut(),
            0,
        ) != 0
            || swap.xsu_total == 0
        {
            return None;
        }
        let pct = ((swap.xsu_used as f64 / swap.xsu_total as f64) * 100.0).round();
        Some(pct.clamp(0.0, 100.0) as u32)
    }
}

#[tauri::command]
pub fn resource_usage() -> ResourceUsage {
    #[cfg(target_os = "macos")]
    unsafe {
        static CPU: Mutex<Option<[u32; 4]>> = Mutex::new(None);
        static HOST: OnceLock<u32> = OnceLock::new();
        let host = *HOST.get_or_init(|| mach_host_self());
        let mut ticks = [0u32; 4];
        let mut count = 4;
        let mut cpu_percent = None;
        if libc::host_statistics(
            host,
            libc::HOST_CPU_LOAD_INFO,
            ticks.as_mut_ptr() as *mut i32,
            &mut count,
        ) == 0
        {
            let mut previous = CPU.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(before) = *previous {
                let delta: Vec<u64> = ticks
                    .iter()
                    .zip(before)
                    .map(|(now, old)| now.wrapping_sub(old) as u64)
                    .collect();
                let total: u64 = delta.iter().sum();
                if total > 0 {
                    cpu_percent = Some(100.0 * (total - delta[2]) as f64 / total as f64);
                }
            }
            *previous = Some(ticks);
        }
        let mut pressure: u32 = 0;
        let mut length = std::mem::size_of_val(&pressure);
        let ok = libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            &mut pressure as *mut _ as *mut _,
            &mut length,
            std::ptr::null_mut(),
            0,
        ) == 0;
        let (idle_sessions_count, idle_sessions_bytes) = cached_idle_summary();
        ResourceUsage {
            cpu_percent,
            memory_pressure: ok.then_some(pressure),
            swap_used_percent: swap_used_percent(),
            idle_sessions_count,
            idle_sessions_bytes,
        }
    }
    #[cfg(not(target_os = "macos"))]
    ResourceUsage {
        cpu_percent: None,
        memory_pressure: None,
        swap_used_percent: None,
        idle_sessions_count: None,
        idle_sessions_bytes: None,
    }
}

fn process_snapshot() -> Result<HashMap<u32, Process>, String> {
    let output = Command::new("/bin/ps")
        .env("LC_ALL", "C")
        .args(["-axww", "-o", "pid=,ppid=,%cpu=,rss=,command="])
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err("Could not read process usage".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(parse_process)
        .map(|process| (process.pid, process))
        .collect())
}

fn parse_process(line: &str) -> Option<Process> {
    let mut fields = line.split_whitespace();
    Some(Process {
        pid: fields.next()?.parse().ok()?,
        parent: fields.next()?.parse().ok()?,
        cpu: fields.next()?.parse().ok()?,
        memory: fields.next()?.parse::<u64>().ok()?.saturating_mul(1024),
        command: fields.collect::<Vec<_>>().join(" "),
    })
}

fn owner<'a>(
    pid: u32,
    processes: &HashMap<u32, Process>,
    roots: &'a [ProcessRoot],
) -> Option<&'a ProcessRoot> {
    let mut seen = HashSet::new();
    let mut current = pid;
    while current > 1 && seen.insert(current) {
        if let Some(root) = roots
            .iter()
            .find(|root| root.pid == current && root.identity.is_some())
        {
            return Some(root);
        }
        current = processes.get(&current)?.parent;
    }
    None
}

fn verified_roots(host: &HarnessHost) -> Vec<ProcessRoot> {
    host.process_roots()
        .into_iter()
        .filter(|root| root.identity.is_some() && identity(root.pid) == root.identity)
        .collect()
}

#[tauri::command]
pub async fn resource_processes(host: State<'_, HarnessHost>) -> Result<Vec<OwnedProcess>, String> {
    let roots = verified_roots(&host);
    if roots.is_empty() {
        return Ok(Vec::new());
    }
    crate::background_work::read(move || {
        let processes = process_snapshot()?;
        let mut owned: Vec<OwnedProcess> = processes
            .values()
            .filter_map(|process| {
                let root = owner(process.pid, &processes, &roots)?;
                Some(OwnedProcess {
                    pid: process.pid,
                    identity: identity(process.pid)?,
                    session_id: root.session_id.clone(),
                    cwd: root.cwd.clone(),
                    command: process.command.clone(),
                    cpu_percent: process.cpu,
                    memory_bytes: process.memory,
                    agent: process.pid == root.pid,
                })
            })
            .collect();
        owned.sort_by(|a, b| {
            b.cpu_percent
                .total_cmp(&a.cpu_percent)
                .then(b.memory_bytes.cmp(&a.memory_bytes))
        });
        Ok(owned)
    })
    .await?
}

fn validate_tool<'a>(
    pid: u32,
    stamp: &str,
    processes: &HashMap<u32, Process>,
    roots: &'a [ProcessRoot],
) -> Result<&'a ProcessRoot, String> {
    let root = owner(pid, processes, roots).ok_or("This process is no longer owned by MonoCode")?;
    if identity(root.pid) != root.identity {
        return Err("The owning agent has exited or changed".into());
    }
    if root.pid == pid {
        return Err("Use Stop agent for the agent process".into());
    }
    if identity(pid).as_deref() != Some(stamp) {
        return Err("This process has exited or changed; refresh the list".into());
    }
    if !live_descendant(pid, root.pid, root.identity.as_deref().unwrap_or_default()) {
        return Err("This process is no longer owned by MonoCode".into());
    }
    Ok(root)
}

// A ps snapshot is for display, not authority to signal a PID. Walk current
// kernel parent links as well, so a reused descendant PID cannot be targeted.
#[cfg(target_os = "macos")]
fn live_descendant(pid: u32, ancestor: u32, stamp: &str) -> bool {
    let mut current = pid;
    let mut seen = HashSet::new();
    while current > 1 && seen.insert(current) {
        if current == ancestor {
            return identity(ancestor).as_deref() == Some(stamp);
        }
        unsafe {
            let mut info: libc::proc_bsdinfo = std::mem::zeroed();
            let size = std::mem::size_of_val(&info) as i32;
            if libc::proc_pidinfo(
                current as i32,
                libc::PROC_PIDTBSDINFO,
                0,
                &mut info as *mut _ as *mut _,
                size,
            ) != size
            {
                return false;
            }
            current = info.pbi_ppid;
        }
    }
    false
}
#[cfg(not(target_os = "macos"))]
fn live_descendant(_pid: u32, _ancestor: u32, _stamp: &str) -> bool {
    false
}

/// Called only by the user's Stop build/tool action. Never by pressure detection.
#[tauri::command]
pub async fn resource_stop_tool(
    host: State<'_, HarnessHost>,
    pid: u32,
    identity: String,
) -> Result<(), String> {
    let roots = verified_roots(&host);
    // A user's stop request must not queue behind optional Git/index reads.
    tauri::async_runtime::spawn_blocking(move || stop_tool(pid, &identity, &roots))
        .await
        .map_err(|error| error.to_string())?
}

fn stop_tool(pid: u32, stamp: &str, roots: &[ProcessRoot]) -> Result<(), String> {
    let processes = process_snapshot()?;
    let root = validate_tool(pid, stamp, &processes, roots)?;
    let mut subtree = HashSet::from([pid]);
    loop {
        let before = subtree.len();
        for process in processes.values() {
            if subtree.contains(&process.parent)
                && owner(process.pid, &processes, roots).is_some_and(|entry| entry.pid == root.pid)
                && process.pid != root.pid
            {
                subtree.insert(process.pid);
            }
        }
        if before == subtree.len() {
            break;
        }
    }
    let targets: Vec<_> = subtree
        .into_iter()
        .filter_map(|candidate| {
            let birth = identity(candidate)?;
            if !live_descendant(candidate, pid, stamp)
                || identity(candidate).as_ref() != Some(&birth)
            {
                return None;
            }
            Some((candidate, birth))
        })
        .collect();
    #[cfg(unix)]
    for (pid, stamp) in &targets {
        if identity(*pid).as_ref() == Some(stamp) {
            unsafe {
                libc::kill(*pid as i32, libc::SIGTERM);
            }
        }
    }
    // Escalation belongs to this explicit stop request; recheck birth times.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        #[cfg(not(unix))]
        let _ = targets;
        #[cfg(unix)]
        for (pid, stamp) in targets {
            if identity(pid).as_ref() == Some(&stamp) {
                unsafe {
                    libc::kill(pid as i32, libc::SIGKILL);
                }
            }
        }
    });
    Ok(())
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn account_home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Parses UTC ctime strings like "Mon Dec  7 12:46:20 2026" or "Mon Dec 7 15:06:12 2026".
fn parse_proc_start(value: &str) -> Option<i64> {
    let mut parts = value.split_whitespace();
    let _weekday = parts.next()?;
    let month = match parts.next()? {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let day: u32 = parts.next()?.parse().ok()?;
    let clock = parts.next()?;
    let year: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1970..=9999).contains(&year) {
        return None;
    }
    if day == 0 || day > days_in_month(year, month) {
        return None;
    }
    let mut hms = clock.split(':');
    let hour: i64 = hms.next()?.parse().ok()?;
    let minute: i64 = hms.next()?.parse().ok()?;
    let second: i64 = hms.next()?.parse().ok()?;
    if hms.next().is_some() || !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0..=60).contains(&second) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3_600 + minute * 60 + second)
}

fn is_agent_command(command: &str) -> bool {
    let mut prev: Option<String> = None;
    for token in command.split_whitespace() {
        let base = token
            .rsplit('/')
            .next()
            .unwrap_or(token)
            .to_ascii_lowercase();
        let matched = match base.as_str() {
            "claude" | "codex" | "opencode" | "dsh" | "kimi" | "grok" => true,
            "agy" => prev.as_deref() != Some("--agent"),
            other if other.starts_with("grok-macos-") => other["grok-macos-".len()..]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            _ => false,
        };
        if matched {
            return true;
        }
        prev = Some(token.to_ascii_lowercase());
    }
    false
}

fn is_relay_record(obj: &serde_json::Map<String, Value>) -> bool {
    obj.contains_key("monocodeRelay")
        || obj
            .get("pidDomain")
            .and_then(Value::as_str)
            .is_some_and(|domain| domain.starts_with("relay:"))
}

fn load_mirror_copies(home: &Path) -> HashSet<PathBuf> {
    let path = home.join(".local/state/session-mirror.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashSet::new();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) else {
        return HashSet::new();
    };
    map.into_iter().map(|(key, _)| PathBuf::from(key)).collect()
}

fn record_timestamp_ms(obj: &serde_json::Map<String, Value>) -> Option<u64> {
    let raw = obj
        .get("statusUpdatedAt")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= MIN_VALID_EPOCH_MS)
        .or_else(|| {
            obj.get("updatedAt")
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite() && *value >= MIN_VALID_EPOCH_MS)
        })?;
    Some(raw as u64)
}

fn tree_rss_bytes(
    root_pid: u32,
    processes: &HashMap<u32, Process>,
    children: &HashMap<u32, Vec<u32>>,
    exclude_subtrees: &HashSet<u32>,
) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root_pid];
    let mut seen = HashSet::new();
    while let Some(pid) = stack.pop() {
        if (pid != root_pid && exclude_subtrees.contains(&pid)) || !seen.insert(pid) {
            continue;
        }
        if let Some(process) = processes.get(&pid) {
            total = total.saturating_add(process.memory);
        }
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().copied());
        }
    }
    total
}

struct RegistryEntry {
    account: String,
    name: String,
    cwd: String,
    identity: String,
    is_idle: bool,
    idle_ms: Option<u64>,
}

fn scan_idle_sessions_with<FIdent, FStart>(
    home: &Path,
    min_idle_hours: f64,
    now_ms: u64,
    processes: &HashMap<u32, Process>,
    roots: &[ProcessRoot],
    get_identity: FIdent,
    get_start_sec: FStart,
) -> Vec<IdleAgentSession>
where
    FIdent: Fn(u32) -> Option<String>,
    FStart: Fn(u32) -> Option<i64>,
{
    let min_idle_ms = if min_idle_hours <= 0.0 {
        0u64
    } else {
        (min_idle_hours * 3_600_000.0).round() as u64
    };
    let mirror_copies = load_mirror_copies(home);
    let self_pid = std::process::id();
    let mut seen_records: HashSet<(u32, String)> = HashSet::new();
    let mut by_pid: HashMap<u32, Vec<RegistryEntry>> = HashMap::new();

    for (rel_dir, account) in AGENT_REGISTRIES {
        let dir = home.join(rel_dir);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            if mirror_copies.contains(&path) {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&path) else {
                continue;
            };
            let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if is_relay_record(&obj) {
                continue;
            }
            let Some(pid_u64) = obj.get("pid").and_then(Value::as_u64) else {
                continue;
            };
            let Ok(pid) = u32::try_from(pid_u64) else {
                continue;
            };
            if pid <= 1 || pid == self_pid {
                continue;
            }
            let Some(process) = processes.get(&pid) else {
                continue;
            };
            if !is_agent_command(&process.command) {
                continue;
            }
            let Some(proc_start) = obj.get("procStart").and_then(Value::as_str) else {
                continue;
            };
            let Some(registry_epoch) = parse_proc_start(proc_start) else {
                continue;
            };
            let Some(actual_start) = get_start_sec(pid) else {
                continue;
            };
            if (actual_start - registry_epoch).abs() > 5 {
                continue;
            }
            let Some(proc_identity) = get_identity(pid) else {
                continue;
            };

            let dedup_id = obj
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or_default()
                        .to_string()
                });
            if !seen_records.insert((pid, dedup_id)) {
                continue;
            }

            let status = obj.get("status").and_then(Value::as_str).unwrap_or("?");
            let idle_ms = if status == "idle" {
                record_timestamp_ms(&obj).map(|stamp| now_ms.saturating_sub(stamp))
            } else {
                None
            };
            let is_idle = status == "idle" && idle_ms.is_some();
            by_pid.entry(pid).or_default().push(RegistryEntry {
                account: (*account).to_string(),
                name: obj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                cwd: obj
                    .get("cwd")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                identity: proc_identity,
                is_idle,
                idle_ms,
            });
        }
    }

    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for process in processes.values() {
        children.entry(process.parent).or_default().push(process.pid);
    }

    let protected_pids: HashSet<u32> = by_pid
        .iter()
        .filter(|(_, entries)| {
            entries.iter().any(|entry| !entry.is_idle)
                || entries
                    .iter()
                    .filter_map(|entry| entry.idle_ms)
                    .min()
                    .unwrap_or(0)
                    < min_idle_ms
        })
        .map(|(pid, _)| *pid)
        .collect();

    let eligible_pids: HashSet<u32> = by_pid
        .keys()
        .copied()
        .filter(|pid| !protected_pids.contains(pid) && !subtree_contains_any(*pid, &children, &protected_pids))
        .collect();

    let mut sessions = Vec::new();
    for (pid, entries) in &by_pid {
        if !eligible_pids.contains(pid) {
            continue;
        }
        let Some(rep) = entries.iter().min_by_key(|entry| entry.idle_ms.unwrap_or(0)) else {
            continue;
        };
        let idle_ms = rep.idle_ms.unwrap_or(0);
        if idle_ms < min_idle_ms {
            continue;
        }
        let matching_root = roots
            .iter()
            .find(|root| root.pid == *pid && root.identity.as_deref() == Some(rep.identity.as_str()));
        sessions.push(IdleAgentSession {
            pid: *pid,
            identity: rep.identity.clone(),
            account: rep.account.clone(),
            name: rep.name.clone(),
            cwd: rep.cwd.clone(),
            idle_ms,
            // Exclude nested reported idle sessions so each process's RSS is counted once.
            memory_bytes: tree_rss_bytes(*pid, processes, &children, &eligible_pids),
            session_count: entries.len() as u32,
            owned_by_monocode: matching_root.is_some(),
            monocode_session_id: matching_root.map(|root| root.session_id.clone()),
        });
    }

    sessions.sort_by(|a, b| {
        b.idle_ms
            .cmp(&a.idle_ms)
            .then(b.memory_bytes.cmp(&a.memory_bytes))
            .then(a.pid.cmp(&b.pid))
    });
    sessions
}

fn subtree_contains_any(
    root_pid: u32,
    children: &HashMap<u32, Vec<u32>>,
    targets: &HashSet<u32>,
) -> bool {
    if targets.is_empty() {
        return false;
    }
    let mut stack = children.get(&root_pid).cloned().unwrap_or_default();
    let mut seen = HashSet::from([root_pid]);
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        if targets.contains(&pid) {
            return true;
        }
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().copied());
        }
    }
    false
}

fn subtree_still_idle_in_registries(
    home: &Path,
    root_pid: u32,
    descendant_pids: &HashSet<u32>,
    allowed_descendant_agents: Option<&HashSet<u32>>,
    min_idle_ms: u64,
    now_ms: u64,
) -> bool {
    let mirror_copies = load_mirror_copies(home);
    let mut found_root = false;
    for (rel_dir, _) in AGENT_REGISTRIES {
        let dir = home.join(rel_dir);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            if mirror_copies.contains(&path) {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&path) else {
                continue;
            };
            let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if is_relay_record(&obj) {
                continue;
            }
            let Some(pid_u64) = obj.get("pid").and_then(Value::as_u64) else {
                continue;
            };
            let Ok(pid) = u32::try_from(pid_u64) else {
                continue;
            };
            if pid != root_pid && !descendant_pids.contains(&pid) {
                continue;
            }
            if pid == root_pid {
                found_root = true;
            } else if allowed_descendant_agents.is_some_and(|allowed| !allowed.contains(&pid)) {
                return false;
            }
            if obj.get("status").and_then(Value::as_str) != Some("idle") {
                return false;
            }
            let Some(stamp_ms) = record_timestamp_ms(&obj) else {
                return false;
            };
            if now_ms.saturating_sub(stamp_ms) < min_idle_ms {
                return false;
            }
        }
    }
    found_root
}

#[cfg(target_os = "macos")]
fn pid_has_any_registry_entry(home: &Path, pid: u32) -> bool {
    let mirror_copies = load_mirror_copies(home);
    for (rel_dir, _) in AGENT_REGISTRIES {
        let dir = home.join(rel_dir);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            if mirror_copies.contains(&path) {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&path) else {
                continue;
            };
            let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if is_relay_record(&obj) {
                continue;
            }
            if obj.get("pid").and_then(Value::as_u64) == Some(u64::from(pid)) {
                return true;
            }
        }
    }
    false
}

fn scan_idle_sessions_live(
    min_idle_hours: f64,
    roots: &[ProcessRoot],
) -> Result<Vec<IdleAgentSession>, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (min_idle_hours, roots);
        return Ok(Vec::new());
    }
    #[cfg(target_os = "macos")]
    {
        let Some(home) = account_home() else {
            return Ok(Vec::new());
        };
        let processes = process_snapshot()?;
        Ok(scan_idle_sessions_with(
            &home,
            min_idle_hours,
            now_epoch_ms(),
            &processes,
            roots,
            identity,
            process_start_sec,
        ))
    }
}

fn update_idle_summary_cache(sessions: &[IdleAgentSession]) {
    let count = sessions.len() as u32;
    let bytes = sessions
        .iter()
        .fold(0u64, |acc, session| acc.saturating_add(session.memory_bytes));
    let mut cache = IDLE_SUMMARY.lock().unwrap_or_else(|error| error.into_inner());
    cache.updated_at = Some(Instant::now());
    cache.count = count;
    cache.bytes = bytes;
    cache.refreshing = false;
}

#[cfg(target_os = "macos")]
fn cached_idle_summary() -> (Option<u32>, Option<u64>) {
    let mut cache = IDLE_SUMMARY.lock().unwrap_or_else(|error| error.into_inner());
    let stale = cache
        .updated_at
        .is_none_or(|updated| updated.elapsed() >= IDLE_SUMMARY_TTL);
    if stale && !cache.refreshing {
        cache.refreshing = true;
        std::thread::spawn(|| {
            let result = scan_idle_sessions_live(DEFAULT_IDLE_NOTICE_HOURS, &[]);
            let mut cache = IDLE_SUMMARY.lock().unwrap_or_else(|error| error.into_inner());
            if let Ok(sessions) = result {
                cache.count = sessions.len() as u32;
                cache.bytes = sessions
                    .iter()
                    .fold(0u64, |acc, session| acc.saturating_add(session.memory_bytes));
                cache.updated_at = Some(Instant::now());
            }
            cache.refreshing = false;
        });
    }
    if cache.updated_at.is_some() {
        (Some(cache.count), Some(cache.bytes))
    } else {
        (None, None)
    }
}

#[tauri::command]
pub async fn resource_idle_sessions(
    host: State<'_, HarnessHost>,
    min_idle_hours: Option<f64>,
) -> Result<Vec<IdleAgentSession>, String> {
    let hours = min_idle_hours.unwrap_or(DEFAULT_IDLE_NOTICE_HOURS);
    if !hours.is_finite() || !(0.0..10_000.0).contains(&hours) {
        return Err("Idle threshold must be between 0 and 10000 hours".into());
    }
    let roots = verified_roots(&host);
    crate::background_work::read(move || {
        let sessions = scan_idle_sessions_live(hours, &roots)?;
        if (hours - DEFAULT_IDLE_NOTICE_HOURS).abs() < 1e-6 {
            update_idle_summary_cache(&sessions);
        }
        Ok(sessions)
    })
    .await?
}

/// Called only by an explicit user click to close idle sessions. Never by pressure detection.
#[tauri::command]
pub async fn resource_close_idle_sessions(
    host: State<'_, HarnessHost>,
    min_idle_hours: f64,
    targets: Option<Vec<IdleCloseTarget>>,
) -> Result<CloseIdleResult, String> {
    if !min_idle_hours.is_finite() || !(min_idle_hours > 0.0 && min_idle_hours < 10_000.0) {
        return Err("Idle threshold must be a positive number of hours".into());
    }
    let roots = verified_roots(&host);
    tauri::async_runtime::spawn_blocking(move || {
        close_idle_sessions_live(min_idle_hours, targets, &roots)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
fn verified_descendants(
    root_pid: u32,
    root_identity: &str,
    self_pid: u32,
    processes: &HashMap<u32, Process>,
    children: &HashMap<u32, Vec<u32>>,
) -> Vec<(u32, String, u64)> {
    let mut stack = children.get(&root_pid).cloned().unwrap_or_default();
    let mut seen = HashSet::from([root_pid]);
    let mut out = Vec::new();
    while let Some(pid) = stack.pop() {
        if pid <= 1 || pid == self_pid || !seen.insert(pid) {
            continue;
        }
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().copied());
        }
        let Some(birth) = identity(pid) else {
            continue;
        };
        if !live_descendant(pid, root_pid, root_identity)
            || identity(pid).as_deref() != Some(birth.as_str())
        {
            continue;
        }
        let memory = processes.get(&pid).map_or(0, |process| process.memory);
        out.push((pid, birth, memory));
    }
    out
}

#[cfg(target_os = "macos")]
fn is_alive_identity(pid: u32, stamp: &str) -> bool {
    unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let size = std::mem::size_of_val(&info) as i32;
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            &mut info as *mut _ as *mut _,
            size,
        ) != size
        {
            return false;
        }
        // SZOMB (5) on macOS means the process has already exited and is awaiting wait().
        if info.pbi_status == 5 {
            return false;
        }
        format!("{pid}:{}:{}", info.pbi_start_tvsec, info.pbi_start_tvusec) == stamp
    }
}

#[cfg(target_os = "macos")]
fn wait_until_exited(tracked: &[(u32, String, u64)], timeout: Duration) {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let any_alive = tracked
            .iter()
            .any(|(pid, stamp, _)| is_alive_identity(*pid, stamp));
        if !any_alive {
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

#[cfg(target_os = "macos")]
fn cleanup_orphaned_descendants(
    home: &Path,
    descendants: &[(u32, String, u64)],
    seen_desc: &mut HashSet<(u32, String)>,
) -> Vec<(u32, String, u64)> {
    // Never terminate any nested registered agent (or its subtree) via parent cleanup:
    // selected nested agents are signalled as their own roots, while unselected or newly
    // spawned agents must stay untouched.
    let nested_agents: Vec<(u32, &str)> = descendants
        .iter()
        .filter(|(pid, stamp, _)| is_alive_identity(*pid, stamp) && pid_has_any_registry_entry(home, *pid))
        .map(|(pid, stamp, _)| (*pid, stamp.as_str()))
        .collect();

    let mut signalled = Vec::new();
    for (pid, stamp, memory) in descendants {
        if !seen_desc.insert((*pid, stamp.clone())) {
            continue;
        }
        if !is_alive_identity(*pid, stamp) {
            continue;
        }
        if nested_agents.iter().any(|(agent_pid, agent_stamp)| {
            *pid == *agent_pid || live_descendant(*pid, *agent_pid, agent_stamp)
        }) {
            continue;
        }
        unsafe {
            libc::kill(*pid as i32, libc::SIGTERM);
        }
        signalled.push((*pid, stamp.clone(), *memory));
    }
    signalled
}

fn close_idle_sessions_live(
    min_idle_hours: f64,
    targets: Option<Vec<IdleCloseTarget>>,
    roots: &[ProcessRoot],
) -> Result<CloseIdleResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (min_idle_hours, targets, roots);
        return Ok(CloseIdleResult {
            closed: 0,
            skipped: 0,
            freed_bytes: 0,
            errors: Vec::new(),
        });
    }
    #[cfg(target_os = "macos")]
    {
        let Some(home) = account_home() else {
            return Ok(CloseIdleResult {
                closed: 0,
                skipped: 0,
                freed_bytes: 0,
                errors: Vec::new(),
            });
        };
        let min_idle_ms = (min_idle_hours * 3_600_000.0).round() as u64;
        let processes = process_snapshot()?;
        let fresh = scan_idle_sessions_with(
            &home,
            min_idle_hours,
            now_epoch_ms(),
            &processes,
            roots,
            identity,
            process_start_sec,
        );
        let fresh_by_pid: HashMap<u32, IdleAgentSession> = fresh
            .into_iter()
            .map(|session| (session.pid, session))
            .collect();

        let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
        for process in processes.values() {
            children.entry(process.parent).or_default().push(process.pid);
        }

        let mut closed = 0u32;
        let mut skipped = 0u32;
        let mut errors = Vec::new();
        let self_pid = std::process::id();

        let has_explicit_targets = targets.is_some();
        let candidates: Vec<IdleAgentSession> = if let Some(requested) = targets {
            let mut seen_pids = HashSet::new();
            let mut list = Vec::new();
            for target in requested {
                if !seen_pids.insert(target.pid) {
                    continue;
                }
                match fresh_by_pid.get(&target.pid) {
                    Some(session) if session.identity == target.identity => {
                        list.push(session.clone());
                    }
                    _ => skipped += 1,
                }
            }
            list
        } else {
            fresh_by_pid.into_values().collect()
        };
        let selected_pids: HashSet<u32> = candidates.iter().map(|session| session.pid).collect();
        let allowed_descendant_agents = has_explicit_targets.then_some(&selected_pids);

        let mut signalled_trees: Vec<((u32, String, u64), Vec<(u32, String, u64)>)> = Vec::new();

        for candidate in candidates {
            if candidate.pid <= 1 || candidate.pid == self_pid {
                skipped += 1;
                continue;
            }
            if identity(candidate.pid).as_deref() != Some(candidate.identity.as_str()) {
                skipped += 1;
                continue;
            }
            // Capture and verify descendants before signalling the root so surviving
            // MCP servers/helpers can still be terminated even if reparented to PID 1,
            // and reject the candidate if any descendant hosts an active or unselected registered session.
            let descendants = verified_descendants(
                candidate.pid,
                &candidate.identity,
                self_pid,
                &processes,
                &children,
            );
            let descendant_pids: HashSet<u32> = descendants.iter().map(|(pid, _, _)| *pid).collect();
            if !subtree_still_idle_in_registries(
                &home,
                candidate.pid,
                &descendant_pids,
                allowed_descendant_agents,
                min_idle_ms,
                now_epoch_ms(),
            ) {
                skipped += 1;
                continue;
            }
            if identity(candidate.pid).as_deref() != Some(candidate.identity.as_str()) {
                skipped += 1;
                continue;
            }
            let root_mem = processes.get(&candidate.pid).map_or(0, |process| process.memory);
            let rc = unsafe { libc::kill(candidate.pid as i32, libc::SIGTERM) };
            if rc == 0 {
                closed += 1;
                signalled_trees.push(((candidate.pid, candidate.identity, root_mem), descendants));
            } else {
                let err = std::io::Error::last_os_error();
                skipped += 1;
                if err.raw_os_error() != Some(libc::ESRCH) {
                    errors.push(format!("PID {}: {}", candidate.pid, err));
                }
            }
        }

        if !signalled_trees.is_empty() {
            let roots_only: Vec<(u32, String, u64)> = signalled_trees
                .iter()
                .map(|(root, _)| root.clone())
                .collect();
            wait_until_exited(&roots_only, Duration::from_millis(400));

            let mut signalled_descendants: Vec<(u32, String, u64)> = Vec::new();
            let mut pending_trees: Vec<((u32, String), Vec<(u32, String, u64)>)> = Vec::new();
            let mut seen_desc = HashSet::new();
            for ((root_pid, root_stamp, _), descendants) in &signalled_trees {
                // Only clean up orphaned descendants once their owning root has actually exited.
                if is_alive_identity(*root_pid, root_stamp) {
                    if !descendants.is_empty() {
                        pending_trees.push(((*root_pid, root_stamp.clone()), descendants.clone()));
                    }
                    continue;
                }
                signalled_descendants.extend(cleanup_orphaned_descendants(
                    &home,
                    descendants,
                    &mut seen_desc,
                ));
            }
            if !signalled_descendants.is_empty() {
                wait_until_exited(&signalled_descendants, Duration::from_millis(400));
            }
            if !pending_trees.is_empty() {
                let home_bg = home.clone();
                std::thread::spawn(move || {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    let mut remaining = pending_trees;
                    let mut seen_bg = HashSet::new();
                    while !remaining.is_empty() && Instant::now() < deadline {
                        std::thread::sleep(Duration::from_millis(200));
                        let mut still_waiting = Vec::new();
                        let mut cleaned_any = false;
                        for ((root_pid, root_stamp), descendants) in remaining {
                            if is_alive_identity(root_pid, &root_stamp) {
                                still_waiting.push(((root_pid, root_stamp), descendants));
                                continue;
                            }
                            if !cleanup_orphaned_descendants(&home_bg, &descendants, &mut seen_bg)
                                .is_empty()
                            {
                                cleaned_any = true;
                            }
                        }
                        if cleaned_any {
                            let mut cache =
                                IDLE_SUMMARY.lock().unwrap_or_else(|error| error.into_inner());
                            cache.updated_at = None;
                        }
                        remaining = still_waiting;
                    }
                });
            }
        }

        let mut counted: HashSet<(u32, &str)> = HashSet::new();
        let mut freed_bytes = 0u64;
        for ((root_pid, root_stamp, root_mem), descendants) in &signalled_trees {
            if counted.insert((*root_pid, root_stamp.as_str()))
                && !is_alive_identity(*root_pid, root_stamp)
            {
                freed_bytes = freed_bytes.saturating_add(*root_mem);
            }
            for (pid, stamp, memory) in descendants {
                if counted.insert((*pid, stamp.as_str())) && !is_alive_identity(*pid, stamp) {
                    freed_bytes = freed_bytes.saturating_add(*memory);
                }
            }
        }
        let exited_roots = signalled_trees
            .iter()
            .filter(|((pid, stamp, _), _)| !is_alive_identity(*pid, stamp))
            .count() as u32;

        if closed > 0 {
            let mut cache = IDLE_SUMMARY.lock().unwrap_or_else(|error| error.into_inner());
            cache.count = cache.count.saturating_sub(exited_roots);
            cache.bytes = cache.bytes.saturating_sub(freed_bytes);
            // Force a fresh background scan after processes have had a moment to exit.
            cache.updated_at = Instant::now().checked_sub(IDLE_SUMMARY_TTL - Duration::from_secs(2));
        }

        Ok(CloseIdleResult {
            closed,
            skipped,
            freed_bytes,
            errors,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ancestry_never_includes_unrelated_or_ancestor_processes() {
        let rows = [
            "10 1 0.0 100 agent",
            "11 10 120.0 2048 cargo build",
            "12 11 100.0 4096 rustc module.rs",
            "20 1 10.0 100 unrelated",
        ];
        let processes = rows
            .iter()
            .filter_map(|row| parse_process(row))
            .map(|row| (row.pid, row))
            .collect();
        let roots = [ProcessRoot {
            session_id: "owned".into(),
            pid: 10,
            identity: Some("10:1:1".into()),
            cwd: "/worktree".into(),
        }];
        assert_eq!(owner(12, &processes, &roots).unwrap().session_id, "owned");
        assert!(owner(20, &processes, &roots).is_none());
        assert!(owner(1, &processes, &roots).is_none());
        assert!(validate_tool(10, "10:1:1", &processes, &roots).is_err());
        assert!(validate_tool(12, "stale", &processes, &roots).is_err());
    }

    #[test]
    fn proc_start_and_agent_command_parsing_handle_real_formats() {
        assert_eq!(parse_proc_start("Thu Jan  1 00:00:00 1970"), Some(0));
        assert_eq!(parse_proc_start("Mon Dec  7 12:46:20 2026"), Some(1_796_647_580));
        assert_eq!(parse_proc_start("Mon Dec 7 15:06:12 2026"), Some(1_796_655_972));
        assert_eq!(parse_proc_start("not a date"), None);
        assert_eq!(parse_proc_start("Mon Feb 29 00:00:00 2026"), None);
        assert!(is_agent_command("/opt/homebrew/bin/claude --resume abc"));
        assert!(is_agent_command("node /Users/clupa/.npm/bin/dsh --profile headless"));
        assert!(is_agent_command("/Users/clupa/.local/bin/grok-macos-aarch64"));
        assert!(is_agent_command("/Users/clupa/.local/bin/agy acp"));
        assert!(!is_agent_command("sh -c python3 agent_hook.py --agent agy pretool"));
        assert!(!is_agent_command("/bin/sleep 30"));
    }

    #[test]
    fn idle_scan_skips_mirrors_relays_zero_stamps_reused_pids_and_busy_siblings() {
        let base = std::env::temp_dir().join(format!(
            "monocode-idle-scan-test-{}",
            uuid::Uuid::new_v4()
        ));
        let main_dir = base.join(".claude/sessions");
        let cx_dir = base.join(".claude-exec/sessions");
        let codex_dir = base.join(".codex/agent-sessions");
        let state_dir = base.join(".local/state");
        std::fs::create_dir_all(&main_dir).unwrap();
        std::fs::create_dir_all(&cx_dir).unwrap();
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::create_dir_all(&state_dir).unwrap();

        let start_epoch: i64 = 1_796_647_580; // Mon Dec  7 12:46:20 2026 UTC
        let now_ms: u64 = 1_796_680_000_000;
        let eight_hours_ago_ms = now_ms - 8 * 3_600_000;
        let one_hour_ago_ms = now_ms - 3_600_000;

        // PID 101: legitimate 8h idle main Claude session (with a 2 MB child process)
        let orig_path = main_dir.join("101.json");
        let mirror_path = cx_dir.join("101.json");
        let rec_101 = serde_json::json!({
            "pid": 101,
            "sessionId": "s-101",
            "cwd": "/repo/app",
            "procStart": "Mon Dec  7 12:46:20 2026",
            "name": "app-01",
            "status": "idle",
            "statusUpdatedAt": eight_hours_ago_ms,
        });
        std::fs::write(&orig_path, rec_101.to_string()).unwrap();
        // Mirrored copy in cx must not double-count or overwrite account
        std::fs::write(&mirror_path, rec_101.to_string()).unwrap();
        let mirrors = serde_json::json!({
            mirror_path.to_string_lossy().to_string(): orig_path.to_string_lossy().to_string()
        });
        std::fs::write(state_dir.join("session-mirror.json"), mirrors.to_string()).unwrap();

        // PID 102: relay proxy must be skipped
        std::fs::write(
            main_dir.join("102.json"),
            serde_json::json!({
                "pid": 102,
                "sessionId": "s-102",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "status": "idle",
                "statusUpdatedAt": eight_hours_ago_ms,
                "monocodeRelay": true,
            })
            .to_string(),
        )
        .unwrap();

        // PID 103: missing/zero timestamp must not report 57-year idle
        std::fs::write(
            main_dir.join("103.json"),
            serde_json::json!({
                "pid": 103,
                "sessionId": "s-103",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "status": "idle",
                "statusUpdatedAt": 0,
            })
            .to_string(),
        )
        .unwrap();

        // PID 104: multi-session host where one session is idle 8h and sibling is busy -> protected!
        std::fs::write(
            codex_dir.join("104-a.json"),
            serde_json::json!({
                "pid": 104,
                "sessionId": "s-104a",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "status": "idle",
                "statusUpdatedAt": eight_hours_ago_ms,
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            codex_dir.join("104-b.json"),
            serde_json::json!({
                "pid": 104,
                "sessionId": "s-104b",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "status": "busy",
                "statusUpdatedAt": one_hour_ago_ms,
            })
            .to_string(),
        )
        .unwrap();

        // PID 105: reused PID (kernel start time differs by 100s) -> rejected!
        std::fs::write(
            main_dir.join("105.json"),
            serde_json::json!({
                "pid": 105,
                "sessionId": "s-105",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "status": "idle",
                "statusUpdatedAt": eight_hours_ago_ms,
            })
            .to_string(),
        )
        .unwrap();

        // PID 106: idle 1h only -> below 6h threshold, included at 1h threshold
        std::fs::write(
            cx_dir.join("106.json"),
            serde_json::json!({
                "pid": 106,
                "sessionId": "s-106",
                "cwd": "/repo/other",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "name": "other-06",
                "status": "idle",
                "statusUpdatedAt": one_hour_ago_ms,
            })
            .to_string(),
        )
        .unwrap();

        // PID 107: idle 8h parent whose descendant PID 1070 is a busy registered agent -> protected!
        std::fs::write(
            main_dir.join("107.json"),
            serde_json::json!({
                "pid": 107,
                "sessionId": "s-107",
                "cwd": "/repo/parent",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "name": "parent-07",
                "status": "idle",
                "statusUpdatedAt": eight_hours_ago_ms,
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            codex_dir.join("1070.json"),
            serde_json::json!({
                "pid": 1070,
                "sessionId": "s-1070",
                "cwd": "/repo/parent",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "name": "child-1070",
                "status": "busy",
                "statusUpdatedAt": one_hour_ago_ms,
            })
            .to_string(),
        )
        .unwrap();

        let rows = [
            "101 1 0.0 1000 /opt/homebrew/bin/claude",
            "1010 101 0.0 2048 node helper.js",
            "102 1 0.0 1000 /opt/homebrew/bin/claude",
            "103 1 0.0 1000 /opt/homebrew/bin/claude",
            "104 1 0.0 1000 /opt/homebrew/bin/codex",
            "105 1 0.0 1000 /opt/homebrew/bin/claude",
            "106 1 0.0 500 /opt/homebrew/bin/claude",
            "107 1 0.0 800 /opt/homebrew/bin/claude",
            "1070 107 5.0 1200 /opt/homebrew/bin/codex",
        ];
        let processes: HashMap<u32, Process> = rows
            .iter()
            .filter_map(|row| parse_process(row))
            .map(|row| (row.pid, row))
            .collect();
        let roots = [ProcessRoot {
            session_id: "mc-101".into(),
            pid: 101,
            identity: Some("101:1796647580:0".into()),
            cwd: "/repo/app".into(),
        }];

        let found_6h = scan_idle_sessions_with(
            &base,
            6.0,
            now_ms,
            &processes,
            &roots,
            |pid| Some(format!("{pid}:{start_epoch}:0")),
            |pid| Some(if pid == 105 { start_epoch + 100 } else { start_epoch }),
        );
        assert_eq!(found_6h.len(), 1);
        assert_eq!(found_6h[0].pid, 101);
        assert_eq!(found_6h[0].account, "main");
        assert_eq!(found_6h[0].memory_bytes, (1000 + 2048) * 1024);
        assert!(found_6h[0].owned_by_monocode);
        assert_eq!(found_6h[0].monocode_session_id.as_deref(), Some("mc-101"));

        let empty_desc = HashSet::new();
        assert!(subtree_still_idle_in_registries(
            &base,
            101,
            &HashSet::from([1010]),
            None,
            6 * 3_600_000,
            now_ms,
        ));
        assert!(!subtree_still_idle_in_registries(
            &base,
            104,
            &empty_desc,
            None,
            6 * 3_600_000,
            now_ms,
        ));
        assert!(!subtree_still_idle_in_registries(
            &base,
            103,
            &empty_desc,
            None,
            6 * 3_600_000,
            now_ms,
        ));
        assert!(!subtree_still_idle_in_registries(
            &base,
            107,
            &HashSet::from([1070]),
            None,
            6 * 3_600_000,
            now_ms,
        ));

        let found_1h = scan_idle_sessions_with(
            &base,
            1.0,
            now_ms,
            &processes,
            &roots,
            |pid| Some(format!("{pid}:{start_epoch}:0")),
            |pid| Some(if pid == 105 { start_epoch + 100 } else { start_epoch }),
        );
        assert_eq!(found_1h.len(), 2);
        assert_eq!(found_1h[0].pid, 101);
        assert_eq!(found_1h[1].pid, 106);
        assert_eq!(found_1h[1].account, "cx");
        assert!(!found_1h[1].owned_by_monocode);

        // Nested idle parent (108) + idle child (1080) must not double-count child RSS.
        std::fs::write(
            main_dir.join("108.json"),
            serde_json::json!({
                "pid": 108,
                "sessionId": "s-108",
                "cwd": "/repo/nested",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "name": "nested-parent",
                "status": "idle",
                "statusUpdatedAt": eight_hours_ago_ms,
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            codex_dir.join("1080.json"),
            serde_json::json!({
                "pid": 1080,
                "sessionId": "s-1080",
                "cwd": "/repo/nested",
                "procStart": "Mon Dec  7 12:46:20 2026",
                "name": "nested-child",
                "status": "idle",
                "statusUpdatedAt": eight_hours_ago_ms,
            })
            .to_string(),
        )
        .unwrap();
        let mut nested_procs = processes.clone();
        for row in [
            "108 1 0.0 900 /opt/homebrew/bin/claude",
            "1080 108 0.0 1500 /opt/homebrew/bin/codex",
            "1081 1080 0.0 500 node mcp.js",
        ] {
            let p = parse_process(row).unwrap();
            nested_procs.insert(p.pid, p);
        }
        let nested_6h = scan_idle_sessions_with(
            &base,
            6.0,
            now_ms,
            &nested_procs,
            &roots,
            |pid| Some(format!("{pid}:{start_epoch}:0")),
            |pid| Some(if pid == 105 { start_epoch + 100 } else { start_epoch }),
        );
        let p108 = nested_6h.iter().find(|s| s.pid == 108).unwrap();
        let p1080 = nested_6h.iter().find(|s| s.pid == 1080).unwrap();
        assert_eq!(p108.memory_bytes, 900 * 1024);
        assert_eq!(p1080.memory_bytes, (1500 + 500) * 1024);
        // Closing only parent 108 without selecting nested idle child 1080 must be rejected.
        let only_parent = HashSet::from([108]);
        let both_selected = HashSet::from([108, 1080]);
        assert!(!subtree_still_idle_in_registries(
            &base,
            108,
            &HashSet::from([1080, 1081]),
            Some(&only_parent),
            6 * 3_600_000,
            now_ms,
        ));
        assert!(subtree_still_idle_in_registries(
            &base,
            108,
            &HashSet::from([1080, 1081]),
            Some(&both_selected),
            6 * 3_600_000,
            now_ms,
        ));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn stopping_a_tool_preserves_its_agent_and_sibling() {
        struct Child(std::process::Child);
        impl Drop for Child {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let root_pid = std::process::id();
        let root = ProcessRoot {
            session_id: "test".into(),
            pid: root_pid,
            identity: identity(root_pid),
            cwd: "/tmp".into(),
        };
        let mut tool = Child(Command::new("/bin/sleep").arg("30").spawn().unwrap());
        let mut sibling = Child(Command::new("/bin/sleep").arg("30").spawn().unwrap());
        let pid = tool.0.id();
        let stamp = identity(pid).unwrap();
        assert!(stop_tool(pid, "stale identity", std::slice::from_ref(&root)).is_err());
        assert!(tool.0.try_wait().unwrap().is_none());
        stop_tool(pid, &stamp, std::slice::from_ref(&root)).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while tool.0.try_wait().unwrap().is_none() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(tool.0.try_wait().unwrap().is_some());
        assert!(sibling.0.try_wait().unwrap().is_none());
        assert_eq!(identity(root_pid), root.identity);
    }
}
