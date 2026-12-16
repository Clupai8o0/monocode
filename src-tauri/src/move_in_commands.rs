//! Tauri commands for "Move in": the importer itself lives in `move_in.rs`.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::move_in::{self, MoveInReport, MoveInStatus, Source};

/// The new build's data folder; `MONOCODE_MOVE_IN_TO` points a dry run elsewhere.
fn target_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("MONOCODE_MOVE_IN_TO") {
        return Ok(PathBuf::from(dir));
    }
    app.path().app_data_dir().map_err(|error| error.to_string())
}

/// Smoke runs see the real ~/Library too; they only get a source when they
/// name a fixture, so the first-start offer never pops up in other smokes.
fn detect() -> Option<Source> {
    if std::env::var_os("MONOCODE_SMOKE").is_some()
        && std::env::var_os("MONOCODE_MOVE_IN_FROM").is_none()
    {
        return None;
    }
    Source::detect()
}

fn source() -> Result<Source, String> {
    detect().ok_or_else(|| "No data from the old MonoCode on this Mac".to_string())
}

#[tauri::command(async)]
pub fn move_in_status(app: AppHandle) -> Result<MoveInStatus, String> {
    let target = target_dir(&app)?;
    Ok(move_in::status(detect().as_ref(), &target))
}

#[tauri::command(async)]
pub fn move_in_read_local_storage(app: AppHandle) -> Result<Vec<(String, String)>, String> {
    move_in::read_local_storage(&source()?, &target_dir(&app)?)
}

#[tauri::command(async)]
pub fn move_in_preview(app: AppHandle) -> Result<MoveInReport, String> {
    move_in::run(&source()?, &target_dir(&app)?, None, true)
}

#[tauri::command(async)]
pub fn move_in_import(
    app: AppHandle,
    parked_local_storage: Option<serde_json::Value>,
) -> Result<MoveInReport, String> {
    move_in::run(
        &source()?,
        &target_dir(&app)?,
        parked_local_storage.as_ref(),
        false,
    )
}
