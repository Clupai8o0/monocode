use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

mod fingerprint;
#[cfg(test)]
mod tests;

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
static LOG: OnceLock<ErrorLog> = OnceLock::new();

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ErrorKind {
    Error,
    Rejection,
    Panic,
    Boundary,
    Reported,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEntry {
    time: String,
    #[serde(rename = "where")]
    where_: String,
    kind: ErrorKind,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    stack: Option<String>,
    fingerprint: String,
    app_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    extra: Option<BTreeMap<String, serde_json::Value>>,
}

fn cap(value: &mut String, bytes: usize) {
    let mut end = bytes.min(value.len());
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value.truncate(end);
}

fn encode(mut entry: ErrorEntry) -> io::Result<Vec<u8>> {
    cap(&mut entry.message, 4096);
    if let Some(stack) = &mut entry.stack {
        cap(stack, 16384);
    }
    cap(&mut entry.where_, 256);
    cap(&mut entry.time, 64);
    cap(&mut entry.fingerprint, 128);
    cap(&mut entry.app_version, 128);
    if let Some(extra) = &mut entry.extra {
        if extra.len() > 32 || extra.keys().any(|key| key.len() > 128) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "error extra is too large",
            ));
        }
        for value in extra.values_mut() {
            match value {
                serde_json::Value::String(text) => cap(text, 4096),
                serde_json::Value::Number(_) | serde_json::Value::Bool(_) => {}
                _ => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "error extra must contain strings, numbers or booleans",
                    ))
                }
            }
        }
    }
    let mut line = serde_json::to_vec(&entry)?;
    line.push(b'\n');
    Ok(line)
}

struct ErrorLog {
    dir: PathBuf,
    write_lock: Mutex<()>,
}

impl ErrorLog {
    fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            write_lock: Mutex::new(()),
        }
    }

    fn append(&self, entries: Vec<ErrorEntry>) -> io::Result<()> {
        if entries.len() > 100 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "at most 100 errors per call",
            ));
        }
        // Validate and serialize before taking the writer lock.
        let lines: Vec<_> = entries.into_iter().map(encode).collect::<io::Result<_>>()?;
        let _guard = self
            .write_lock
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        for line in lines {
            self.write_line(&line, true)?;
        }
        Ok(())
    }

    fn write_line(&self, line: &[u8], rotate: bool) -> io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let path = self.dir.join("errors.jsonl");
        if rotate {
            let size = match fs::metadata(&path) {
                Ok(metadata) => metadata.len(),
                Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
                Err(error) => return Err(error),
            };
            if size > 0 && size + line.len() as u64 > MAX_LOG_BYTES {
                let old = self.dir.join("errors.1.jsonl");
                match fs::remove_file(&old) {
                    Ok(()) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
                fs::rename(&path, old)?;
            }
        }
        let mut file = OpenOptions::new().create(true).append(true).open(path)?;
        file.write_all(line)
    }

    fn panic(&self, entry: ErrorEntry) -> io::Result<()> {
        let line = encode(entry)?;
        // The panicking thread may already hold write_lock. Never wait for it.
        // The fallback performs a single append and leaves rotation to the next call.
        match self.write_lock.try_lock() {
            Ok(_guard) => self.write_line(&line, true),
            Err(_) => self.write_line(&line, false),
        }
    }
}

fn rust_entry(where_: &str, message: &str, kind: ErrorKind) -> ErrorEntry {
    let time = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_owned());
    ErrorEntry {
        time,
        where_: where_.to_owned(),
        kind,
        message: message.to_owned(),
        stack: None,
        fingerprint: fingerprint::fingerprint(where_, message),
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        extra: None,
    }
}

fn stderr_failure(error: impl std::fmt::Display) {
    let _ = writeln!(io::stderr(), "Error log append failed: {error}");
}

fn install_panic_hook(log: &'static ErrorLog) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("Non-string panic payload");
        let location = info
            .location()
            .map(|location| location.to_string())
            .unwrap_or_default();
        let message = format!("{payload} at {location}");
        if let Err(error) = log.panic(rust_entry("rust:panic", &message, ErrorKind::Panic)) {
            stderr_failure(error);
        }
        previous(info);
    }));
}

pub fn init(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?.join("logs");
    fs::create_dir_all(&dir)?;
    LOG.set(ErrorLog::new(dir))
        .map_err(|_| "error logger already initialized")?;
    if let Some(log) = LOG.get() {
        install_panic_hook(log);
    }
    Ok(())
}

#[tauri::command]
pub fn error_log_append(entries: Vec<ErrorEntry>) -> Result<(), String> {
    LOG.get()
        .ok_or_else(|| "error logger is not initialized".to_owned())?
        .append(entries)
        .map_err(|error| error.to_string())
}

pub fn report_rust(where_: &str, message: &str) {
    match LOG.get() {
        Some(log) => {
            if let Err(error) = log.append(vec![rust_entry(where_, message, ErrorKind::Reported)]) {
                stderr_failure(error);
            }
        }
        None => stderr_failure(format_args!("{where_}: {message} (logger not initialized)")),
    }
}
