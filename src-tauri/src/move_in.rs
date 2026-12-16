//! Import data from the legacy MonoCode desktop app folder into the current app data dir.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::{params_from_iter, Connection};
use serde::Serialize;
use serde_json::Value;

use crate::session_store::SessionStore;

const APP_SUPPORT_BUNDLE: &str = "com.monocode.desktop";
const DATA_FOLDERS: &[&str] = &[
    "monos",
    "codex-monos",
    "project-logos",
    "generated-images",
    "backgrounds",
    "checkpoints",
    "note-assets",
];

const DB_IMPORT_TABLES: &[(&str, &str)] = &[
    ("sessions", "sessions"),
    ("notes", "notes"),
    ("automations", "automations"),
    ("automation_runs", "automationRuns"),
    ("session_reminders", "reminders"),
    ("mono_transcripts", "monoTranscripts"),
    ("mono_turns", "monoTurns"),
    ("mono_blocks", "monoBlocks"),
];

const ORCHESTRATION_TABLES: &[&str] = &[
    "orchestration_runs",
    "orchestration_sidebar",
    "orchestration_workers",
];

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct KindCount {
    pub found: u64,
    pub imported: u64,
    pub existing: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub item: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct MoveInReport {
    pub counts: BTreeMap<String, KindCount>,
    pub skipped: Vec<Note>,
    pub parked: Vec<Note>,
    pub old_app_running: bool,
    pub dry_run: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MoveInStatus {
    pub source_found: bool,
    pub old_app_running: bool,
    pub target_has_data: bool,
    pub source: String,
}

pub struct Source {
    pub app_support: PathBuf,
    pub webkit: PathBuf,
}

impl Source {
    pub fn from_library(library_root: &Path) -> Source {
        Source {
            app_support: library_root
                .join("Application Support")
                .join(APP_SUPPORT_BUNDLE),
            webkit: library_root.join("WebKit").join(APP_SUPPORT_BUNDLE),
        }
    }

    pub fn detect() -> Option<Source> {
        let library_root = std::env::var("MONOCODE_MOVE_IN_FROM")
            .ok()
            .map(PathBuf::from)
            .or_else(|| crate::dirs_home().map(|home| PathBuf::from(home).join("Library")))?;
        let src = Source::from_library(&library_root);
        if src.app_support.is_dir() {
            Some(src)
        } else {
            None
        }
    }
}

pub fn status(src: Option<&Source>, target: &Path) -> MoveInStatus {
    let source_found = src.is_some();
    let source = src
        .map(|s| s.app_support.display().to_string())
        .unwrap_or_default();
    MoveInStatus {
        source_found,
        old_app_running: old_app_running(),
        target_has_data: target_has_session_data(target),
        source,
    }
}

pub fn old_app_running() -> bool {
    #[cfg(not(target_os = "macos"))]
    {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        let current = match std::env::current_exe() {
            Ok(path) => path,
            Err(_) => return false,
        };
        let output = match Command::new("/bin/ps").args(["-axo", "comm="]).output() {
            Ok(output) => output,
            Err(_) => return false,
        };
        if !output.status.success() {
            return false;
        }
        let needle = "/MonoCode.app/Contents/MacOS/monocode";
        let current = current.canonicalize().unwrap_or(current);
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let comm = line.trim();
            if !comm.ends_with(needle) {
                continue;
            }
            let exe = PathBuf::from(comm);
            let exe = exe.canonicalize().unwrap_or(exe);
            if exe != current {
                return true;
            }
        }
        false
    }
}

/// Old data-dir prefixes that imported paths may start with: the source folder
/// itself, and the usual place under `~/Library` (a dry run reads a copy).
fn legacy_prefixes(src: &Source) -> Vec<String> {
    let mut out = vec![src.app_support.display().to_string()];
    if let Some(home) = crate::dirs_home() {
        let usual = PathBuf::from(home)
            .join("Library/Application Support")
            .join(APP_SUPPORT_BUNDLE)
            .display()
            .to_string();
        if !out.contains(&usual) {
            out.push(usual);
        }
    }
    out
}

fn rewrite_legacy_paths(text: &str, prefixes: &[String], target: &Path) -> String {
    let here = target.display().to_string();
    let mut out = text.to_string();
    for prefix in prefixes {
        if *prefix == here {
            continue;
        }
        for folder in DATA_FOLDERS {
            out = out.replace(&format!("{prefix}/{folder}/"), &format!("{here}/{folder}/"));
        }
    }
    out
}

/// Rewrites legacy paths inside every string of a JSON value.
fn rewrite_json_strings(value: &mut Value, prefixes: &[String], target: &Path) -> bool {
    match value {
        Value::String(text) => {
            let next = rewrite_legacy_paths(text, prefixes, target);
            let changed = next != *text;
            *text = next;
            changed
        }
        Value::Array(items) => items.iter_mut().fold(false, |acc, v| {
            rewrite_json_strings(v, prefixes, target) || acc
        }),
        Value::Object(map) => map.values_mut().fold(false, |acc, v| {
            rewrite_json_strings(v, prefixes, target) || acc
        }),
        _ => false,
    }
}

/// A JSON column: parse, rewrite string values, encode again, so a target
/// with `"` or `\` stays valid JSON. Text that isn't JSON is left alone.
fn rewrite_json_text(text: &str, prefixes: &[String], target: &Path) -> String {
    match serde_json::from_str::<Value>(text) {
        Ok(mut value) => {
            if rewrite_json_strings(&mut value, prefixes, target) {
                serde_json::to_string(&value).unwrap_or_else(|_| text.to_string())
            } else {
                text.to_string()
            }
        }
        Err(_) => text.to_string(),
    }
}

/// localStorage values may be JSON or plain text.
fn rewrite_local_storage_value(text: &str, prefixes: &[String], target: &Path) -> String {
    if serde_json::from_str::<Value>(text).is_ok() {
        rewrite_json_text(text, prefixes, target)
    } else {
        rewrite_legacy_paths(text, prefixes, target)
    }
}

pub fn read_local_storage(src: &Source, target: &Path) -> Result<Vec<(String, String)>, String> {
    let Some(db_path) = choose_local_storage_db(&src.webkit) else {
        return Ok(Vec::new());
    };
    let temp = temp_dir("move-in-localstorage")?;
    let copy = snapshot_sqlite(&db_path, &temp.join("localstorage.sqlite3"))?;
    let result = read_item_table(&copy)?;
    let _ = fs::remove_dir_all(&temp);
    let prefixes = legacy_prefixes(src);
    Ok(result
        .into_iter()
        .map(|(key, value)| (key, rewrite_local_storage_value(&value, &prefixes, target)))
        .collect())
}

pub fn run(
    src: &Source,
    target: &Path,
    parked_local_storage: Option<&Value>,
    dry_run: bool,
) -> Result<MoveInReport, String> {
    let mut report = MoveInReport {
        old_app_running: old_app_running(),
        dry_run,
        ..MoveInReport::default()
    };
    if !dry_run {
        fs::create_dir_all(target).map_err(|e| e.to_string())?;
    }

    import_database(src, target, dry_run, &mut report)?;
    copy_data_folders(src, target, dry_run, &mut report)?;
    import_provider_accounts(src, target, dry_run, &mut report)?;
    copy_parked(src, target, parked_local_storage, dry_run, &mut report)?;
    note_fixed_skips(src, &mut report);
    note_unknown_top_level(src, &mut report)?;

    Ok(report)
}

fn target_has_session_data(target: &Path) -> bool {
    let db = target.join("monocode.db");
    let Ok(conn) = Connection::open(&db) else {
        return false;
    };
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions')",
        [],
        |row| row.get::<_, i64>(0),
    )
    .ok()
    .filter(|exists| *exists > 0)
    .and_then(|_| {
        conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))
            .ok()
    })
    .map(|count: i64| count >= 1)
    .unwrap_or(false)
}

fn import_database(
    src: &Source,
    target: &Path,
    dry_run: bool,
    report: &mut MoveInReport,
) -> Result<(), String> {
    let old_db = src.app_support.join("monocode.db");
    if !old_db.is_file() {
        return Ok(());
    }

    let temp = temp_dir("move-in-db")?;
    let old_copy = snapshot_sqlite(&old_db, &temp.join("monocode.db"))?;
    let old_conn = Connection::open(&old_copy).map_err(|e| e.to_string())?;

    let target_db = target.join("monocode.db");
    let target_ready = if dry_run {
        target_db.is_file()
    } else {
        drop(SessionStore::open(target_db.clone())?);
        true
    };

    if target_ready && !dry_run {
        let mut main_conn = Connection::open(&target_db).map_err(|e| e.to_string())?;
        main_conn
            .execute_batch("PRAGMA foreign_keys = OFF;")
            .map_err(|e| e.to_string())?;
        import_db_tables(&old_conn, &mut main_conn, dry_run, report, src, target)?;
        main_conn
            .execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|e| e.to_string())?;
    } else if target_ready {
        let mut main_conn = Connection::open(&target_db).map_err(|e| e.to_string())?;
        import_db_tables(&old_conn, &mut main_conn, dry_run, report, src, target)?;
    } else {
        import_db_tables_dry_no_target(&old_conn, report)?;
    }

    note_db_skipped_tables(&old_conn, report)?;
    let _ = fs::remove_dir_all(&temp);
    Ok(())
}

fn import_db_tables(
    old: &Connection,
    main: &mut Connection,
    dry_run: bool,
    report: &mut MoveInReport,
    src: &Source,
    target: &Path,
) -> Result<(), String> {
    attach_old_db(main, old)?;

    if dry_run {
        for (table, kind) in DB_IMPORT_TABLES {
            if !table_exists(old, table)? || !table_exists(main, table)? {
                continue;
            }
            let counts = copy_table_rows(old, main, table, true, None)?;
            add_kind(report, kind, counts);
        }
        let mut orch = KindCount::default();
        for table in ORCHESTRATION_TABLES {
            if !table_exists(old, table)? || !table_exists(main, table)? {
                continue;
            }
            let counts = copy_table_rows(old, main, table, true, None)?;
            orch.found += counts.found;
            orch.imported += counts.imported;
            orch.existing += counts.existing;
        }
        if orch.found > 0 || orch.imported > 0 || orch.existing > 0 {
            add_kind(report, "orchestration", orch);
        }
        detach_old_db(main)?;
        return Ok(());
    }

    let automation_before: std::collections::HashSet<String> = {
        let ids: Vec<String> = if table_exists(main, "automations")? {
            let mut stmt = main
                .prepare("SELECT id FROM automations")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            rows.filter_map(|row| row.ok()).collect()
        } else {
            Vec::new()
        };
        ids.into_iter().collect()
    };

    // Sessions already here keep their own queue status on a re-run.
    if table_exists(main, "sessions")? {
        main.execute_batch(
            "DROP TABLE IF EXISTS temp.move_in_existing_sessions;
             CREATE TEMP TABLE move_in_existing_sessions AS SELECT id FROM main.sessions;",
        )
        .map_err(|e| e.to_string())?;
    }

    if table_exists(main, "notes")? {
        main.execute_batch(
            "DROP TABLE IF EXISTS temp.move_in_existing_notes;
             CREATE TEMP TABLE move_in_existing_notes AS SELECT id FROM main.notes;",
        )
        .map_err(|e| e.to_string())?;
    }
    if table_exists(main, "mono_blocks")? {
        main.execute_batch(
            "DROP TABLE IF EXISTS temp.move_in_existing_blocks;
             CREATE TEMP TABLE move_in_existing_blocks AS
               SELECT session_id, seq FROM main.mono_blocks;",
        )
        .map_err(|e| e.to_string())?;
    }
    if table_exists(main, "automation_runs")? {
        main.execute_batch(
            "DROP TABLE IF EXISTS temp.move_in_existing_runs;
             CREATE TEMP TABLE move_in_existing_runs AS SELECT id FROM main.automation_runs;",
        )
        .map_err(|e| e.to_string())?;
    }

    let tx = main.unchecked_transaction().map_err(|e| e.to_string())?;

    for (table, kind) in DB_IMPORT_TABLES {
        if !table_exists(old, table)? || !table_exists(main, table)? {
            continue;
        }
        let counts = copy_table_rows(old, main, table, false, Some(&tx))?;
        add_kind(report, kind, counts);
    }

    let mut orch = KindCount::default();
    for table in ORCHESTRATION_TABLES {
        if !table_exists(old, table)? || !table_exists(main, table)? {
            continue;
        }
        let counts = copy_table_rows(old, main, table, false, Some(&tx))?;
        orch.found += counts.found;
        orch.imported += counts.imported;
        orch.existing += counts.existing;
    }
    if orch.found > 0 || orch.imported > 0 || orch.existing > 0 {
        add_kind(report, "orchestration", orch);
    }

    if table_exists(main, "sessions")?
        && table_exists(old, "sessions")?
        && column_exists(main, "sessions", "has_user_message")?
        && !column_exists(old, "sessions", "has_user_message")?
    {
        // Older builds had no flag; without it the sidebar hides the chats.
        backfill_user_messages(&tx).map_err(|e| e.to_string())?;
    }

    if table_exists(main, "sessions")? && table_exists(old, "sessions")? {
        tx.execute(
            "UPDATE main.sessions SET queue_status = 'paused'
             WHERE queue_status = 'active'
               AND id IN (SELECT id FROM old.sessions)
               AND id NOT IN (SELECT id FROM temp.move_in_existing_sessions)",
            [],
        )
        .map_err(|e| e.to_string())?;
    }

    if table_exists(old, "automations")?
        && table_exists(main, "automations")?
        && column_exists(main, "automations", "enabled")?
    {
        let mut stmt = old
            .prepare("SELECT id FROM automations")
            .map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(|row| row.ok())
            .filter(|id| !automation_before.contains(id))
            .collect();
        if !ids.is_empty() {
            let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
            let sql = format!("UPDATE automations SET enabled = 0 WHERE id IN ({placeholders})");
            tx.execute(&sql, params_from_iter(ids.iter()))
                .map_err(|e| e.to_string())?;
            // Event runs read the flag inside the definition too.
            if column_exists(main, "automations", "definition_json")? {
                let sql = format!(
                    "UPDATE automations SET definition_json =
                       json_set(definition_json, '$.enabled', json('false'))
                     WHERE id IN ({placeholders}) AND json_valid(definition_json)"
                );
                tx.execute(&sql, params_from_iter(ids.iter()))
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    // Runs that were waiting or running would launch when the app starts
    // (automation_runs_recover); an import must never start work.
    if table_exists(old, "automation_runs")? && table_exists(main, "automation_runs")? {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        tx.execute(
            "UPDATE main.automation_runs SET run_json = json_set(run_json,
               '$.status', 'cancelled',
               '$.completedAt', ?1,
               '$.error', 'Not run: brought over from the old MonoCode.')
             WHERE id IN (SELECT id FROM old.automation_runs)
               AND id NOT IN (SELECT id FROM temp.move_in_existing_runs)
               AND json_valid(run_json)
               AND json_extract(run_json, '$.status') IN ('pending', 'running')",
            [now],
        )
        .map_err(|e| e.to_string())?;
    }

    rewrite_imported_paths(old, &tx, &legacy_prefixes(src), target)?;

    tx.commit().map_err(|e| e.to_string())?;
    let _ = main.execute_batch(
        "DROP TABLE IF EXISTS temp.move_in_existing_sessions;
         DROP TABLE IF EXISTS temp.move_in_existing_notes;
         DROP TABLE IF EXISTS temp.move_in_existing_blocks;
         DROP TABLE IF EXISTS temp.move_in_existing_runs;",
    );
    detach_old_db(main)?;
    Ok(())
}

const SESSION_SCOPE: &str = "id IN (SELECT id FROM old.sessions)
     AND id NOT IN (SELECT id FROM temp.move_in_existing_sessions)";

fn backfill_user_messages(tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<()> {
    let mut stmt = tx.prepare(&format!(
        "SELECT rowid, blocks_json FROM main.sessions
         WHERE has_user_message = 0 AND {SESSION_SCOPE}"
    ))?;
    let mut rows = stmt.query([])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        let text: String = row.get(1)?;
        if serde_json::from_str::<Vec<Value>>(&text)
            .is_ok_and(|blocks| blocks.iter().any(|block| block["role"] == "user"))
        {
            ids.push(row.get::<_, i64>(0)?);
        }
    }
    let mut update =
        tx.prepare("UPDATE main.sessions SET has_user_message = 1 WHERE rowid = ?1")?;
    for id in ids {
        update.execute([id])?;
    }
    Ok(())
}

/// Imported images point into the old data dir; aim them at this one so the
/// old folder can be deleted. Only rows that came from the old database.
fn rewrite_imported_paths(
    old: &Connection,
    tx: &rusqlite::Transaction<'_>,
    prefixes: &[String],
    target: &Path,
) -> Result<(), String> {
    // (table, column, is JSON, scope)
    let spots: [(&str, &str, bool, &str); 4] = [
        ("sessions", "blocks_json", true, SESSION_SCOPE),
        ("sessions", "queued_messages_json", true, SESSION_SCOPE),
        (
            "notes",
            "body",
            false,
            "id IN (SELECT id FROM old.notes)
             AND id NOT IN (SELECT id FROM temp.move_in_existing_notes)",
        ),
        (
            "mono_blocks",
            "block_json",
            true,
            "(session_id, seq) IN (SELECT session_id, seq FROM old.mono_blocks)
             AND (session_id, seq) NOT IN (SELECT session_id, seq FROM temp.move_in_existing_blocks)",
        ),
    ];
    for (table, column, is_json, scope) in spots {
        if !table_exists(old, table)?
            || !column_exists(old, table, column)?
            || !table_exists(tx, table)?
        {
            continue;
        }
        let has_legacy = prefixes
            .iter()
            .map(|p| format!("instr({column}, '{}/') > 0", p.replace('\'', "''")))
            .collect::<Vec<_>>()
            .join(" OR ");
        let rows: Vec<(i64, String)> = {
            let mut stmt = tx
                .prepare(&format!(
                    "SELECT rowid, {column} FROM main.{table}
                     WHERE {column} IS NOT NULL AND ({has_legacy}) AND {scope}"
                ))
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            mapped
                .collect::<Result<_, _>>()
                .map_err(|e| e.to_string())?
        };
        let mut update = tx
            .prepare(&format!(
                "UPDATE main.{table} SET {column} = ?1 WHERE rowid = ?2"
            ))
            .map_err(|e| e.to_string())?;
        for (rowid, text) in rows {
            let next = if is_json {
                rewrite_json_text(&text, prefixes, target)
            } else {
                rewrite_legacy_paths(&text, prefixes, target)
            };
            if next != text {
                update
                    .execute(rusqlite::params![next, rowid])
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

fn attach_old_db(main: &Connection, old: &Connection) -> Result<(), String> {
    let old_path = old.path().ok_or("Invalid old db path")?;
    let escaped = old_path.replace('\'', "''");
    main.execute_batch(&format!("ATTACH DATABASE '{escaped}' AS old;"))
        .map_err(|e| e.to_string())
}

fn detach_old_db(main: &Connection) -> Result<(), String> {
    main.execute_batch("DETACH DATABASE old;")
        .map_err(|e| e.to_string())
}

fn import_db_tables_dry_no_target(
    old: &Connection,
    report: &mut MoveInReport,
) -> Result<(), String> {
    for (table, kind) in DB_IMPORT_TABLES {
        if !table_exists(old, table)? {
            continue;
        }
        let found = table_row_count(old, table)?;
        add_kind(
            report,
            kind,
            KindCount {
                found,
                imported: found,
                existing: 0,
            },
        );
    }
    let mut orch = KindCount::default();
    for table in ORCHESTRATION_TABLES {
        if !table_exists(old, table)? {
            continue;
        }
        let found = table_row_count(old, table)?;
        orch.found += found;
        orch.imported += found;
    }
    if orch.found > 0 {
        add_kind(report, "orchestration", orch);
    }
    Ok(())
}

fn copy_table_rows(
    old: &Connection,
    main: &Connection,
    table: &str,
    dry_run: bool,
    tx: Option<&rusqlite::Transaction<'_>>,
) -> Result<KindCount, String> {
    let cols = shared_columns(old, main, table)?;
    if cols.is_empty() {
        return Ok(KindCount::default());
    }
    let found = table_row_count(old, table)?;

    if dry_run {
        let existing_in_target = count_existing_rows(old, main, table, &cols)?;
        let imported = found.saturating_sub(existing_in_target);
        return Ok(KindCount {
            found,
            imported,
            existing: existing_in_target,
        });
    }

    // INSERT OR IGNORE also drops rows that break NOT NULL, so fill gaps the
    // old build left empty with the column default (or an empty value).
    let (col_list, select_list) = select_with_fallbacks(main, table, &cols, false)?;
    let sql = format!(
        "INSERT OR IGNORE INTO main.{table} ({col_list}) SELECT {select_list} FROM old.{table}"
    );
    let writer = tx.ok_or("Missing transaction")?;
    let mut imported = writer.execute(&sql, []).map_err(|e| e.to_string())? as u64;
    // A new note whose slug is taken here gets a suffixed slug (kept unique)
    // instead of being dropped as if it were already here.
    if table == "notes" && cols.iter().any(|c| c == "slug") && cols.iter().any(|c| c == "id") {
        let (list, with_param) = select_with_fallbacks(main, table, &cols, true)?;
        let mut stmt = writer
            .prepare(
                "SELECT id, COALESCE(slug, '') FROM old.notes
                 WHERE id NOT IN (SELECT id FROM main.notes)",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|row| row.ok())
            .collect();
        drop(stmt);
        for (id, slug) in rows {
            let tag: String = id.chars().take(8).collect();
            let base = if slug.is_empty() {
                tag
            } else {
                format!("{slug}-{tag}")
            };
            let mut candidate = base.clone();
            let mut n = 1;
            loop {
                let taken: bool = writer
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM main.notes WHERE slug = ?1)",
                        [&candidate],
                        |row| row.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !taken {
                    break;
                }
                n += 1;
                candidate = format!("{base}-{n}");
            }
            let sql = format!(
                "INSERT OR IGNORE INTO main.notes ({col_list_p}) SELECT {with_param} FROM old.notes
                 WHERE id = ?2",
                col_list_p = list
            );
            imported += writer
                .execute(&sql, rusqlite::params![candidate, id])
                .map_err(|e| e.to_string())? as u64;
        }
    }
    Ok(KindCount {
        found,
        imported,
        existing: found.saturating_sub(imported),
    })
}

fn select_with_fallbacks(
    main: &Connection,
    table: &str,
    cols: &[String],
    slug_param: bool,
) -> Result<(String, String), String> {
    let mut stmt = main
        .prepare(&format!(
            "SELECT name, \"notnull\", dflt_value, type FROM main.pragma_table_info('{table}')"
        ))
        .map_err(|e| e.to_string())?;
    let info: Vec<(String, i64, Option<String>, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    let fallback_for = |dflt: &Option<String>, ty: &str| {
        dflt.clone().unwrap_or_else(|| {
            if ty.to_ascii_uppercase().contains("INT") {
                "0".to_string()
            } else {
                "''".to_string()
            }
        })
    };
    let mut names = cols.to_vec();
    let mut parts = cols
        .iter()
        .map(|col| match info.iter().find(|(n, ..)| n == col) {
            _ if slug_param && col == "slug" => "?1".to_string(),
            Some((_, 1, dflt, ty)) => format!("COALESCE({col}, {})", fallback_for(dflt, ty)),
            _ => col.clone(),
        })
        .collect::<Vec<_>>();
    // Required columns the old build never had, with no default of their own.
    for (name, notnull, dflt, ty) in &info {
        if *notnull == 1 && dflt.is_none() && !cols.contains(name) {
            names.push(name.clone());
            parts.push(fallback_for(dflt, ty));
        }
    }
    Ok((names.join(", "), parts.join(", ")))
}

fn count_existing_rows(
    _old: &Connection,
    main: &Connection,
    table: &str,
    _cols: &[String],
) -> Result<u64, String> {
    let pk_cols = primary_key_columns(main, table)?;
    if pk_cols.is_empty() {
        return Ok(0);
    }
    let match_on = pk_cols
        .iter()
        .map(|col| format!("main.{col} = old_row.{col}"))
        .collect::<Vec<_>>()
        .join(" AND ");
    let sql = format!(
        "SELECT COUNT(*) FROM old.{table} AS old_row
         WHERE EXISTS (SELECT 1 FROM main.{table} AS main WHERE {match_on})"
    );
    main.query_row(&sql, [], |row| row.get::<_, i64>(0))
        .map(|n| n as u64)
        .map_err(|e| e.to_string())
}

fn note_db_skipped_tables(old: &Connection, report: &mut MoveInReport) -> Result<(), String> {
    let checks: [(&str, &str); 4] = [
        (
            "in_flight_sessions",
            "running sessions import as interrupted; they won't restart",
        ),
        (
            "workspace_snapshot",
            "open tabs are not carried over; sessions stay in the sidebar",
        ),
        (
            "worktree_removals",
            "worktree removal bookkeeping not copied",
        ),
        ("automation_event_claims", "runtime bookkeeping"),
    ];
    for (table, reason) in checks {
        if table_exists(old, table)? && table_row_count(old, table)? > 0 {
            report.skipped.push(Note {
                item: table.to_string(),
                reason: reason.to_string(),
            });
        }
    }
    Ok(())
}

fn copy_data_folders(
    src: &Source,
    target: &Path,
    dry_run: bool,
    report: &mut MoveInReport,
) -> Result<(), String> {
    let mut files = KindCount::default();
    for folder in DATA_FOLDERS {
        let from = src.app_support.join(folder);
        if !from.is_dir() {
            continue;
        }
        let to = target.join(folder);
        check_no_symlink_below(target, &to.join("x"))?;
        let (found, imported, existing, cred_note) = copy_tree(&from, &to, dry_run)?;
        files.found += found;
        files.imported += imported;
        files.existing += existing;
        if let Some(note) = cred_note {
            report.skipped.push(note);
        }
    }

    let remote = src.app_support.join("remote-machines.json");
    if remote.is_file() {
        files.found += 1;
        let dest = target.join("remote-machines.json");
        match copy_single_file(&remote, &dest, dry_run)? {
            CopyOutcome::Imported => files.imported += 1,
            CopyOutcome::Existing => files.existing += 1,
            CopyOutcome::Skipped => {}
        }
    }

    if files.found > 0 {
        add_kind(report, "files", files);
    }
    Ok(())
}

fn import_provider_accounts(
    src: &Source,
    target: &Path,
    dry_run: bool,
    report: &mut MoveInReport,
) -> Result<(), String> {
    let from_root = src.app_support.join("provider-accounts");
    if !from_root.is_dir() {
        return Ok(());
    }
    let mut counts = KindCount::default();
    for provider_entry in fs::read_dir(&from_root).map_err(|e| e.to_string())? {
        let provider_entry = provider_entry.map_err(|e| e.to_string())?;
        if !symlink_metadata_is_dir(&provider_entry.path())? {
            continue;
        }
        let provider = provider_entry.file_name();
        let provider = provider.to_string_lossy();
        let provider_dir = provider_entry.path();
        for account_entry in fs::read_dir(&provider_dir).map_err(|e| e.to_string())? {
            let account_entry = account_entry.map_err(|e| e.to_string())?;
            let name = account_entry.file_name();
            let name = name.to_string_lossy();
            let path = account_entry.path();
            let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            counts.found += 1;
            let dest = target
                .join("provider-accounts")
                .join(provider.as_ref())
                .join(name.as_ref());
            if meta.file_type().is_symlink() {
                check_no_symlink_below(target, &dest)?;
                let link_target = fs::read_link(&path).map_err(|e| e.to_string())?;
                match recreate_symlink(&path, &dest, &link_target, dry_run)? {
                    CopyOutcome::Imported => counts.imported += 1,
                    CopyOutcome::Existing => counts.existing += 1,
                    CopyOutcome::Skipped => {
                        report.skipped.push(Note {
                            item: format!("{provider}/{name}"),
                            reason: "account path already exists with different content".into(),
                        });
                    }
                }
            } else if meta.is_dir() {
                report.skipped.push(Note {
                    item: format!("{provider}/{name}"),
                    reason: "real login folder, not copied; sign in again".into(),
                });
            }
        }
    }
    if counts.found > 0 {
        add_kind(report, "accounts", counts);
    }
    Ok(())
}

fn copy_parked(
    src: &Source,
    target: &Path,
    parked_local_storage: Option<&Value>,
    dry_run: bool,
    report: &mut MoveInReport,
) -> Result<(), String> {
    let parked_dir = target.join("imported-parked");
    check_no_symlink_below(target, &parked_dir.join("x"))?;
    let mut counts = KindCount::default();

    let handoffs = src.app_support.join("handoffs");
    if handoffs.is_dir() {
        counts.found += 1;
        let dest = parked_dir.join("handoffs");
        check_no_symlink_below(target, &dest.join("x"))?;
        if !dry_run {
            fs::create_dir_all(&parked_dir).map_err(|e| e.to_string())?;
        }
        if dry_run {
            if dest.exists() {
                counts.existing += 1;
            } else {
                counts.imported += 1;
            }
        } else {
            // Merge every time so handoffs written since the last import arrive.
            if dest.exists() {
                counts.existing += 1;
            } else {
                counts.imported += 1;
            }
            copy_tree_no_credentials(&handoffs, &dest)?;
        }
        report.parked.push(Note {
            item: "handoffs".into(),
            reason: "session handoff notes".into(),
        });
    }

    for file in [
        "fork-workspaces.db",
        "fork-workspaces.db-wal",
        "fork-workspaces.db-shm",
        "relay-written.json",
    ] {
        let from = src.app_support.join(file);
        if !from.is_file() {
            continue;
        }
        counts.found += 1;
        let dest = parked_dir.join(file);
        if dry_run {
            if dest.is_file() {
                counts.existing += 1;
            } else {
                counts.imported += 1;
            }
        } else {
            fs::create_dir_all(&parked_dir).map_err(|e| e.to_string())?;
            match copy_single_file(&from, &dest, false)? {
                CopyOutcome::Imported => counts.imported += 1,
                CopyOutcome::Existing => counts.existing += 1,
                CopyOutcome::Skipped => {}
            }
        }
    }

    if let Some(value) = parked_local_storage {
        if value.as_object().is_some_and(|o| !o.is_empty()) {
            counts.found += 1;
            let dest = parked_dir.join("local-storage.json");
            if dry_run {
                counts.imported += 1;
            } else {
                fs::create_dir_all(&parked_dir).map_err(|e| e.to_string())?;
                let new_file = !dest.is_file();
                // Keep keys parked by earlier imports; the latest values win.
                let mut merged = if new_file {
                    Value::Object(Default::default())
                } else {
                    let text = fs::read_to_string(&dest).map_err(|e| e.to_string())?;
                    serde_json::from_str::<Value>(&text)
                        .ok()
                        .filter(Value::is_object)
                        .ok_or_else(|| {
                            format!(
                                "{} is damaged; fix or move it, then import again",
                                dest.display()
                            )
                        })?
                };
                if let (Some(into), Some(from)) = (merged.as_object_mut(), value.as_object()) {
                    for (key, val) in from {
                        into.insert(key.clone(), val.clone());
                    }
                }
                let json = serde_json::to_string_pretty(&merged).map_err(|e| e.to_string())?;
                let tmp = dest.with_extension("json.tmp");
                fs::write(&tmp, json).map_err(|e| e.to_string())?;
                fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
                if new_file {
                    counts.imported += 1;
                } else {
                    counts.existing += 1;
                }
            }
        }
    }

    if src.app_support.join("relay-written.json").is_file() {
        report.parked.push(Note {
            item: "relay-written.json".into(),
            reason: "relay".into(),
        });
    }
    if src.app_support.join("fork-workspaces.db").is_file()
        || src.app_support.join("fork-workspaces.db-wal").is_file()
        || src.app_support.join("fork-workspaces.db-shm").is_file()
    {
        report.parked.push(Note {
            item: "fork-workspaces".into(),
            reason: "saved workspaces".into(),
        });
    }

    if counts.found > 0 {
        add_kind(report, "parked", counts);
    }
    Ok(())
}

fn note_fixed_skips(src: &Source, report: &mut MoveInReport) {
    for entry in fs::read_dir(&src.app_support)
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("fork-mono-contributions.db") {
            report.skipped.push(Note {
                item: name.to_string(),
                reason: "cache, rebuilt".into(),
            });
        } else if name == "fork-mcp-endpoint" {
            report.skipped.push(Note {
                item: name.to_string(),
                reason: "runtime".into(),
            });
        } else if name == ".window-state.json" {
            report.skipped.push(Note {
                item: name.to_string(),
                reason: "window positions".into(),
            });
        }
    }
}

fn note_unknown_top_level(src: &Source, report: &mut MoveInReport) -> Result<(), String> {
    for entry in fs::read_dir(&src.app_support).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if is_handled_top_level(&name) {
            continue;
        }
        report.skipped.push(Note {
            item: name.to_string(),
            reason: "unknown, not imported".into(),
        });
    }
    Ok(())
}

fn is_handled_top_level(name: &str) -> bool {
    if name == "monocode.db"
        || name.starts_with("monocode.db-")
        || name == "remote-machines.json"
        || name == "provider-accounts"
        || name == "handoffs"
        || name == "fork-workspaces.db"
        || name == "fork-workspaces.db-wal"
        || name == "fork-workspaces.db-shm"
        || name == "relay-written.json"
        || name.starts_with("fork-mono-contributions.db")
        || name == "fork-mcp-endpoint"
        || name == ".window-state.json"
    {
        return true;
    }
    DATA_FOLDERS.iter().any(|folder| *folder == name)
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum CopyOutcome {
    Imported,
    Existing,
    Skipped,
}

/// `<name>.movein-part-<uuid>`, or for a long name a short hash of it, so
/// the side file never passes the 255-byte file name limit.
fn side_file_name(name: &str) -> String {
    use sha2::Digest;
    let id = uuid::Uuid::new_v4();
    if name.len() <= 150 {
        return format!("{name}.movein-part-{id}");
    }
    let digest = sha2::Sha256::digest(name.as_bytes());
    let short: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!(".{short}.movein-part-{id}")
}

/// Publish only a finished side file, without replacing a concurrent writer's file.
fn copy_file_atomic(from: &Path, to: &Path, pause_habits: bool) -> Result<CopyOutcome, String> {
    let name = to.file_name().and_then(OsStr::to_str).unwrap_or("file");
    // A name nobody else uses, created exclusively: never an existing file or
    // a link, and never data that belongs to the destination.
    let part = to.with_file_name(side_file_name(name));
    let mut input = fs::File::open(from).map_err(|e| e.to_string())?;
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part)
        .map_err(|e| e.to_string())?;
    let result = (|| -> std::io::Result<CopyOutcome> {
        if pause_habits {
            // A requested run bypasses the scheduler's enabled check.
            // Unreadable habits are left behind rather than copied live.
            let Ok(mut habits) =
                serde_json::from_reader::<_, Vec<Value>>(std::io::BufReader::new(&input))
            else {
                return Ok(CopyOutcome::Skipped);
            };
            for habit in habits.iter_mut().filter_map(Value::as_object_mut) {
                habit.insert("enabled".into(), Value::Bool(false));
                habit.remove("runRequested");
            }
            serde_json::to_writer_pretty(&mut output, &habits)?;
        } else {
            std::io::copy(&mut input, &mut output)?;
        }
        output.set_permissions(input.metadata()?.permissions())?;
        drop(output);
        match fs::hard_link(&part, to) {
            Ok(()) => Ok(CopyOutcome::Imported),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(CopyOutcome::Existing),
            Err(e) => Err(e),
        }
    })();
    let _ = fs::remove_file(&part);
    result.map_err(|e| format!("{}: {e}", from.display()))
}

/// Refuses to write below a symlink inside the new data folder, which could
/// point anywhere. `root` itself may be a link; only what is below it is checked.
fn check_no_symlink_below(root: &Path, dest: &Path) -> Result<(), String> {
    let Ok(rel) = dest.strip_prefix(root) else {
        return Err(format!("{} is outside the data folder", dest.display()));
    };
    let mut current = root.to_path_buf();
    let parts: Vec<_> = rel.components().collect();
    // The last component is the file or link being written; only its parents count.
    for part in parts.iter().take(parts.len().saturating_sub(1)) {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!(
                    "{} is a link; not writing through it",
                    current.display()
                ));
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    Ok(())
}

fn copy_single_file(from: &Path, to: &Path, dry_run: bool) -> Result<CopyOutcome, String> {
    if is_credential_name(from.file_name(), false) {
        return Ok(CopyOutcome::Skipped);
    }
    if to.symlink_metadata().is_ok() {
        return Ok(CopyOutcome::Existing);
    }
    if dry_run {
        return Ok(CopyOutcome::Imported);
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    copy_file_atomic(from, to, false)
}

fn copy_tree(
    from: &Path,
    to: &Path,
    dry_run: bool,
) -> Result<(u64, u64, u64, Option<Note>), String> {
    let mut found = 0u64;
    let mut imported = 0u64;
    let mut existing = 0u64;
    let mut cred = 0u64;
    walk_copy(
        from,
        to,
        from,
        dry_run,
        &mut found,
        &mut imported,
        &mut existing,
        &mut cred,
    )?;
    let cred_note = if cred > 0 {
        let folder = from.file_name().and_then(OsStr::to_str).unwrap_or("files");
        Some(Note {
            item: folder.to_string(),
            reason: format!(
                "{folder}: {cred} credential files not copied; sign in again if needed"
            ),
        })
    } else {
        None
    };
    Ok((found, imported, existing, cred_note))
}

fn copy_tree_no_credentials(from: &Path, to: &Path) -> Result<(), String> {
    let mut found = 0u64;
    let mut imported = 0u64;
    let mut existing = 0u64;
    let mut cred = 0u64;
    walk_copy(
        from,
        to,
        from,
        false,
        &mut found,
        &mut imported,
        &mut existing,
        &mut cred,
    )?;
    Ok(())
}

fn walk_copy(
    root: &Path,
    dest_root: &Path,
    current: &Path,
    dry_run: bool,
    found: &mut u64,
    imported: &mut u64,
    existing: &mut u64,
    cred: &mut u64,
) -> Result<(), String> {
    for entry in fs::read_dir(current).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        let rel = path
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .to_path_buf();
        let dest = dest_root.join(&rel);

        if meta.file_type().is_symlink() {
            *found += 1;
            if is_secrets_dir(&path) || is_credential_name(path.file_name(), is_login_home(root)) {
                *cred += 1;
                continue;
            }
            let target = fs::read_link(&path).map_err(|e| e.to_string())?;
            match recreate_symlink(&path, &dest, &target, dry_run)? {
                CopyOutcome::Imported => *imported += 1,
                CopyOutcome::Existing => *existing += 1,
                CopyOutcome::Skipped => {}
            }
            continue;
        }

        if meta.is_dir() {
            if is_secrets_dir(&path) {
                *cred += 1;
                continue;
            }
            if fs::symlink_metadata(&dest).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err(format!(
                    "{} is a link; not writing through it",
                    dest.display()
                ));
            }
            if !dry_run {
                fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
            }
            walk_copy(
                root, dest_root, &path, dry_run, found, imported, existing, cred,
            )?;
            continue;
        }

        if !meta.is_file() {
            continue;
        }

        *found += 1;
        if is_credential_name(path.file_name(), is_login_home(root)) {
            *cred += 1;
            continue;
        }
        if dest.symlink_metadata().is_ok() {
            *existing += 1;
            continue;
        }
        if dry_run {
            *imported += 1;
            continue;
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let pause_habits = root.file_name() == Some(OsStr::new("monos"))
            && current.parent() == Some(root)
            && path.file_name() == Some(OsStr::new("habits.json"));
        match copy_file_atomic(&path, &dest, pause_habits)? {
            CopyOutcome::Imported => *imported += 1,
            CopyOutcome::Existing => *existing += 1,
            CopyOutcome::Skipped => {}
        }
    }
    Ok(())
}

#[cfg(unix)]
fn recreate_symlink(
    _from: &Path,
    dest: &Path,
    target: &Path,
    dry_run: bool,
) -> Result<CopyOutcome, String> {
    if dest.symlink_metadata().is_ok() {
        if dest.is_symlink() {
            if fs::read_link(dest).ok().as_deref() == Some(target) {
                return Ok(CopyOutcome::Existing);
            }
        }
        return Ok(CopyOutcome::Skipped);
    }
    if dry_run {
        return Ok(CopyOutcome::Imported);
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::os::unix::fs::symlink(target, dest).map_err(|e| e.to_string())?;
    Ok(CopyOutcome::Imported)
}

#[cfg(not(unix))]
fn recreate_symlink(
    _from: &Path,
    _dest: &Path,
    _target: &Path,
    _dry_run: bool,
) -> Result<CopyOutcome, String> {
    Ok(CopyOutcome::Skipped)
}

fn is_secrets_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(OsStr::to_str)
        .is_some_and(|name| name == "secrets")
        && fs::symlink_metadata(path)
            .ok()
            .is_some_and(|meta| meta.is_dir() && !meta.file_type().is_symlink())
}

/// `codex-monos` is a CLI login home, so any token- or secret-named file there
/// is treated as a credential. Elsewhere (checkpoints hold project source, e.g.
/// `auth-token.css`) only the well-known credential file names count.
fn is_login_home(root: &Path) -> bool {
    root.file_name().and_then(OsStr::to_str) == Some("codex-monos")
}

fn is_credential_name(name: Option<&OsStr>, login_home: bool) -> bool {
    let Some(name) = name.and_then(OsStr::to_str) else {
        return false;
    };
    let lower = name.to_lowercase();
    lower == "auth.json"
        || lower == ".credentials.json"
        || lower == "credentials.json"
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || (login_home && (lower.contains("token") || lower.contains("secret")))
}

fn add_kind(report: &mut MoveInReport, kind: &str, delta: KindCount) {
    let entry = report.counts.entry(kind.to_string()).or_default();
    entry.found += delta.found;
    entry.imported += delta.imported;
    entry.existing += delta.existing;
}

fn temp_dir(label: &str) -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(format!("monocode-{label}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// One consistent copy of a (possibly live, WAL) database, as a single file.
/// The old folder is never opened in place (SQLite would touch its -shm), so
/// the file and its -wal/-shm are copied aside first, checked, and then
/// folded into one standalone file with SQLite's backup API. A copy that
/// raced a checkpoint fails the check and is taken again.
fn snapshot_sqlite(from: &Path, dest: &Path) -> Result<PathBuf, String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let name = dest
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("snapshot.db");
    let side = dest.with_file_name(format!("{name}.bundle"));
    let mut last = String::new();
    for _ in 0..3 {
        let bundle = copy_sqlite_bundle(from, &side.join("db"))?;
        match fold_into_one_file(&bundle, dest) {
            Ok(()) => {
                let _ = fs::remove_dir_all(&side);
                return Ok(dest.to_path_buf());
            }
            Err(error) => {
                last = error;
                let _ = fs::remove_dir_all(&side);
                for suffix in ["", "-wal", "-shm"] {
                    let _ = fs::remove_file(dest.with_file_name(format!("{name}{suffix}")));
                }
            }
        }
    }
    Err(format!(
        "could not take a consistent copy of {}: {last}",
        from.display()
    ))
}

fn fold_into_one_file(bundle: &Path, dest: &Path) -> Result<(), String> {
    let source = Connection::open(bundle).map_err(|e| e.to_string())?;
    let check: String = source
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if check != "ok" {
        return Err(format!("copy failed its check: {check}"));
    }
    let mut out = Connection::open(dest).map_err(|e| e.to_string())?;
    {
        let backup = rusqlite::backup::Backup::new(&source, &mut out).map_err(|e| e.to_string())?;
        backup
            .run_to_completion(256, std::time::Duration::from_millis(1), None)
            .map_err(|e| e.to_string())?;
    }
    out.query_row("PRAGMA journal_mode = DELETE", [], |row| {
        row.get::<_, String>(0)
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn copy_sqlite_bundle(from: &Path, dest: &Path) -> Result<PathBuf, String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(from, dest).map_err(|e| e.to_string())?;
    for suffix in ["-wal", "-shm"] {
        let side = {
            let name = from.file_name().and_then(OsStr::to_str).unwrap_or("");
            from.with_file_name(format!("{name}{suffix}"))
        };
        if side.is_file() {
            let dest_side = {
                let name = dest.file_name().and_then(OsStr::to_str).unwrap_or("");
                dest.with_file_name(format!("{name}{suffix}"))
            };
            fs::copy(&side, &dest_side).map_err(|e| e.to_string())?;
        }
    }
    Ok(dest.to_path_buf())
}

fn choose_local_storage_db(webkit: &Path) -> Option<PathBuf> {
    let base = webkit.join("WebsiteData/Default");
    let mut candidates = Vec::new();
    collect_local_storage_dbs(&base, &mut candidates);
    candidates.retain(|db| has_app_origin(db));
    candidates.sort_by_key(|db| std::cmp::Reverse(file_size(db)));
    candidates.into_iter().next()
}

fn collect_local_storage_dbs(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).ok();
        let Some(meta) = meta else { continue };
        if meta.is_dir() && !meta.file_type().is_symlink() {
            let local = path.join("LocalStorage/localstorage.sqlite3");
            if local.is_file() {
                out.push(local);
            }
            collect_local_storage_dbs(&path, out);
        }
    }
}

fn has_app_origin(db: &Path) -> bool {
    let Some(parent) = db.parent() else {
        return false;
    };
    let origin = parent.join("../origin");
    let Ok(bytes) = fs::read(origin) else {
        return false;
    };
    // WebKit stores each 8-bit string as a little-endian length, a 1 tag
    // and the bytes, then a 0 for no port. A top/client pair must match twice.
    const APP: &[u8] = b"\x05\0\0\0\x01tauri\x09\0\0\0\x01localhost\0";
    bytes == b"tauri://localhost" || bytes == APP || bytes.strip_prefix(APP) == Some(APP)
}

fn file_size(path: &Path) -> u64 {
    fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
}

fn read_item_table(db: &Path) -> Result<Vec<(String, String)>, String> {
    let conn = Connection::open(db).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM ItemTable")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let key: String = row.get(0)?;
            let value: Vec<u8> = row.get(1)?;
            Ok((key, decode_utf16_le(&value)))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn decode_utf16_le(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
    }
    String::from_utf16_lossy(&units)
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        params_from_iter([table, column]),
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn table_row_count(conn: &Connection, table: &str) -> Result<u64, String> {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    conn.query_row(&sql, [], |row| row.get::<_, i64>(0))
        .map(|n| n as u64)
        .map_err(|e| e.to_string())
}

fn shared_columns(old: &Connection, main: &Connection, table: &str) -> Result<Vec<String>, String> {
    let target_cols = table_columns(main, table)?;
    let old_cols = table_columns(old, table)?;
    let old_set: std::collections::HashSet<_> = old_cols.iter().collect();
    Ok(target_cols
        .into_iter()
        .filter(|col| old_set.contains(col))
        .collect())
}

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(|row| row.ok())
        .collect();
    Ok(cols)
}

fn primary_key_columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows: Vec<(i64, String)> = stmt
        .query_map([], |row| {
            Ok((row.get::<_, i64>(5)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|row| row.ok())
        .filter(|(pk, _)| *pk > 0)
        .collect();
    rows.sort_by_key(|(pk, _)| *pk);
    Ok(rows.into_iter().map(|(_, name)| name).collect())
}

fn symlink_metadata_is_dir(path: &Path) -> Result<bool, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    Ok(meta.is_dir() && !meta.file_type().is_symlink())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::collections::HashMap;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("monocode-move-in-{label}-{}", uuid::Uuid::new_v4()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn now() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    }

    fn seed_session(db: &Path, id: &str, queue_status: Option<&str>) -> Result<(), String> {
        let store = SessionStore::open(db.to_path_buf())?;
        drop(store);
        let conn = Connection::open(db).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO sessions (
               id, cwd, harness, model, model_settings, runtime_mode, title,
               blocks_json, created_at, updated_at, queue_status
             ) VALUES (?1, '/tmp', 'test', 'test', '{}', 'local', ?2, '[]', ?3, ?3, ?4)",
            rusqlite::params![id, format!("title-{id}"), now(), queue_status],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn source_tree() -> (PathBuf, Source) {
        let library = temp("library");
        let src = Source::from_library(&library);
        fs::create_dir_all(&src.app_support).unwrap();
        (library, src)
    }

    fn dir_fingerprint(root: &Path) -> HashMap<PathBuf, (u64, u64)> {
        let mut out = HashMap::new();
        fingerprint_dir(root, root, &mut out);
        out
    }

    fn fingerprint_dir(root: &Path, dir: &Path, out: &mut HashMap<PathBuf, (u64, u64)>) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() && !meta.file_type().is_symlink() {
                fingerprint_dir(root, &path, out);
            } else if meta.is_file() {
                let len = meta.len();
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                out.insert(
                    path.strip_prefix(root).unwrap().to_path_buf(),
                    (len, modified),
                );
            }
        }
    }

    #[test]
    fn sessions_import_and_active_becomes_paused() {
        let (library, src) = source_tree();
        let old_db = src.app_support.join("monocode.db");
        seed_session(&old_db, "s1", Some("active")).unwrap();

        let target = library.join("target");
        let report = run(&src, &target, None, false).unwrap();
        assert_eq!(report.counts["sessions"].imported, 1);

        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let status: String = conn
            .query_row(
                "SELECT queue_status FROM sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "paused");
    }

    #[test]
    fn sessions_with_empty_columns_still_import() {
        let (library, src) = source_tree();
        let old_db = src.app_support.join("monocode.db");
        let conn = Connection::open(&old_db).unwrap();
        conn.execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, harness TEXT NOT NULL,
               model TEXT, runtime_mode TEXT, title TEXT, created_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL);
             INSERT INTO sessions (id, cwd, harness, created_at, updated_at)
               VALUES ('bare', '/tmp/x', 'claude', 1, 2);",
        )
        .unwrap();
        drop(conn);

        let target = library.join("target");
        let report = run(&src, &target, None, false).unwrap();
        assert_eq!(report.counts["sessions"].imported, 1);
    }

    #[test]
    fn rerun_leaves_sessions_already_here_alone() {
        let (library, src) = source_tree();
        seed_session(&src.app_support.join("monocode.db"), "s1", Some("active")).unwrap();
        let target = library.join("target");
        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        conn.execute(
            "UPDATE sessions SET queue_status = 'active' WHERE id = 's1'",
            [],
        )
        .unwrap();
        drop(conn);

        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let status: String = conn
            .query_row(
                "SELECT queue_status FROM sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "active");
    }

    #[test]
    fn old_sessions_without_user_flag_show_in_sidebar() {
        let (library, src) = source_tree();
        let conn = Connection::open(src.app_support.join("monocode.db")).unwrap();
        conn.execute_batch(
            r#"CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, harness TEXT NOT NULL,
               blocks_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL);
             INSERT INTO sessions (id, cwd, harness, blocks_json, created_at, updated_at)
               VALUES ('u', '/tmp/x', 'claude', '[{"role":"user","text":"hi"}]', 1, 2);"#,
        )
        .unwrap();
        drop(conn);
        let target = library.join("target");
        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let flag: i64 = conn
            .query_row(
                "SELECT has_user_message FROM sessions WHERE id = 'u'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(flag, 1);
    }

    #[test]
    fn user_flag_checks_only_imported_top_level_blocks() {
        let (library, src) = source_tree();
        let conn = Connection::open(src.app_support.join("monocode.db")).unwrap();
        conn.execute_batch(
            r#"CREATE TABLE sessions (id TEXT PRIMARY KEY, blocks_json TEXT);
               INSERT INTO sessions VALUES
                 ('spaced', '[{"role":"assistant"}, {"role": "user"}]'),
                 ('nested', '[{"data":{"role":"user"}}]'),
                 ('broken', '[{"role":"user"}'),
                 ('existing', '[{"role":"user"}]');"#,
        )
        .unwrap();
        drop(conn);
        let target = library.join("target");
        fs::create_dir_all(&target).unwrap();
        let db = target.join("monocode.db");
        seed_session(&db, "existing", None).unwrap();
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            r#"UPDATE sessions SET blocks_json = '[{"role":"user"}]' WHERE id = 'existing'"#,
            [],
        )
        .unwrap();

        let report = run(&src, &target, None, false).unwrap();
        assert_eq!(report.counts["sessions"].imported, 3);
        let mut stmt = conn
            .prepare("SELECT id FROM sessions WHERE has_user_message = 1")
            .unwrap();
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(ids, ["spaced"]);
    }

    #[test]
    fn credential_symlinks_are_not_recreated() {
        let (library, src) = source_tree();
        let monos = src.app_support.join("monos");
        fs::create_dir_all(&monos).unwrap();
        std::os::unix::fs::symlink("/tmp/somewhere/auth.json", monos.join("auth.json")).unwrap();
        let target = library.join("target");
        run(&src, &target, None, false).unwrap();
        assert!(fs::symlink_metadata(target.join("monos/auth.json")).is_err());
    }

    #[test]
    fn parked_local_storage_keeps_earlier_keys() {
        let (library, src) = source_tree();
        let target = library.join("target");
        run(&src, &target, Some(&serde_json::json!({"a": "1"})), false).unwrap();
        run(&src, &target, Some(&serde_json::json!({"b": "2"})), false).unwrap();
        let text = fs::read_to_string(target.join("imported-parked/local-storage.json")).unwrap();
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["a"], "1");
        assert_eq!(value["b"], "2");
    }

    #[test]
    fn in_flight_rows_are_not_imported() {
        let (_library, src) = source_tree();
        let old_db = src.app_support.join("monocode.db");
        seed_session(&old_db, "s1", None).unwrap();
        let conn = Connection::open(&old_db).unwrap();
        conn.execute(
            "INSERT INTO in_flight_sessions (session_id, cwd, sort_index) VALUES ('s1', '/tmp', 1)",
            [],
        )
        .unwrap();

        let target = temp("in-flight-target");
        let report = run(&src, &target, None, false).unwrap();

        let main = Connection::open(target.join("monocode.db")).unwrap();
        let count: i64 = main
            .query_row("SELECT COUNT(*) FROM in_flight_sessions", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
        assert!(report_skipped_item(&report, "in_flight_sessions"));
    }

    fn open_db(path: &Path) -> Connection {
        drop(SessionStore::open(path.to_path_buf()).unwrap());
        Connection::open(path).unwrap()
    }

    fn seed_note(conn: &Connection, id: &str, slug: &str, body: &str) {
        conn.execute(
            "INSERT INTO notes (id, slug, title, body, tags_json, created_at, updated_at)
             VALUES (?1, ?2, 't', ?3, '[]', 1, 1)",
            rusqlite::params![id, slug, body],
        )
        .unwrap();
    }

    #[test]
    fn imported_pending_and_running_runs_are_cancelled() {
        let (library, src) = source_tree();
        let old = open_db(&src.app_support.join("monocode.db"));
        old.execute(
            "INSERT INTO automations (id, definition_json, enabled, next_run_at, updated_at)
             VALUES ('a1', '{}', 1, 1, 1)",
            [],
        )
        .unwrap();
        for (id, status) in [("r1", "pending"), ("r2", "running"), ("r3", "succeeded")] {
            old.execute(
                "INSERT INTO automation_runs (id, automation_id, created_at, run_json)
                 VALUES (?1, 'a1', 1, ?2)",
                rusqlite::params![id, format!("{{\"id\":\"{id}\",\"status\":\"{status}\"}}")],
            )
            .unwrap();
        }
        drop(old);
        let target = library.join("target");
        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let status = |id: &str| -> String {
            conn.query_row(
                "SELECT json_extract(run_json, '$.status') FROM automation_runs WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap()
        };
        assert_eq!(status("r1"), "cancelled");
        assert_eq!(status("r2"), "cancelled");
        assert_eq!(status("r3"), "succeeded");
    }

    #[test]
    fn old_db_without_sessions_table_imports() {
        let (library, src) = source_tree();
        let old = Connection::open(src.app_support.join("monocode.db")).unwrap();
        old.execute_batch(
            "CREATE TABLE notes (id TEXT PRIMARY KEY, slug TEXT, title TEXT, body TEXT,
               tags_json TEXT, created_at INTEGER, updated_at INTEGER);
             INSERT INTO notes VALUES ('n1', 's', 't', 'b', '[]', 1, 1);",
        )
        .unwrap();
        drop(old);
        let target = library.join("target");
        let report = run(&src, &target, None, false).unwrap();
        assert_eq!(report.counts["notes"].imported, 1);
    }

    #[test]
    fn malformed_parked_local_storage_is_not_overwritten() {
        let (library, src) = source_tree();
        let target = library.join("target");
        let parked = target.join("imported-parked");
        fs::create_dir_all(&parked).unwrap();
        fs::write(parked.join("local-storage.json"), b"{not json").unwrap();
        let value = serde_json::json!({"monocode.x": "1"});
        let result = run(&src, &target, Some(&value), false);
        assert!(result.is_err());
        assert_eq!(
            fs::read(parked.join("local-storage.json")).unwrap(),
            b"{not json"
        );
    }

    #[test]
    fn interrupted_copy_leaves_no_half_file_and_retry_finishes() {
        let (library, src) = source_tree();
        let from = src.app_support.join("generated-images");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("a.png"), b"full-contents").unwrap();
        let target = library.join("target");
        let dest_dir = target.join("generated-images");
        fs::create_dir_all(&dest_dir).unwrap();
        // What an interrupted copy leaves behind.
        fs::write(dest_dir.join("a.png.movein-part-dead"), b"fu").unwrap();
        run(&src, &target, None, false).unwrap();
        assert_eq!(fs::read(dest_dir.join("a.png")).unwrap(), b"full-contents");
    }

    #[test]
    fn atomic_copy_preserves_a_late_destination() {
        let dir = temp("late-file");
        let from = dir.join("from");
        let to = dir.join("to");
        fs::write(&from, b"import").unwrap();
        // Simulate another writer winning after the caller's existence check.
        assert!(!to.exists());
        fs::write(&to, b"mine").unwrap();
        assert_eq!(
            copy_file_atomic(&from, &to, false).unwrap(),
            CopyOutcome::Existing
        );
        assert_eq!(fs::read(&to).unwrap(), b"mine");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    }

    #[test]
    fn only_new_mono_habits_are_paused() {
        let (library, src) = source_tree();
        let target = library.join("target");
        let habits = r#"[{"id":"a","name":"Morning","instructions":"Say hi",
                           "schedule":{"scheduleKind":"daily","time":"09:00"},
                           "enabled":true,"runRequested":true,"nextRunAt":42},
                         {"id":"b","enabled":false,"runRequested":true},{"id":"c"}]"#;
        let new = "monos/new/habits.json";
        let existing = "monos/old/habits.json";
        let other = "checkpoints/new/habits.json";
        for file in [new, existing, other] {
            let path = src.app_support.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, habits).unwrap();
        }
        fs::create_dir_all(target.join("monos/old")).unwrap();
        fs::write(target.join(existing), habits).unwrap();

        run(&src, &target, None, false).unwrap();
        let copied: Value = serde_json::from_slice(&fs::read(target.join(new)).unwrap()).unwrap();
        assert_eq!(
            copied,
            serde_json::json!([
                {"id":"a","name":"Morning","instructions":"Say hi",
                 "schedule":{"scheduleKind":"daily","time":"09:00"},
                 "enabled":false,"nextRunAt":42},
                {"id":"b","enabled":false},{"id":"c","enabled":false}
            ])
        );
        assert_eq!(
            fs::read_to_string(src.app_support.join(new)).unwrap(),
            habits
        );
        assert_eq!(fs::read_to_string(target.join(existing)).unwrap(), habits);
        assert_eq!(fs::read_to_string(target.join(other)).unwrap(), habits);
    }

    #[test]
    fn leftover_part_file_symlink_is_not_followed() {
        let (library, src) = source_tree();
        let from = src.app_support.join("generated-images");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("a.png"), b"new-contents").unwrap();
        let outside = library.join("outside.txt");
        fs::write(&outside, b"keep me").unwrap();
        let target = library.join("target");
        let dest_dir = target.join("generated-images");
        fs::create_dir_all(&dest_dir).unwrap();
        std::os::unix::fs::symlink(&outside, dest_dir.join("a.png.movein-part")).unwrap();
        run(&src, &target, None, false).unwrap();
        assert_eq!(fs::read(&outside).unwrap(), b"keep me");
        assert_eq!(fs::read(dest_dir.join("a.png")).unwrap(), b"new-contents");
    }

    #[test]
    fn destination_part_named_data_and_modes_survive() {
        use std::os::unix::fs::PermissionsExt;
        let (library, src) = source_tree();
        let from = src.app_support.join("monos/m1");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("report"), b"x").unwrap();
        fs::write(from.join("run.sh"), b"#!/bin/sh\n").unwrap();
        fs::set_permissions(from.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
        let target = library.join("target");
        let dest_dir = target.join("monos/m1");
        fs::create_dir_all(&dest_dir).unwrap();
        fs::write(dest_dir.join("report.movein-part"), b"mine").unwrap();
        run(&src, &target, None, false).unwrap();
        assert_eq!(
            fs::read(dest_dir.join("report.movein-part")).unwrap(),
            b"mine"
        );
        let mode = fs::metadata(dest_dir.join("run.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o111, 0o111);
    }

    #[test]
    fn rows_already_here_keep_their_paths() {
        let (library, src) = source_tree();
        let legacy = src.app_support.display().to_string();
        let old = open_db(&src.app_support.join("monocode.db"));
        seed_note(
            &old,
            "n1",
            "n",
            &format!("![x]({legacy}/note-assets/n.png)"),
        );
        drop(old);
        let target = library.join("target");
        let new = open_db(&target.join("monocode.db"));
        seed_note(
            &new,
            "n1",
            "mine",
            &format!("see {legacy}/note-assets/n.png"),
        );
        drop(new);
        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let body: String = conn
            .query_row("SELECT body FROM notes WHERE id = 'n1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(body, format!("see {legacy}/note-assets/n.png"));
    }

    #[test]
    fn sqlite_snapshot_is_one_file_with_wal_contents() {
        let dir = temp("snapshot");
        let db = dir.join("live.db");
        let live = Connection::open(&db).unwrap();
        live.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE t (x INTEGER);
             INSERT INTO t VALUES (7);",
        )
        .unwrap();
        // The connection stays open, so the row is only in the -wal file.
        let before = dir_fingerprint(&dir);
        let out = temp("snap-out");
        let snap = snapshot_sqlite(&db, &out.join("copy.db")).unwrap();
        assert_eq!(before, dir_fingerprint(&dir));
        let conn = Connection::open(&snap).unwrap();
        let x: i64 = conn.query_row("SELECT x FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(x, 7);
        assert_eq!(fs::read_dir(&out).unwrap().count(), 1);
        drop(live);
    }

    #[test]
    fn note_slug_keeps_looping_until_unique() {
        let (library, src) = source_tree();
        let old = open_db(&src.app_support.join("monocode.db"));
        seed_note(&old, "abcdefgh-1", "plan", "old");
        drop(old);
        let target = library.join("target");
        let new = open_db(&target.join("monocode.db"));
        seed_note(&new, "other-1", "plan", "mine");
        seed_note(&new, "other-2", "plan-abcdefgh", "mine too");
        drop(new);
        let report = run(&src, &target, None, false).unwrap();
        assert_eq!(report.counts["notes"].imported, 1);
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let slug: String = conn
            .query_row("SELECT slug FROM notes WHERE id = 'abcdefgh-1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(slug, "plan-abcdefgh-2");
    }

    #[test]
    fn legacy_data_dir_paths_are_rewritten_in_imported_rows() {
        let (library, src) = source_tree();
        let legacy = src.app_support.display().to_string();
        let old = open_db(&src.app_support.join("monocode.db"));
        seed_session(&src.app_support.join("monocode.db"), "s1", None).unwrap();
        old.execute(
            "UPDATE sessions SET blocks_json = ?1 WHERE id = 's1'",
            [format!(
                "[{{\"path\":\"{legacy}/generated-images/a.png\"}},{{\"db\":\"{legacy}/monocode.db\"}}]"
            )],
        )
        .unwrap();
        seed_note(
            &old,
            "n1",
            "n",
            &format!("![x]({legacy}/note-assets/n.png)"),
        );
        drop(old);
        let target = library.join("target");
        run(&src, &target, None, false).unwrap();
        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let blocks: String = conn
            .query_row(
                "SELECT blocks_json FROM sessions WHERE id = 's1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let here = target.display().to_string();
        assert!(blocks.contains(&format!("{here}/generated-images/a.png")));
        assert!(!blocks.contains(&format!("{legacy}/generated-images")));
        assert!(blocks.contains(&format!("{legacy}/monocode.db")));
        let body: String = conn
            .query_row("SELECT body FROM notes WHERE id = 'n1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(body, format!("![x]({here}/note-assets/n.png)"));
    }

    #[test]
    fn target_with_quote_and_backslash_keeps_json_valid() {
        let (library, src) = source_tree();
        let legacy = src.app_support.display().to_string();
        let old = open_db(&src.app_support.join("monocode.db"));
        seed_session(&src.app_support.join("monocode.db"), "s1", None).unwrap();
        old.execute(
            "UPDATE sessions SET blocks_json = ?1 WHERE id = 's1'",
            [format!(
                "[{{\"path\":\"{legacy}/generated-images/a.png\"}}]"
            )],
        )
        .unwrap();
        drop(old);
        let target = library.join("odd \"q\" \\b");
        run(&src, &target, None, false).unwrap();
        let conn = Connection::open(target.join("monocode.db")).unwrap();
        let blocks: String = conn
            .query_row(
                "SELECT blocks_json FROM sessions WHERE id = 's1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let parsed: Value = serde_json::from_str(&blocks).expect("valid json");
        assert_eq!(
            parsed[0]["path"].as_str().unwrap(),
            format!("{}/generated-images/a.png", target.display())
        );
    }

    #[test]
    fn local_storage_json_value_stays_valid_with_odd_target() {
        let prefixes = vec!["/old".to_string()];
        let target = Path::new("/new \"x\" \\y");
        let out =
            rewrite_local_storage_value("{\"bg\":\"/old/backgrounds/x.png\"}", &prefixes, target);
        let parsed: Value = serde_json::from_str(&out).expect("valid json");
        assert_eq!(parsed["bg"], "/new \"x\" \\y/backgrounds/x.png");
        assert_eq!(
            rewrite_local_storage_value("/old/backgrounds/x.png", &prefixes, target),
            "/new \"x\" \\y/backgrounds/x.png"
        );
    }

    #[test]
    fn side_file_name_stays_under_255_bytes() {
        let dir = std::env::temp_dir().join(format!("mi-long-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let name = "a".repeat(250);
        let from = dir.join("src.bin");
        fs::write(&from, b"x").unwrap();
        let to = dir.join(&name);
        copy_file_atomic(&from, &to, false).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"x");
        assert!(side_file_name(&name).len() <= 255);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_paths_are_rewritten_in_local_storage_values() {
        let (library, src) = source_tree();
        let legacy = src.app_support.display().to_string();
        let db = src
            .webkit
            .join("WebsiteData/Default/a/b/LocalStorage/localstorage.sqlite3");
        write_local_storage_db(&db, "bg", &format!("{legacy}/backgrounds/x.png")).unwrap();
        fs::write(db.parent().unwrap().join("../origin"), b"tauri://localhost").unwrap();
        let target = library.join("target");
        let rows = read_local_storage(&src, &target).unwrap();
        assert_eq!(rows[0].1, format!("{}/backgrounds/x.png", target.display()));
    }

    #[test]
    fn symlinked_destination_ancestor_is_rejected() {
        let (library, src) = source_tree();
        let from = src.app_support.join("monos/m1");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("a.txt"), b"a").unwrap();
        let outside = library.join("outside");
        fs::create_dir_all(&outside).unwrap();
        let target = library.join("target");
        fs::create_dir_all(&target).unwrap();
        std::os::unix::fs::symlink(&outside, target.join("monos")).unwrap();
        assert!(run(&src, &target, None, false).is_err());
        assert!(!outside.join("m1").exists());
    }

    #[test]
    fn symlinked_handoffs_directory_is_rejected() {
        let (library, src) = source_tree();
        let from = src.app_support.join("handoffs");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("note.md"), b"handoff").unwrap();
        let outside = library.join("outside");
        fs::create_dir_all(&outside).unwrap();
        let target = library.join("target");
        let parked = target.join("imported-parked");
        fs::create_dir_all(&parked).unwrap();
        std::os::unix::fs::symlink(&outside, parked.join("handoffs")).unwrap();
        assert!(run(&src, &target, None, false).is_err());
        assert!(!outside.join("note.md").exists());
    }

    #[test]
    fn local_storage_without_verified_origin_is_not_read() {
        let (_library, src) = source_tree();
        let db = src
            .webkit
            .join("WebsiteData/Default/a/b/LocalStorage/localstorage.sqlite3");
        write_local_storage_db(&db, "k", "v").unwrap();
        let rows = read_local_storage(&src, Path::new("/tmp/x")).unwrap();
        assert!(rows.is_empty());
    }

    fn report_skipped_item(report: &MoveInReport, item: &str) -> bool {
        report.skipped.iter().any(|note| note.item == item)
    }

    #[test]
    fn second_run_imports_nothing() {
        let (_library, src) = source_tree();
        seed_session(&src.app_support.join("monocode.db"), "s1", None).unwrap();
        let target = temp("second-run");
        run(&src, &target, None, false).unwrap();
        let report = run(&src, &target, None, false).unwrap();
        for count in report.counts.values() {
            assert_eq!(count.imported, 0);
        }
    }

    #[test]
    fn dry_run_writes_nothing() {
        let (_library, src) = source_tree();
        seed_session(&src.app_support.join("monocode.db"), "s1", None).unwrap();
        let target = temp("dry-run");
        let report = run(&src, &target, None, true).unwrap();
        assert!(report.dry_run);
        assert!(!target.join("monocode.db").exists());
        assert_eq!(report.counts["sessions"].imported, 1);
        assert_eq!(report.counts["sessions"].existing, 0);
    }

    #[test]
    fn provider_symlink_recreated_not_followed() {
        let (library, src) = source_tree();
        let secret_dir = library.join("real-account");
        fs::create_dir_all(&secret_dir).unwrap();
        fs::write(secret_dir.join("token.txt"), b"secret").unwrap();

        let accounts = src.app_support.join("provider-accounts/codex/meter-a");
        fs::create_dir_all(accounts.parent().unwrap()).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&secret_dir, &accounts).unwrap();

        let target = library.join("target");
        let report = run(&src, &target, None, false).unwrap();
        assert_eq!(report.counts["accounts"].imported, 1);

        let dest = target.join("provider-accounts/codex/meter-a");
        assert!(fs::symlink_metadata(&dest)
            .unwrap()
            .file_type()
            .is_symlink());
        #[cfg(unix)]
        assert_eq!(fs::read_link(&dest).unwrap(), secret_dir);
    }

    #[test]
    fn real_login_folder_is_only_skipped() {
        let (library, src) = source_tree();
        let account = "provider-accounts/codex/real";
        fs::create_dir_all(src.app_support.join(account)).unwrap();
        let target = library.join("target");
        for dry_run in [true, false] {
            let report = run(&src, &target, None, dry_run).unwrap();
            let counts = &report.counts["accounts"];
            assert_eq!((counts.found, counts.imported, counts.existing), (1, 0, 0));
            assert!(report_skipped_item(&report, "codex/real"));
            assert!(!target.join(account).exists());
        }
    }

    #[test]
    fn credential_files_skipped() {
        let (_library, src) = source_tree();
        let folder = src.app_support.join("monos/proj");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("auth.json"), b"x").unwrap();
        fs::write(folder.join("keep.txt"), b"ok").unwrap();

        let target = temp("cred");
        let report = run(&src, &target, None, false).unwrap();
        assert!(!target.join("monos/proj/auth.json").exists());
        assert!(target.join("monos/proj/keep.txt").is_file());
        assert!(report
            .skipped
            .iter()
            .any(|n| n.reason.contains("credential")));
    }

    #[test]
    fn parked_folder_written() {
        let (_library, src) = source_tree();
        let handoffs = src.app_support.join("handoffs/note.md");
        fs::create_dir_all(handoffs.parent().unwrap()).unwrap();
        fs::write(&handoffs, b"handoff").unwrap();
        fs::write(src.app_support.join("relay-written.json"), b"[]").unwrap();

        let target = temp("parked");
        let parked = serde_json::json!({ "k": "v" });
        let report = run(&src, &target, Some(&parked), false).unwrap();
        assert!(target.join("imported-parked/handoffs/note.md").is_file());
        assert!(target.join("imported-parked/local-storage.json").is_file());
        assert!(report.counts.contains_key("parked"));
    }

    #[test]
    fn read_local_storage_prefers_tauri_localhost_origin() {
        let (_library, src) = source_tree();
        let small = src
            .webkit
            .join("WebsiteData/Default/a/b/LocalStorage/localstorage.sqlite3");
        let large = src
            .webkit
            .join("WebsiteData/Default/c/d/LocalStorage/localstorage.sqlite3");
        write_local_storage_db(&small, "small", "value-small").unwrap();
        write_local_storage_db(&large, "large", "value-large").unwrap();
        fs::write(
            large.parent().unwrap().join("../origin"),
            b"tauri://localhost",
        )
        .unwrap();

        let rows = read_local_storage(&src, Path::new("/tmp/x")).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "large");
    }

    #[test]
    fn local_storage_requires_exact_app_origin() {
        let (_library, src) = source_tree();
        let dir = src.webkit.join("WebsiteData/Default/a/b");
        let db = dir.join("LocalStorage/localstorage.sqlite3");
        write_local_storage_db(&db, "key", "value").unwrap();
        let origin = dir.join("origin");
        let fixture = include_bytes!(concat!(
            "../../tests/fixtures/move-in/Library/WebKit/com.monocode.desktop/",
            "WebsiteData/Default/salt1/salt1/origin"
        ));
        let record = b"\x05\0\0\0\x01tauri\x09\0\0\0\x01localhost\0";
        for bytes in [b"tauri://localhost".as_slice(), record, fixture] {
            fs::write(&origin, bytes).unwrap();
            assert_eq!(choose_local_storage_db(&src.webkit).as_ref(), Some(&db));
        }
        let foreign = b"\x05\0\0\0\x01tauri\x0e\0\0\0\x01localhost.evil\0";
        for bytes in [
            b"http://localhost:1420".as_slice(),
            b"tauri://localhost.evil",
            b"xtauri://localhostx",
            b"https://localhost/tauri",
            foreign,
            &[record.as_slice(), foreign].concat(),
        ] {
            fs::write(&origin, bytes).unwrap();
            assert_eq!(choose_local_storage_db(&src.webkit), None, "{bytes:?}");
        }
    }

    fn write_local_storage_db(path: &Path, key: &str, value: &str) -> Result<(), String> {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute(
            "CREATE TABLE ItemTable (
               key TEXT UNIQUE ON CONFLICT REPLACE,
               value BLOB NOT NULL ON CONFLICT FAIL
             )",
            [],
        )
        .map_err(|e| e.to_string())?;
        let bytes = encode_utf16_le(value);
        conn.execute(
            "INSERT INTO ItemTable (key, value) VALUES (?1, ?2)",
            rusqlite::params![key, bytes],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn encode_utf16_le(text: &str) -> Vec<u8> {
        let mut out = Vec::new();
        for unit in text.encode_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        out
    }

    #[test]
    fn status_reports_source_and_target() {
        let (_library, src) = source_tree();
        seed_session(&src.app_support.join("monocode.db"), "s1", None).unwrap();
        let target = temp("status-target");
        run(&src, &target, None, false).unwrap();

        let st = status(Some(&src), &target);
        assert!(st.source_found);
        assert!(st.target_has_data);
        assert!(st.source.contains("Application Support"));
    }

    #[test]
    fn source_tree_never_modified() {
        let (_library, src) = source_tree();
        seed_session(&src.app_support.join("monocode.db"), "s1", None).unwrap();
        let folder = src.app_support.join("monos/x");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("a.txt"), b"a").unwrap();

        let before = dir_fingerprint(&src.app_support);
        let target = temp("immutable-source");
        run(&src, &target, None, false).unwrap();
        let after = dir_fingerprint(&src.app_support);
        assert_eq!(before, after);
    }
}

/// Real-data dry run: `MOVE_IN_DRY_FROM=<library copy> MOVE_IN_DRY_TO=<empty dir>
/// cargo test --lib move_in::dry_run_on_copy -- --ignored --nocapture`.
/// Prints counts only, never values; writes the old localStorage to
/// `<to>/old-local-storage.json` for the TS mapper check.
#[cfg(test)]
mod dry_run_on_copy {
    use super::*;

    #[test]
    #[ignore]
    fn dry_run_on_copy() {
        let from = PathBuf::from(std::env::var("MOVE_IN_DRY_FROM").expect("MOVE_IN_DRY_FROM"));
        let to = PathBuf::from(std::env::var("MOVE_IN_DRY_TO").expect("MOVE_IN_DRY_TO"));
        let src = Source::from_library(&from);
        let entries = read_local_storage(&src, &to.join("data")).unwrap();
        let map: serde_json::Map<String, serde_json::Value> = entries
            .into_iter()
            .map(|(key, value)| (key, serde_json::Value::String(value)))
            .collect();
        println!("localStorage keys: {}", map.len());
        fs::create_dir_all(&to).unwrap();
        fs::write(
            to.join("old-local-storage.json"),
            serde_json::to_vec(&map).unwrap(),
        )
        .unwrap();
        let target = to.join("data");
        let first = run(&src, &target, None, false).unwrap();
        println!("FIRST {}", serde_json::to_string_pretty(&first).unwrap());
        let second = run(&src, &target, None, false).unwrap();
        let again: u64 = second.counts.values().map(|count| count.imported).sum();
        println!("SECOND imported total: {again}");
    }
}
