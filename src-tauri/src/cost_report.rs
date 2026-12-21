//! Read-only cost estimates. Cache individual calls, so changing the date range,
//! zone or set of live transcripts can never leave a stale aggregate behind.
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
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
/// Real files are a few KB: this bounds memory when one is damaged.
const MAX_GROK_BYTES: u64 = 1024 * 1024;
/// The largest real call is 18 MB.
const MAX_ROW_BYTES: u64 = 64 * 1024 * 1024;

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
    let within = |range, valid: std::ops::RangeInclusive<i64>| {
        field(range).filter(|value| valid.contains(value))
    };
    let days = days_from_civil(field(0..4)?, within(5..7, 1..=12)?, within(8..10, 1..=31)?);
    let time = within(11..13, 0..=23)? * 3600 + within(14..16, 0..=59)? * 60;
    Some(days * SECONDS_PER_DAY + time + within(17..19, 0..=60)?)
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
    Grok(String, u64, String),
    Antigravity(String),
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

    fn query(&mut self, db: &Connection, since: i64) -> rusqlite::Result<u64> {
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
            let call = Call {
                id: Id::OpenCode(row.get(0)?),
                utc: row.get::<_, i64>(1)? / 1000,
                model: base_model(msg["modelID"].as_str().unwrap_or("unknown")).into(),
                input: count(&tokens["input"]),
                output: count(&tokens["output"]).saturating_add(count(&tokens["reasoning"])),
                read: count(&tokens["cache"]["read"]),
                write: count(&tokens["cache"]["write"]),
                usd: msg["cost"].as_f64().filter(|cost| *cost > 0.),
                saved: 0.,
            };
            // A failed request is logged with no tokens and no cost: nothing was spent.
            if call.usd.is_some() || [call.input, call.output, call.read, call.write] != [0; 4] {
                self.calls.push(call);
            }
        }
        Ok(bytes)
    }
}

#[derive(Deserialize)]
struct GrokUsage {
    turns: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrokTurn {
    ended_at: Option<String>,
    total_tokens: u64,
    model_usage: Option<HashMap<String, GrokTokens>>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct GrokTokens {
    input_tokens: u64,
    cached_read_tokens: u64,
    cache_creation_tokens: u64,
    output_tokens: u64,
}

fn grok(path: &Path, len: u64, calls: &mut Vec<Call>) -> Option<u64> {
    if len > MAX_GROK_BYTES {
        return None;
    }
    // A concurrent rewrite can grow past the size observed during discovery.
    let mut data = Vec::with_capacity(len as usize);
    File::open(path)
        .ok()?
        .take(len + 1)
        .read_to_end(&mut data)
        .ok()?;
    if data.len() as u64 != len {
        return None;
    }
    let usage: GrokUsage = serde_json::from_slice(&data).ok()?;
    // One malformed turn must not lose the others.
    let turns = usage.turns.into_iter();
    for turn in turns.filter_map(|turn| serde_json::from_value::<GrokTurn>(turn).ok()) {
        let (Some(ended), Some(models)) = (turn.ended_at, turn.model_usage) else {
            continue;
        };
        // The stamp is kept once per model, so an absurdly long one is not a stamp.
        let Some(utc) = parse_timestamp(&ended).filter(|_| ended.len() <= 64) else {
            continue;
        };
        for (model, tokens) in models {
            let read = tokens.cached_read_tokens;
            let write = tokens.cache_creation_tokens;
            calls.push(Call {
                utc,
                model: base_model(&model).into(),
                id: Id::Grok(ended.clone(), turn.total_tokens, model),
                input: tokens
                    .input_tokens
                    .saturating_sub(read)
                    .saturating_sub(write),
                output: tokens.output_tokens,
                read,
                write,
                usd: None,
                saved: 0.,
            });
        }
    }
    Some(len)
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

fn open_db(path: &Path) -> Option<Connection> {
    // A writer can start or close while a changed database waits in the queue.
    let has_wal = match fs::symlink_metadata(sidecar(path, "-wal")) {
        Ok(meta) if meta.is_file() => meta.len() > 0,
        Err(err) if err.kind() == io::ErrorKind::NotFound => false,
        _ => return None,
    };
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY;
    let db = if has_wal {
        // Without its -shm, even a read-only open would write one here.
        if !fs::symlink_metadata(sidecar(path, "-shm")).is_ok_and(|m| m.is_file()) {
            return None;
        }
        Connection::open_with_flags(path, flags).ok()?
    } else {
        // Ordinary read-only opens can still create WAL and shared-memory files.
        let mut uri = url::Url::from_file_path(path).ok()?;
        uri.set_query(Some("immutable=1"));
        Connection::open_with_flags(uri.as_str(), flags | OpenFlags::SQLITE_OPEN_URI).ok()?
    };
    db.busy_timeout(Duration::from_millis(200)).ok()?;
    Some(db)
}

mod antigravity {
    use super::{base_model, Call, Connection, HashMap, Id, Path, MAX_ROW_BYTES};

    // All fields borrow from the current row. Only the known message paths below
    // are traversed, so unknown fields cannot cause recursion or allocations.
    enum Field<'a> {
        Number(u64),
        Bytes(&'a [u8]),
        Fixed,
    }

    impl<'a> Field<'a> {
        fn number(self) -> Result<u64, ()> {
            match self {
                Self::Number(n) => Ok(n),
                _ => Err(()),
            }
        }

        fn bytes(self) -> Result<&'a [u8], ()> {
            match self {
                Self::Bytes(bytes) => Ok(bytes),
                _ => Err(()),
            }
        }

        /// Model names and ids, which the cache keeps: a long one is damage.
        fn text(self) -> Result<&'a str, ()> {
            let bytes = self.bytes()?;
            if bytes.len() > 256 {
                return Err(());
            }
            std::str::from_utf8(bytes).map_err(|_| ())
        }
    }

    fn varint(data: &mut &[u8]) -> Result<u64, ()> {
        let mut n = 0;
        for shift in (0..64).step_by(7) {
            let (&byte, rest) = data.split_first().ok_or(())?;
            *data = rest;
            if shift == 63 && byte > 1 {
                return Err(());
            }
            n |= u64::from(byte & 0x7f) << shift;
            if byte < 128 {
                return Ok(n);
            }
        }
        Err(())
    }

    fn fields<'a>(
        mut data: &'a [u8],
        mut visit: impl FnMut(u32, Field<'a>) -> Result<(), ()>,
    ) -> Result<(), ()> {
        while !data.is_empty() {
            let key = u32::try_from(varint(&mut data)?).map_err(|_| ())?;
            if key >> 3 == 0 {
                return Err(());
            }
            let field = match key & 7 {
                0 => Field::Number(varint(&mut data)?),
                1 | 5 => {
                    let width = if key & 7 == 1 { 8 } else { 4 };
                    data = data.get(width..).ok_or(())?;
                    Field::Fixed
                }
                2 => {
                    let len = usize::try_from(varint(&mut data)?).map_err(|_| ())?;
                    let (bytes, rest) = data.split_at_checked(len).ok_or(())?;
                    data = rest;
                    Field::Bytes(bytes)
                }
                _ => return Err(()),
            };
            visit(key >> 3, field)?;
        }
        Ok(())
    }

    // A missing timestamp permits fallback. A broken message invalidates the call.
    fn timestamp(data: &[u8], field: u32) -> Result<Option<i64>, ()> {
        let mut seconds = None;
        fields(data, |n, value| {
            if n == field {
                fields(value.bytes()?, |n, value| {
                    if n == 1 {
                        let utc = i64::try_from(value.number()?).map_err(|_| ())?;
                        time::OffsetDateTime::from_unix_timestamp(utc).map_err(|_| ())?;
                        seconds = Some(utc);
                    }
                    Ok(())
                })?;
            }
            Ok(())
        })?;
        Ok(seconds)
    }

    #[derive(Default)]
    struct Usage<'a> {
        input: u64,
        output: u64,
        read: u64,
        write: u64,
        response: &'a str,
        message: &'a str,
    }

    fn usage(data: &[u8]) -> Result<Usage<'_>, ()> {
        let mut tokens = Usage::default();
        fields(data, |n, value| {
            match n {
                2 => tokens.input = value.number()?,
                3 => tokens.output = value.number()?,
                4 => tokens.write = value.number()?,
                5 => tokens.read = value.number()?,
                7 => tokens.message = value.text()?,
                11 => tokens.response = value.text()?,
                _ => {}
            }
            Ok(())
        })?;
        Ok(tokens)
    }

    type Steps = HashMap<i64, i64>;

    fn call(data: &[u8], steps: &Steps, file: &str, idx: i64) -> Result<Call, ()> {
        let mut tokens = Usage::default();
        let mut model = "unknown";
        let mut start = None;
        let mut step = None;
        fields(data, |n, value| {
            match n {
                1 => fields(value.bytes()?, |n, value| {
                    match n {
                        4 => tokens = usage(value.bytes()?)?,
                        9 => start = timestamp(value.bytes()?, 4)?,
                        19 => model = value.text()?,
                        _ => {}
                    }
                    Ok(())
                })?,
                2 => {
                    let mut packed = value.bytes()?;
                    while !packed.is_empty() {
                        let index = i64::try_from(varint(&mut packed)?).map_err(|_| ())?;
                        if step.is_none() {
                            step = steps.get(&index).copied();
                        }
                    }
                }
                _ => {}
            }
            Ok(())
        })?;
        if tokens.input == 0 && tokens.output == 0 && tokens.read == 0 && tokens.write == 0 {
            return Err(());
        }
        let id = [tokens.response, tokens.message]
            .into_iter()
            .find(|id| !id.is_empty())
            .map(|id| format!("id:{id}"))
            .unwrap_or_else(|| format!("file:{file}:{idx}"));
        Ok(Call {
            id: Id::Antigravity(id),
            utc: step.or(start).ok_or(())?,
            model: base_model(model).into(),
            input: tokens.input,
            output: tokens.output,
            read: tokens.read,
            write: tokens.write,
            usd: None,
            saved: 0.,
        })
    }

    pub(super) fn read(
        db: &Connection,
        path: &Path,
        calls: &mut Vec<Call>,
    ) -> rusqlite::Result<u64> {
        let file = path.file_name().unwrap_or_default().to_string_lossy();
        let tx = db.unchecked_transaction()?;
        let mut bytes = 0;
        let mut steps = Steps::new();
        let mut stmt = tx.prepare("SELECT idx, metadata FROM steps WHERE CASE typeof(metadata) WHEN 'blob' THEN length(metadata) <= ? END")?;
        let mut rows = stmt.query([MAX_ROW_BYTES as i64])?;
        while let Some(row) = rows.next()? {
            let (Ok(idx), Ok(data)) = (row.get(0), row.get_ref(1)?.as_blob()) else {
                continue;
            };
            bytes += data.len() as u64;
            if let Ok(Some(time)) = timestamp(data, 1) {
                steps.insert(idx, time);
            }
        }
        let mut stmt = tx.prepare("SELECT idx, data FROM gen_metadata WHERE CASE typeof(data) WHEN 'blob' THEN length(data) <= ? END")?;
        let mut rows = stmt.query([MAX_ROW_BYTES as i64])?;
        while let Some(row) = rows.next()? {
            let (Ok(idx), Ok(data)) = (row.get(0), row.get_ref(1)?.as_blob()) else {
                continue;
            };
            bytes += data.len() as u64;
            if let Ok(call) = call(data, &steps, &file, idx) {
                calls.push(call);
            }
        }
        Ok(bytes)
    }
}

#[derive(PartialEq)]
struct Stamp {
    main: FileStamp,
    wal: Option<FileStamp>,
}

#[derive(PartialEq)]
struct FileStamp {
    len: u64,
    modified: SystemTime,
    /// Device and inode: a file swapped in by rename is a new file, even if longer.
    file: (u64, u64),
}

impl FileStamp {
    fn new(meta: &fs::Metadata, errors: &mut u32) -> Option<Self> {
        Some(Self {
            len: meta.len(),
            modified: available(meta.modified(), errors)?,
            file: identity(meta),
        })
    }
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

impl Entry {
    fn read(&mut self, path: &Path, harness: &str) -> Option<u64> {
        let len = self.stamp.main.len;
        match harness {
            "claude" | "codex" => self.log.read(path, len, harness == "claude").ok(),
            "grok" => grok(path, len, &mut self.log.calls),
            "opencode" => self.log.query(&open_db(path)?, self.since).ok(),
            "antigravity" => antigravity::read(&open_db(path)?, path, &mut self.log.calls).ok(),
            _ => unreachable!(),
        }
    }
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

fn regular_file(path: &Path, errors: &mut u32) -> Option<FileStamp> {
    let meta = available(fs::symlink_metadata(path), errors).filter(|m| m.is_file())?;
    FileStamp::new(&meta, errors)
}

fn real_dir(home: &Path, dir: &Path, errors: &mut u32) -> bool {
    let mut path = home.to_owned();
    dir.strip_prefix(home).is_ok_and(|relative| {
        relative.iter().all(|part| {
            path.push(part);
            available(fs::symlink_metadata(&path), errors).is_some_and(|m| m.is_dir())
        })
    })
}

fn subdirs(path: &Path, errors: &mut u32) -> Vec<PathBuf> {
    available(fs::read_dir(path), errors)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = available(entry, errors)?;
            available(entry.file_type(), errors)?
                .is_dir()
                .then(|| entry.path())
        })
        .collect()
}

fn grok_files(sessions: &Path, cutoff: SystemTime, errors: &mut u32) -> Vec<(PathBuf, Stamp)> {
    let mut files = Vec::new();
    for project in subdirs(sessions, errors) {
        for session in subdirs(&project, errors) {
            let path = session.join("usage.json");
            if let Some(main) = regular_file(&path, errors).filter(|s| s.modified >= cutoff) {
                files.push((path, Stamp { main, wal: None }));
            }
        }
    }
    files
}

fn conversations(dir: &Path, cutoff: SystemTime, errors: &mut u32) -> Vec<(PathBuf, Stamp)> {
    let entries: HashSet<_> = children(dir, errors).into_iter().collect();
    let mut files = Vec::new();
    for path in &entries {
        if path.extension().is_none_or(|ext| ext != "db") {
            continue;
        }
        let Some(main) = regular_file(path, errors) else {
            continue;
        };
        let wal_path = sidecar(path, "-wal");
        let wal = if entries.contains(&wal_path) {
            let Some(wal) = regular_file(&wal_path, errors) else {
                continue;
            };
            Some(wal)
        } else {
            None
        };
        if main.modified >= cutoff || wal.as_ref().is_some_and(|w| w.modified >= cutoff) {
            files.push((path.clone(), Stamp { main, wal }));
        }
    }
    files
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
        if let Some(main) = FileStamp::new(&meta, unreadable).filter(|s| s.modified >= since) {
            files.push((path, Stamp { main, wal: None }));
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
        ("grok", &[(".grok", "grok")], &[]),
        (
            "antigravity",
            &[(".gemini/antigravity-cli", "antigravity")],
            &[],
        ),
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
            let source = match harness {
                "grok" => Some("sessions"),
                "antigravity" => Some("conversations"),
                _ => None,
            };
            if source.is_some_and(|dir| !real_dir(home, &path.join(dir), errors)) {
                continue;
            }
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
            if let Some(dir) = source {
                let dir = root.join(dir);
                files = if harness == "grok" {
                    grok_files(&dir, cutoff, errors)
                } else {
                    conversations(&dir, cutoff, errors)
                };
            } else if db {
                let Some(main) = FileStamp::new(&meta, errors) else {
                    continue;
                };
                let wal = regular_file(&sidecar(&root, "-wal"), errors);
                files.push((root, Stamp { main, wal }));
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
        if let Some(mut previous) = old.remove(&path) {
            // Only OpenCode filters calls at query time.
            if previous.stamp == entry.stamp
                && (harness != "opencode" || previous.since <= entry.since)
            {
                previous.account = entry.account;
                cache.files.insert(path, previous);
                continue;
            }
            if matches!(harness, "claude" | "codex")
                && entry.stamp.main.file == previous.stamp.main.file
                && entry.stamp.main.len > previous.stamp.main.len
                && entry.stamp.main.modified >= previous.stamp.main.modified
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
                    let bytes = entry.read(&path, harness);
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
                    Id::OpenCode(_) | Id::Grok(..) | Id::Antigravity(_) => false,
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
        row.input_tokens = row.input_tokens.saturating_add(call.input);
        row.output_tokens = row.output_tokens.saturating_add(call.output);
        row.cache_read_tokens = row.cache_read_tokens.saturating_add(call.read);
        row.cache_write_tokens = row.cache_write_tokens.saturating_add(call.write);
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
        let path = put(&h, DB, "");
        #[cfg(unix)]
        {
            // The WAL suffix belongs to the resolved file, whatever its extension.
            let target = path.with_extension("sqlite");
            fs::rename(&path, &target).unwrap();
            std::os::unix::fs::symlink(target, &path).unwrap();
        }
        let db = Connection::open(path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE message(id TEXT, time_created INTEGER, data TEXT)").unwrap();
        let add = |id: &str, model: &str, cost: f64| {
            let msg = json!({"role":"assistant","modelID":model,"cost":cost,
                "tokens":{"input":2,"output":3,"reasoning":6,"cache":{"read":4,"write":5}}});
            db.execute(
                "INSERT INTO message VALUES (?,?,?)",
                rusqlite::params![id, parse_timestamp(WHEN).unwrap() * 1000, msg.to_string()],
            )
            .unwrap();
        };
        db.execute(
            "INSERT INTO message VALUES ('failed', ?, ?)",
            rusqlite::params![
                parse_timestamp(WHEN).unwrap() * 1000,
                json!({"role":"assistant","modelID":"failed","cost":0,
                    "tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}}})
                .to_string()
            ],
        )
        .unwrap();
        add("a", "mix", 0.);
        add("b", "plan", 0.);
        assert!(scan(&h, &mut cache).rows.iter().all(|r| r.usd.is_none()));
        assert_eq!(scan(&h, &mut cache).scan.files_read, 0);
        add("c", "mix", 1.25);
        let r = scan(&h, &mut cache);
        let rows: Vec<_> = r.rows.iter().filter(|r| r.model == "mix").collect();
        assert_eq!(rows.len(), 2);
        assert!(r.rows.iter().all(|r| r.model != "failed"));
        let priced = rows.iter().find(|r| r.usd.is_some()).unwrap();
        let plan = rows.iter().find(|r| r.usd.is_none()).unwrap();
        assert_eq!(
            (priced.usd, priced.calls, priced.cache_write_tokens),
            (Some(1.25), 1, 5)
        );
        assert_eq!((plan.calls, plan.output_tokens), (1, 9));
        assert_eq!(priced.output_tokens, 9);
        assert_eq!(r.rows.iter().find(|r| r.model == "plan").unwrap().usd, None);
    }

    const GROK: &str = ".grok/sessions/p/a/usage.json";
    const CONVERSATIONS: &str = ".gemini/antigravity-cli/conversations";

    #[test]
    fn grok_counts_each_model_once_per_turn_across_forks_and_days() {
        let h = home();
        let mut cache = CostCache::default();
        let turn = json!({
            "endedAt": WHEN, "totalTokens": 3510,
            "modelUsage": {
                "grok-4.7-build": {
                    "inputTokens":3000, "cachedReadTokens":1000, "cacheCreationTokens":250,
                    "outputTokens":500, "reasoningTokens":200, "modelCalls":3, "costUsdTicks":123
                },
                "second": {"inputTokens":4,"cachedReadTokens":3,"cacheCreationTokens":7}
            }
        });
        let yesterday = json!({"endedAt":"2024-10-06T23:59:59Z","totalTokens":7,
            "modelUsage":{"grok-4.7-build":{"inputTokens":7}}});
        let empty =
            json!({"endedAt": WHEN, "contextTokensUsed":9999, "_meta":{"totalTokens":9999}});
        // A turn without a usable time is skipped; the turns around it still count.
        let broken = json!({"endedAt":"","totalTokens":5,"modelUsage":{"bad":{"inputTokens":5}}});
        let late = json!({"endedAt":"2024-10-06T24:00:00Z","totalTokens":5,
            "modelUsage":{"bad":{"inputTokens":5}}});
        let null =
            json!({"endedAt":WHEN,"totalTokens":5,"modelUsage":{"bad":{"inputTokens":null}}});
        put(
            &h,
            GROK,
            &json!({"turns":[broken,null,late,yesterday,turn,empty]}).to_string(),
        );
        put(
            &h,
            ".grok/sessions/p/fork/usage.json",
            &json!({"turns":[turn]}).to_string(),
        );
        let r = build(
            &mut cache,
            h.path(),
            h.path(),
            parse_timestamp(WHEN).unwrap(),
            1,
            &[],
        );
        assert_eq!(r.accounts[0].dir, "~/.grok");
        assert_eq!((r.rows.len(), r.scan.files_read, r.unreadable), (2, 2, 0));
        let row = r.rows.iter().find(|r| r.model == "grok-4.7-build").unwrap();
        assert_eq!(row.account, "grok:grok");
        assert_eq!(row.family, "other");
        assert_eq!((row.input_tokens, row.output_tokens), (1750, 500));
        assert_eq!((row.cache_read_tokens, row.cache_write_tokens), (1000, 250));
        assert_eq!((row.calls, row.usd, row.saved_usd), (1, None, 0.));
        assert_eq!(
            r.rows
                .iter()
                .find(|r| r.model == "second")
                .unwrap()
                .input_tokens,
            0
        );
        let week = scan(&h, &mut cache);
        assert!(week.scan.cached);
        assert_eq!(week.rows.len(), 3);
        assert_eq!(
            week.rows
                .iter()
                .find(|r| r.date == "2024-10-06")
                .unwrap()
                .input_tokens,
            7
        );
    }

    #[test]
    fn grok_replaces_changed_files_and_retries_unreadable_snapshots() {
        let h = home();
        let mut cache = CostCache::default();
        let usage = |total: u64| {
            json!({"turns":[{
                "endedAt":WHEN, "totalTokens":total, "modelUsage":{"grok":{"outputTokens":total}}
            }]})
            .to_string()
        };
        put(&h, GROK, &usage(1));
        put(&h, ".grok/sessions/p/b/usage.json", &usage(2));
        assert_eq!(scan(&h, &mut cache).scan.files_read, 2);
        let path = put(&h, GROK, &usage(1000));
        let r = scan(&h, &mut cache);
        assert_eq!((r.scan.files_read, r.rows[0].output_tokens), (1, 1002));
        fs::write(&path, "{\"turns\":[").unwrap();
        for _ in 0..2 {
            let r = scan(&h, &mut cache);
            assert_eq!((r.unreadable, r.rows[0].output_tokens), (1, 2));
        }
        File::create(&path)
            .unwrap()
            .set_len(MAX_GROK_BYTES + 1)
            .unwrap();
        assert_eq!(scan(&h, &mut cache).unreadable, 1);
        fs::write(&path, usage(3)).unwrap();
        let r = scan(&h, &mut cache);
        assert_eq!(
            (r.scan.files_read, r.unreadable, r.rows[0].output_tokens),
            (1, 0, 5)
        );
        assert!(scan(&h, &mut cache).scan.cached);
    }

    #[cfg(unix)]
    #[test]
    fn plan_accounts_require_their_own_directories_and_skip_links() {
        use std::os::unix::fs::symlink;
        let h = home();
        let mut cache = CostCache::default();
        for dir in [
            ".grok",
            ".gemini/antigravity-cli",
            "provider-accounts/grok/a",
            "provider-accounts/antigravity/b",
        ] {
            fs::create_dir_all(h.path().join(dir)).unwrap();
        }
        assert!(scan(&h, &mut cache).accounts.is_empty());
        let other = put(&h, "outside/a/usage.json", "{}");
        let project = h.path().join(".grok/sessions/p");
        fs::create_dir_all(project.join("b")).unwrap();
        symlink(h.path().join("outside"), project.with_file_name("alias")).unwrap();
        symlink(other.parent().unwrap(), project.join("alias")).unwrap();
        symlink(&other, project.join("b/usage.json")).unwrap();
        put(&h, ".grok/sessions/p/b/deeper/usage.json", "{}");
        let dir = h.path().join(CONVERSATIONS);
        fs::create_dir_all(&dir).unwrap();
        symlink(&other, dir.join("alias.db")).unwrap();
        let r = scan(&h, &mut cache);
        assert_eq!(
            (r.accounts.len(), r.scan.files_total, r.unreadable),
            (2, 0, 0)
        );
    }

    fn varint(mut n: u64) -> Vec<u8> {
        let mut bytes = Vec::new();
        while n >= 128 {
            bytes.push(n as u8 | 128);
            n >>= 7;
        }
        bytes.push(n as u8);
        bytes
    }

    fn number(field: u64, n: u64) -> Vec<u8> {
        [varint(field << 3), varint(n)].concat()
    }

    fn bytes(field: u64, data: &[u8]) -> Vec<u8> {
        [
            varint(field << 3 | 2),
            varint(data.len() as u64),
            data.to_vec(),
        ]
        .concat()
    }

    fn conversation(h: &TempDir, name: &str) -> (Connection, PathBuf) {
        let path = put(h, &format!("{CONVERSATIONS}/{name}.db"), "");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);
            CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB);",
        )
        .unwrap();
        (db, path)
    }

    fn generation(tokens: &[u8], fallback: Option<u64>, steps: &[u8]) -> Vec<u8> {
        let mut meta = bytes(4, tokens);
        meta.extend(bytes(19, b"gemini-4-neon"));
        meta.extend(bytes(17, tokens)); // Repeated usage must be ignored.
        if let Some(seconds) = fallback {
            let timing = [bytes(4, &number(1, seconds)), number(10, 99999)].concat();
            meta.extend(bytes(9, &timing));
        }
        [bytes(1, &meta), bytes(2, steps)].concat()
    }

    fn insert(db: &Connection, data: &[u8]) {
        db.execute("INSERT INTO gen_metadata(data) VALUES (?)", [data])
            .unwrap();
    }

    #[test]
    fn antigravity_step_precedes_fallback_and_response_id_dedupes_across_files() {
        let h = home();
        let mut cache = CostCache::default();
        let today = parse_timestamp(WHEN).unwrap() as u64;
        let yesterday = today - SECONDS_PER_DAY as u64;
        let tokens = [
            number(2, 2000),
            number(3, 700),
            number(4, 90),
            number(5, 4000),
            bytes(11, b"response"),
        ]
        .concat();
        for name in ["a # %2F", "b"] {
            let (db, path) = conversation(&h, name);
            db.execute(
                "INSERT INTO steps VALUES (1, ?), (130, ?), (3, ?)",
                [
                    number(2, 0),
                    bytes(1, &number(1, today)),
                    bytes(1, &number(1, yesterday)),
                ],
            )
            .unwrap();
            let indexes = [varint(1), varint(130), varint(3)].concat();
            let usage = [tokens.clone(), bytes(7, name.as_bytes())].concat();
            insert(&db, &generation(&usage, Some(yesterday), &indexes));
            insert(
                &db,
                &generation(
                    &[number(2, 30), bytes(7, b"message")].concat(),
                    Some(yesterday),
                    &[4],
                ),
            );
            insert(&db, &generation(&number(2, 9), None, &[4])); // No time.
            insert(&db, &generation(&number(3, 0), None, &[3]));
            insert(&db, &bytes(1, &bytes(9, &bytes(4, &number(1, today))))); // No usage.
            drop(db);
            assert!(!path.with_extension("db-wal").exists());
        }
        let r = build(&mut cache, h.path(), h.path(), today as i64, 1, &[]);
        assert_eq!((r.unreadable, r.scan.files_read, r.rows.len()), (0, 2, 1));
        assert_eq!(r.accounts[0].dir, "~/.gemini/antigravity-cli");
        let row = &r.rows[0];
        assert_eq!(row.account, "antigravity:antigravity");
        assert_eq!(row.model, "gemini-4-neon");
        assert_eq!(row.family, "other");
        assert_eq!((row.calls, row.usd, row.saved_usd), (1, None, 0.));
        assert_eq!((row.input_tokens, row.output_tokens), (2000, 700));
        assert_eq!((row.cache_read_tokens, row.cache_write_tokens), (4000, 90));
        let week = scan(&h, &mut cache);
        assert!(week.scan.cached);
        assert_eq!(week.rows.len(), 2);
        let older = week.rows.iter().find(|r| r.date == "2024-10-06").unwrap();
        assert_eq!((older.calls, older.input_tokens), (1, 30));
        assert_eq!(
            fs::read_dir(h.path().join(CONVERSATIONS)).unwrap().count(),
            2
        );
    }

    #[test]
    fn antigravity_live_wal_overrides_old_db_and_invalidates_cache() {
        let h = home();
        let mut cache = CostCache::default();
        let (db, path) = conversation(&h, "live");
        let today = parse_timestamp(WHEN).unwrap() as u64;
        let data = generation(&number(3, 7), Some(today), &[]);
        insert(&db, &data);
        drop(db);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(UNIX_EPOCH)
            .unwrap();
        assert_eq!(scan(&h, &mut cache).scan.files_total, 0);
        let db = Connection::open(&path).unwrap();
        insert(&db, &data);
        assert!(path.with_extension("db-wal").exists());
        let r = scan(&h, &mut cache);
        assert_eq!((r.scan.files_read, r.rows[0].calls), (1, 2));
        assert!(scan(&h, &mut cache).scan.cached);
        insert(&db, &data);
        let r = scan(&h, &mut cache);
        assert_eq!(
            (r.scan.files_read, r.rows[0].calls, r.rows[0].output_tokens),
            (1, 3, 21)
        );
        drop(db);
        let r = scan(&h, &mut cache);
        assert_eq!((r.scan.files_read, r.rows[0].calls), (1, 3));
        assert!(!path.with_extension("db-wal").exists());
        assert!(!path.with_extension("db-shm").exists());
    }

    #[test]
    fn antigravity_writer_changes_between_discovery_and_open() {
        let h = home();
        let (db, path) = conversation(&h, "queued");
        let today = parse_timestamp(WHEN).unwrap();
        let data = generation(&number(2, 1), Some(today as u64), &[]);
        insert(&db, &data);
        drop(db);

        let mut report = CostReport::default();
        let files = discover(h.path(), h.path(), today, &mut report);
        let db = Connection::open(&path).unwrap();
        insert(&db, &data);
        let mut cache = CostCache::default();
        refresh(&mut cache, files, &mut report);
        aggregate(&cache, today, &[], &mut report);
        assert_eq!(report.rows[0].calls, 2);

        insert(&db, &data);
        let mut report = CostReport::default();
        let files = discover(h.path(), h.path(), today, &mut report);
        drop(db);
        refresh(&mut cache, files, &mut report);
        aggregate(&cache, today, &[], &mut report);
        assert_eq!(report.rows[0].calls, 3);
        assert!(!path.with_extension("db-wal").exists());
        assert!(!path.with_extension("db-shm").exists());
    }

    #[test]
    fn antigravity_skips_truncation_overflow_and_wrong_types_per_call() {
        let h = home();
        let (db, _) = conversation(&h, "partial");
        let today = parse_timestamp(WHEN).unwrap() as u64;
        let valid = generation(&number(2, 1234), None, &varint(130));
        db.execute(
            "INSERT INTO steps VALUES (130, ?), (4, ?)",
            [bytes(1, &number(1, today)), bytes(1, &bytes(1, b"wrong"))],
        )
        .unwrap();
        for end in 0..valid.len() {
            insert(&db, &valid[..end]);
        }
        for bad in [
            bytes(3, b"wrong"),
            number(7, 5),
            bytes(11, &[0xff]),
            vec![0],
            vec![0x21, 1],
            vec![0x2d, 2],
            vec![0x18, 0x80],
            vec![0xff; 11],
            [vec![0x18], vec![0xff; 9], vec![2]].concat(),
            [vec![0x3a], varint(u64::MAX)].concat(),
        ] {
            insert(
                &db,
                &generation(&[number(2, 1), bad].concat(), Some(today), &[]),
            );
        }
        // Step 4 has a damaged time: the call's own start time is used instead.
        insert(&db, &generation(&number(2, 1), Some(today), &[4]));
        insert(&db, &generation(&number(2, 1), Some(today), &[0x82]));
        insert(&db, &[valid.clone(), number(2, 130)].concat());
        insert(&db, &[valid.clone(), bytes(1, &number(19, 2))].concat());
        insert(&db, &valid);
        let r = scan(&h, &mut CostCache::default());
        assert_eq!((r.unreadable, r.rows.len()), (0, 1));
        assert_eq!((r.rows[0].calls, r.rows[0].input_tokens), (2, 1235));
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
        let mut run = || build(&mut cache, &home, &data, now_seconds(), 7, &[]);
        let report = run();
        // Token totals per harness, to compare with an outside count.
        let mut totals = BTreeMap::new();
        for row in &report.rows {
            let sum = totals.entry(&row.harness).or_insert([0; 5]);
            for (total, n) in sum.iter_mut().zip([
                row.input_tokens,
                row.output_tokens,
                row.cache_read_tokens,
                row.cache_write_tokens,
                row.calls,
            ]) {
                *total += n;
            }
        }
        println!("in, out, read, write, calls: {totals:?}");
        let first = report.scan;
        let next = run().scan;
        println!(
            "first-scan {} ms ({} files, {} bytes), rescan {} ms ({} files, {} bytes)",
            first.ms, first.files_read, first.bytes_read, next.ms, next.files_read, next.bytes_read
        );
        assert!(next.ms < 2000);
    }
}
