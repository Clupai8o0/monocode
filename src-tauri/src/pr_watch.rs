use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::session_store::{now_millis, validate_id, SessionStore};

const UPDATED: &str = "pr-watch-updated";
const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_WAKES: i64 = 5;
const MAX_PER_ROUND: usize = 20;
const REVIEW_BODY_CHARS: usize = 600;

static POLL_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrSnapshot {
    state: String,
    head: String,
    title: String,
    url: String,
    checks: Vec<PrCheckLine>,
    reviews: Vec<PrReviewLine>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrCheckLine {
    name: String,
    state: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrReviewLine {
    id: String,
    author: String,
    state: String,
    body: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PrWake {
    failed: Vec<String>,
    reviews: Vec<PrReviewLine>,
}

struct PrWakeTarget<'a> {
    number: u64,
    title: &'a str,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct ChecksSummary {
    passed: u32,
    failed: u32,
    pending: u32,
}

#[derive(Clone, Debug)]
struct DueCandidate {
    id: String,
    watching: bool,
    polled_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PrLink {
    repo: String,
    number: u64,
    url: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrCard {
    session_id: String,
    repo: String,
    number: u64,
    title: String,
    url: String,
    state: String,
    passed: u32,
    failed: u32,
    pending: u32,
    watching: bool,
    wakes: u32,
    polled_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrEvent {
    session_id: String,
    kind: String,
    repo: String,
    number: u64,
    title: String,
    url: String,
    head: String,
    text: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrPollResult {
    cards: Vec<PrCard>,
    events: Vec<PrEvent>,
}

struct PollOutcome {
    result: PrPollResult,
    changed: bool,
}

#[derive(Clone, Debug)]
struct WatchRow {
    session_id: String,
    repo: String,
    number: i64,
    watching: bool,
    set_at: i64,
    wakes: i64,
    baseline_json: Option<String>,
    last_json: Option<String>,
    polled_at: i64,
    event_json: Option<String>,
}

struct SessionFlag {
    archived: bool,
    link: Option<PrLink>,
}

struct PollItem {
    session_id: String,
    repo: String,
    number: u64,
}

enum RowAction {
    Keep,
    Delete,
    Reset(PrLink),
}

pub(crate) fn ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pr_watches (
           session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
           repo TEXT NOT NULL,
           number INTEGER NOT NULL CHECK (number > 0),
           watching INTEGER NOT NULL CHECK (watching IN (0, 1)),
           set_at INTEGER NOT NULL,
           wakes INTEGER NOT NULL CHECK (wakes >= 0),
           baseline_json TEXT,
           last_json TEXT,
           polled_at INTEGER NOT NULL,
           event_json TEXT
         );",
    )
}

fn checks_summary(snapshot: &PrSnapshot) -> ChecksSummary {
    let mut summary = ChecksSummary::default();
    for check in &snapshot.checks {
        match check.state.as_str() {
            "passed" => summary.passed = summary.passed.saturating_add(1),
            "failed" => summary.failed = summary.failed.saturating_add(1),
            "pending" => summary.pending = summary.pending.saturating_add(1),
            _ => {}
        }
    }
    summary
}

fn failed_now(snapshot: &PrSnapshot) -> bool {
    let summary = checks_summary(snapshot);
    summary.pending == 0 && summary.failed > 0
}

/// A failed-check wake needs a settled failure that is new: another head, a
/// baseline that was not already failed, or a different set of failed names.
fn wake_reason(baseline: &PrSnapshot, now: &PrSnapshot) -> Option<PrWake> {
    if now.state != "open" {
        return None;
    }
    let failed = if failed_now(now) {
        let names_changed = failed_name_set(baseline) != failed_name_set(now);
        if baseline.head != now.head || !failed_now(baseline) || names_changed {
            failed_name_list(now)
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };
    let reviews = now
        .reviews
        .iter()
        .filter(|review| !baseline.reviews.iter().any(|old| old.id == review.id))
        .cloned()
        .collect::<Vec<_>>();
    if failed.is_empty() && reviews.is_empty() {
        None
    } else {
        Some(PrWake { failed, reviews })
    }
}

fn failed_name_set(snapshot: &PrSnapshot) -> BTreeSet<&str> {
    snapshot
        .checks
        .iter()
        .filter(|check| check.state == "failed")
        .map(|check| check.name.as_str())
        .collect()
}

fn failed_name_list(snapshot: &PrSnapshot) -> Vec<String> {
    snapshot
        .checks
        .iter()
        .filter(|check| check.state == "failed")
        .map(|check| check.name.clone())
        .collect()
}

fn wake_text(pr: &PrWakeTarget<'_>, wake: &PrWake) -> String {
    let mut lines = vec![format!(
        "PR #{} ({}) changed while you were waiting.",
        pr.number, pr.title
    )];
    if !wake.failed.is_empty() {
        lines.push("Failed checks:".into());
        for name in &wake.failed {
            lines.push(format!("- {name}"));
        }
    }
    if !wake.reviews.is_empty() {
        lines.push("New reviews:".into());
        for review in &wake.reviews {
            let body = review.body.replace(['\r', '\n'], " ");
            let line = format!("- {} ({}): {body}", review.author, review.state);
            lines.push(line.trim_end().to_string());
        }
    }
    lines.push("You asked to be woken for this PR. Carry on with it.".into());
    lines.join("\n")
}

fn due_ids(candidates: &[DueCandidate], now: i64, interval_ms: u64) -> Vec<String> {
    let interval = i64::try_from(interval_ms).unwrap_or(i64::MAX);
    let mut due: Vec<&DueCandidate> = candidates
        .iter()
        .filter(|row| {
            let age = now.saturating_sub(row.polled_at);
            let need = if row.watching {
                interval
            } else {
                interval.saturating_mul(5)
            };
            age >= need
        })
        .collect();
    due.sort_by(|left, right| {
        left.polled_at
            .cmp(&right.polled_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    due.into_iter()
        .take(MAX_PER_ROUND)
        .map(|row| row.id.clone())
        .collect()
}

fn polled_too_recently(polled_at: i64, now: i64, interval_ms: u64) -> bool {
    let half = i64::try_from(interval_ms / 2).unwrap_or(i64::MAX);
    now.saturating_sub(polled_at) < half
}

fn watch_expired(set_at: i64, now: i64) -> bool {
    now.saturating_sub(set_at) > WEEK_MS
}

fn parse_pr_view(json: &str) -> Result<PrSnapshot, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct View {
        #[serde(default)]
        title: String,
        #[serde(default)]
        url: String,
        #[serde(default)]
        state: String,
        #[serde(default)]
        head_ref_oid: String,
        #[serde(default)]
        merged_at: Option<String>,
        #[serde(default)]
        status_check_rollup: Option<Vec<StatusCheckJson>>,
        #[serde(default)]
        reviews: Option<Vec<ReviewJson>>,
    }
    let view: View = serde_json::from_str(json).map_err(|error| error.to_string())?;
    let head = view.head_ref_oid.trim().to_string();
    if head.is_empty() {
        return Err("Pull request is missing head commit".into());
    }
    let mut checks = Vec::new();
    for row in view.status_check_rollup.unwrap_or_default() {
        let context = is_status_context(&row.typename, &row.context);
        let name = if context { row.context } else { row.name };
        let state = check_state(
            &row.status,
            if context {
                row.state.as_str()
            } else {
                row.conclusion.as_deref().unwrap_or_default()
            },
            context,
        );
        upsert_check(&mut checks, name, state);
    }
    let mut reviews = Vec::new();
    for row in view.reviews.unwrap_or_default() {
        push_review(&mut reviews, row);
    }
    Ok(PrSnapshot {
        state: normalize_state(&view.state, view.merged_at.as_deref())?,
        head,
        title: view.title.trim().to_string(),
        url: view.url.trim().to_string(),
        checks,
        reviews,
    })
}

#[derive(Deserialize)]
struct StatusCheckJson {
    #[serde(default, rename = "__typename")]
    typename: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    context: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    state: String,
}

#[derive(Deserialize)]
struct ReviewJson {
    #[serde(default)]
    id: Value,
    #[serde(default)]
    author: Option<AuthorJson>,
    #[serde(default)]
    state: String,
    #[serde(default)]
    body: String,
}

#[derive(Deserialize)]
struct AuthorJson {
    #[serde(default)]
    login: String,
}

fn is_status_context(typename: &str, context: &str) -> bool {
    if typename.is_empty() {
        !context.is_empty()
    } else {
        typename.eq_ignore_ascii_case("StatusContext")
    }
}

/// Same groups as the GitHub checks parser, named for a pull-request card.
/// An unfinished run stays pending even when it already carries a conclusion.
/// A finished conclusion this list does not name stays pending too.
fn check_state(status: &str, conclusion: &str, context: bool) -> &'static str {
    if context {
        return conclusion_state(conclusion);
    }
    match status.trim().to_ascii_uppercase().as_str() {
        "COMPLETED" | "" => conclusion_state(conclusion),
        _ => "pending",
    }
}

fn conclusion_state(value: &str) -> &'static str {
    match value.trim().to_ascii_uppercase().as_str() {
        "SUCCESS" | "NEUTRAL" => "passed",
        "FAILURE" | "TIMED_OUT" | "CANCELLED" | "CANCELED" | "ACTION_REQUIRED" | "ERROR"
        | "STARTUP_FAILURE" => "failed",
        "SKIPPED" => "skipped",
        _ => "pending",
    }
}

fn upsert_check(checks: &mut Vec<PrCheckLine>, name: String, state: &str) {
    let name = name.trim().to_string();
    if let Some(existing) = checks.iter_mut().find(|check| check.name == name) {
        existing.state = state.to_string();
        return;
    }
    checks.push(PrCheckLine {
        name,
        state: state.to_string(),
    });
}

fn push_review(reviews: &mut Vec<PrReviewLine>, row: ReviewJson) {
    if row.state.trim().eq_ignore_ascii_case("PENDING") {
        return;
    }
    let id = json_id(&row.id);
    if id.is_empty() {
        return;
    }
    let review = PrReviewLine {
        id,
        author: row
            .author
            .map(|author| author.login.trim().to_string())
            .unwrap_or_default(),
        state: row.state.trim().to_string(),
        body: first_chars(row.body.trim(), REVIEW_BODY_CHARS),
    };
    if let Some(existing) = reviews.iter_mut().find(|item| item.id == review.id) {
        *existing = review;
        return;
    }
    reviews.push(review);
}

fn json_id(value: &Value) -> String {
    match value {
        Value::String(text) => text.trim().to_string(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

fn first_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn normalize_state(state: &str, merged_at: Option<&str>) -> Result<String, String> {
    let merged = merged_at.map(str::trim).filter(|value| !value.is_empty());
    if merged.is_some() || state.eq_ignore_ascii_case("merged") {
        return Ok("merged".into());
    }
    match state.trim().to_ascii_lowercase().as_str() {
        "open" => Ok("open".into()),
        "closed" => Ok("closed".into()),
        _ => Err(format!(
            "Pull request state '{state}' is not open, merged, or closed"
        )),
    }
}

fn json_number(json: &str) -> Option<u64> {
    let value: Value = serde_json::from_str(json).ok()?;
    value.get("number")?.as_u64()
}

fn github_pr_link(value: &Value) -> Option<PrLink> {
    if value.get("kind").and_then(Value::as_str) != Some("pr") {
        return None;
    }
    let repo = value.get("repo").and_then(Value::as_str).unwrap_or("").trim();
    let (owner, name) = split_repo(repo)?;
    let number = value.get("number").and_then(Value::as_u64).filter(|number| {
        *number > 0 && i64::try_from(*number).is_ok()
    })?;
    let url = value
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    Some(PrLink {
        repo: format!("{owner}/{name}"),
        number,
        url,
    })
}

fn split_repo(slug: &str) -> Option<(String, String)> {
    let (owner, name) = slug.split_once('/')?;
    let owner = owner.trim();
    let name = name.trim();
    if owner.is_empty()
        || name.is_empty()
        || name.contains('/')
        || owner.chars().any(char::is_whitespace)
        || name.chars().any(char::is_whitespace)
    {
        return None;
    }
    Some((owner.to_string(), name.to_string()))
}

fn parse_link_json(json: Option<String>) -> Option<PrLink> {
    let json = json?;
    let value: Value = serde_json::from_str(&json).ok()?;
    github_pr_link(&value)
}

fn stored_snapshot(json: &Option<String>) -> Option<PrSnapshot> {
    serde_json::from_str(json.as_deref()?).ok()
}

fn snapshot_state(json: &Option<String>) -> Option<String> {
    stored_snapshot(json).map(|snapshot| snapshot.state)
}

/// Head of the stored snapshot when that snapshot says the pull request was
/// merged. `conn` is the sessions database; there is no process-wide handle.
pub(crate) fn merged_head(conn: &Connection, session_id: &str) -> Option<String> {
    let json: String = conn
        .query_row(
            "SELECT last_json FROM pr_watches
             WHERE session_id = ?1 AND last_json IS NOT NULL",
            [session_id],
            |row| row.get(0),
        )
        .ok()?;
    let snapshot: PrSnapshot = serde_json::from_str(&json).ok()?;
    (snapshot.state == "merged").then_some(snapshot.head)
}

fn poll_lock() -> std::sync::MutexGuard<'static, ()> {
    POLL_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

fn gh_fetch(repo: &str, number: u64) -> Result<String, String> {
    let root = std::env::current_dir().map_err(|error| error.to_string())?;
    crate::github::github_pr_watch_view(&root, repo, number)
}

fn session_pr_link(conn: &Connection, session_id: &str) -> Result<PrLink, String> {
    let json: Option<String> = conn
        .query_row(
            "SELECT linked_work_item_json FROM sessions WHERE id = ?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    let Some(json) = json else {
        return Err("This chat has no linked pull request.".into());
    };
    let value: Value = serde_json::from_str(&json)
        .map_err(|_| "This chat has no linked pull request.".to_string())?;
    github_pr_link(&value).ok_or_else(|| "This chat has no linked pull request.".to_string())
}

fn session_archived(conn: &Connection, session_id: &str) -> Result<bool, String> {
    let archived: Option<i64> = conn
        .query_row(
            "SELECT archived FROM sessions WHERE id = ?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(archived.unwrap_or(1) != 0)
}

fn wakes_after_set(by: &str, prior: i64) -> Result<i64, String> {
    match by {
        "person" => Ok(0),
        "agent" if prior >= MAX_WAKES => Err(
            "This PR has woken this chat 5 times. Ask the person before watching it again.".into(),
        ),
        "agent" => Ok(prior),
        _ => Err("Say whether the agent or the person set this watch.".into()),
    }
}

fn prior_wakes(conn: &Connection, session_id: &str, link: &PrLink) -> Result<i64, String> {
    let row = load_watch(conn, session_id).map_err(|error| error.to_string())?;
    let same = row.as_ref().is_some_and(|row| {
        row.repo == link.repo && row.number == i64::try_from(link.number).unwrap_or(0)
    });
    Ok(if same {
        row.map(|row| row.wakes).unwrap_or(0)
    } else {
        0
    })
}

fn set_watch_at(
    store: &SessionStore,
    session_id: &str,
    by: &str,
    now: i64,
    fetch: &dyn Fn(&str, u64) -> Result<String, String>,
) -> Result<PrCard, String> {
    let _lock = poll_lock();
    validate_id(session_id, "session")?;
    let link = {
        let conn = store.lock_conn()?;
        session_pr_link(&conn, session_id)?
    };
    let prior = {
        let conn = store.lock_conn()?;
        prior_wakes(&conn, session_id, &link)?
    };
    let _ = wakes_after_set(by, prior)?;
    let json = fetch(&link.repo, link.number)?;
    if json_number(&json).is_some_and(|number| number != link.number) {
        return Err("GitHub returned a different pull request.".into());
    }
    let mut snapshot = parse_pr_view(&json)?;
    if snapshot.state == "merged" || snapshot.state == "closed" {
        return Err(format!("That pull request is already {}.", snapshot.state));
    }
    if snapshot.url.is_empty() {
        snapshot.url = link.url.clone();
    }
    let mut conn = store.lock_conn()?;
    write_set(&mut conn, session_id, by, now, &link, &snapshot)
}

fn write_set(
    conn: &mut Connection,
    session_id: &str,
    by: &str,
    now: i64,
    link: &PrLink,
    snapshot: &PrSnapshot,
) -> Result<PrCard, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let current = session_pr_link(&tx, session_id)?;
    if current != *link {
        return Err("This chat's pull request changed. Try again.".into());
    }
    let existing = load_watch(&tx, session_id).map_err(|error| error.to_string())?;
    let same = existing.as_ref().is_some_and(|row| {
        row.repo == link.repo && row.number == i64::try_from(link.number).unwrap_or(0)
    });
    let prior = if same {
        existing.as_ref().map(|row| row.wakes).unwrap_or(0)
    } else {
        0
    };
    let wakes = wakes_after_set(by, prior)?;
    let event_json = if same {
        existing.and_then(|row| row.event_json)
    } else {
        None
    };
    let snapshot_json = serde_json::to_string(snapshot).map_err(|error| error.to_string())?;
    tx.execute(
        "INSERT INTO pr_watches (
            session_id, repo, number, watching, set_at, wakes,
            baseline_json, last_json, polled_at, event_json
         ) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?6, ?4, ?7)
         ON CONFLICT(session_id) DO UPDATE SET
            repo = excluded.repo,
            number = excluded.number,
            watching = 1,
            set_at = excluded.set_at,
            wakes = excluded.wakes,
            baseline_json = excluded.baseline_json,
            last_json = excluded.last_json,
            polled_at = excluded.polled_at,
            event_json = excluded.event_json",
        params![
            session_id,
            link.repo,
            link.number as i64,
            now,
            wakes,
            snapshot_json,
            event_json
        ],
    )
    .map_err(|error| error.to_string())?;
    let row = load_watch(&tx, session_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Pull request watch was not saved.".to_string())?;
    let card = card_from(&row, now);
    tx.commit().map_err(|error| error.to_string())?;
    Ok(card)
}

fn clear_watch(conn: &mut Connection, session_id: &str) -> Result<(), String> {
    validate_id(session_id, "session")?;
    conn.execute(
        "UPDATE pr_watches SET watching = 0 WHERE session_id = ?1",
        [session_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn poll_at(
    store: &SessionStore,
    interval_ms: u64,
    now: i64,
    fetch: &dyn Fn(&str, u64) -> Result<String, String>,
) -> Result<PollOutcome, String> {
    let _lock = poll_lock();
    let mut changed = {
        let mut conn = store.lock_conn()?;
        reconcile(&mut conn, now)?
    };
    let plan = {
        let conn = store.lock_conn()?;
        due_plan(&conn, now, interval_ms)?
    };
    for item in plan {
        let skip = {
            let conn = store.lock_conn()?;
            match read_polled_at(&conn, &item.session_id)? {
                Some(polled_at) => polled_too_recently(polled_at, now, interval_ms),
                None => true,
            }
        };
        if skip {
            continue;
        }
        let json = match fetch(&item.repo, item.number) {
            Ok(json) => json,
            Err(_) => continue,
        };
        if json_number(&json).is_some_and(|number| number != item.number) {
            continue;
        }
        let snapshot = match parse_pr_view(&json) {
            Ok(snapshot) => snapshot,
            Err(_) => continue,
        };
        let mut conn = store.lock_conn()?;
        if apply_snapshot(
            &mut conn,
            &item.session_id,
            &item.repo,
            item.number,
            snapshot,
            now,
        )? {
            changed = true;
        }
    }
    let conn = store.lock_conn()?;
    Ok(PollOutcome {
        result: read_result(&conn, now)?,
        changed,
    })
}

fn apply_snapshot(
    conn: &mut Connection,
    session_id: &str,
    repo: &str,
    number: u64,
    mut snapshot: PrSnapshot,
    now: i64,
) -> Result<bool, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let wrote = apply_in(&tx, session_id, repo, number, &mut snapshot, now)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(wrote)
}

fn apply_in(
    tx: &Connection,
    session_id: &str,
    repo: &str,
    number: u64,
    snapshot: &mut PrSnapshot,
    now: i64,
) -> Result<bool, String> {
    let Some(row) = load_watch(tx, session_id).map_err(|error| error.to_string())? else {
        return Ok(false);
    };
    if row.repo != repo || row.number != i64::try_from(number).unwrap_or(0) {
        return Ok(false);
    }
    if snapshot_state(&row.last_json).as_deref() == Some("merged") {
        return Ok(false);
    }
    if session_archived(tx, session_id)? {
        return Ok(false);
    }
    let Ok(link) = session_pr_link(tx, session_id) else {
        return Ok(false);
    };
    if link.repo != repo || link.number != number {
        return Ok(false);
    }
    if snapshot.url.is_empty() {
        snapshot.url = link.url.clone();
    }
    let baseline = stored_snapshot(&row.baseline_json);
    let previous = stored_snapshot(&row.last_json);
    let mut watching = row.watching && !watch_expired(row.set_at, now);
    let mut wakes = row.wakes;
    let mut event_json = row.event_json.clone();
    if snapshot.state == "merged" || snapshot.state == "closed" {
        if previous.is_some_and(|previous| previous.state != snapshot.state) {
            event_json = Some(event_json_text(&terminal_event(
                session_id,
                &link,
                snapshot,
            ))?);
        }
        watching = false;
    } else if watching {
        if let Some(baseline) = baseline.as_ref() {
            if let Some(wake) = wake_reason(baseline, snapshot) {
                event_json = Some(event_json_text(&wake_event(session_id, &link, snapshot, &wake))?);
                wakes = wakes.saturating_add(1);
                watching = false;
            }
        }
    }
    let snapshot_json = serde_json::to_string(snapshot).map_err(|error| error.to_string())?;
    let updated = tx
        .execute(
            "UPDATE pr_watches
             SET last_json = ?1, polled_at = ?2, watching = ?3, wakes = ?4, event_json = ?5
             WHERE session_id = ?6 AND repo = ?7 AND number = ?8",
            params![
                snapshot_json,
                now,
                if watching { 1 } else { 0 },
                wakes,
                event_json,
                session_id,
                repo,
                number as i64
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(updated == 1)
}

fn event_json_text(event: &PrEvent) -> Result<String, String> {
    serde_json::to_string(event).map_err(|error| error.to_string())
}

fn wake_event(session_id: &str, link: &PrLink, snapshot: &PrSnapshot, wake: &PrWake) -> PrEvent {
    PrEvent {
        session_id: session_id.to_string(),
        kind: "wake".into(),
        repo: link.repo.clone(),
        number: link.number,
        title: snapshot.title.clone(),
        url: snapshot.url.clone(),
        head: snapshot.head.clone(),
        text: wake_text(
            &PrWakeTarget {
                number: link.number,
                title: &snapshot.title,
            },
            wake,
        ),
    }
}

fn terminal_event(session_id: &str, link: &PrLink, snapshot: &PrSnapshot) -> PrEvent {
    let text = if snapshot.state == "merged" {
        format!("PR #{} was merged.", link.number)
    } else {
        format!("PR #{} was closed.", link.number)
    };
    PrEvent {
        session_id: session_id.to_string(),
        kind: snapshot.state.clone(),
        repo: link.repo.clone(),
        number: link.number,
        title: snapshot.title.clone(),
        url: snapshot.url.clone(),
        head: snapshot.head.clone(),
        text,
    }
}

/// Archived chats, missing links, and anything that is not a GitHub pull
/// request lose their row. A merged snapshot stays for a week after its last
/// poll so `merged_head` can still be read once the chat is archived. A link
/// that now points at another pull request replaces the row.
fn reconcile(conn: &mut Connection, now: i64) -> Result<bool, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let watches = load_watches(&tx).map_err(|error| error.to_string())?;
    let sessions = load_sessions(&tx).map_err(|error| error.to_string())?;
    let mut changed = false;
    let mut present = HashSet::new();
    for row in watches {
        match row_action(&tx, &row, sessions.get(&row.session_id), now) {
            RowAction::Keep => {
                present.insert(row.session_id);
            }
            RowAction::Delete => {
                delete_watch(&tx, &row.session_id).map_err(|error| error.to_string())?;
                changed = true;
            }
            RowAction::Reset(link) => {
                delete_watch(&tx, &row.session_id).map_err(|error| error.to_string())?;
                insert_fresh(&tx, &row.session_id, &link).map_err(|error| error.to_string())?;
                present.insert(row.session_id);
                changed = true;
            }
        }
    }
    for (session_id, session) in &sessions {
        if present.contains(session_id) || session.archived {
            continue;
        }
        if let Some(link) = &session.link {
            insert_fresh(&tx, session_id, link).map_err(|error| error.to_string())?;
            changed = true;
        }
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(changed)
}

fn row_action(
    conn: &Connection,
    row: &WatchRow,
    session: Option<&SessionFlag>,
    now: i64,
) -> RowAction {
    let Some(session) = session else {
        return RowAction::Delete;
    };
    if !session.archived {
        if let Some(link) = &session.link {
            if link.repo != row.repo || link.number != row.number as u64 {
                return RowAction::Reset(link.clone());
            }
            return RowAction::Keep;
        }
    }
    if merged_head(conn, &row.session_id).is_some()
        && now.saturating_sub(row.polled_at) <= WEEK_MS
    {
        RowAction::Keep
    } else {
        RowAction::Delete
    }
}

fn should_poll(row: &WatchRow, session: Option<&SessionFlag>) -> bool {
    let Some(session) = session else {
        return false;
    };
    if session.archived {
        return false;
    }
    let Some(link) = &session.link else {
        return false;
    };
    if link.repo != row.repo || link.number != row.number as u64 {
        return false;
    }
    snapshot_state(&row.last_json).as_deref() != Some("merged")
}

fn due_plan(conn: &Connection, now: i64, interval_ms: u64) -> Result<Vec<PollItem>, String> {
    let rows = load_watches(conn).map_err(|error| error.to_string())?;
    let sessions = load_sessions(conn).map_err(|error| error.to_string())?;
    let mut candidates = Vec::new();
    for row in &rows {
        if !should_poll(row, sessions.get(&row.session_id)) {
            continue;
        }
        candidates.push(DueCandidate {
            id: row.session_id.clone(),
            watching: row.watching && !watch_expired(row.set_at, now),
            polled_at: row.polled_at,
        });
    }
    let ids = due_ids(&candidates, now, interval_ms);
    let mut plan = Vec::new();
    for id in ids {
        let Some(row) = rows.iter().find(|row| row.session_id == id) else {
            continue;
        };
        let Ok(number) = u64::try_from(row.number) else {
            continue;
        };
        plan.push(PollItem {
            session_id: row.session_id.clone(),
            repo: row.repo.clone(),
            number,
        });
    }
    Ok(plan)
}

fn insert_fresh(conn: &Connection, session_id: &str, link: &PrLink) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO pr_watches (session_id, repo, number, watching, set_at, wakes, polled_at)
         VALUES (?1, ?2, ?3, 0, 0, 0, 0)",
        params![session_id, link.repo, link.number as i64],
    )?;
    Ok(())
}

fn delete_watch(conn: &Connection, session_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM pr_watches WHERE session_id = ?1",
        [session_id],
    )?;
    Ok(())
}

fn read_polled_at(conn: &Connection, session_id: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT polled_at FROM pr_watches WHERE session_id = ?1",
        [session_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn read_result(conn: &Connection, now: i64) -> Result<PrPollResult, String> {
    let rows = load_watches(conn).map_err(|error| error.to_string())?;
    let cards = rows.iter().map(|row| card_from(row, now)).collect();
    let mut events = Vec::new();
    for row in &rows {
        let Some(json) = &row.event_json else {
            continue;
        };
        if let Ok(event) = serde_json::from_str::<PrEvent>(json) {
            events.push(event);
        }
    }
    Ok(PrPollResult { cards, events })
}

fn list_cards(conn: &Connection, now: i64) -> Result<Vec<PrCard>, String> {
    let rows = load_watches(conn).map_err(|error| error.to_string())?;
    Ok(rows.iter().map(|row| card_from(row, now)).collect())
}

fn card_from(row: &WatchRow, now: i64) -> PrCard {
    let snapshot = stored_snapshot(&row.last_json);
    let summary = snapshot
        .as_ref()
        .map(checks_summary)
        .unwrap_or_default();
    PrCard {
        session_id: row.session_id.clone(),
        repo: row.repo.clone(),
        number: u64::try_from(row.number).unwrap_or(0),
        title: snapshot
            .as_ref()
            .map(|snapshot| snapshot.title.clone())
            .unwrap_or_default(),
        url: snapshot
            .as_ref()
            .map(|snapshot| snapshot.url.clone())
            .unwrap_or_default(),
        state: snapshot
            .as_ref()
            .map(|snapshot| snapshot.state.clone())
            .unwrap_or_default(),
        passed: summary.passed,
        failed: summary.failed,
        pending: summary.pending,
        watching: row.watching && !watch_expired(row.set_at, now),
        wakes: u32::try_from(row.wakes).unwrap_or(0),
        polled_at: row.polled_at,
    }
}

fn load_watches(conn: &Connection) -> rusqlite::Result<Vec<WatchRow>> {
    let mut statement = conn.prepare(
        "SELECT session_id, repo, number, watching, set_at, wakes,
                baseline_json, last_json, polled_at, event_json
         FROM pr_watches
         ORDER BY session_id",
    )?;
    let rows = statement.query_map([], |row| map_watch(row))?;
    rows.collect()
}

fn load_watch(conn: &Connection, session_id: &str) -> rusqlite::Result<Option<WatchRow>> {
    let mut statement = conn.prepare(
        "SELECT session_id, repo, number, watching, set_at, wakes,
                baseline_json, last_json, polled_at, event_json
         FROM pr_watches WHERE session_id = ?1",
    )?;
    let mut rows = statement.query_map([session_id], |row| map_watch(row))?;
    rows.next().transpose()
}

fn map_watch(row: &rusqlite::Row<'_>) -> rusqlite::Result<WatchRow> {
    Ok(WatchRow {
        session_id: row.get(0)?,
        repo: row.get(1)?,
        number: row.get(2)?,
        watching: row.get::<_, i64>(3)? != 0,
        set_at: row.get(4)?,
        wakes: row.get(5)?,
        baseline_json: row.get(6)?,
        last_json: row.get(7)?,
        polled_at: row.get(8)?,
        event_json: row.get(9)?,
    })
}

fn load_sessions(conn: &Connection) -> rusqlite::Result<HashMap<String, SessionFlag>> {
    let mut statement = conn.prepare(
        "SELECT id, archived, linked_work_item_json FROM sessions
         WHERE linked_work_item_json IS NOT NULL
            OR id IN (SELECT session_id FROM pr_watches)",
    )?;
    let rows = statement.query_map([], |row| {
        let id: String = row.get(0)?;
        let archived: i64 = row.get(1)?;
        let link_json: Option<String> = row.get(2)?;
        Ok((
            id,
            SessionFlag {
                archived: archived != 0,
                link: parse_link_json(link_json),
            },
        ))
    })?;
    rows.collect()
}

/// Hand out the pending event once. A second call, or a different kind, gets
/// nothing and leaves a different kind in place.
fn take_event(
    conn: &mut Connection,
    session_id: &str,
    kind: &str,
) -> Result<Option<PrEvent>, String> {
    validate_id(session_id, "session")?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let json: Option<String> = tx
        .query_row(
            "SELECT event_json FROM pr_watches
             WHERE session_id = ?1 AND event_json IS NOT NULL",
            [session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some(json) = json else {
        tx.commit().map_err(|error| error.to_string())?;
        return Ok(None);
    };
    let event: PrEvent = serde_json::from_str(&json).map_err(|error| error.to_string())?;
    if event.kind != kind {
        tx.commit().map_err(|error| error.to_string())?;
        return Ok(None);
    }
    let updated = tx
        .execute(
            "UPDATE pr_watches SET event_json = NULL
             WHERE session_id = ?1 AND event_json IS NOT NULL",
            [session_id],
        )
        .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    if updated != 1 {
        return Ok(None);
    }
    Ok(Some(event))
}

#[tauri::command(async)]
pub fn pr_watch_set(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session_id: String,
    by: String,
) -> Result<PrCard, String> {
    let card = set_watch_at(store.inner(), &session_id, &by, now_millis(), &gh_fetch)?;
    let _ = app.emit(UPDATED, ());
    Ok(card)
}

#[tauri::command(async)]
pub fn pr_watch_clear(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session_id: String,
) -> Result<(), String> {
    let mut conn = store.lock_conn()?;
    clear_watch(&mut conn, &session_id)?;
    drop(conn);
    let _ = app.emit(UPDATED, ());
    Ok(())
}

#[tauri::command(async)]
pub fn pr_watch_poll(
    app: AppHandle,
    store: State<'_, SessionStore>,
    interval_ms: u64,
) -> Result<PrPollResult, String> {
    let outcome = poll_at(store.inner(), interval_ms, now_millis(), &gh_fetch)?;
    if outcome.changed {
        let _ = app.emit(UPDATED, ());
    }
    Ok(outcome.result)
}

#[tauri::command(async)]
pub fn pr_watch_cards(store: State<'_, SessionStore>) -> Result<Vec<PrCard>, String> {
    let conn = store.lock_conn()?;
    list_cards(&conn, now_millis())
}

#[tauri::command(async)]
pub fn pr_watch_take(
    store: State<'_, SessionStore>,
    session_id: String,
    kind: String,
) -> Result<Option<PrEvent>, String> {
    let mut conn = store.lock_conn()?;
    take_event(&mut conn, &session_id, &kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    fn snapshot(head: &str, checks: &[(&str, &str)], reviews: &[PrReviewLine]) -> PrSnapshot {
        PrSnapshot {
            state: "open".into(),
            head: head.into(),
            title: "Fix the parser".into(),
            url: "https://github.com/acme/web/pull/42".into(),
            checks: checks
                .iter()
                .map(|(name, state)| PrCheckLine {
                    name: (*name).into(),
                    state: (*state).into(),
                })
                .collect(),
            reviews: reviews.to_vec(),
        }
    }

    fn review(id: &str, author: &str, state: &str, body: &str) -> PrReviewLine {
        PrReviewLine {
            id: id.into(),
            author: author.into(),
            state: state.into(),
            body: body.into(),
        }
    }

    fn check_run(name: &str, status: &str, conclusion: &str) -> Value {
        json!({
            "__typename": "CheckRun",
            "name": name,
            "status": status,
            "conclusion": conclusion
        })
    }

    fn view(
        number: u64,
        state: &str,
        head: &str,
        title: &str,
        merged_at: Option<&str>,
        checks: Value,
        reviews: Value,
    ) -> String {
        let merged_at = match merged_at {
            Some(value) => Value::String(value.into()),
            None if state.eq_ignore_ascii_case("merged") => {
                Value::String("2026-06-01T00:00:00Z".into())
            }
            None => Value::Null,
        };
        json!({
            "number": number,
            "title": title,
            "url": format!("https://github.com/acme/web/pull/{number}"),
            "state": state,
            "headRefOid": head,
            "mergedAt": merged_at,
            "statusCheckRollup": checks,
            "reviews": reviews,
        })
        .to_string()
    }

    fn open_view(number: u64, head: &str, failed: Option<&str>) -> String {
        let checks = match failed {
            Some(name) => json!([check_run(name, "COMPLETED", "FAILURE")]),
            None => json!([check_run("lint", "COMPLETED", "SUCCESS")]),
        };
        view(
            number,
            "OPEN",
            head,
            "Fix the parser",
            None,
            checks,
            json!([]),
        )
    }

    fn pr_link(number: u64) -> String {
        format!(
            r#"{{"kind":"pr","repo":"acme/web","number":{number},"url":"https://github.com/acme/web/pull/{number}"}}"#
        )
    }

    fn seed(conn: &Connection, id: &str, link: Option<&str>, archived: bool) {
        conn.execute(
            "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title,
             created_at, updated_at, has_user_message)
             VALUES (?1, '/tmp/repo', 'codex', '', 'supervised', 'A saved conversation', 1, 1, 1)",
            [id],
        )
        .unwrap();
        if let Some(link) = link {
            conn.execute(
                "UPDATE sessions SET linked_work_item_json = ?1 WHERE id = ?2",
                params![link, id],
            )
            .unwrap();
        }
        if archived {
            conn.execute("UPDATE sessions SET archived = 1 WHERE id = ?1", [id])
                .unwrap();
        }
    }

    fn insert_watch(
        conn: &Connection,
        id: &str,
        number: i64,
        watching: i64,
        wakes: i64,
        polled_at: i64,
        last_json: Option<&str>,
    ) {
        conn.execute(
            "INSERT INTO pr_watches (
                session_id, repo, number, watching, set_at, wakes, last_json, polled_at
             ) VALUES (?1, 'acme/web', ?2, ?3, ?4, ?5, ?6, ?4)",
            params![id, number, watching, polled_at, wakes, last_json],
        )
        .unwrap();
    }

    fn open_store() -> SessionStore {
        SessionStore::open_in_memory().unwrap()
    }

    #[test]
    fn checks_summary_counts_passed_failed_and_pending_and_ignores_skipped() {
        let summary = checks_summary(&snapshot(
            "aaa",
            &[
                ("lint", "passed"),
                ("unit", "failed"),
                ("e2e", "pending"),
                ("docs", "skipped"),
                ("types", "passed"),
                ("nightly", "skipped"),
            ],
            &[],
        ));
        assert_eq!(
            summary,
            ChecksSummary {
                passed: 2,
                failed: 1,
                pending: 1,
            }
        );
    }

    #[test]
    fn failed_now_is_true_only_when_settled_and_something_failed() {
        let pending_and_failed = snapshot("aaa", &[("lint", "failed"), ("unit", "pending")], &[]);
        let all_passed = snapshot("aaa", &[("lint", "passed")], &[]);
        let empty = snapshot("aaa", &[], &[]);
        let only_failed = snapshot("aaa", &[("lint", "failed"), ("docs", "skipped")], &[]);
        assert!(!failed_now(&pending_and_failed));
        assert!(!failed_now(&all_passed));
        assert!(!failed_now(&empty));
        assert!(failed_now(&only_failed));
    }

    #[test]
    fn wake_reason_fires_for_new_failed_checks_only() {
        let baseline = snapshot("aaa", &[("lint", "failed")], &[]);
        assert_eq!(
            wake_reason(&baseline, &snapshot("aaa", &[("lint", "failed")], &[])),
            None
        );
        let pushed = wake_reason(&baseline, &snapshot("bbb", &[("lint", "failed")], &[])).unwrap();
        assert_eq!(pushed.failed, vec!["lint".to_string()]);
        assert!(pushed.reviews.is_empty());
        let pending = snapshot("aaa", &[("lint", "failed"), ("unit", "pending")], &[]);
        let settled = snapshot("aaa", &[("lint", "failed"), ("unit", "passed")], &[]);
        assert!(wake_reason(&pending, &settled).is_some());
        let renamed = wake_reason(&baseline, &snapshot("aaa", &[("unit", "failed")], &[])).unwrap();
        assert_eq!(renamed.failed, vec!["unit".to_string()]);
        assert_eq!(
            wake_reason(&baseline, &snapshot("bbb", &[("lint", "passed")], &[])),
            None
        );
    }

    #[test]
    fn wake_reason_lists_only_new_reviews() {
        let baseline = snapshot("aaa", &[("lint", "passed")], &[review("1", "ada", "COMMENTED", "hi")]);
        let same = snapshot("aaa", &[("lint", "passed")], &[review("1", "ada", "COMMENTED", "edited")]);
        assert_eq!(wake_reason(&baseline, &same), None);
        let added = snapshot(
            "aaa",
            &[("lint", "passed")],
            &[
                review("1", "ada", "COMMENTED", "hi"),
                review("2", "bea", "APPROVED", "ship shape"),
            ],
        );
        let wake = wake_reason(&baseline, &added).unwrap();
        assert!(wake.failed.is_empty());
        assert_eq!(wake.reviews, vec![review("2", "bea", "APPROVED", "ship shape")]);
    }

    #[test]
    fn wake_reason_includes_failures_and_reviews_together() {
        let baseline = snapshot("aaa", &[("lint", "passed")], &[review("1", "ada", "COMMENTED", "hi")]);
        let now = snapshot(
            "bbb",
            &[("lint", "failed")],
            &[
                review("1", "ada", "COMMENTED", "hi"),
                review("2", "bea", "CHANGES_REQUESTED", "Rename it"),
            ],
        );
        let wake = wake_reason(&baseline, &now).unwrap();
        assert_eq!(wake.failed, vec!["lint".to_string()]);
        assert_eq!(
            wake.reviews,
            vec![review("2", "bea", "CHANGES_REQUESTED", "Rename it")]
        );
    }

    #[test]
    fn wake_text_tells_the_agent_what_changed() {
        let pr = PrWakeTarget {
            number: 42,
            title: "Fix the parser",
        };
        let both = PrWake {
            failed: vec!["lint".into(), "unit".into()],
            reviews: vec![review("2", "ada", "CHANGES_REQUESTED", "Rename the helper.")],
        };
        assert_eq!(
            wake_text(&pr, &both),
            "PR #42 (Fix the parser) changed while you were waiting.\n\
Failed checks:\n\
- lint\n\
- unit\n\
New reviews:\n\
- ada (CHANGES_REQUESTED): Rename the helper.\n\
You asked to be woken for this PR. Carry on with it."
        );
        let reviews_only = PrWake {
            failed: Vec::new(),
            reviews: vec![review("3", "ada", "APPROVED", "Looks right.")],
        };
        assert_eq!(
            wake_text(&pr, &reviews_only),
            "PR #42 (Fix the parser) changed while you were waiting.\n\
New reviews:\n\
- ada (APPROVED): Looks right.\n\
You asked to be woken for this PR. Carry on with it."
        );
        assert!(!wake_text(&pr, &both).to_lowercase().contains("commit"));
        assert!(!wake_text(&pr, &both).to_lowercase().contains("push"));
    }

    #[test]
    fn parse_pr_view_uses_the_check_states_and_drops_pending_reviews() {
        let long = "x".repeat(601);
        let parsed = parse_pr_view(&view(
            42,
            "OPEN",
            "abc123",
            "Fix the parser",
            None,
            json!([
                check_run("lint", "COMPLETED", "SUCCESS"),
                check_run("lint", "COMPLETED", "FAILURE"),
                check_run("unit", "IN_PROGRESS", "FAILURE"),
                check_run("docs", "COMPLETED", "SKIPPED"),
                check_run("nightly", "COMPLETED", "NEUTRAL"),
                check_run("deploy", "COMPLETED", "CANCELLED"),
                check_run("slow", "COMPLETED", "TIMED_OUT"),
                check_run("scan", "COMPLETED", "ACTION_REQUIRED"),
                check_run("types", "COMPLETED", "ERROR"),
                check_run("boot", "COMPLETED", "STARTUP_FAILURE"),
                check_run("stale", "COMPLETED", "STALE"),
                {
                    "__typename": "StatusContext",
                    "context": "ci/external",
                    "state": "SUCCESS"
                }
            ]),
            json!([
                {"id": "pending-1", "author": {"login": "ada"}, "state": "PENDING", "body": "secret"},
                {"id": 99, "author": {"login": "bea"}, "state": "APPROVED", "body": long}
            ]),
        ))
        .unwrap();
        let lint = parsed.checks.iter().find(|check| check.name == "lint").unwrap();
        assert_eq!(lint.state, "failed");
        assert_eq!(parsed.checks.iter().filter(|check| check.name == "lint").count(), 1);
        assert_eq!(
            parsed
                .checks
                .iter()
                .find(|check| check.name == "unit")
                .unwrap()
                .state,
            "pending"
        );
        assert_eq!(
            parsed
                .checks
                .iter()
                .find(|check| check.name == "docs")
                .unwrap()
                .state,
            "skipped"
        );
        assert_eq!(
            parsed
                .checks
                .iter()
                .find(|check| check.name == "nightly")
                .unwrap()
                .state,
            "passed"
        );
        for name in ["deploy", "slow", "scan", "types", "boot"] {
            assert_eq!(
                parsed
                    .checks
                    .iter()
                    .find(|check| check.name == name)
                    .unwrap()
                    .state,
                "failed",
                "{name}"
            );
        }
        assert_eq!(
            parsed
                .checks
                .iter()
                .find(|check| check.name == "stale")
                .unwrap()
                .state,
            "pending"
        );
        assert_eq!(
            parsed
                .checks
                .iter()
                .find(|check| check.name == "ci/external")
                .unwrap()
                .state,
            "passed"
        );
        assert_eq!(parsed.reviews.len(), 1);
        assert_eq!(parsed.reviews[0].id, "99");
        assert_eq!(parsed.reviews[0].author, "bea");
        assert_eq!(parsed.reviews[0].body.chars().count(), 600);
        let merged = parse_pr_view(&view(
            7,
            "CLOSED",
            "deadbeef",
            "Landed",
            Some("2026-06-01T00:00:00Z"),
            json!([]),
            json!([]),
        ))
        .unwrap();
        assert_eq!(merged.state, "merged");
        assert!(parse_pr_view(r#"{"state":"OPEN","headRefOid":""}"#).is_err());
    }

    #[test]
    fn merged_or_closed_emits_one_event_and_never_a_second() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "m-chat", Some(&pr_link(7)), false);
            seed(&conn, "c-chat", Some(&pr_link(8)), false);
        }
        let mode = Mutex::new("open");
        let calls = Mutex::new(Vec::new());
        let fetch = |repo: &str, number: u64| -> Result<String, String> {
            assert_eq!(repo, "acme/web");
            calls.lock().unwrap().push(number);
            let failed = json!([check_run("lint", "COMPLETED", "FAILURE")]);
            let open = json!([check_run("lint", "COMPLETED", "SUCCESS")]);
            let checks = if *mode.lock().unwrap() == "done" && number == 7 {
                failed
            } else {
                open
            };
            let state = if *mode.lock().unwrap() == "done" {
                if number == 7 {
                    "MERGED"
                } else {
                    "CLOSED"
                }
            } else {
                "OPEN"
            };
            let head = if number == 7 { "deadbeef" } else { "cafebabe" };
            Ok(view(number, state, head, "Fix the parser", None, checks, json!([])))
        };
        set_watch_at(&store, "m-chat", "agent", 1_000, &fetch).unwrap();
        set_watch_at(&store, "c-chat", "agent", 1_000, &fetch).unwrap();
        *mode.lock().unwrap() = "done";
        calls.lock().unwrap().clear();
        let first = poll_at(&store, 0, 2_000, &fetch).unwrap();
        assert_eq!(first.result.events.len(), 2);
        let merged = first
            .result
            .events
            .iter()
            .find(|event| event.session_id == "m-chat")
            .unwrap();
        assert_eq!(merged.kind, "merged");
        assert_eq!(merged.text, "PR #7 was merged.");
        assert_eq!(merged.head, "deadbeef");
        assert!(!merged.text.contains("Failed checks"));
        let closed = first
            .result
            .events
            .iter()
            .find(|event| event.session_id == "c-chat")
            .unwrap();
        assert_eq!(closed.kind, "closed");
        assert_eq!(closed.text, "PR #8 was closed.");
        {
            let mut conn = store.lock_conn().unwrap();
            assert_eq!(
                merged_head(&conn, "m-chat").as_deref(),
                Some("deadbeef")
            );
            assert_eq!(merged_head(&conn, "c-chat"), None);
            assert_eq!(take_event(&mut conn, "m-chat", "merged").unwrap().unwrap().kind, "merged");
            assert!(take_event(&mut conn, "m-chat", "merged").unwrap().is_none());
            assert_eq!(take_event(&mut conn, "c-chat", "closed").unwrap().unwrap().kind, "closed");
        }
        calls.lock().unwrap().clear();
        let second = poll_at(&store, 0, 2_000 + WEEK_MS, &fetch).unwrap();
        assert!(second.result.events.is_empty());
        assert_eq!(calls.lock().unwrap().as_slice(), &[8u64]);
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "already", Some(&pr_link(9)), false);
            seed(&conn, "shut", Some(&pr_link(10)), false);
        }
        let already = set_watch_at(&store, "already", "person", 3_000, &|_, number| {
            Ok(view(
                number,
                "MERGED",
                "abc",
                "Old",
                None,
                json!([]),
                json!([]),
            ))
        });
        assert_eq!(already.unwrap_err(), "That pull request is already merged.");
        let shut = set_watch_at(&store, "shut", "person", 3_000, &|_, number| {
            Ok(view(
                number,
                "CLOSED",
                "abc",
                "Old",
                None,
                json!([]),
                json!([]),
            ))
        });
        assert_eq!(shut.unwrap_err(), "That pull request is already closed.");
    }

    #[test]
    fn agent_cannot_watch_again_after_five_wakes_until_a_person_resets() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(4)), false);
            seed(&conn, "plain", None, false);
        }
        let failed = Mutex::new(false);
        let fetch = |_: &str, number: u64| {
            let bad = *failed.lock().unwrap();
            Ok(open_view(number, "aaa", bad.then_some("lint")))
        };
        for _ in 0..5 {
            *failed.lock().unwrap() = false;
            set_watch_at(&store, "chat", "agent", 1_000, &fetch).unwrap();
            *failed.lock().unwrap() = true;
            let polled = poll_at(&store, 0, 1_000, &fetch).unwrap();
            assert_eq!(polled.result.events.len(), 1);
            assert_eq!(polled.result.events[0].kind, "wake");
        }
        let card = list_cards(&store.lock_conn().unwrap(), 1_000).unwrap();
        assert_eq!(card[0].wakes, 5);
        assert!(!card[0].watching);
        let refused = set_watch_at(&store, "chat", "agent", 2_000, &fetch).unwrap_err();
        assert_eq!(
            refused,
            "This PR has woken this chat 5 times. Ask the person before watching it again."
        );
        let still = list_cards(&store.lock_conn().unwrap(), 2_000).unwrap();
        assert_eq!(still[0].wakes, 5);
        clear_watch(&mut store.lock_conn().unwrap(), "chat").unwrap();
        let cleared = list_cards(&store.lock_conn().unwrap(), 2_000).unwrap();
        assert_eq!(cleared.len(), 1);
        assert!(!cleared[0].watching);
        assert_eq!(cleared[0].wakes, 5);
        *failed.lock().unwrap() = false;
        let reset = set_watch_at(&store, "chat", "person", 3_000, &fetch).unwrap();
        assert_eq!(reset.wakes, 0);
        assert!(reset.watching);
        let missing = set_watch_at(&store, "plain", "agent", 3_000, &fetch).unwrap_err();
        assert_eq!(missing, "This chat has no linked pull request.");
    }

    #[test]
    fn a_watch_expires_after_seven_days() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(5)), false);
        }
        let failed = Mutex::new(false);
        let fetch = |_: &str, number: u64| {
            Ok(open_view(
                number,
                if *failed.lock().unwrap() { "bbb" } else { "aaa" },
                (*failed.lock().unwrap()).then_some("lint"),
            ))
        };
        let started = 1_000_000;
        set_watch_at(&store, "chat", "agent", started, &fetch).unwrap();
        *failed.lock().unwrap() = true;
        let polled = poll_at(&store, 0, started + WEEK_MS + 1_000, &fetch).unwrap();
        assert!(polled.result.events.is_empty());
        assert_eq!(polled.result.cards.len(), 1);
        assert!(!polled.result.cards[0].watching);
        assert_eq!(polled.result.cards[0].failed, 1);
        assert_eq!(polled.result.cards[0].wakes, 0);
    }

    #[test]
    fn a_wake_turns_the_watch_off_until_set_again() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(6)), false);
        }
        let step = Mutex::new(0);
        let fetch = |_: &str, number: u64| {
            let step = *step.lock().unwrap();
            let (head, failed) = match step {
                0 => ("aaa", None),
                1 => ("bbb", Some("lint")),
                _ => ("ccc", Some("unit")),
            };
            Ok(open_view(number, head, failed))
        };
        set_watch_at(&store, "chat", "agent", 1_000, &fetch).unwrap();
        *step.lock().unwrap() = 1;
        let first = poll_at(&store, 0, 1_000, &fetch).unwrap();
        assert_eq!(first.result.events.len(), 1);
        assert_eq!(first.result.events[0].kind, "wake");
        assert_eq!(first.result.events[0].head, "bbb");
        assert!(first.result.events[0].text.contains("- lint"));
        assert!(first.result.events[0].text.starts_with(
            "PR #6 (Fix the parser) changed while you were waiting.\n"
        ));
        assert!(first.result.events[0]
            .text
            .ends_with("\nYou asked to be woken for this PR. Carry on with it."));
        assert!(!first.result.cards[0].watching);
        assert_eq!(first.result.cards[0].wakes, 1);
        *step.lock().unwrap() = 2;
        let second = poll_at(&store, 0, 1_000, &fetch).unwrap();
        assert_eq!(second.result.events.len(), 1);
        assert_eq!(second.result.events[0].head, "bbb");
        assert!(second.result.events[0].text.contains("- lint"));
        assert!(!second.result.events[0].text.contains("- unit"));
        assert_eq!(second.result.cards[0].wakes, 1);
        assert!(!second.result.cards[0].watching);
    }

    #[test]
    fn due_prs_are_the_oldest_twenty_with_watched_ones_sooner() {
        let now = 100_000;
        let interval = 1_000;
        let edge = vec![
            DueCandidate {
                id: "watched-due".into(),
                watching: true,
                polled_at: now - 1_000,
            },
            DueCandidate {
                id: "watched-early".into(),
                watching: true,
                polled_at: now - 999,
            },
            DueCandidate {
                id: "unwatched-due".into(),
                watching: false,
                polled_at: now - 5_000,
            },
            DueCandidate {
                id: "unwatched-early".into(),
                watching: false,
                polled_at: now - 4_999,
            },
        ];
        assert_eq!(
            due_ids(&edge, now, interval),
            vec!["unwatched-due".to_string(), "watched-due".to_string()]
        );
        let mut rows = vec![
            DueCandidate {
                id: "fresh-watched".into(),
                watching: true,
                polled_at: now - 999,
            },
            DueCandidate {
                id: "fresh-unwatched".into(),
                watching: false,
                polled_at: now - 4_999,
            },
            DueCandidate {
                id: "old-unwatched".into(),
                watching: false,
                polled_at: 0,
            },
        ];
        for index in 1..=22 {
            rows.push(DueCandidate {
                id: format!("w{index:02}"),
                watching: true,
                polled_at: index * 10,
            });
        }
        let mut expected = vec!["old-unwatched".to_string()];
        expected.extend((1..=19).map(|index| format!("w{index:02}")));
        assert_eq!(due_ids(&rows, now, interval), expected);
        assert!(polled_too_recently(1_000, 1_499, 1_000));
        assert!(!polled_too_recently(1_000, 1_500, 1_000));
    }

    #[test]
    fn poll_fetches_only_due_pull_requests() {
        let store = open_store();
        let now = 10_000i64;
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "old", Some(&pr_link(1)), false);
            seed(&conn, "fresh", Some(&pr_link(2)), false);
            seed(&conn, "slow", Some(&pr_link(3)), false);
            seed(&conn, "stale", Some(&pr_link(4)), false);
            insert_watch(&conn, "old", 1, 1, 0, 0, None);
            insert_watch(&conn, "fresh", 2, 1, 0, now - 500, None);
            insert_watch(&conn, "slow", 3, 0, 0, now - 4_000, None);
            insert_watch(&conn, "stale", 4, 0, 0, 0, None);
        }
        let seen = Mutex::new(Vec::new());
        let fetch = |_: &str, number: u64| {
            seen.lock().unwrap().push(number);
            Ok(open_view(number, "abc", None))
        };
        poll_at(&store, 1_000, now, &fetch).unwrap();
        assert_eq!(seen.lock().unwrap().as_slice(), &[1u64, 4]);
    }

    #[test]
    fn archived_unlinked_and_non_github_rows_are_deleted_but_merged_rows_stay_a_week() {
        let store = open_store();
        let now = 5_000i64;
        let merged = serde_json::to_string(&PrSnapshot {
            state: "merged".into(),
            head: "abc".into(),
            title: "Landed".into(),
            url: "https://github.com/acme/web/pull/4".into(),
            checks: vec![],
            reviews: vec![],
        })
        .unwrap();
        let open = serde_json::to_string(&snapshot("abc", &[], &[])).unwrap();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "archived-open", Some(&pr_link(1)), true);
            seed(&conn, "nolink", None, false);
            seed(
                &conn,
                "issue",
                Some(r#"{"kind":"issue","repo":"acme/web","number":3,"url":"https://github.com/acme/web/issues/3"}"#),
                false,
            );
            seed(&conn, "archived-merged", Some(&pr_link(4)), true);
            insert_watch(&conn, "archived-open", 1, 1, 0, now, Some(&open));
            insert_watch(&conn, "nolink", 2, 1, 2, now, Some(&open));
            insert_watch(&conn, "issue", 3, 0, 0, now, Some(&open));
            insert_watch(&conn, "archived-merged", 4, 0, 0, now, Some(&merged));
        }
        let fetch = |_: &str, _: u64| -> Result<String, String> {
            panic!("nothing here is due");
        };
        poll_at(&store, 1_000, now, &fetch).unwrap();
        let cards = list_cards(&store.lock_conn().unwrap(), now).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].session_id, "archived-merged");
        assert_eq!(cards[0].state, "merged");
        {
            let conn = store.lock_conn().unwrap();
            assert_eq!(merged_head(&conn, "archived-merged").as_deref(), Some("abc"));
        }
        poll_at(&store, 1_000, now + WEEK_MS + 1_000, &fetch).unwrap();
        assert!(list_cards(&store.lock_conn().unwrap(), now).unwrap().is_empty());
        assert_eq!(
            merged_head(&store.lock_conn().unwrap(), "archived-merged"),
            None
        );
    }

    #[test]
    fn a_changed_pull_request_link_starts_a_fresh_row() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(1)), false);
            insert_watch(&conn, "chat", 1, 1, 4, 50, Some(r#"{"state":"open","head":"old","title":"Old","url":"u","checks":[],"reviews":[]}"#));
            conn.execute(
                "UPDATE sessions SET linked_work_item_json = ?1 WHERE id = 'chat'",
                [pr_link(2)],
            )
            .unwrap();
        }
        let seen = Mutex::new(Vec::new());
        let fetch = |_: &str, number: u64| {
            seen.lock().unwrap().push(number);
            Ok(view(
                number,
                "OPEN",
                "newhead",
                "Second",
                None,
                json!([]),
                json!([]),
            ))
        };
        let polled = poll_at(&store, 0, 1_000, &fetch).unwrap();
        assert_eq!(seen.lock().unwrap().as_slice(), &[2u64]);
        assert_eq!(polled.result.cards.len(), 1);
        assert_eq!(polled.result.cards[0].number, 2);
        assert_eq!(polled.result.cards[0].title, "Second");
        assert!(!polled.result.cards[0].watching);
        assert_eq!(polled.result.cards[0].wakes, 0);
        assert!(polled.result.events.is_empty());
    }

    #[test]
    fn take_hands_out_the_pending_event_once() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(11)), false);
        }
        let failed = Mutex::new(false);
        let fetch = |_: &str, number: u64| {
            Ok(open_view(
                number,
                "aaa",
                (*failed.lock().unwrap()).then_some("lint"),
            ))
        };
        set_watch_at(&store, "chat", "agent", 1_000, &fetch).unwrap();
        *failed.lock().unwrap() = true;
        poll_at(&store, 0, 1_000, &fetch).unwrap();
        let mut conn = store.lock_conn().unwrap();
        assert!(take_event(&mut conn, "chat", "merged").unwrap().is_none());
        let event = take_event(&mut conn, "chat", "wake").unwrap().unwrap();
        assert_eq!(event.kind, "wake");
        assert!(event.text.contains("- lint"));
        assert!(take_event(&mut conn, "chat", "wake").unwrap().is_none());
    }

    #[test]
    fn a_fetch_error_keeps_the_old_snapshot_and_still_polls_the_next_pr() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "rate", Some(&pr_link(1)), false);
            seed(&conn, "ok", Some(&pr_link(2)), false);
        }
        let fail = Mutex::new(false);
        let fetch = |_: &str, number: u64| {
            if *fail.lock().unwrap() && number == 1 {
                return Err("api rate limit already exceeded".into());
            }
            Ok(open_view(number, "aaa", None))
        };
        let card = set_watch_at(&store, "rate", "agent", 1_000, &fetch).unwrap();
        set_watch_at(&store, "ok", "agent", 1_000, &fetch).unwrap();
        *fail.lock().unwrap() = true;
        let polled = poll_at(&store, 0, 5_000, &fetch).unwrap();
        let rate = polled
            .result
            .cards
            .iter()
            .find(|card| card.session_id == "rate")
            .unwrap();
        assert_eq!(rate.polled_at, card.polled_at);
        assert_eq!(rate.title, card.title);
        assert_eq!(rate.state, "open");
        assert_eq!(rate.failed, 0);
        assert!(polled.result.events.is_empty());
        let ok = polled
            .result
            .cards
            .iter()
            .find(|card| card.session_id == "ok")
            .unwrap();
        assert_eq!(ok.polled_at, 5_000);
    }

    #[test]
    fn two_polls_at_once_fetch_each_pr_once() {
        let store = Arc::new(open_store());
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(1)), false);
            insert_watch(&conn, "chat", 1, 1, 0, 0, None);
        }
        let calls = Arc::new(AtomicUsize::new(0));
        std::thread::scope(|scope| {
            for _ in 0..2 {
                let store = Arc::clone(&store);
                let calls = Arc::clone(&calls);
                scope.spawn(move || {
                    poll_at(&store, 1_000, 10_000, &|_, number| {
                        calls.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(80));
                        Ok(open_view(number, "abc", None))
                    })
                    .unwrap();
                });
            }
        });
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
