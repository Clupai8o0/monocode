//! Slot 10: the `monocode` command. It drives the same background engine the
//! app uses ("This Mac · background"), starting it when it is not running, so
//! agents and scripts can make projects and run sessions with no window open.
//!
//! The desktop executable runs it from `main.rs` before Tauri starts when the
//! first argument is one of [`CLI_WORDS`].
use serde_json::Value;

mod args;
mod commands;
pub(crate) mod engine;
mod help;
mod output;
#[cfg(test)]
mod tests;

pub use args::{parse, Command, Invocation};
pub use commands::{execute, Context};
pub use output::render;

/// First arguments that select the CLI instead of the app window.
pub const CLI_WORDS: &[&str] = &["cli", "projects", "sessions", "settings", "help", "models"];

/// The CLI defaults the engine keeps (`settings.get` / `settings.set`).
/// Every harness the CLI can start; the engine only lists newer ones to a
/// client that says it knows them (same list as the app's REMOTE_PROVIDERS).
pub const SUPPORTED_PROVIDERS: [&str; 11] = [
    "codex", "claude", "cursor", "grok", "opencode", "pi", "omp", "fx", "hermes", "antigravity", "devin",
];

pub const SETTING_KEYS: &[&str] = &[
    "sessions.harness",
    "sessions.model",
    "sessions.mode",
    "projects.parent",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorKind {
    /// Bad arguments: exit 2, code "usage".
    Usage,
    /// No such project, session or setting: exit 3, code "not_found".
    NotFound,
    /// The engine refused or the action failed: exit 1, code "failed".
    Failed,
    /// The engine could not be found or started: exit 4, code "engine".
    Engine,
}

impl ErrorKind {
    pub fn exit_code(self) -> i32 {
        match self {
            Self::Usage => 2,
            Self::NotFound => 3,
            Self::Failed => 1,
            Self::Engine => 4,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::Usage => "usage",
            Self::NotFound => "not_found",
            Self::Failed => "failed",
            Self::Engine => "engine",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliError {
    pub kind: ErrorKind,
    pub message: String,
}

impl CliError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
    pub fn usage(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Usage, message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::NotFound, message)
    }
    pub fn failed(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Failed, message)
    }
    pub fn engine(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Engine, message)
    }
}

/// One engine RPC (`POST /rpc`). The real one scrubs its token out of every
/// error message; tests use a fake.
pub trait Rpc {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, CliError>;
}

/// Replace every occurrence of `secret` in `text` with `[redacted]`.
pub fn scrub(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        return text.to_string();
    }
    text.replace(secret, "[redacted]")
}

/// Whether `main.rs` should run the CLI for this first argument.
pub fn is_cli_invocation(first: Option<&str>) -> bool {
    // `--json` may come first (`monocode --json projects list`); the app
    // itself takes no `--json` flag.
    first.is_some_and(|word| {
        CLI_WORDS.contains(&word) || word == "--json" || word == "--help" || word == "-h"
    })
}

/// Entry point from `main.rs`: `args` excludes the executable. A leading
/// "cli" word is dropped. Prints to stdout/stderr and returns the exit code.
pub fn run(args: Vec<String>) -> i32 {
    let args: Vec<String> = if args.first().map(String::as_str) == Some("cli") {
        args.into_iter().skip(1).collect()
    } else {
        args
    };
    // The parser decides (`--prompt --json` is prompt text); a parse error
    // falls back to any `--json` word so scripts still get JSON errors.
    let (json, result) = match parse(&args) {
        Ok(invocation) => {
            let mut context = Context::system();
            (invocation.json, execute(&invocation, &mut context))
        }
        Err(error) => (args.iter().any(|arg| arg == "--json"), Err(error)),
    };
    let (stdout, stderr, code) = render(json, result);
    if !stdout.is_empty() {
        println!("{stdout}");
    }
    if !stderr.is_empty() {
        eprintln!("{stderr}");
    }
    code
}
