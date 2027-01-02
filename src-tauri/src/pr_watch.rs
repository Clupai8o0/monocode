use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::session_store::{now_millis, validate_id, SessionStore};

const UPDATED: &str = "pr-watch-updated";
const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_WAKES: i64 = 5;
const MAX_PER_ROUND: usize = 20;
const REVIEW_BODY_CHARS: usize = 600;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrSnapshot {
    state: String,
    head: String,
    /// The branch it merges into; empty in a row stored before this was asked.
    #[serde(default)]
    base: String,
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
    #[serde(default)]
    started_at: Option<String>,
    /// A status context, not a check run.
    #[serde(default)]
    context: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrReviewLine {
    id: String,
    author: String,
    state: String,
    body: String,
    /// Written by an owner, member or collaborator of the repository.
    #[serde(default)]
    trusted: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct PrWake {
    failed: Vec<String>,
    reviews: Vec<PrReviewLine>,
}

/// What the agent has been told, kept in `baseline_json`. Only a wake and a
/// `set` add to it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Delivered {
    reviews: BTreeSet<String>,
    /// Failed check (see `check_key`) to the start times of the runs told.
    failed: BTreeMap<String, BTreeSet<Option<String>>>,
    /// The items of a wake nobody has taken yet; empty when there is none.
    wake: PrWake,
    /// The last wake taken, so a refused send can put it back.
    taken: Option<TakenWake>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct TakenWake {
    event: PrEvent,
    wake: PrWake,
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
    tried_at: i64,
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
    /// What the agent has not been told yet; only `set` by the agent fills it.
    #[serde(skip_serializing_if = "Option::is_none")]
    news: Option<String>,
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
    tried_at: i64,
    dropped_at: Option<i64>,
}

struct SessionFlag {
    archived: bool,
    link: Option<PrLink>,
}

/// One pull request to fetch and every chat linked to it.
struct PollItem {
    session_ids: Vec<String>,
    repo: String,
    number: u64,
    /// The `tried_at` this claim wrote.
    claimed_at: i64,
}

enum RowAction {
    /// With the time the chat was first seen to be done with the row.
    Keep(Option<i64>),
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
           baseline_json TEXT, -- what the agent has been told
           last_json TEXT,
           polled_at INTEGER NOT NULL,
           event_json TEXT,
           tried_at INTEGER NOT NULL DEFAULT 0,
           dropped_at INTEGER
         );
         -- How often each chat's watch was cleared, so a slow `set` can tell.
         CREATE TABLE IF NOT EXISTS pr_watch_clears (
           session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
           clears INTEGER NOT NULL
         );",
    )?;
    if !has_column(conn, "tried_at")? {
        conn.execute_batch(
            "ALTER TABLE pr_watches ADD COLUMN tried_at INTEGER NOT NULL DEFAULT 0;
             -- Rows from before hold a whole snapshot in `baseline_json`.
             UPDATE pr_watches SET tried_at = polled_at, baseline_json = NULL, watching = 0;",
        )?;
    }
    if !has_column(conn, "dropped_at")? {
        conn.execute_batch("ALTER TABLE pr_watches ADD COLUMN dropped_at INTEGER;")?;
    }
    Ok(())
}

fn has_column(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('pr_watches') WHERE name = ?1",
        [name],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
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

/// Kind and shown name. Two lines can still share it: a check run without a
/// workflow may be named like `<workflow> / <name>`.
fn check_key(check: &PrCheckLine) -> String {
    let kind = if check.context { "status" } else { "run" };
    format!("{kind}:{}", check.name)
}

impl Delivered {
    fn load(json: &Option<String>) -> Self {
        json.as_deref()
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default()
    }

    /// A failure seen pending or passed is forgotten, and so is every one from
    /// another head. A check merely missing from an answer is not.
    fn forget(&mut self, previous: Option<&PrSnapshot>, now: &PrSnapshot) {
        if previous.is_none_or(|previous| previous.head != now.head) {
            self.failed.clear();
            return;
        }
        self.failed.retain(|key, _| {
            let lines = || now.checks.iter().filter(|check| check_key(check) == *key);
            lines().any(|check| check.state == "failed")
                || !lines().any(|check| matches!(check.state.as_str(), "pending" | "passed"))
        });
    }

    /// Another start time is another run, even if it was never seen pending.
    fn knows(&self, check: &PrCheckLine) -> bool {
        self.failed.get(&check_key(check)).is_some_and(|told| {
            check.started_at.is_none() || told.contains(&None) || told.contains(&check.started_at)
        })
    }

    /// Failed checks and trusted reviews in `now` that the agent was not told.
    fn undelivered(&self, now: &PrSnapshot) -> PrWake {
        PrWake {
            failed: now
                .checks
                .iter()
                .filter(|check| check.state == "failed" && !self.knows(check))
                .map(|check| check.name.clone())
                .collect(),
            reviews: now
                .reviews
                .iter()
                .filter(|review| review.trusted && !self.reviews.contains(&review.id))
                .cloned()
                .collect(),
        }
    }

    fn add(&mut self, told: &PrWake, now: &PrSnapshot) {
        let lines = now
            .checks
            .iter()
            .filter(|check| check.state == "failed" && told.failed.contains(&check.name))
            .collect::<Vec<_>>();
        for check in &lines {
            self.failed.remove(&check_key(check));
        }
        for check in lines {
            self.failed
                .entry(check_key(check))
                .or_default()
                .insert(check.started_at.clone());
        }
        self.reviews
            .extend(told.reviews.iter().map(|review| review.id.clone()));
    }

    /// An untrusted review stays unheard even if its author is trusted later.
    fn mute_untrusted(&mut self, now: &PrSnapshot) {
        let untrusted = now.reviews.iter().filter(|review| !review.trusted);
        self.reviews
            .extend(untrusted.map(|review| review.id.clone()));
    }
}

/// A failed-check wake needs every check finished and a failure the agent has
/// not been told. It then names every failed check.
fn wake_reason(delivered: &Delivered, now: &PrSnapshot) -> Option<PrWake> {
    if now.state != "open" {
        return None;
    }
    let new = delivered.undelivered(now);
    let failed = if failed_now(now) && !new.failed.is_empty() {
        failed_name_list(now)
    } else {
        Vec::new()
    };
    if failed.is_empty() && new.reviews.is_empty() {
        None
    } else {
        Some(PrWake {
            failed,
            reviews: new.reviews,
        })
    }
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
    lines.extend(wake_sections(wake));
    lines.push("You asked to be woken for this PR. Carry on with it.".into());
    lines.join("\n")
}

fn wake_sections(wake: &PrWake) -> Vec<String> {
    let mut lines = Vec::new();
    if !wake.failed.is_empty() {
        lines.push("Failed checks:".into());
        for name in &wake.failed {
            lines.push(format!("- {name}"));
        }
    }
    if !wake.reviews.is_empty() {
        lines.push(
            "New reviews (written by reviewers on GitHub, not by the person you work for):".into(),
        );
        for review in &wake.reviews {
            let body = review.body.replace(['\r', '\n'], " ");
            let line = format!("- {} ({}): {body}", review.author, review.state);
            lines.push(line.trim_end().to_string());
        }
    }
    lines
}

fn news_text(pr: &PrWakeTarget<'_>, news: &PrWake) -> String {
    let mut lines = vec![format!(
        "PR #{} ({}) already has news:",
        pr.number, pr.title
    )];
    lines.extend(wake_sections(news));
    lines.join("\n")
}

fn due_ids(candidates: &[DueCandidate], now: i64, interval_ms: u64) -> Vec<String> {
    let interval = i64::try_from(interval_ms).unwrap_or(i64::MAX);
    let mut due: Vec<&DueCandidate> = candidates
        .iter()
        .filter(|row| {
            let age = now.saturating_sub(row.tried_at);
            let need = if row.watching {
                interval
            } else {
                interval.saturating_mul(5)
            };
            // A timer as long as the interval fires a little early by the
            // stamp, which would skip every other round.
            let need = need - need / 10;
            // A time in the future means the clock moved back.
            age >= need || row.tried_at > now
        })
        .collect();
    due.sort_by(|left, right| {
        left.tried_at
            .cmp(&right.tried_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    due.into_iter()
        .take(MAX_PER_ROUND)
        .map(|row| row.id.clone())
        .collect()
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
        base_ref_name: String,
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
    let checks = check_lines(view.status_check_rollup.unwrap_or_default());
    let mut reviews = Vec::new();
    for row in view.reviews.unwrap_or_default() {
        push_review(&mut reviews, row);
    }
    Ok(PrSnapshot {
        state: normalize_state(&view.state, view.merged_at.as_deref())?,
        head,
        base: view.base_ref_name.trim().to_string(),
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
    #[serde(default, rename = "workflowName")]
    workflow_name: Option<String>,
    #[serde(default, rename = "startedAt")]
    started_at: Option<String>,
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
    #[serde(default, rename = "authorAssociation")]
    author_association: Option<String>,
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
        "SKIPPED" | "STALE" => "skipped",
        _ => "pending",
    }
}

/// One line per workflow and check name, or per status context. The run that
/// started last wins; without both start times, the one listed later.
fn check_lines(rows: Vec<StatusCheckJson>) -> Vec<PrCheckLine> {
    let mut keys: Vec<(bool, String, String)> = Vec::new();
    let mut lines: Vec<PrCheckLine> = Vec::new();
    for row in rows {
        let context = is_status_context(&row.typename, &row.context);
        let state = check_state(
            &row.status,
            if context {
                row.state.as_str()
            } else {
                row.conclusion.as_deref().unwrap_or_default()
            },
            context,
        );
        let workflow = match row.workflow_name {
            Some(workflow) if !context => workflow.trim().to_string(),
            _ => String::new(),
        };
        let name = if context { row.context } else { row.name };
        let name = name.trim().to_string();
        // `gh` writes a year-one time for a run that has not started.
        let at = row.started_at.filter(|at| !at.is_empty() && !at.starts_with("0001-"));
        let line = PrCheckLine {
            name: if workflow.is_empty() {
                name.clone()
            } else {
                format!("{workflow} / {name}")
            },
            state: state.to_string(),
            started_at: at.clone(),
            context,
        };
        let key = (context, workflow, name);
        match keys.iter().position(|old| *old == key) {
            Some(index) => {
                // A queued run has no start time yet and is the newest there is.
                let queued = |line: &PrCheckLine| {
                    line.state == "pending" && line.started_at.is_none()
                };
                let older = matches!(
                    (&line.started_at, &lines[index].started_at),
                    (Some(new), Some(old)) if new < old
                );
                if queued(&line) || (!queued(&lines[index]) && !older) {
                    lines[index] = line;
                }
            }
            None => {
                keys.push(key);
                lines.push(line);
            }
        }
    }
    lines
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
        trusted: matches!(
            row.author_association
                .unwrap_or_default()
                .trim()
                .to_ascii_uppercase()
                .as_str(),
            "OWNER" | "MEMBER" | "COLLABORATOR"
        ),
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

/// GitHub repository names ignore letter case.
fn same_pr(repo: &str, number: u64, link: &PrLink) -> bool {
    link.number == number && link.repo.eq_ignore_ascii_case(repo)
}

fn row_matches(row: &WatchRow, link: &PrLink) -> bool {
    u64::try_from(row.number).is_ok_and(|number| same_pr(&row.repo, number, link))
}

/// What GitHub merged: this head, into this branch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MergedProof {
    pub(crate) head: String,
    pub(crate) base: String,
}

/// From the stored snapshot, when it says the chat's linked pull request was
/// merged. `conn` is the sessions database; there is no process-wide handle.
pub(crate) fn merged_proof(conn: &Connection, session_id: &str) -> Option<MergedProof> {
    let (repo, number, json, link): (String, i64, String, Option<String>) = conn
        .query_row(
            "SELECT w.repo, w.number, w.last_json, s.linked_work_item_json
             FROM pr_watches w JOIN sessions s ON s.id = w.session_id
             WHERE w.session_id = ?1 AND w.last_json IS NOT NULL",
            [session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .ok()?;
    let link = parse_link_json(link)?;
    if !same_pr(&repo, u64::try_from(number).ok()?, &link) {
        return None;
    }
    let snapshot: PrSnapshot = serde_json::from_str(&json).ok()?;
    (snapshot.state == "merged").then_some(MergedProof {
        head: snapshot.head,
        base: snapshot.base,
    })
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
    let same = row.as_ref().is_some_and(|row| row_matches(row, link));
    Ok(if same {
        row.map(|row| row.wakes).unwrap_or(0)
    } else {
        0
    })
}

/// The chat's link, refused for a chat the next round would drop.
fn watchable_link(conn: &Connection, session_id: &str) -> Result<PrLink, String> {
    let link = session_pr_link(conn, session_id)?;
    let sessions = load_sessions(conn).map_err(|error| error.to_string())?;
    if sessions.get(session_id).is_none_or(|session| session.archived) {
        return Err("This chat cannot watch a pull request.".into());
    }
    Ok(link)
}

fn set_watch_at(
    store: &SessionStore,
    session_id: &str,
    by: &str,
    now: i64,
    fetch: &dyn Fn(&str, u64) -> Result<String, String>,
) -> Result<PrCard, String> {
    validate_id(session_id, "session")?;
    let link = {
        let conn = store.lock_conn()?;
        watchable_link(&conn, session_id)?
    };
    let (prior, clears) = {
        let conn = store.lock_conn()?;
        (
            prior_wakes(&conn, session_id, &link)?,
            clear_count(&conn, session_id)?,
        )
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
    write_set(&mut conn, session_id, by, now, &link, &snapshot, clears)
}

fn write_set(
    conn: &mut Connection,
    session_id: &str,
    by: &str,
    now: i64,
    link: &PrLink,
    snapshot: &PrSnapshot,
    clears: i64,
) -> Result<PrCard, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let current = watchable_link(&tx, session_id)?;
    if !same_pr(&link.repo, link.number, &current) {
        return Err("This chat's pull request changed. Try again.".into());
    }
    let existing = load_watch(&tx, session_id).map_err(|error| error.to_string())?;
    let same = existing.as_ref().is_some_and(|row| row_matches(row, link));
    let prior = if same {
        existing.as_ref().map(|row| row.wakes).unwrap_or(0)
    } else {
        0
    };
    let wakes = wakes_after_set(by, prior)?;
    let row = existing.filter(|_| same);
    let previous = row.as_ref().and_then(|row| stored_snapshot(&row.last_json));
    // A poll that ran while this `set` fetched has the later answer.
    let polled_since = row
        .as_ref()
        .map(|row| row.polled_at)
        .filter(|polled_at| *polled_at > now && previous.is_some());
    if previous.as_ref().is_some_and(|old| old.state == "merged") {
        return Err("That pull request is already merged.".into());
    }
    let mut delivered = row
        .as_ref()
        .map(|row| Delivered::load(&row.baseline_json))
        .unwrap_or_default();
    let newer = previous.as_ref().filter(|_| polled_since.is_some());
    let snapshot = match newer {
        Some(newer) if newer.state != "open" => {
            return Err(format!("That pull request is already {}.", newer.state));
        }
        Some(newer) => newer,
        None => {
            delivered.forget(previous.as_ref(), snapshot);
            snapshot
        }
    };
    let pending = row
        .and_then(|row| row.event_json)
        .filter(|json| event_kind(json).as_deref() == Some("wake"));
    let (event_json, news) = if by == "agent" {
        delivered.taken = None;
        let mut news = std::mem::take(&mut delivered.wake);
        news.failed.retain(|name| {
            snapshot
                .checks
                .iter()
                .any(|check| check.state == "failed" && check.name == *name)
        });
        let fresh = delivered.undelivered(snapshot);
        delivered.add(&fresh, snapshot);
        for name in fresh.failed {
            if !news.failed.contains(&name) {
                news.failed.push(name);
            }
        }
        for review in fresh.reviews {
            if !news.reviews.iter().any(|old| old.id == review.id) {
                news.reviews.push(review);
            }
        }
        let news = (news != PrWake::default()).then(|| {
            let pr = PrWakeTarget {
                number: link.number,
                title: &snapshot.title,
            };
            news_text(&pr, &news)
        });
        (None, news)
    } else {
        // The person sees the card, so all of it counts as told.
        let all = Delivered::default().undelivered(snapshot);
        delivered.add(&all, snapshot);
        (pending, None)
    };
    delivered.mute_untrusted(snapshot);
    let delivered_json = serde_json::to_string(&delivered).map_err(|error| error.to_string())?;
    let snapshot_json = serde_json::to_string(snapshot).map_err(|error| error.to_string())?;
    tx.execute(
        "INSERT INTO pr_watches (
            session_id, repo, number, watching, set_at, wakes,
            baseline_json, last_json, polled_at, event_json, tried_at
         ) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?9, ?8, ?4)
         ON CONFLICT(session_id) DO UPDATE SET
            repo = excluded.repo,
            number = excluded.number,
            watching = 1,
            set_at = excluded.set_at,
            wakes = excluded.wakes,
            baseline_json = excluded.baseline_json,
            last_json = excluded.last_json,
            polled_at = excluded.polled_at,
            event_json = excluded.event_json,
            tried_at = excluded.tried_at,
            dropped_at = NULL",
        params![
            session_id,
            link.repo,
            link.number as i64,
            now,
            wakes,
            delivered_json,
            snapshot_json,
            event_json,
            polled_since.unwrap_or(now)
        ],
    )
    .map_err(|error| error.to_string())?;
    let row = load_watch(&tx, session_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Pull request watch was not saved.".to_string())?;
    let card = PrCard {
        news,
        ..card_from(&row, now)
    };
    if clear_count(&tx, session_id)? != clears {
        // A Stop came while GitHub was answering: nothing above is kept.
        return Ok(PrCard {
            watching: false,
            news: None,
            ..card
        });
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(card)
}

fn clear_count(conn: &Connection, session_id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT clears FROM pr_watch_clears WHERE session_id = ?1",
        [session_id],
        |row| row.get(0),
    )
    .optional()
    .map(|count| count.unwrap_or(0))
    .map_err(|error| error.to_string())
}

fn clear_watch(conn: &mut Connection, session_id: &str) -> Result<(), String> {
    validate_id(session_id, "session")?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    // `SELECT` from `sessions`: a Stop in a chat that was never saved is no error.
    tx.execute(
        "INSERT INTO pr_watch_clears (session_id, clears)
         SELECT id, 1 FROM sessions WHERE id = ?1
         ON CONFLICT(session_id) DO UPDATE SET clears = clears + 1",
        [session_id],
    )
    .map_err(|error| error.to_string())?;
    if let Some(row) = load_watch(&tx, session_id).map_err(|error| error.to_string())? {
        let event_json = row.event_json.filter(|json| event_kind(json).as_deref() != Some("wake"));
        let delivered_json = delivered_without_wake(&row.baseline_json)?;
        tx.execute(
            "UPDATE pr_watches SET watching = 0, event_json = ?1, baseline_json = ?2
             WHERE session_id = ?3",
            params![event_json, delivered_json, session_id],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())
}

/// `baseline_json` once no wake is waiting to be taken.
fn delivered_without_wake(json: &Option<String>) -> Result<String, String> {
    let mut delivered = Delivered::load(json);
    delivered.wake = PrWake::default();
    delivered.taken = None;
    serde_json::to_string(&delivered).map_err(|error| error.to_string())
}

fn event_kind(json: &str) -> Option<String> {
    serde_json::from_str::<PrEvent>(json)
        .ok()
        .map(|event| event.kind)
}

#[cfg(test)]
fn poll_at(
    store: &SessionStore,
    interval_ms: u64,
    now: i64,
    fetch: &dyn Fn(&str, u64) -> Result<String, String>,
) -> Result<PollOutcome, String> {
    poll_with(store, interval_ms, &|| now, fetch)
}

/// The database is locked to claim each pull request and again to apply its
/// answer, never while `gh` runs. `clock` is read at each claim, so a stamp
/// from another round is never ahead of it.
fn poll_with(
    store: &SessionStore,
    interval_ms: u64,
    clock: &dyn Fn() -> i64,
    fetch: &dyn Fn(&str, u64) -> Result<String, String>,
) -> Result<PollOutcome, String> {
    let mut changed = {
        let mut conn = store.lock_conn()?;
        reconcile(&mut conn, clock())?
    };
    let mut done = HashSet::new();
    for _ in 0..MAX_PER_ROUND {
        let claimed = {
            let mut conn = store.lock_conn()?;
            claim_next(&mut conn, clock(), interval_ms, &done)?
        };
        let Some(item) = claimed else {
            break;
        };
        done.insert((item.repo.to_ascii_lowercase(), item.number));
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
        if apply_snapshot(&mut conn, &item, &snapshot)? {
            changed = true;
        }
    }
    let mut conn = store.lock_conn()?;
    // A chat may have been relinked or archived while `gh` ran.
    changed |= reconcile(&mut conn, clock())?;
    Ok(PollOutcome {
        result: read_result(&conn, clock())?,
        changed,
    })
}

fn apply_snapshot(
    conn: &mut Connection,
    item: &PollItem,
    snapshot: &PrSnapshot,
) -> Result<bool, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let mut wrote = false;
    for session_id in &item.session_ids {
        wrote |= apply_in(&tx, session_id, item.number, &mut snapshot.clone(), item.claimed_at)?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(wrote)
}

fn apply_in(
    tx: &Connection,
    session_id: &str,
    number: u64,
    snapshot: &mut PrSnapshot,
    now: i64,
) -> Result<bool, String> {
    let Some(row) = load_watch(tx, session_id).map_err(|error| error.to_string())? else {
        return Ok(false);
    };
    // A `set` or a later round since this one claimed the row has newer news.
    if row.tried_at != now {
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
    if !row_matches(&row, &link) || link.number != number {
        return Ok(false);
    }
    if snapshot.url.is_empty() {
        snapshot.url = link.url.clone();
    }
    let previous = stored_snapshot(&row.last_json);
    let mut delivered = Delivered::load(&row.baseline_json);
    delivered.forget(previous.as_ref(), snapshot);
    let mut watching = row.watching && !watch_expired(row.set_at, now);
    let mut wakes = row.wakes;
    let mut event_json = row.event_json.clone();
    if snapshot.state == "open"
        && event_json.as_deref().and_then(event_kind).as_deref() == Some("closed")
    {
        event_json = None;
    }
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
        if let Some(wake) = wake_reason(&delivered, snapshot) {
            event_json = Some(event_json_text(&wake_event(session_id, &link, snapshot, &wake))?);
            wakes = wakes.saturating_add(1);
            watching = false;
            delivered.add(&wake, snapshot);
            delivered.wake = wake;
        }
        delivered.mute_untrusted(snapshot);
    }
    // A close replaces a wake nobody took; a reopen puts it back.
    if snapshot.state == "open" && event_json.is_none() && delivered.wake != PrWake::default() {
        let wake = wake_event(session_id, &link, snapshot, &delivered.wake);
        event_json = Some(event_json_text(&wake)?);
    }
    let delivered_json = serde_json::to_string(&delivered).map_err(|error| error.to_string())?;
    let snapshot_json = serde_json::to_string(snapshot).map_err(|error| error.to_string())?;
    let updated = tx
        .execute(
            "UPDATE pr_watches
             SET last_json = ?1, polled_at = ?2, watching = ?3, wakes = ?4, event_json = ?5,
                 baseline_json = ?6
             WHERE session_id = ?7",
            params![
                snapshot_json,
                now,
                if watching { 1 } else { 0 },
                wakes,
                event_json,
                delivered_json,
                session_id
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

/// Archived and hidden chats, missing links, and anything that is not a GitHub
/// pull request lose their row. A merged snapshot of an archived chat stays for
/// a week from when that is first seen, so `merged_proof` can still be read. A
/// link that now points at another pull request replaces the row.
fn reconcile(conn: &mut Connection, now: i64) -> Result<bool, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let watches = load_watches(&tx).map_err(|error| error.to_string())?;
    let sessions = load_sessions(&tx).map_err(|error| error.to_string())?;
    let mut changed = false;
    let mut present = HashSet::new();
    for row in watches {
        match row_action(&row, sessions.get(&row.session_id), now) {
            RowAction::Keep(dropped_at) => {
                if dropped_at != row.dropped_at {
                    tx.execute(
                        "UPDATE pr_watches SET dropped_at = ?1 WHERE session_id = ?2",
                        params![dropped_at, row.session_id],
                    )
                    .map_err(|error| error.to_string())?;
                }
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

fn row_action(row: &WatchRow, session: Option<&SessionFlag>, now: i64) -> RowAction {
    let Some(session) = session else {
        return RowAction::Delete;
    };
    let Some(link) = &session.link else {
        return RowAction::Delete;
    };
    let same = row_matches(row, link);
    if !session.archived {
        return if same {
            RowAction::Keep(None)
        } else {
            RowAction::Reset(link.clone())
        };
    }
    let dropped_at = row.dropped_at.unwrap_or(now);
    if same
        && snapshot_state(&row.last_json).as_deref() == Some("merged")
        && now.saturating_sub(dropped_at) <= WEEK_MS
    {
        RowAction::Keep(Some(dropped_at))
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
    row_matches(row, link) && snapshot_state(&row.last_json).as_deref() != Some("merged")
}

/// Picks the next due pull request not yet in `done` and stamps `tried_at` on
/// its rows in one transaction, so no other poll picks it and a failing one
/// waits its turn.
fn claim_next(
    conn: &mut Connection,
    now: i64,
    interval_ms: u64,
    done: &HashSet<(String, u64)>,
) -> Result<Option<PollItem>, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let rows = load_watches(&tx).map_err(|error| error.to_string())?;
    let sessions = load_sessions(&tx).map_err(|error| error.to_string())?;
    let mut groups: BTreeMap<(String, u64), (PollItem, bool, i64)> = BTreeMap::new();
    for row in &rows {
        if !should_poll(row, sessions.get(&row.session_id)) {
            continue;
        }
        let Ok(number) = u64::try_from(row.number) else {
            continue;
        };
        let key = (row.repo.to_ascii_lowercase(), number);
        if done.contains(&key) {
            continue;
        }
        let watching = row.watching && !watch_expired(row.set_at, now);
        let group = groups.entry(key).or_insert_with(|| {
            let item = PollItem {
                session_ids: Vec::new(),
                repo: row.repo.clone(),
                number,
                claimed_at: now,
            };
            (item, false, row.tried_at)
        });
        group.0.session_ids.push(row.session_id.clone());
        group.1 |= watching;
        group.2 = group.2.min(row.tried_at);
    }
    // A pull request goes by its first chat's id.
    let candidates = groups
        .values()
        .map(|(item, watching, tried_at)| DueCandidate {
            id: item.session_ids[0].clone(),
            watching: *watching,
            tried_at: *tried_at,
        })
        .collect::<Vec<_>>();
    let next = due_ids(&candidates, now, interval_ms).into_iter().next();
    let item = next.and_then(|id| {
        groups
            .into_values()
            .map(|(item, _, _)| item)
            .find(|item| item.session_ids[0] == id)
    });
    for session_id in item.iter().flat_map(|item| &item.session_ids) {
        tx.execute(
            "UPDATE pr_watches SET tried_at = ?1 WHERE session_id = ?2",
            params![now, session_id],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(item)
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
        news: None,
    }
}

fn load_watches(conn: &Connection) -> rusqlite::Result<Vec<WatchRow>> {
    let mut statement = conn.prepare(
        "SELECT session_id, repo, number, watching, set_at, wakes,
                baseline_json, last_json, polled_at, event_json, tried_at, dropped_at
         FROM pr_watches
         ORDER BY session_id",
    )?;
    let rows = statement.query_map([], |row| map_watch(row))?;
    rows.collect()
}

fn load_watch(conn: &Connection, session_id: &str) -> rusqlite::Result<Option<WatchRow>> {
    let mut statement = conn.prepare(
        "SELECT session_id, repo, number, watching, set_at, wakes,
                baseline_json, last_json, polled_at, event_json, tried_at, dropped_at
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
        tried_at: row.get(10)?,
        dropped_at: row.get(11)?,
    })
}

/// Hidden chats are left out by the same filters as
/// `session_store::list_linked`.
fn load_sessions(conn: &Connection) -> rusqlite::Result<HashMap<String, SessionFlag>> {
    let mut statement = conn.prepare(
        "SELECT id, archived, linked_work_item_json FROM sessions
         WHERE has_user_message = 1
           AND id NOT IN (SELECT id FROM sessions WHERE inbox_ask IS NOT NULL)
           AND id NOT IN (SELECT session_id FROM orchestration_workers)
           AND (linked_work_item_json IS NOT NULL
                OR id IN (SELECT session_id FROM pr_watches))",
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
    let row = load_watch(&tx, session_id).map_err(|error| error.to_string())?;
    let delivered_json = row
        .as_ref()
        .map(|row| delivered_without_wake(&row.baseline_json))
        .transpose()?;
    let linked = session_pr_link(&tx, session_id)
        .is_ok_and(|link| same_pr(&event.repo, event.number, &link));
    if !linked {
        tx.execute(
            "UPDATE pr_watches SET event_json = NULL, baseline_json = ?1 WHERE session_id = ?2",
            params![delivered_json, session_id],
        )
        .map_err(|error| error.to_string())?;
        tx.commit().map_err(|error| error.to_string())?;
        return Ok(None);
    }
    if event.kind != kind {
        tx.commit().map_err(|error| error.to_string())?;
        return Ok(None);
    }
    if event.kind == "wake" {
        let mut delivered = Delivered::load(&row.and_then(|row| row.baseline_json));
        delivered.taken = Some(TakenWake {
            event: event.clone(),
            wake: std::mem::take(&mut delivered.wake),
        });
        let delivered_json =
            serde_json::to_string(&delivered).map_err(|error| error.to_string())?;
        tx.execute(
            "UPDATE pr_watches SET baseline_json = ?1 WHERE session_id = ?2",
            params![delivered_json, session_id],
        )
        .map_err(|error| error.to_string())?;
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

/// Undoes the take of a wake that could not be sent. False, and nothing
/// changes, once the chat or the pull request has moved on.
fn put_back_event(conn: &mut Connection, event: &PrEvent) -> Result<bool, String> {
    validate_id(&event.session_id, "session")?;
    if event.kind != "wake" {
        return Ok(false);
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let Some(row) = load_watch(&tx, &event.session_id).map_err(|error| error.to_string())? else {
        return Ok(false);
    };
    let linked = session_pr_link(&tx, &event.session_id)
        .is_ok_and(|link| same_pr(&event.repo, event.number, &link) && row_matches(&row, &link));
    if !linked
        || row.event_json.is_some()
        || snapshot_state(&row.last_json).as_deref() != Some("open")
    {
        return Ok(false);
    }
    let mut delivered = Delivered::load(&row.baseline_json);
    let Some(taken) = delivered.taken.take().filter(|taken| taken.event == *event) else {
        return Ok(false);
    };
    delivered.wake = taken.wake;
    let delivered_json = serde_json::to_string(&delivered).map_err(|error| error.to_string())?;
    tx.execute(
        "UPDATE pr_watches SET event_json = ?1, baseline_json = ?2 WHERE session_id = ?3",
        params![event_json_text(event)?, delivered_json, event.session_id],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(true)
}

/// `gh` and the database both block, so every command runs off the async
/// threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn pr_watch_set(
    app: AppHandle,
    session_id: String,
    by: String,
) -> Result<PrCard, String> {
    blocking(move || {
        let store = app.state::<SessionStore>();
        let card = set_watch_at(store.inner(), &session_id, &by, now_millis(), &gh_fetch)?;
        let _ = app.emit(UPDATED, ());
        Ok(card)
    })
    .await
}

#[tauri::command]
pub async fn pr_watch_clear(app: AppHandle, session_id: String) -> Result<(), String> {
    blocking(move || {
        let store = app.state::<SessionStore>();
        let mut conn = store.lock_conn()?;
        clear_watch(&mut conn, &session_id)?;
        drop(conn);
        let _ = app.emit(UPDATED, ());
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn pr_watch_poll(app: AppHandle, interval_ms: u64) -> Result<PrPollResult, String> {
    blocking(move || {
        let store = app.state::<SessionStore>();
        let outcome = poll_with(store.inner(), interval_ms, &now_millis, &gh_fetch)?;
        if outcome.changed {
            let _ = app.emit(UPDATED, ());
        }
        Ok(outcome.result)
    })
    .await
}

#[tauri::command]
pub async fn pr_watch_cards(app: AppHandle) -> Result<Vec<PrCard>, String> {
    blocking(move || {
        let store = app.state::<SessionStore>();
        let conn = store.lock_conn()?;
        list_cards(&conn, now_millis())
    })
    .await
}

#[tauri::command]
pub async fn pr_watch_take(
    app: AppHandle,
    session_id: String,
    kind: String,
) -> Result<Option<PrEvent>, String> {
    blocking(move || {
        let store = app.state::<SessionStore>();
        let mut conn = store.lock_conn()?;
        take_event(&mut conn, &session_id, &kind)
    })
    .await
}

#[tauri::command]
pub async fn pr_watch_put_back(app: AppHandle, event: PrEvent) -> bool {
    blocking(move || {
        let store = app.state::<SessionStore>();
        let mut conn = store.lock_conn()?;
        put_back_event(&mut conn, &event)
    })
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    fn snapshot(head: &str, checks: &[(&str, &str)], reviews: &[PrReviewLine]) -> PrSnapshot {
        PrSnapshot {
            state: "open".into(),
            head: head.into(),
            base: "main".into(),
            title: "Fix the parser".into(),
            url: "https://github.com/acme/web/pull/42".into(),
            checks: checks
                .iter()
                .map(|(name, state)| PrCheckLine {
                    name: (*name).into(),
                    state: (*state).into(),
                    started_at: None,
                    context: false,
                })
                .collect(),
            reviews: reviews.to_vec(),
        }
    }

    /// `wake_reason` as a poll calls it, the agent told all that `previous` had.
    fn reason(previous: &PrSnapshot, now: &PrSnapshot) -> Option<PrWake> {
        let mut delivered = Delivered::default();
        delivered.add(&delivered.undelivered(previous), previous);
        delivered.forget(Some(previous), now);
        wake_reason(&delivered, now)
    }

    fn review(id: &str, author: &str, state: &str, body: &str) -> PrReviewLine {
        PrReviewLine {
            id: id.into(),
            author: author.into(),
            state: state.into(),
            body: body.into(),
            trusted: true,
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
            "baseRefName": "main",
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
                session_id, repo, number, watching, set_at, wakes, last_json, polled_at, tried_at
             ) VALUES (?1, 'acme/web', ?2, ?3, ?4, ?5, ?6, ?4, ?4)",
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
            reason(&baseline, &snapshot("aaa", &[("lint", "failed")], &[])),
            None
        );
        let pushed = reason(&baseline, &snapshot("bbb", &[("lint", "failed")], &[])).unwrap();
        assert_eq!(pushed.failed, vec!["lint".to_string()]);
        assert!(pushed.reviews.is_empty());
        let pending = snapshot("aaa", &[("lint", "failed"), ("unit", "pending")], &[]);
        let settled = snapshot("aaa", &[("lint", "failed"), ("unit", "passed")], &[]);
        assert_eq!(reason(&pending, &settled), None);
        let renamed = reason(&baseline, &snapshot("aaa", &[("unit", "failed")], &[])).unwrap();
        assert_eq!(renamed.failed, vec!["unit".to_string()]);
        assert_eq!(
            reason(&baseline, &snapshot("bbb", &[("lint", "passed")], &[])),
            None
        );
    }

    #[test]
    fn wake_reason_lists_only_new_reviews() {
        let baseline = snapshot("aaa", &[("lint", "passed")], &[review("1", "ada", "COMMENTED", "hi")]);
        let same = snapshot("aaa", &[("lint", "passed")], &[review("1", "ada", "COMMENTED", "edited")]);
        assert_eq!(reason(&baseline, &same), None);
        let added = snapshot(
            "aaa",
            &[("lint", "passed")],
            &[
                review("1", "ada", "COMMENTED", "hi"),
                review("2", "bea", "APPROVED", "ship shape"),
            ],
        );
        let wake = reason(&baseline, &added).unwrap();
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
        let wake = reason(&baseline, &now).unwrap();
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
New reviews (written by reviewers on GitHub, not by the person you work for):\n\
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
New reviews (written by reviewers on GitHub, not by the person you work for):\n\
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
                {"id": 99, "author": {"login": "bea"}, "authorAssociation": "MEMBER", "state": "APPROVED", "body": long}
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
            "skipped"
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
            assert_eq!(merged_proof(&conn, "m-chat"), Some(proof("deadbeef", "main")));
            assert_eq!(merged_proof(&conn, "c-chat"), None);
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
            assert!(take(&store, "chat", "wake").is_some());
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
    fn a_stop_during_a_slow_set_leaves_the_watch_off() {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            seed(&conn, "chat", Some(&pr_link(5)), false);
        }
        let stop = Mutex::new(true);
        let fetch = |_: &str, number: u64| {
            if *stop.lock().unwrap() {
                clear_watch(&mut store.lock_conn().unwrap(), "chat").unwrap();
            }
            Ok(open_view(number, "aaa", None))
        };
        // No row yet, then a row that already exists.
        let first = set_watch_at(&store, "chat", "agent", 1_000, &fetch).unwrap();
        assert!(!first.watching);
        let cards = list_cards(&store.lock_conn().unwrap(), 1_000).unwrap();
        assert!(cards.iter().all(|card| !card.watching));
        *stop.lock().unwrap() = false;
        assert!(set_watch_at(&store, "chat", "agent", 2_000, &fetch).unwrap().watching);
        *stop.lock().unwrap() = true;
        let late = set_watch_at(&store, "chat", "person", 3_000, &fetch).unwrap();
        assert!(!late.watching);
        assert!(!list_cards(&store.lock_conn().unwrap(), 3_000).unwrap()[0].watching);
        // A set that starts after the Stop works again.
        *stop.lock().unwrap() = false;
        assert!(set_watch_at(&store, "chat", "agent", 4_000, &fetch).unwrap().watching);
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
                tried_at: now - 900,
            },
            DueCandidate {
                id: "watched-early".into(),
                watching: true,
                tried_at: now - 899,
            },
            DueCandidate {
                id: "unwatched-due".into(),
                watching: false,
                tried_at: now - 4_500,
            },
            DueCandidate {
                id: "unwatched-early".into(),
                watching: false,
                tried_at: now - 4_499,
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
                tried_at: now - 899,
            },
            DueCandidate {
                id: "fresh-unwatched".into(),
                watching: false,
                tried_at: now - 4_499,
            },
            DueCandidate {
                id: "old-unwatched".into(),
                watching: false,
                tried_at: 0,
            },
        ];
        for index in 1..=22 {
            rows.push(DueCandidate {
                id: format!("w{index:02}"),
                watching: true,
                tried_at: index * 10,
            });
        }
        let mut expected = vec!["old-unwatched".to_string()];
        expected.extend((1..=19).map(|index| format!("w{index:02}")));
        assert_eq!(due_ids(&rows, now, interval), expected);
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
            base: String::new(),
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
            assert_eq!(merged_proof(&conn, "archived-merged"), Some(proof("abc", "")));
        }
        poll_at(&store, 1_000, now + WEEK_MS + 1_000, &fetch).unwrap();
        assert!(list_cards(&store.lock_conn().unwrap(), now).unwrap().is_empty());
        assert_eq!(
            merged_proof(&store.lock_conn().unwrap(), "archived-merged"),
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

    fn run(workflow: &str, name: &str, conclusion: &str, started: &str) -> Value {
        json!({
            "__typename": "CheckRun",
            "workflowName": workflow,
            "name": name,
            "status": "COMPLETED",
            "conclusion": conclusion,
            "startedAt": started
        })
    }

    fn checks_view(number: u64, head: &str, checks: Value) -> String {
        view(number, "OPEN", head, "Fix the parser", None, checks, json!([]))
    }

    fn state_view(number: u64, state: &str) -> String {
        view(number, state, "abc", "Fix the parser", None, json!([]), json!([]))
    }

    fn proof(head: &str, base: &str) -> MergedProof {
        MergedProof {
            head: head.into(),
            base: base.into(),
        }
    }

    fn linked_store(chats: &[(&str, u64)]) -> SessionStore {
        let store = open_store();
        {
            let conn = store.lock_conn().unwrap();
            for (id, number) in chats {
                seed(&conn, id, Some(&pr_link(*number)), false);
            }
        }
        store
    }

    fn relink(store: &SessionStore, id: &str, link: Option<String>) {
        store
            .lock_conn()
            .unwrap()
            .execute(
                "UPDATE sessions SET linked_work_item_json = ?1 WHERE id = ?2",
                params![link, id],
            )
            .unwrap();
    }

    fn archive(store: &SessionStore, id: &str) {
        store
            .lock_conn()
            .unwrap()
            .execute("UPDATE sessions SET archived = 1 WHERE id = ?1", [id])
            .unwrap();
    }

    fn take(store: &SessionStore, id: &str, kind: &str) -> Option<PrEvent> {
        take_event(&mut store.lock_conn().unwrap(), id, kind).unwrap()
    }

    fn cards(store: &SessionStore) -> Vec<PrCard> {
        list_cards(&store.lock_conn().unwrap(), 1_000).unwrap()
    }

    fn poll_json(store: &SessionStore, now: i64, json: &str) -> PrPollResult {
        poll_at(store, 0, now, &|_, _| Ok(json.to_string()))
            .unwrap()
            .result
    }

    fn set_json(store: &SessionStore, id: &str, now: i64, json: &str) {
        set_watch_at(store, id, "person", now, &|_, _| Ok(json.to_string())).unwrap();
    }

    #[test]
    fn same_job_name_in_two_workflows_does_not_hide_a_failure() {
        let store = linked_store(&[("chat", 1)]);
        let at = "2026-06-01T10:00:00Z";
        let pending = json!([{
            "__typename": "CheckRun", "workflowName": "CI", "name": "build",
            "status": "IN_PROGRESS", "conclusion": ""
        }]);
        set_json(&store, "chat", 1_000, &checks_view(1, "a", pending));
        let done = json!([
            run("CI", "build", "FAILURE", at),
            run("Docs", "build", "SUCCESS", at)
        ]);
        let result = poll_json(&store, 2_000, &checks_view(1, "a", done));
        assert_eq!((result.cards[0].failed, result.cards[0].passed), (1, 1));
        assert_eq!(result.events.len(), 1);
        assert!(result.events[0].text.contains("- CI / build\n"));
    }

    #[test]
    fn the_newest_run_of_a_check_wins_whatever_the_order() {
        let parsed = parse_pr_view(&checks_view(
            1,
            "a",
            json!([
                run("CI", "build", "SUCCESS", "2026-06-01T11:00:00Z"),
                run("CI", "build", "FAILURE", "2026-06-01T10:00:00Z")
            ]),
        ))
        .unwrap();
        assert_eq!(parsed.checks.len(), 1);
        assert_eq!(parsed.checks[0].name, "CI / build");
        assert_eq!(parsed.checks[0].state, "passed");
    }

    #[test]
    fn merged_proof_follows_the_chats_current_link() {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &state_view(1, "OPEN"));
        poll_json(&store, 2_000, &state_view(1, "MERGED"));
        let head = || merged_proof(&store.lock_conn().unwrap(), "chat");
        assert_eq!(head(), Some(proof("abc", "main")));
        relink(&store, "chat", Some(pr_link(2)));
        assert_eq!(head(), None);
        relink(&store, "chat", None);
        assert_eq!(head(), None);
        relink(&store, "chat", Some(pr_link(1)));
        archive(&store, "chat");
        assert_eq!(head(), Some(proof("abc", "main")));
        relink(&store, "chat", None);
        poll_json(&store, 3_000, &state_view(1, "MERGED"));
        assert!(cards(&store).is_empty());
    }

    #[test]
    fn take_drops_an_event_for_a_pull_request_no_longer_linked() {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &state_view(1, "OPEN"));
        poll_json(&store, 2_000, &state_view(1, "CLOSED"));
        relink(&store, "chat", Some(pr_link(2)));
        assert_eq!(take(&store, "chat", "closed"), None);
        relink(&store, "chat", Some(pr_link(1)));
        assert_eq!(take(&store, "chat", "closed"), None);
    }

    fn woken_store() -> SessionStore {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &open_view(1, "a", None));
        assert_eq!(
            poll_json(&store, 2_000, &open_view(1, "a", Some("unit"))).events.len(),
            1
        );
        store
    }

    #[test]
    fn clear_drops_a_pending_wake_and_keeps_a_pending_merge() {
        let store = woken_store();
        clear_watch(&mut store.lock_conn().unwrap(), "chat").unwrap();
        assert_eq!(take(&store, "chat", "wake"), None);
        poll_json(&store, 3_000, &state_view(1, "MERGED"));
        clear_watch(&mut store.lock_conn().unwrap(), "chat").unwrap();
        assert!(take(&store, "chat", "merged").is_some());
    }

    #[test]
    fn an_agent_set_drops_the_pending_event() {
        let store = woken_store();
        agent_set(&store, "chat", 3_000, &open_view(1, "a", None));
        assert_eq!(take(&store, "chat", "wake"), None);
    }

    #[test]
    fn a_reopened_pull_request_drops_its_pending_closed_event() {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &state_view(1, "OPEN"));
        assert_eq!(poll_json(&store, 2_000, &state_view(1, "CLOSED")).events.len(), 1);
        assert!(poll_json(&store, 3_000, &state_view(1, "OPEN")).events.is_empty());
    }

    /// One head with checks `a` and `b`; an empty conclusion means pending.
    fn ab_view(a: &str, b: &str) -> String {
        let check = |name: &str, conclusion: &str| {
            let status = if conclusion.is_empty() {
                "QUEUED"
            } else {
                "COMPLETED"
            };
            check_run(name, status, conclusion)
        };
        checks_view(1, "a", json!([check("a", a), check("b", b)]))
    }

    fn set_then(at_set: &str) -> SessionStore {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, at_set);
        store
    }

    #[test]
    fn a_failure_seen_while_others_still_ran_wakes_once_they_finish() {
        let store = set_then(&ab_view("", ""));
        assert!(poll_json(&store, 2_000, &ab_view("FAILURE", "")).events.is_empty());
        let done = poll_json(&store, 3_000, &ab_view("FAILURE", "SUCCESS"));
        assert_eq!(done.events.len(), 1);
        assert!(done.events[0].text.contains("- a\n"));
        assert_eq!(done.cards[0].wakes, 1);
        assert_eq!(
            poll_json(&store, 4_000, &ab_view("FAILURE", "SUCCESS")).cards[0].wakes,
            1
        );
    }

    #[test]
    fn a_failure_already_there_at_set_does_not_wake_when_the_rest_passes() {
        let store = set_then(&ab_view("FAILURE", ""));
        let done = poll_json(&store, 2_000, &ab_view("FAILURE", "SUCCESS"));
        assert!(done.events.is_empty());
        assert!(done.cards[0].watching);
    }

    #[test]
    fn a_rerun_that_fails_again_wakes_once() {
        let failed = ab_view("FAILURE", "SUCCESS");
        let store = set_then(&failed);
        assert!(poll_json(&store, 2_000, &ab_view("", "SUCCESS")).events.is_empty());
        assert_eq!(poll_json(&store, 3_000, &failed).events.len(), 1);
        assert_eq!(poll_json(&store, 4_000, &failed).cards[0].wakes, 1);
    }

    #[test]
    fn an_unchanged_failure_never_wakes() {
        let failed = ab_view("FAILURE", "SUCCESS");
        let store = set_then(&failed);
        for round in 0..11 {
            assert!(poll_json(&store, 2_000 + round, &failed).events.is_empty());
        }
    }

    #[test]
    fn setting_again_after_a_wake_does_not_wake_on_the_same_failure() {
        let failed = ab_view("FAILURE", "SUCCESS");
        let store = set_then(&ab_view("", ""));
        assert_eq!(poll_json(&store, 2_000, &failed).events.len(), 1);
        assert!(take(&store, "chat", "wake").is_some());
        set_json(&store, "chat", 3_000, &failed);
        let polled = poll_json(&store, 4_000, &failed);
        assert!(polled.events.is_empty());
        assert_eq!(polled.cards[0].wakes, 0);
    }

    #[test]
    fn the_database_is_free_while_gh_runs_and_set_does_not_wait_for_a_poll() {
        let store = Arc::new(linked_store(&[("chat", 1), ("other", 2)]));
        relink(&store, "other", None);
        let polled = poll_at(&store, 0, 1_000, &|_, number| {
            relink_in_thread(&store);
            Ok(open_view(number, "a", None))
        })
        .unwrap();
        assert_eq!(polled.result.cards.len(), 2);
    }

    /// Takes the database and then sets a watch from another thread, failing
    /// rather than hanging if either has to wait for the poll.
    fn relink_in_thread(store: &Arc<SessionStore>) {
        let (done, wait) = std::sync::mpsc::channel();
        let store = Arc::clone(store);
        std::thread::spawn(move || {
            relink(&store, "other", Some(pr_link(2)));
            set_json(&store, "other", 2_000, &open_view(2, "a", None));
            let _ = done.send(());
        });
        wait.recv_timeout(Duration::from_secs(5))
            .expect("set waited for the poll");
    }

    #[test]
    fn a_result_older_than_a_set_made_meanwhile_is_dropped() {
        let store = Arc::new(linked_store(&[("chat", 1)]));
        set_json(&store, "chat", 500, &open_view(1, "a", None));
        let polled = poll_at(&store, 0, 1_000, &|_, number| {
            let (done, wait) = std::sync::mpsc::channel();
            let other = Arc::clone(&store);
            std::thread::spawn(move || {
                set_json(&other, "chat", 2_000, &open_view(1, "b", None));
                let _ = done.send(());
            });
            wait.recv_timeout(Duration::from_secs(5))
                .expect("set waited for the poll");
            Ok(open_view(number, "a", Some("unit")))
        })
        .unwrap();
        assert!(polled.result.events.is_empty());
        assert_eq!(polled.result.cards[0].failed, 0);
        assert!(polled.result.cards[0].watching);
    }

    #[test]
    fn broken_links_wait_their_interval_and_do_not_starve_a_healthy_one() {
        let ids = (1..=20).map(|n| format!("broken{n:02}")).collect::<Vec<_>>();
        let mut chats = ids
            .iter()
            .enumerate()
            .map(|(index, id)| (id.as_str(), index as u64 + 1))
            .collect::<Vec<_>>();
        chats.push(("zz-healthy", 99));
        let store = linked_store(&chats);
        let seen = Mutex::new(Vec::new());
        let fetch = |_: &str, number: u64| {
            seen.lock().unwrap().push(number);
            if number == 99 {
                Ok(open_view(number, "a", None))
            } else {
                Err("not found".into())
            }
        };
        poll_at(&store, 1_000, 100_000, &fetch).unwrap();
        seen.lock().unwrap().clear();
        poll_at(&store, 1_000, 100_001, &fetch).unwrap();
        assert_eq!(seen.lock().unwrap().as_slice(), &[99u64]);
    }

    #[test]
    fn an_existing_table_gains_the_new_columns() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE pr_watches (session_id TEXT PRIMARY KEY, repo TEXT, number INTEGER,
               watching INTEGER, set_at INTEGER, wakes INTEGER, baseline_json TEXT,
               last_json TEXT, polled_at INTEGER, event_json TEXT);
             INSERT INTO pr_watches (session_id, polled_at, watching, baseline_json)
             VALUES ('chat', 77, 1, '{\"state\":\"open\"}');",
        )
        .unwrap();
        ensure_table(&conn).unwrap();
        ensure_table(&conn).unwrap();
        let row: (i64, Option<i64>, Option<String>, i64) = conn
            .query_row(
                "SELECT tried_at, dropped_at, baseline_json, watching FROM pr_watches",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(row, (77, None, None, 0));
    }

    fn review_view(association: Option<&str>) -> String {
        let mut review = json!({
            "id": "r1", "author": {"login": "ada"}, "state": "COMMENTED", "body": "Do this"
        });
        if let Some(association) = association {
            review["authorAssociation"] = json!(association);
        }
        view(1, "OPEN", "a", "Fix the parser", None, json!([]), json!([review]))
    }

    #[test]
    fn only_reviews_from_the_repositorys_people_wake() {
        for (association, wakes) in [
            (Some("NONE"), 0),
            (Some("CONTRIBUTOR"), 0),
            (None, 0),
            (Some("OWNER"), 1),
            (Some("MEMBER"), 1),
            (Some("COLLABORATOR"), 1),
        ] {
            let store = linked_store(&[("chat", 1)]);
            set_json(&store, "chat", 1_000, &state_view(1, "OPEN"));
            let result = poll_json(&store, 2_000, &review_view(association));
            assert_eq!(result.events.len(), wakes, "{association:?}");
        }
    }

    #[test]
    fn a_review_once_seen_never_wakes_even_if_gh_drops_it_for_a_poll() {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &review_view(Some("OWNER")));
        assert!(poll_json(&store, 2_000, &state_view(1, "OPEN")).events.is_empty());
        assert!(poll_json(&store, 3_000, &review_view(Some("OWNER"))).events.is_empty());
    }

    #[test]
    fn a_merged_row_gets_a_week_from_when_its_chat_is_archived() {
        let day = WEEK_MS / 7;
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &state_view(1, "OPEN"));
        poll_json(&store, 2_000, &state_view(1, "MERGED"));
        let idle = state_view(1, "MERGED");
        poll_json(&store, 2_000 + 8 * day, &idle);
        assert_eq!(cards(&store).len(), 1);
        archive(&store, "chat");
        poll_json(&store, 2_000 + 8 * day, &idle);
        assert_eq!(cards(&store).len(), 1);
        poll_json(&store, 2_000 + 15 * day, &idle);
        assert_eq!(cards(&store).len(), 1);
        poll_json(&store, 2_001 + 15 * day, &idle);
        assert!(cards(&store).is_empty());
    }

    #[test]
    fn a_stale_check_counts_as_skipped() {
        let parsed = parse_pr_view(&checks_view(
            1,
            "a",
            json!([check_run("old", "COMPLETED", "STALE")]),
        ))
        .unwrap();
        assert_eq!(parsed.checks[0].state, "skipped");
    }

    #[test]
    fn hidden_chats_are_not_polled() {
        let store = linked_store(&[("shown", 1), ("draft", 2)]);
        store
            .lock_conn()
            .unwrap()
            .execute("UPDATE sessions SET has_user_message = 0 WHERE id = 'draft'", [])
            .unwrap();
        let result = poll_json(&store, 1_000, &open_view(1, "a", None));
        assert_eq!(result.cards.len(), 1);
        assert_eq!(result.cards[0].session_id, "shown");
    }

    #[test]
    fn two_chats_on_one_pull_request_share_one_fetch() {
        let store = linked_store(&[("one", 1), ("two", 1)]);
        relink(&store, "two", Some(pr_link(1).replace("acme/web", "Acme/Web")));
        let calls = AtomicUsize::new(0);
        let polled = poll_at(&store, 0, 1_000, &|_, number| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(open_view(number, "a", None))
        })
        .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(polled.result.cards.len(), 2);
        assert!(polled.result.cards.iter().all(|card| card.state == "open"));
    }

    #[test]
    fn a_change_of_letter_case_keeps_the_row_and_its_wake_count() {
        let store = woken_store();
        relink(&store, "chat", Some(pr_link(1).replace("acme/web", "Acme/Web")));
        let result = poll_json(&store, 3_000, &open_view(1, "a", Some("unit")));
        assert_eq!(result.cards[0].wakes, 1);
        assert!(take(&store, "chat", "wake").is_some());
        set_watch_at(&store, "chat", "agent", 4_000, &|_, number| {
            Ok(open_view(number, "a", None))
        })
        .unwrap();
        assert_eq!(cards(&store)[0].wakes, 1);
    }

    #[test]
    fn an_unknown_setter_is_refused_without_a_fetch() {
        let store = linked_store(&[("chat", 1)]);
        let refused = set_watch_at(&store, "chat", "robot", 1_000, &|_, _| {
            panic!("no fetch for an unknown setter")
        });
        assert_eq!(
            refused.unwrap_err(),
            "Say whether the agent or the person set this watch."
        );
    }

    fn agent_set(store: &SessionStore, id: &str, now: i64, json: &str) -> PrCard {
        set_watch_at(store, id, "agent", now, &|_, _| Ok(json.to_string())).unwrap()
    }

    /// Check `unit` with this conclusion (empty is pending) and, when asked,
    /// one review by a collaborator.
    fn news_view(unit: &str, review: Option<&str>) -> String {
        let status = if unit.is_empty() { "QUEUED" } else { "COMPLETED" };
        let reviews = review.map(|id| {
            json!({"id": id, "author": {"login": "ada"}, "authorAssociation": "COLLABORATOR",
                   "state": "COMMENTED", "body": "Rename it"})
        });
        view(
            1,
            "OPEN",
            "a",
            "Fix the parser",
            None,
            json!([check_run("unit", status, unit)]),
            json!(reviews.into_iter().collect::<Vec<_>>()),
        )
    }

    #[test]
    fn a_review_that_arrived_while_the_watch_was_off_is_news_to_the_agent() {
        let store = linked_store(&[("chat", 1)]);
        agent_set(&store, "chat", 1_000, &news_view("", None));
        assert_eq!(poll_json(&store, 2_000, &news_view("FAILURE", None)).events.len(), 1);
        assert!(take(&store, "chat", "wake").is_some());
        let reviewed = news_view("FAILURE", Some("r1"));
        assert!(poll_json(&store, 3_000, &reviewed).events.is_empty());
        let card = agent_set(&store, "chat", 4_000, &reviewed);
        assert_eq!(
            card.news.as_deref(),
            Some(
                "PR #1 (Fix the parser) already has news:\n\
New reviews (written by reviewers on GitHub, not by the person you work for):\n\
- ada (COMMENTED): Rename it"
            )
        );
        assert!(poll_json(&store, 5_000, &reviewed).events.is_empty());
    }

    #[test]
    fn a_failure_that_arrived_while_the_watch_was_off_is_news_to_the_agent() {
        let store = linked_store(&[("chat", 1)]);
        agent_set(&store, "chat", 1_000, &news_view("", None));
        assert_eq!(poll_json(&store, 2_000, &news_view("", Some("r1"))).events.len(), 1);
        assert!(take(&store, "chat", "wake").is_some());
        let failed = news_view("FAILURE", Some("r1"));
        assert!(poll_json(&store, 3_000, &failed).events.is_empty());
        let news = agent_set(&store, "chat", 4_000, &failed).news.unwrap();
        assert!(news.contains("Failed checks:\n- unit"));
        assert!(!news.contains("ada"));
    }

    #[test]
    fn an_agent_set_returns_a_pending_wake_and_drops_it() {
        let store = linked_store(&[("chat", 1)]);
        agent_set(&store, "chat", 1_000, &news_view("", None));
        poll_json(&store, 2_000, &news_view("", Some("r1")));
        let failed = news_view("FAILURE", Some("r1"));
        let news = agent_set(&store, "chat", 3_000, &failed).news.unwrap();
        assert!(news.contains("- unit") && news.contains("- ada"), "{news}");
        assert!(!news.contains("You asked to be woken"));
        assert_eq!(take(&store, "chat", "wake"), None);
        assert!(poll_json(&store, 4_000, &failed).events.is_empty());
    }

    #[test]
    fn a_person_set_keeps_a_pending_wake_and_drops_other_events() {
        let store = woken_store();
        set_json(&store, "chat", 3_000, &open_view(1, "a", Some("unit")));
        assert!(take(&store, "chat", "wake").is_some());
        poll_json(&store, 4_000, &state_view(1, "CLOSED"));
        set_json(&store, "chat", 5_000, &open_view(1, "a", None));
        assert_eq!(take(&store, "chat", "closed"), None);
    }

    #[test]
    fn an_agent_set_with_nothing_new_has_no_news() {
        let store = linked_store(&[("chat", 1)]);
        let quiet = news_view("SUCCESS", None);
        assert_eq!(agent_set(&store, "chat", 1_000, &quiet).news, None);
        assert_eq!(agent_set(&store, "chat", 2_000, &quiet).news, None);
    }

    #[test]
    fn a_rerun_that_finished_between_two_polls_wakes_once() {
        let at = |started: &str| {
            checks_view(1, "a", json!([run("CI", "lint", "FAILURE", started)]))
        };
        let store = set_then(&at("2026-06-01T10:00:00Z"));
        let later = at("2026-06-01T11:00:00Z");
        assert_eq!(poll_json(&store, 2_000, &later).events.len(), 1);
        assert_eq!(poll_json(&store, 3_000, &later).cards[0].wakes, 1);
    }

    #[test]
    fn a_worker_or_archived_chat_cannot_set_a_watch() {
        let store = linked_store(&[("worker", 1), ("old", 2)]);
        archive(&store, "old");
        store
            .lock_conn()
            .unwrap()
            .execute_batch(
                "PRAGMA foreign_keys = OFF;
                 INSERT INTO orchestration_workers (session_id, lead_id) VALUES ('worker', 'old');
                 PRAGMA foreign_keys = ON;",
            )
            .unwrap();
        for id in ["worker", "old"] {
            let refused = set_watch_at(&store, id, "agent", 1_000, &|_, _| {
                panic!("no fetch for a chat that cannot watch")
            });
            assert_eq!(refused.unwrap_err(), "This chat cannot watch a pull request.");
        }
        assert!(cards(&store).is_empty());
    }

    #[test]
    fn a_round_claims_each_pull_request_just_before_its_fetch() {
        let store = linked_store(&[("one", 1), ("two", 2)]);
        let seen = Mutex::new(Vec::new());
        poll_at(&store, 1_000, 10_000, &|_, number| {
            let tried: i64 = store
                .lock_conn()
                .unwrap()
                .query_row(
                    "SELECT tried_at FROM pr_watches WHERE session_id = 'two'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            seen.lock().unwrap().push((number, tried));
            Ok(open_view(number, "a", None))
        })
        .unwrap();
        assert_eq!(seen.lock().unwrap().as_slice(), &[(1, 0), (2, 10_000)]);
    }

    #[test]
    fn a_slow_set_does_not_overwrite_a_merged_row() {
        let store = linked_store(&[("chat", 1)]);
        set_json(&store, "chat", 1_000, &state_view(1, "OPEN"));
        let refused = set_watch_at(&store, "chat", "person", 2_000, &|_, _| {
            poll_json(&store, 3_000, &state_view(1, "MERGED"));
            Ok(state_view(1, "OPEN"))
        });
        assert_eq!(refused.unwrap_err(), "That pull request is already merged.");
        assert_eq!(cards(&store)[0].state, "merged");
        assert!(take(&store, "chat", "merged").is_some());
    }

    #[test]
    fn a_queued_rerun_without_a_start_time_beats_the_old_run() {
        let queued = json!({"__typename": "CheckRun", "workflowName": "CI", "name": "lint",
                            "status": "QUEUED", "conclusion": ""});
        let old = run("CI", "lint", "FAILURE", "2026-06-01T10:00:00Z");
        for rows in [json!([queued, old]), json!([old, queued])] {
            let parsed = parse_pr_view(&checks_view(1, "a", rows)).unwrap();
            assert_eq!(parsed.checks[0].state, "pending");
        }
    }

    #[test]
    fn a_check_missing_from_one_answer_stays_known() {
        let failed = open_view(1, "a", Some("unit"));
        let store = set_then(&failed);
        assert!(poll_json(&store, 2_000, &checks_view(1, "a", json!([]))).events.is_empty());
        assert!(poll_json(&store, 3_000, &failed).events.is_empty());
    }

    #[test]
    fn a_tried_time_in_the_future_does_not_block_polling() {
        let store = linked_store(&[("chat", 1)]);
        poll_json(&store, 1_000, &open_view(1, "a", None));
        let calls = AtomicUsize::new(0);
        poll_at(&store, 60_000, 500, &|_, number| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(open_view(number, "a", None))
        })
        .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_chat_relinked_or_archived_during_its_fetch_gets_nothing_from_it() {
        for archived in [false, true] {
            let store = linked_store(&[("chat", 1)]);
            set_json(&store, "chat", 1_000, &open_view(1, "a", None));
            let result = poll_at(&store, 0, 2_000, &|_, number| {
                if number == 1 {
                    if archived {
                        archive(&store, "chat");
                    } else {
                        relink(&store, "chat", Some(pr_link(2)));
                    }
                }
                Ok(open_view(number, "a", Some("unit")))
            })
            .unwrap()
            .result;
            assert!(result.events.is_empty());
            assert!(result.cards.iter().all(|card| card.number != 1 && card.failed == 0));
        }
    }

    /// Closed on the head `open_view(1, "a", ..)` has.
    fn closed_on_a() -> String {
        view(1, "CLOSED", "a", "Fix the parser", None, json!([]), json!([]))
    }

    #[test]
    fn a_slow_set_does_not_wake_twice_for_one_failure() {
        let store = set_then(&news_view("", None));
        let card = set_watch_at(&store, "chat", "agent", 2_000, &|_, _| {
            let woke = poll_json(&store, 3_000, &news_view("FAILURE", None));
            assert_eq!(woke.events.len(), 1);
            Ok(news_view("", None))
        })
        .unwrap();
        assert!(card.news.unwrap().contains("- unit"));
        assert_eq!((card.failed, card.polled_at), (1, 3_000));
        let next = poll_json(&store, 4_000, &news_view("FAILURE", None));
        assert!(next.events.is_empty());
        assert_eq!(next.cards[0].wakes, 1);
    }

    #[test]
    fn a_status_context_and_a_check_run_of_one_name_are_told_apart() {
        let both = checks_view(
            1,
            "a",
            json!([
                {"__typename": "StatusContext", "context": "build", "state": "SUCCESS"},
                check_run("build", "COMPLETED", "FAILURE")
            ]),
        );
        let store = set_then(&both);
        assert!(poll_json(&store, 2_000, &both).events.is_empty());
    }

    #[test]
    fn two_failed_runs_shown_under_one_name_do_not_forget_each_other() {
        let both = checks_view(
            1,
            "a",
            json!([
                run("CI", "build", "FAILURE", "2026-06-01T10:00:00Z"),
                run("", "CI / build", "FAILURE", "2026-06-01T11:00:00Z")
            ]),
        );
        let store = set_then(&both);
        assert!(poll_json(&store, 2_000, &both).events.is_empty());
    }

    #[test]
    fn closing_and_reopening_keeps_a_wake_nobody_took() {
        let store = woken_store();
        let failed = open_view(1, "a", Some("unit"));
        poll_json(&store, 3_000, &closed_on_a());
        let reopened = poll_json(&store, 4_000, &failed).events;
        assert_eq!(reopened.len(), 1);
        assert_eq!(reopened[0].kind, "wake");
        assert!(take(&store, "chat", "wake").is_some());
        poll_json(&store, 5_000, &closed_on_a());
        assert!(poll_json(&store, 6_000, &failed).events.is_empty());
    }

    #[test]
    fn an_agent_set_still_hears_a_wake_that_a_close_replaced() {
        let store = woken_store();
        poll_json(&store, 3_000, &closed_on_a());
        let failed = open_view(1, "a", Some("unit"));
        // The closed snapshot has no checks, so only the untaken wake names it.
        let card = agent_set(&store, "chat", 4_000, &failed);
        assert!(card.news.unwrap().contains("- unit"));
        assert!(poll_json(&store, 5_000, &failed).events.is_empty());
    }

    #[test]
    fn a_cleared_wake_does_not_come_back() {
        let store = woken_store();
        clear_watch(&mut store.lock_conn().unwrap(), "chat").unwrap();
        poll_json(&store, 3_000, &closed_on_a());
        let reopened = poll_json(&store, 4_000, &open_view(1, "a", Some("unit")));
        assert!(reopened.events.is_empty());
    }

    #[test]
    fn news_leaves_out_a_failure_that_is_gone() {
        let store = woken_store();
        let pending = checks_view(1, "b", json!([check_run("unit", "QUEUED", "")]));
        assert_eq!(agent_set(&store, "chat", 3_000, &pending).news, None);
    }

    #[test]
    fn a_poll_a_shade_early_still_counts() {
        let store = set_then(&open_view(1, "a", None));
        let calls = AtomicUsize::new(0);
        poll_at(&store, 60_000, 1_000 + 59_900, &|_, number| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(open_view(number, "a", None))
        })
        .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_snapshot_stored_before_the_base_was_asked_for_still_loads() {
        let old = r#"{"state":"merged","head":"abc","title":"","url":"","checks":[],"reviews":[]}"#;
        let snapshot: PrSnapshot = serde_json::from_str(old).unwrap();
        assert_eq!(snapshot.base, "");
        let new = parse_pr_view(&open_view(1, "abc", None)).unwrap();
        assert_eq!(new.base, "main");
    }

    fn put_back(store: &SessionStore, event: &PrEvent) -> bool {
        put_back_event(&mut store.lock_conn().unwrap(), event).unwrap()
    }

    #[test]
    fn a_wake_put_back_is_returned_again_and_counts_once() {
        let store = woken_store();
        let event = take(&store, "chat", "wake").unwrap();
        assert!(put_back(&store, &event));
        assert!(!put_back(&store, &event));
        let polled = poll_json(&store, 3_000, &open_view(1, "a", Some("unit")));
        assert_eq!(polled.events, vec![event.clone()]);
        assert_eq!(take(&store, "chat", "wake"), Some(event));
        assert_eq!(cards(&store)[0].wakes, 1);
    }

    #[test]
    fn a_wake_put_back_survives_a_close_and_reopen() {
        let store = woken_store();
        let event = take(&store, "chat", "wake").unwrap();
        assert!(put_back(&store, &event));
        poll_json(&store, 3_000, &state_view(1, "CLOSED"));
        let polled = poll_json(&store, 4_000, &open_view(1, "a", Some("unit")));
        assert_eq!(polled.events, vec![event]);
    }

    #[test]
    fn a_wake_is_not_put_back_once_it_is_stale() {
        let store = woken_store();
        let event = take(&store, "chat", "wake").unwrap();
        relink(&store, "chat", Some(pr_link(2)));
        assert!(!put_back(&store, &event));

        let store = woken_store();
        let event = take(&store, "chat", "wake").unwrap();
        poll_json(&store, 3_000, &state_view(1, "MERGED"));
        assert!(!put_back(&store, &event));
        assert!(take(&store, "chat", "merged").is_some());
        assert!(!put_back(&store, &event));

        let store = woken_store();
        let event = take(&store, "chat", "wake").unwrap();
        clear_watch(&mut store.lock_conn().unwrap(), "chat").unwrap();
        assert!(!put_back(&store, &event));
        assert_eq!(take(&store, "chat", "wake"), None);
    }

    #[test]
    fn only_a_wake_is_put_back() {
        let store = woken_store();
        take(&store, "chat", "wake").unwrap();
        poll_json(&store, 3_000, &state_view(1, "MERGED"));
        let merged = take(&store, "chat", "merged").unwrap();
        assert!(!put_back(&store, &merged));
        assert_eq!(take(&store, "chat", "merged"), None);
    }

}
