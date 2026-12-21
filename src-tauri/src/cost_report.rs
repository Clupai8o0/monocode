//! Read-only cost estimates. Cache individual calls, so changing the date range,
//! zone or set of live transcripts can never leave a stale aggregate behind.
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CostReport {
    pub rows: Vec<CostRow>,
    pub accounts: Vec<CostAccount>,
    pub unpriced: Vec<String>,
    pub unreadable: u32,
    pub scan: CostScan,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CostRow {
    pub date: String,
    pub account: String,
    pub harness: String,
    pub model: String,
    pub family: String,
    pub usd: Option<f64>,
    pub saved_usd: f64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub calls: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CostAccount {
    pub key: String,
    pub harness: String,
    pub label: String,
    pub dir: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CostScan {
    pub ms: u64,
    pub files_total: u32,
    pub files_read: u32,
    pub bytes_read: u64,
    pub cached: bool,
}

const SECONDS_PER_DAY: i64 = 86_400;
const DB: &str = ".local/share/opencode/opencode.db";

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year.rem_euclid(400);
    let shifted = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * shifted + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// Seconds since the epoch of `2026-10-30T22:15:04.123Z`. Only UTC stamps, as
/// the transcripts write them.
fn parse_timestamp(stamp: &str) -> Option<i64> {
    let field = |range: std::ops::Range<usize>| stamp.get(range)?.parse::<i64>().ok();
    let days = days_from_civil(field(0..4)?, field(5..7)?, field(8..10)?);
    Some(days * SECONDS_PER_DAY + field(11..13)? * 3600 + field(14..16)? * 60 + field(17..19)?)
}

fn offset_at(offsets: &[(i64, i64)], utc: i64) -> i64 {
    offsets
        .iter()
        .rev()
        .find(|(from, _)| *from <= utc)
        .or_else(|| offsets.first())
        .map_or(0, |(_, seconds)| *seconds)
}

fn period_start(now: i64, days: u32, offsets: &[(i64, i64)]) -> i64 {
    let today = (now + offset_at(offsets, now)).div_euclid(SECONDS_PER_DAY);
    let midnight = (today + 1 - i64::from(days.clamp(1, 56))) * SECONDS_PER_DAY;
    // Find the first valid instant, even when a clock change skips midnight.
    let mut start = midnight - offsets.first().map_or(0, |pair| pair.1);
    for &(from, offset) in offsets.iter().skip(1) {
        if start < from {
            break;
        }
        start = from.max(midnight - offset);
    }
    start
}

fn base_model(raw: &str) -> &str {
    match raw.rsplit_once('-') {
        Some((model, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => model,
        _ => raw,
    }
}

fn price(model: &str) -> Option<(f64, f64, f64)> {
    Some(match model {
        "claude-fable-5-2" => (8., 40., 0.20),
        "claude-fable-5-1" => (10., 50., 0.25),
        "claude-fable-5" => (10., 50., 1.),
        "claude-opus-5-5" => (4., 20., 0.20),
        "claude-opus-5" | "claude-opus-4-8" | "claude-opus-4-7" | "claude-opus-4-6" => {
            (5., 25., 0.5)
        }
        "claude-sonnet-5-5" => (2., 10., 0.10),
        "claude-sonnet-5" => (2., 10., 0.2),
        "claude-sonnet-4-6" => (3., 15., 0.3),
        "claude-haiku-5-5" => (0.1, 0.5, 0.01),
        "claude-haiku-4-5" => (1., 5., 0.1),
        _ => return None,
    })
}

#[derive(Hash, PartialEq, Eq)]
enum Id {
    Claude(String),
    Codex(String, u64),
    OpenCode(String),
}

struct Call {
    id: Id,
    utc: i64,
    model: String,
    input: u64,
    output: u64,
    read: u64,
    write: u64,
    usd: Option<f64>,
    saved: f64,
}

fn count(v: &Value) -> u64 {
    v.as_u64().unwrap_or_default()
}

fn claude(event: &Value) -> Option<Call> {
    let msg = &event["message"];
    let usage = &msg["usage"];
    let model = base_model(msg["model"].as_str().unwrap_or("unknown"));
    if event["type"] != "assistant" || !usage.is_object() || model == "<synthetic>" {
        return None;
    }
    let id = msg["id"].as_str().or_else(|| event["uuid"].as_str())?;
    let utc = parse_timestamp(event["timestamp"].as_str()?)?;
    let input = count(&usage["input_tokens"]);
    let output = count(&usage["output_tokens"]);
    let read = count(&usage["cache_read_input_tokens"]);
    let creation = &usage["cache_creation"];
    let hour = count(&creation["ephemeral_1h_input_tokens"]);
    let short = creation["ephemeral_5m_input_tokens"]
        .as_u64()
        .unwrap_or_else(|| count(&usage["cache_creation_input_tokens"]).saturating_sub(hour));
    let write = short + hour;
    let scale = if model == "claude-haiku-5-5" && input + read + write > 100_000 {
        5.
    } else {
        1.
    };
    let mut saved = 0.;
    let usd = price(model).map(|(i, o, r)| {
        saved = read as f64 * (i - r) * scale / 1e6;
        let prompt = input as f64 + short as f64 * 1.25 + hour as f64 * 2.;
        (prompt * i + output as f64 * o + read as f64 * r) * scale / 1e6
    });
    Some(Call {
        id: Id::Claude(id.into()),
        utc,
        model: model.into(),
        input,
        output,
        read,
        write,
        usd,
        saved,
    })
}

fn tail_before(file: &mut File, offset: u64) -> io::Result<Vec<u8>> {
    let start = offset.saturating_sub(64);
    file.seek(SeekFrom::Start(start))?;
    let mut tail = Vec::new();
    file.take(offset - start).read_to_end(&mut tail)?;
    Ok(tail)
}

#[derive(Default)]
struct Codex {
    model: Option<String>,
    /// The last event, so an exact repeat in the same file is skipped.
    last: Option<(String, u64)>,
    // Running total, input (including cached), output, cached.
    previous: [u64; 4],
}

impl Codex {
    fn parse(&mut self, event: &Value) -> Option<Call> {
        let payload = &event["payload"];
        if event["type"] == "turn_context" {
            if let Some(model) = payload["model"].as_str() {
                self.model = Some(base_model(model).into());
            }
            return None;
        }
        if event["type"] != "event_msg" || payload["type"] != "token_count" {
            return None;
        }
        let timestamp = event["timestamp"].as_str()?;
        let utc = parse_timestamp(timestamp)?;
        let u = &payload["info"]["total_token_usage"];
        let total = u["total_tokens"].as_u64()?;
        let id = (timestamp.to_string(), total);
        if self.last.as_ref() == Some(&id) {
            return None;
        }
        self.last = Some(id);
        let current = [
            total,
            count(&u["input_tokens"]),
            count(&u["output_tokens"]),
            count(&u["cached_input_tokens"]),
        ];
        let mut prev = std::mem::replace(&mut self.previous, current);
        if total < prev[0] {
            prev = [0; 4];
        }
        let delta = |i: usize| current[i].saturating_sub(prev[i]);
        let read = delta(3);
        let input = delta(1).saturating_sub(read);
        let output = delta(2);
        // A repeated total is kept as an empty call: it still wins the dedupe
        // against a fork that reports the same event as its full running total.
        Some(Call {
            id: Id::Codex(timestamp.into(), total),
            utc,
            model: self.model.clone().unwrap_or_else(|| "unknown".into()),
            input,
            output,
            read,
            write: 0,
            usd: None,
            saved: 0.,
        })
    }
}

#[derive(Default)]
struct Log {
    offset: u64,
    calls: Vec<Call>,
    codex: Codex,
    /// The bytes just before `offset`, to spot a file rewritten in place.
    tail: Vec<u8>,
}

impl Log {
    fn read(&mut self, path: &Path, len: u64, claude_log: bool) -> io::Result<u64> {
        let mut file = File::open(path)?;
        if self.offset > 0 && tail_before(&mut file, self.offset)? != self.tail {
            // Rewritten in place (truncated, then grown): start over.
            *self = Log::default();
        }
        file.seek(SeekFrom::Start(self.offset))?;
        // Stop at the stat snapshot, even if the agent is still writing.
        let bytes = len - self.offset;
        let mut reader = BufReader::with_capacity(65536, file.take(bytes));
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let n = reader.read_until(b'\n', &mut buf)?;
            if n == 0 {
                break;
            }
            let terminated = buf.ends_with(b"\n");
            if terminated {
                self.offset += n as u64;
            }
            let Ok(line) = std::str::from_utf8(&buf) else {
                continue;
            };
            let relevant = if claude_log {
                line.contains("\"usage\"") && line.contains("\"assistant\"")
            } else {
                line.contains("\"turn_context\"") || line.contains("\"token_count\"")
            };
            if relevant {
                if let Ok(event) = serde_json::from_str(line) {
                    // Accept a complete final JSON object without a newline,
                    // but replay a partial object on the next append.
                    if !terminated {
                        self.offset += n as u64;
                    }
                    self.calls.extend(if claude_log {
                        claude(&event)
                    } else {
                        self.codex.parse(&event)
                    });
                }
            }
        }
        let unread = reader.into_inner().limit();
        self.tail = tail_before(&mut File::open(path)?, self.offset)?;
        Ok(bytes - unread)
    }

    fn query(&mut self, path: &Path, since: i64) -> rusqlite::Result<u64> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(Duration::from_millis(200))?;
        let mut stmt =
            db.prepare("SELECT id, time_created, data FROM message WHERE time_created >= ?")?;
        let mut rows = stmt.query([since * 1000])?;
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            let data: String = row.get(2)?;
            bytes += data.len() as u64;
            let Ok(msg) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            let tokens = &msg["tokens"];
            if msg["role"] != "assistant" || !tokens.is_object() {
                continue;
            }
            self.calls.push(Call {
                id: Id::OpenCode(row.get(0)?),
                utc: row.get::<_, i64>(1)? / 1000,
                model: base_model(msg["modelID"].as_str().unwrap_or("unknown")).into(),
                input: count(&tokens["input"]),
                output: count(&tokens["output"]),
                read: count(&tokens["cache"]["read"]),
                write: count(&tokens["cache"]["write"]),
                usd: msg["cost"].as_f64().filter(|cost| *cost > 0.),
                saved: 0.,
            });
        }
        Ok(bytes)
    }
}

#[derive(PartialEq)]
struct Stamp {
    len: u64,
    modified: SystemTime,
    wal: Option<SystemTime>,
    /// Device and inode: a file swapped in by rename is a new file, even if longer.
    file: (u64, u64),
}

#[cfg(unix)]
fn identity(meta: &fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}

#[cfg(not(unix))]
fn identity(_meta: &fs::Metadata) -> (u64, u64) {
    (0, 0)
}

struct Entry {
    account: usize,
    stamp: Stamp,
    since: i64,
    log: Log,
}

#[derive(Default)]
struct CostCache {
    files: BTreeMap<PathBuf, Entry>,
}

fn available<T>(result: io::Result<T>, unreadable: &mut u32) -> Option<T> {
    result
        .map_err(|err| {
            if err.kind() != io::ErrorKind::NotFound {
                *unreadable += 1;
            }
        })
        .ok()
}

fn children(path: &Path, unreadable: &mut u32) -> Vec<PathBuf> {
    available(fs::read_dir(path), unreadable)
        .into_iter()
        .flatten()
        .filter_map(|e| available(e, unreadable).map(|e| e.path()))
        .collect()
}

fn transcripts(
    path: PathBuf,
    since: SystemTime,
    unreadable: &mut u32,
    files: &mut Vec<(PathBuf, Stamp)>,
) {
    let Some(meta) = available(fs::symlink_metadata(&path), unreadable) else {
        return;
    };
    if meta.is_dir() {
        for child in children(&path, unreadable) {
            transcripts(child, since, unreadable, files);
        }
    } else if meta.is_file() && path.extension().is_some_and(|ext| ext == "jsonl") {
        if let Some(modified) = available(meta.modified(), unreadable).filter(|t| *t >= since) {
            let stamp = Stamp {
                len: meta.len(),
                modified,
                wal: None,
                file: identity(&meta),
            };
            files.push((path, stamp));
        }
    }
}

fn discover(
    home: &Path,
    app_data: &Path,
    since: i64,
    report: &mut CostReport,
) -> Vec<(PathBuf, Entry)> {
    let cutoff = UNIX_EPOCH + Duration::from_secs(since.max(0) as u64);
    let mut seen = HashSet::new();
    let mut keys = HashSet::new();
    let mut found = Vec::new();
    let errors = &mut report.unreadable;
    for (harness, defaults, dirs) in [
        (
            "claude",
            &[(".claude", "main"), (".claude-exec", "cx")][..],
            &["projects"][..],
        ),
        (
            "codex",
            &[
                (".codex", "codex"),
                (".codex-plus", "codex-plus"),
                (".codex-3", "codex-3"),
            ],
            &["sessions", "archived_sessions"],
        ),
        ("opencode", &[(DB, "opencode")], &[]),
    ] {
        let mut roots: Vec<_> = defaults
            .iter()
            .map(|(dir, label)| (home.join(dir), label.to_string()))
            .collect();
        if !dirs.is_empty() {
            let mut extra = children(&app_data.join("provider-accounts").join(harness), errors);
            extra.sort();
            for path in extra {
                let label = path.file_name().unwrap().to_string_lossy().into_owned();
                roots.push((path, label));
            }
        }
        for (path, label) in roots {
            let Some(root) = available(fs::canonicalize(&path), errors) else {
                continue;
            };
            let Some(meta) = available(fs::metadata(&root), errors) else {
                continue;
            };
            let db = harness == "opencode";
            if (db && !meta.is_file()) || (!db && !meta.is_dir()) || !seen.insert(root.clone()) {
                continue;
            }
            let account = report.accounts.len();
            // Two different folders can share a name (a provider account called "main").
            let mut key = format!("{harness}:{label}");
            for n in 2.. {
                if keys.insert(key.clone()) {
                    break;
                }
                key = format!("{harness}:{label}-{n}");
            }
            report.accounts.push(CostAccount {
                key,
                harness: harness.into(),
                label,
                dir: path.strip_prefix(home).map_or_else(
                    |_| path.display().to_string(),
                    |rest| format!("~/{}", rest.display()),
                ),
            });
            let mut files = Vec::new();
            if db {
                let Some(modified) = available(meta.modified(), errors) else {
                    continue;
                };
                let mut wal_path = root.as_os_str().to_owned();
                wal_path.push("-wal");
                let wal = available(fs::metadata(wal_path).and_then(|m| m.modified()), errors);
                let stamp = Stamp {
                    len: meta.len(),
                    modified,
                    wal,
                    file: identity(&meta),
                };
                files.push((root, stamp));
            } else {
                for dir in dirs {
                    transcripts(root.join(dir), cutoff, errors, &mut files);
                }
            }
            for (path, stamp) in files {
                let log = Log::default();
                let entry = Entry {
                    account,
                    stamp,
                    since,
                    log,
                };
                found.push((path, entry));
            }
        }
    }
    found
}

fn refresh(cache: &mut CostCache, files: Vec<(PathBuf, Entry)>, report: &mut CostReport) {
    let mut old = std::mem::take(&mut cache.files);
    let mut pending = Vec::new();
    report.scan.files_total = files.len() as u32;
    for (path, mut entry) in files {
        let harness = report.accounts[entry.account].harness.as_str();
        let db = harness == "opencode";
        if let Some(mut previous) = old.remove(&path) {
            // A wider period needs older SQLite rows. Logs always retain their
            // entire history, including the baseline for the first Codex delta.
            if previous.stamp == entry.stamp && (!db || previous.since <= entry.since) {
                previous.account = entry.account;
                cache.files.insert(path, previous);
                continue;
            }
            if !db
                && entry.stamp.file == previous.stamp.file
                && entry.stamp.len > previous.stamp.len
                && entry.stamp.modified >= previous.stamp.modified
            {
                entry.log = previous.log;
            }
        }
        pending.push((path, entry, harness));
    }
    let workers = pending.len().min(8);
    let queue = Mutex::new(pending.into_iter());
    let results = Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                for (path, mut entry, harness) in
                    std::iter::from_fn(|| queue.lock().unwrap().next())
                {
                    let bytes = match harness {
                        "opencode" => entry.log.query(&path, entry.since).ok(),
                        _ => entry
                            .log
                            .read(&path, entry.stamp.len, harness == "claude")
                            .ok(),
                    };
                    results.lock().unwrap().push((path, entry, bytes));
                }
            });
        }
    });
    for (path, entry, bytes) in results.into_inner().unwrap() {
        if let Some(bytes) = bytes {
            report.scan.files_read += 1;
            report.scan.bytes_read += bytes;
            cache.files.insert(path, entry);
        } else {
            report.unreadable += 1;
        }
    }
    report.scan.cached = workers == 0 && report.scan.files_total > 0;
}

fn aggregate(cache: &CostCache, since: i64, offsets: &[(i64, i64)], report: &mut CostReport) {
    // A fork starting mid-session can report the full running total on its
    // first event. The smaller delta has the more complete preceding history.
    let rank = |c: &Call| {
        let delta = c.input as u128 + c.read as u128 + c.output as u128;
        (delta, c.model == "unknown")
    };
    let mut unique = HashMap::new();
    for file in cache.files.values() {
        for call in &file.log.calls {
            if call.utc >= since {
                let best = unique.entry(&call.id).or_insert((file.account, call));
                let replace = match call.id {
                    Id::Claude(_) => call.output > best.1.output,
                    Id::Codex(..) => rank(call) < rank(best.1),
                    Id::OpenCode(_) => false,
                };
                if replace {
                    *best = (file.account, call);
                }
            }
        }
    }
    let mut rows = HashMap::new();
    let mut unpriced = BTreeSet::new();
    for (index, call) in unique.into_values() {
        if matches!(call.id, Id::Codex(..)) && call.input + call.output + call.read == 0 {
            continue;
        }
        let account = &report.accounts[index];
        let model = call.model.as_str();
        let day = (call.utc + offset_at(offsets, call.utc)).div_euclid(SECONDS_PER_DAY);
        // Priced and plan calls never share a row, so plan tokens stay visible.
        let priced = call.usd.is_some();
        let row = rows.entry((day, index, model, priced)).or_insert_with(|| {
            let (y, m, d) = civil_from_days(day);
            let family = if account.harness == "codex" {
                "gpt"
            } else {
                ["fable", "opus", "sonnet", "haiku", "gpt"]
                    .into_iter()
                    .find(|name| model.contains(name))
                    .unwrap_or("other")
            };
            CostRow {
                date: format!("{y:04}-{m:02}-{d:02}"),
                account: account.key.clone(),
                harness: account.harness.clone(),
                model: model.into(),
                family: family.into(),
                ..CostRow::default()
            }
        });
        if let Some(usd) = call.usd {
            *row.usd.get_or_insert(0.) += usd;
        } else if account.harness == "claude" {
            unpriced.insert(model);
        }
        row.saved_usd += call.saved;
        row.input_tokens += call.input;
        row.output_tokens += call.output;
        row.cache_read_tokens += call.read;
        row.cache_write_tokens += call.write;
        row.calls += 1;
    }
    report.rows = rows.into_values().collect();
    report.unpriced = unpriced.into_iter().map(String::from).collect();
}

fn build(
    cache: &mut CostCache,
    home: &Path,
    app_data: &Path,
    now: i64,
    days: u32,
    offsets: &[(i64, i64)],
) -> CostReport {
    let started = Instant::now();
    let since = period_start(now, days, offsets);
    let mut report = CostReport::default();
    let files = discover(home, app_data, since, &mut report);
    refresh(cache, files, &mut report);
    aggregate(cache, since, offsets, &mut report);
    report.scan.ms = started.elapsed().as_millis() as u64;
    report
}

fn now_seconds() -> i64 {
    UNIX_EPOCH.elapsed().unwrap_or_default().as_secs() as i64
}

#[tauri::command(async)]
pub fn cost_report(
    app: tauri::AppHandle,
    days: u32,
    offsets: Vec<(i64, i64)>,
) -> Result<CostReport, String> {
    static CACHE: LazyLock<Mutex<CostCache>> = LazyLock::new(Default::default);
    let started = Instant::now();
    let home = std::env::var_os("MONOCODE_COST_HOME")
        .map(PathBuf::from)
        .or_else(|| crate::dirs_home().map(PathBuf::from))
        .ok_or("No home folder")?;
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut cache = CACHE.lock().map_err(|_| "Cost cache unavailable")?;
    let mut report = build(&mut cache, &home, &app_data, now_seconds(), days, &offsets);
    report.scan.ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;
    use tempfile::TempDir;

    const WHEN: &str = "2024-10-07T01:02:03.123Z";
    const MAIN: &str = ".claude/projects/p/a.jsonl";
    const OPUS: &str = "claude-opus-5-5";

    fn home() -> TempDir {
        tempfile::Builder::new()
            .prefix(&uuid::Uuid::new_v4().to_string())
            .tempdir_in(std::env::temp_dir())
            .unwrap()
    }

    fn put(home: &TempDir, path: &str, lines: &str) -> PathBuf {
        let file = home.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, lines).unwrap();
        file
    }

    fn line(id: &str, model: &str, usage: Value) -> String {
        let message = json!({"id":id,"model":model,"usage":usage});
        json!({"type":"assistant","timestamp":WHEN,"message":message}).to_string() + "\n"
    }

    fn scan(h: &TempDir, cache: &mut CostCache) -> CostReport {
        let now = parse_timestamp(WHEN).unwrap();
        build(cache, h.path(), h.path(), now, 7, &[])
    }

    #[test]
    fn prices_all_tokens_and_keeps_the_fullest_copy() {
        let h = home();
        let full = line(
            "a",
            "claude-opus-5-5-20241001",
            json!({
                "input_tokens":1000000,"output_tokens":1000000,"cache_read_input_tokens":1000000,
                "cache_creation":{"ephemeral_5m_input_tokens":1000000,"ephemeral_1h_input_tokens":1000000}
            }),
        );
        let part = line("a", OPUS, json!({"output_tokens":10}));
        put(&h, MAIN, &(part.clone() + &part));
        put(&h, ".claude/projects/p/subagents/b.jsonl", full.trim_end());
        let r = scan(&h, &mut CostCache::default());
        assert_eq!(r.rows.len(), 1);
        let row = &r.rows[0];
        assert_eq!(
            (row.calls, row.model.as_str(), row.cache_write_tokens),
            (1, OPUS, 2000000)
        );
        assert_eq!(row.usd, Some(37.2));
        assert_eq!(row.saved_usd, 3.8);
    }

    #[test]
    fn tier_unknown_and_skipped_events() {
        let h = home();
        let usage = json!({"input_tokens":100000,"cache_creation_input_tokens":1});
        let lines = line("a", "claude-haiku-5-5", usage)
            + &line("b", "new-model", json!({"output_tokens":4}))
            + &line("c", "<synthetic>", json!({}))
            + &line("d", OPUS, json!({})).replace("2024-10-07", "2024-09-30");
        put(&h, MAIN, &lines);
        let r = scan(&h, &mut CostCache::default());
        assert_eq!(r.unpriced, ["new-model"]);
        assert_eq!(r.rows.len(), 2);
        let plan = r.rows.iter().find(|r| r.usd.is_none()).unwrap();
        assert_eq!(plan.output_tokens, 4);
        let cost = r.rows.iter().find_map(|r| r.usd).unwrap();
        assert!((cost - 0.050000625).abs() < 1e-10);
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[test]
    fn home_login_wins_and_transcript_links_are_skipped() {
        use std::os::unix::fs::symlink;
        let h = home();
        let provider = h.path().join("provider-accounts/claude");
        fs::create_dir_all(provider.join("empty")).unwrap();
        let entry = line("a", OPUS, json!({}));
        let file = put(&h, ".claude-exec/projects/a.jsonl", &entry);
        symlink(h.path().join(".claude-exec"), provider.join("alias")).unwrap();
        symlink(&file, file.with_file_name("link.jsonl")).unwrap();
        let r = scan(&h, &mut CostCache::default());
        assert_eq!(r.accounts.len(), 2);
        assert_eq!(r.accounts[0].dir, "~/.claude-exec");
        assert_eq!(r.rows[0].account, "claude:cx");
        assert_eq!((r.scan.files_total, r.unreadable), (1, 0));
    }

    #[test]
    fn append_partial_line_truncate_and_remove() {
        let h = home();
        let mut cache = CostCache::default();
        let first = line("a", OPUS, json!({"output_tokens":1}));
        let next = line("b", OPUS, json!({"output_tokens":9}));
        let path = put(&h, MAIN, &first);
        put(&h, ".claude/projects/p/empty.jsonl", "");
        assert_eq!(scan(&h, &mut cache).scan.files_read, 2);
        assert!(scan(&h, &mut cache).scan.cached);
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(next.as_bytes()).unwrap();
        let r = scan(&h, &mut cache);
        assert_eq!(
            (r.scan.files_read, r.scan.bytes_read),
            (1, next.len() as u64)
        );
        assert_eq!(r.rows[0].output_tokens, 10);
        let third = line("c", OPUS, json!({"output_tokens":9}));
        file.write_all(&third.as_bytes()[..20]).unwrap();
        assert_eq!(scan(&h, &mut cache).rows[0].calls, 2);
        file.write_all(&third.as_bytes()[20..]).unwrap();
        assert_eq!(scan(&h, &mut cache).rows[0].calls, 3);
        drop(file);
        put(&h, MAIN, &first);
        assert_eq!(scan(&h, &mut cache).rows[0].output_tokens, 1);
        // A longer file swapped in by rename is read from the start.
        let swap = h.path().join(".claude/projects/p/swap.tmp");
        fs::write(&swap, format!("{next}{third}")).unwrap();
        fs::rename(&swap, &path).unwrap();
        let r = scan(&h, &mut cache);
        assert_eq!((r.rows[0].calls, r.rows[0].output_tokens), (2, 18));
        // Truncated and rewritten in place, longer than before.
        let mut file = fs::OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&path)
            .unwrap();
        file.write_all(format!("{third}{first}{next}").as_bytes())
            .unwrap();
        drop(file);
        let r = scan(&h, &mut cache);
        assert_eq!((r.rows[0].calls, r.rows[0].output_tokens), (3, 19));
        fs::remove_file(path).unwrap();
        assert!(scan(&h, &mut cache).rows.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn same_label_in_two_folders_gets_two_keys() {
        let h = home();
        put(&h, MAIN, &line("a", OPUS, json!({"output_tokens":1})));
        let other = h.path().join("elsewhere");
        let app = h.path().join("app");
        let link = app.join("provider-accounts/claude/main");
        fs::create_dir_all(other.join("projects/p")).unwrap();
        fs::write(
            other.join("projects/p/b.jsonl"),
            line("b", OPUS, json!({"output_tokens":2})),
        )
        .unwrap();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&other, &link).unwrap();
        let r = build(
            &mut CostCache::default(),
            h.path(),
            &app,
            parse_timestamp(WHEN).unwrap(),
            7,
            &[],
        );
        let keys: Vec<_> = r.accounts.iter().map(|a| a.key.as_str()).collect();
        assert_eq!(keys, ["claude:main", "claude:main-2"]);
        assert_eq!(r.rows.len(), 2);
    }

    #[test]
    fn codex_forks_deltas_and_reset_across_appends() {
        let h = home();
        let mut cache = CostCache::default();
        let event = |n: i32| {
            json!({"type":"event_msg","timestamp":WHEN,
            "payload":{"type":"token_count","info":{"total_token_usage":{
                "input_tokens":10*n,"cached_input_tokens":4*n,"output_tokens":5*n,"total_tokens":15*n
            }}}}).to_string()+"\n"
        };
        let start = json!({"type":"turn_context","payload":{"model":"gpt-6.3-astra"}}).to_string()
            + "\n"
            + &event(2);
        let path = put(&h, ".codex/sessions/p/a.jsonl", &start);
        put(&h, ".codex/archived_sessions/b.jsonl", &start);
        assert_eq!(scan(&h, &mut cache).rows[0].calls, 1);
        fs::OpenOptions::new()
            .append(true)
            .open(path)
            .unwrap()
            .write_all((event(5) + &event(1)).as_bytes())
            .unwrap();
        put(&h, ".codex/archived_sessions/partial.jsonl", &event(5));
        let r = scan(&h, &mut cache);
        assert_eq!(r.rows.len(), 1);
        let row = &r.rows[0];
        assert_eq!(row.model, "gpt-6.3-astra");
        assert_eq!(row.calls, 3);
        assert_eq!(row.input_tokens, 36);
        assert_eq!(row.output_tokens, 30);
        assert_eq!(row.cache_read_tokens, 24);
        assert_eq!(row.usd, None);
    }

    #[test]
    fn codex_fork_at_a_repeated_total_is_not_counted_twice() {
        let h = home();
        let at = |stamp: &str, n: u64| {
            json!({"type":"event_msg","timestamp":stamp,
            "payload":{"type":"token_count","info":{"total_token_usage":{
                "input_tokens":10*n,"cached_input_tokens":0,"output_tokens":5*n,"total_tokens":15*n
            }}}})
            .to_string()
                + "\n"
        };
        let (t1, t2) = ("2024-10-07T01:00:00Z", "2024-10-07T01:05:00Z");
        // The session repeats its total at t2; a fork starts at that event.
        put(&h, ".codex/sessions/p/a.jsonl", &(at(t1, 2) + &at(t2, 2)));
        put(&h, ".codex/sessions/p/b.jsonl", &at(t2, 2));
        let r = scan(&h, &mut CostCache::default());
        assert_eq!(r.rows.len(), 1);
        assert_eq!((r.rows[0].calls, r.rows[0].input_tokens), (1, 20));
    }

    #[test]
    fn codex_exact_repeat_in_one_file_keeps_its_usage() {
        let h = home();
        let event = json!({"type":"event_msg","timestamp":WHEN,
        "payload":{"type":"token_count","info":{"total_token_usage":{
            "input_tokens":20,"cached_input_tokens":0,"output_tokens":10,"total_tokens":30
        }}}})
        .to_string()
            + "\n";
        put(&h, ".codex/sessions/p/a.jsonl", &(event.clone() + &event));
        let r = scan(&h, &mut CostCache::default());
        assert_eq!((r.rows[0].calls, r.rows[0].input_tokens), (1, 20));
    }

    #[test]
    fn opencode_mixed_cost_and_plan() {
        let h = home();
        let mut cache = CostCache::default();
        let db = Connection::open(put(&h, DB, "")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE message(id TEXT, time_created INTEGER, data TEXT)").unwrap();
        let add = |id: &str, model: &str, cost: f64| {
            let msg = json!({"role":"assistant","modelID":model,"cost":cost,
                "tokens":{"input":2,"output":3,"cache":{"read":4,"write":5}}});
            db.execute(
                "INSERT INTO message VALUES (?,?,?)",
                rusqlite::params![id, parse_timestamp(WHEN).unwrap() * 1000, msg.to_string()],
            )
            .unwrap();
        };
        add("a", "mix", 0.);
        add("b", "plan", 0.);
        assert!(scan(&h, &mut cache).rows.iter().all(|r| r.usd.is_none()));
        assert_eq!(scan(&h, &mut cache).scan.files_read, 0);
        add("c", "mix", 1.25);
        let r = scan(&h, &mut cache);
        let rows: Vec<_> = r.rows.iter().filter(|r| r.model == "mix").collect();
        assert_eq!(rows.len(), 2);
        let priced = rows.iter().find(|r| r.usd.is_some()).unwrap();
        let plan = rows.iter().find(|r| r.usd.is_none()).unwrap();
        assert_eq!(
            (priced.usd, priced.calls, priced.cache_write_tokens),
            (Some(1.25), 1, 5)
        );
        assert_eq!((plan.calls, plan.output_tokens), (1, 3));
        assert_eq!(r.rows.iter().find(|r| r.model == "plan").unwrap().usd, None);
    }

    #[test]
    fn local_dates_and_midnight_across_dst() {
        let h = home();
        let offsets = [
            (0, 36000),
            (parse_timestamp("2024-10-05T16:00:00Z").unwrap(), 39600),
        ];
        let stamp = |id, at: &str| line(id, OPUS, json!({})).replace(WHEN, at);
        let lines = stamp("a", "2024-10-05T13:30:00Z") + &stamp("b", "2024-10-06T13:30:00Z");
        put(&h, MAIN, &lines);
        let mut cache = CostCache::default();
        let now = parse_timestamp(WHEN).unwrap();
        let jump = days_from_civil(2024, 10, 6) * SECONDS_PER_DAY + 14400;
        assert_eq!(
            period_start(jump + 1, 1, &[(0, -14400), (jump, -10800)]),
            jump
        );
        let mut report = |days| build(&mut cache, h.path(), h.path(), now, days, &offsets);
        assert_eq!(report(2).rows.len(), 1);
        let r = report(3);
        assert!(r.scan.cached);
        assert_eq!(r.rows.len(), 2);
        assert!(r.rows.iter().any(|r| r.date == "2024-10-05"));
        assert!(r.rows.iter().any(|r| r.date == "2024-10-07"));
    }

    #[test]
    #[ignore]
    fn real_home_scan_speed() {
        let home = PathBuf::from(crate::dirs_home().unwrap());
        let data = home.join("Library/Application Support/com.monocode.next");
        let mut cache = CostCache::default();
        let mut run = || build(&mut cache, &home, &data, now_seconds(), 7, &[]).scan;
        let first = run();
        let next = run();
        println!(
            "first-scan {} ms ({} files, {} bytes), rescan {} ms ({} files, {} bytes)",
            first.ms, first.files_read, first.bytes_read, next.ms, next.files_read, next.bytes_read
        );
        assert!(next.ms < 2000);
    }
}
