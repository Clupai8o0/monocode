use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use uuid::Uuid;

use super::args::{Command, Invocation};
use super::help;
use super::{CliError, ErrorKind, Rpc};

const SESSION_MODES: &[&str] = &[
    "supervised",
    "auto-accept-edits",
    "auto",
    "full-access",
];

#[derive(Clone, Debug)]
pub struct Outcome {
    pub value: Value,
    pub text: String,
    pub exit_code: i32,
}

fn ok_outcome(value: Value, text: String) -> Outcome {
    Outcome {
        value,
        text,
        exit_code: 0,
    }
}

/// `HOME`, or `USERPROFILE` where Windows has no `HOME`.
pub(crate) fn home_from(
    home: Option<std::ffi::OsString>,
    userprofile: Option<std::ffi::OsString>,
) -> PathBuf {
    home.filter(|value| !value.is_empty())
        .or(userprofile.filter(|value| !value.is_empty()))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub struct Context {
    connect: Box<dyn FnMut() -> Result<Box<dyn Rpc>, CliError>>,
    stdin: Box<dyn FnMut() -> Result<String, CliError>>,
    home: PathBuf,
    cwd: PathBuf,
    rpc: Option<Box<dyn Rpc>>,
    human_stderr: Rc<Cell<bool>>,
}

impl Context {
    pub fn new(
        connect: Box<dyn FnMut() -> Result<Box<dyn Rpc>, CliError>>,
        stdin: Box<dyn FnMut() -> Result<String, CliError>>,
        home: PathBuf,
        cwd: PathBuf,
    ) -> Self {
        Self {
            connect,
            stdin,
            home,
            cwd,
            rpc: None,
            human_stderr: Rc::new(Cell::new(true)),
        }
    }

    pub fn system() -> Self {
        let human = Rc::new(Cell::new(true));
        Self {
            connect: super::engine::connect(human.clone()),
            stdin: Box::new(read_stdin),
            home: home_from(std::env::var_os("HOME"), std::env::var_os("USERPROFILE")),
            cwd: std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
            rpc: None,
            human_stderr: human,
        }
    }

    fn set_human_stderr(&self, human: bool) {
        self.human_stderr.set(human);
    }

    fn rpc(&mut self) -> Result<&mut dyn Rpc, CliError> {
        if self.rpc.is_none() {
            self.rpc = Some((self.connect)()?);
        }
        self.rpc
            .as_mut()
            .map(|b| b.as_mut() as &mut dyn Rpc)
            .ok_or_else(|| CliError::engine("RPC client is not connected"))
    }

    fn read_stdin(&mut self) -> Result<String, CliError> {
        (self.stdin)()
    }
}

fn read_stdin() -> Result<String, CliError> {
    use std::io::Read;
    let mut buf = String::new();
    std::io::stdin()
        .read_to_string(&mut buf)
        .map_err(|e| CliError::failed(format!("Could not read stdin: {e}")))?;
    Ok(buf)
}

pub fn execute(inv: &Invocation, ctx: &mut Context) -> Result<Outcome, CliError> {
    ctx.set_human_stderr(!inv.json);
    match &inv.command {
        Command::Help(topic) => exec_help(topic.as_deref()),
        Command::ProjectsList => exec_projects_list(ctx),
        Command::ProjectsCreate { name, parent, path } => {
            exec_projects_create(ctx, name.as_deref(), parent.as_deref(), path.as_deref())
        }
        Command::ProjectsShow { project } => exec_projects_show(ctx, project),
        Command::SessionsList { project } => exec_sessions_list(ctx, project.as_deref()),
        Command::SessionsStart {
            project,
            prompt,
            harness,
            model,
            mode,
            title,
            wait,
            timeout_secs,
        } => exec_sessions_start(
            ctx,
            project,
            prompt,
            harness.as_deref(),
            model.as_deref(),
            mode.as_deref(),
            title.as_deref(),
            *wait,
            *timeout_secs,
        ),
        Command::SessionsSend {
            session,
            prompt,
            wait,
            timeout_secs,
        } => exec_sessions_send(ctx, session, prompt, *wait, *timeout_secs),
        Command::SessionsStop { session } => exec_sessions_stop(ctx, session),
        Command::SessionsShow { session, limit } => {
            exec_sessions_show(ctx, session, *limit)
        }
        Command::SettingsGet { key } => exec_settings_get(ctx, key.as_deref()),
        Command::SettingsSet { key, value } => exec_settings_set(ctx, key, value.as_deref()),
        Command::ModelsList { harness, project } => {
            exec_models_list(ctx, harness.as_deref(), project.as_deref())
        }
    }
}

fn exec_help(topic: Option<&str>) -> Result<Outcome, CliError> {
    let text = help::help_text(topic)
        .or_else(|| help::help_text(None))
        .unwrap_or_else(|| "No help available.".into());
    Ok(ok_outcome(json!({ "help": text.clone() }), text))
}

fn call_rpc(ctx: &mut Context, method: &str, params: Value) -> Result<Value, CliError> {
    let result = ctx.rpc()?.call(method, params);
    result.map(|v| v).map_err(map_rpc_error)
}

fn map_rpc_error(err: CliError) -> CliError {
    if err.kind == ErrorKind::NotFound
        || err.kind == ErrorKind::Engine
        || err.kind == ErrorKind::Usage
    {
        return err;
    }
    let lower = err.message.to_ascii_lowercase();
    if lower.contains("not registered") || lower.contains("not found") {
        CliError::not_found(err.message)
    } else {
        err
    }
}

fn exec_projects_list(ctx: &mut Context) -> Result<Outcome, CliError> {
    let list = call_rpc(ctx, "projects.list", json!({}))?;
    let text = format_projects_list(&list);
    Ok(ok_outcome(list, text))
}

fn exec_models_list(
    ctx: &mut Context,
    harness: Option<&str>,
    project_ref: Option<&str>,
) -> Result<Outcome, CliError> {
    let mut params = serde_json::Map::new();
    if let Some(h) = harness {
        params.insert("harness".into(), json!(h));
    }
    if let Some(reference) = project_ref {
        let project = resolve_project(ctx, reference)?;
        let project_id = project
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| CliError::failed("project missing id"))?;
        params.insert("projectId".into(), json!(project_id));
    }
    let value = call_rpc(ctx, "models.list", Value::Object(params))?;
    let text = format_models_list(&value);
    let exit_code = models_list_exit_code(&value, harness);
    Ok(Outcome {
        value,
        text,
        exit_code,
    })
}

fn models_list_exit_code(result: &Value, harness: Option<&str>) -> i32 {
    let models_obj = result.get("models").and_then(Value::as_object);
    let errors_obj = result.get("errors").and_then(Value::as_object);
    let harnesses: Vec<&str> = if let Some(h) = harness {
        vec![h]
    } else {
        models_list_harnesses(models_obj, errors_obj)
    };
    if harnesses.is_empty() {
        return 0;
    }
    let any_models = harnesses.iter().any(|h| {
        models_obj
            .and_then(|m| m.get(*h))
            .and_then(Value::as_array)
            .is_some_and(|list| !list.is_empty())
    });
    if any_models {
        return 0;
    }
    let all_errored = harnesses.iter().all(|h| {
        errors_obj
            .and_then(|e| e.get(*h))
            .and_then(Value::as_str)
            .is_some_and(|msg| !msg.is_empty())
    });
    if all_errored { 1 } else { 0 }
}

fn models_list_harnesses<'a>(
    models: Option<&'a serde_json::Map<String, Value>>,
    errors: Option<&'a serde_json::Map<String, Value>>,
) -> Vec<&'a str> {
    let mut keys: Vec<&str> = Vec::new();
    for map in [models, errors].into_iter().flatten() {
        for key in map.keys() {
            if !keys.contains(&key.as_str()) {
                keys.push(key.as_str());
            }
        }
    }
    let mut ordered: Vec<&str> = super::SUPPORTED_PROVIDERS
        .iter()
        .copied()
        .filter(|h| keys.contains(h))
        .collect();
    for key in keys {
        if !ordered.contains(&key) {
            ordered.push(key);
        }
    }
    ordered
}

fn format_models_list(result: &Value) -> String {
    let models_obj = result.get("models").and_then(Value::as_object);
    let errors_obj = result.get("errors").and_then(Value::as_object);
    let mut lines = Vec::new();
    for harness in models_list_harnesses(models_obj, errors_obj) {
        if let Some(models) = models_obj
            .and_then(|m| m.get(harness))
            .and_then(Value::as_array)
        {
            for model in models {
                let id = model.get("id").and_then(Value::as_str).unwrap_or("");
                let name = model.get("name").and_then(Value::as_str).unwrap_or("");
                lines.push(format!("{harness}  {id}  {name}"));
            }
        }
        if let Some(message) = errors_obj
            .and_then(|e| e.get(harness))
            .and_then(Value::as_str)
        {
            lines.push(format!("{harness}: unavailable: {message}"));
        }
    }
    lines.join("\n")
}

fn exec_projects_create(
    ctx: &mut Context,
    name: Option<&str>,
    parent: Option<&str>,
    path: Option<&str>,
) -> Result<Outcome, CliError> {
    if let Some(path_raw) = path {
        let dir = expand_path(ctx, path_raw)?;
        if !dir.is_dir() {
            return Err(CliError::not_found(format!(
                "No such directory: {}",
                dir.display()
            )));
        }
        let cwd = dir.canonicalize().map_err(|e| CliError::failed(e.to_string()))?;
        let project = open_project(ctx, &cwd)?;
        let text = format_project_line(&project);
        return Ok(ok_outcome(project, text));
    }
    let name = name.ok_or_else(|| CliError::usage("projects create requires NAME"))?;
    validate_project_name(name)?;
    let parent_dir = resolve_parent_dir(ctx, parent)?;
    fs::create_dir_all(&parent_dir).map_err(|e| CliError::failed(e.to_string()))?;
    let target = parent_dir.join(name);
    if target.exists() {
        return Err(CliError::failed(format!(
            "Project folder {} already exists; use --path to add an existing folder",
            target.display()
        )));
    }
    fs::create_dir(&target).map_err(|e| CliError::failed(e.to_string()))?;
    let cwd = target
        .canonicalize()
        .map_err(|e| CliError::failed(e.to_string()))?;
    let project = open_project(ctx, &cwd)?;
    let text = format_project_line(&project);
    Ok(ok_outcome(project, text))
}

fn open_project(ctx: &mut Context, cwd: &Path) -> Result<Value, CliError> {
    call_rpc(
        ctx,
        "projects.open",
        json!({ "cwd": cwd.to_string_lossy(), "origin": "cli" }),
    )
}

#[cfg(test)]
pub(crate) fn validate_project_name_for_tests(name: &str) -> Result<(), CliError> {
    validate_project_name(name)
}

fn validate_project_name(name: &str) -> Result<(), CliError> {
    if name.is_empty() || name.chars().count() > 100 {
        return Err(CliError::usage("projects create: NAME must be 1-100 characters"));
    }
    if name == "." || name == ".." {
        return Err(CliError::usage("projects create: invalid NAME"));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(CliError::usage("projects create: NAME must not contain path separators"));
    }
    Ok(())
}

fn resolve_parent_dir(ctx: &mut Context, parent: Option<&str>) -> Result<PathBuf, CliError> {
    if let Some(p) = parent {
        return expand_path(ctx, p);
    }
    let settings = call_rpc(ctx, "settings.get", json!({}))?;
    if let Some(raw) = settings.get("projects.parent").and_then(Value::as_str) {
        if !raw.trim().is_empty() {
            return expand_path(ctx, raw);
        }
    }
    Ok(ctx.home.join("Documents").join("projects"))
}

fn expand_path(ctx: &Context, raw: &str) -> Result<PathBuf, CliError> {
    let expanded = if raw == "~" {
        ctx.home.clone()
    } else if let Some(rest) = raw.strip_prefix("~/") {
        ctx.home.join(rest)
    } else {
        let path = PathBuf::from(raw);
        if path.is_relative() {
            ctx.cwd.join(path)
        } else {
            path
        }
    };
    Ok(expanded)
}

fn exec_projects_show(ctx: &mut Context, reference: &str) -> Result<Outcome, CliError> {
    let project = resolve_project(ctx, reference)?;
    let project_id = project
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed("projects.open returned no id"))?;
    let sessions = call_rpc(
        ctx,
        "sessions.list",
        json!({ "projectId": project_id }),
    )?;
    let value = json!({ "project": project, "sessions": sessions });
    let text = format!(
        "{}\n{}",
        format_project_line(&project),
        format_sessions_list(&sessions, None)
    );
    Ok(ok_outcome(value, text))
}

fn resolve_project(ctx: &mut Context, reference: &str) -> Result<Value, CliError> {
    resolve_project_with(ctx, reference, false)
}

/// Like `resolve_project`; with `open_missing`, an existing folder the engine
/// does not know yet (say one only the app opened) is added by its realpath.
fn resolve_project_with(ctx: &mut Context, reference: &str, open_missing: bool) -> Result<Value, CliError> {
    let list = call_rpc(ctx, "projects.list", json!({}))?;
    let projects = list.as_array().ok_or_else(|| CliError::failed("invalid projects.list"))?;
    if let Some(p) = projects
        .iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(reference))
    {
        return Ok(p.clone());
    }
    let by_name: Vec<&Value> = projects
        .iter()
        .filter(|p| p.get("name").and_then(Value::as_str) == Some(reference))
        .collect();
    match by_name.len() {
        0 => {}
        1 => return Ok(by_name[0].clone()),
        _ => {
            let ids: Vec<String> = by_name
                .iter()
                .filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string))
                .collect();
            return Err(CliError::usage(format!(
                "Multiple projects named {reference}: {}",
                ids.join(", ")
            )));
        }
    }
    let ref_path = expand_path(ctx, reference)?;
    let ref_canon = ref_path
        .canonicalize()
        .map_err(|_| CliError::not_found(format!("No project {reference}; see monocode projects list")))?;
    for p in projects {
        if let Some(cwd) = p.get("cwd").and_then(Value::as_str) {
            let canon = PathBuf::from(cwd)
                .canonicalize()
                .unwrap_or_else(|_| PathBuf::from(cwd));
            if canon == ref_canon {
                return Ok(p.clone());
            }
        }
    }
    if open_missing && ref_canon.is_dir() {
        return open_project(ctx, &ref_canon);
    }
    Err(CliError::not_found(format!(
        "No project {reference}; see monocode projects list"
    )))
}

fn exec_sessions_list(ctx: &mut Context, project_ref: Option<&str>) -> Result<Outcome, CliError> {
    let projects = if let Some(reference) = project_ref {
        vec![resolve_project(ctx, reference)?]
    } else {
        let list = call_rpc(ctx, "projects.list", json!({}))?;
        list.as_array()
            .ok_or_else(|| CliError::failed("invalid projects.list"))?
            .clone()
    };
    let mut merged = Vec::new();
    for project in &projects {
        let project_id = project
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| CliError::failed("project missing id"))?;
        let name = project
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(project_id);
        let sessions = call_rpc(
            ctx,
            "sessions.list",
            json!({ "projectId": project_id }),
        )?;
        if let Some(items) = sessions.as_array() {
            for item in items {
                let mut row = item.clone();
                if let Some(obj) = row.as_object_mut() {
                    obj.insert("project".into(), json!(name));
                }
                merged.push(row);
            }
        }
    }
    let value = Value::Array(merged.clone());
    let text = format_sessions_list(&value, Some("project"));
    Ok(ok_outcome(value, text))
}

fn exec_sessions_start(
    ctx: &mut Context,
    project_ref: &str,
    prompt_raw: &str,
    harness_flag: Option<&str>,
    model_flag: Option<&str>,
    mode_flag: Option<&str>,
    title_flag: Option<&str>,
    wait: bool,
    timeout_secs: u64,
) -> Result<Outcome, CliError> {
    let prompt = resolve_prompt(ctx, prompt_raw)?;
    let title = title_flag
        .map(str::to_string)
        .unwrap_or_else(|| title_from_prompt(&prompt));
    // Match the host's JavaScript string lengths before creating a session.
    if title.trim_matches(js_whitespace).is_empty() || title.encode_utf16().count() > 200 {
        return Err(CliError::usage("sessions: title must contain 1 to 200 characters"));
    }
    let project = resolve_project_with(ctx, project_ref, true)?;
    let project_id = project
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed("project missing id"))?;
    let settings = call_rpc(ctx, "settings.get", json!({}))?;
    let mode = resolve_mode(mode_flag, &settings)?;
    let harness = resolve_harness(ctx, harness_flag, &settings)?;
    let model = resolve_model(ctx, model_flag, &settings, project_id, &harness)?;
    let create_id = Uuid::new_v4().to_string();
    let created = call_rpc(
        ctx,
        "commands.dispatch",
        json!({
            "type": "create",
            "commandId": create_id,
            "projectId": project_id,
            "harness": harness,
            "model": model,
            "runtimeMode": mode,
        }),
    )?;
    let session_id = created
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed("create returned no sessionId"))?;
    call_rpc(
        ctx,
        "sessions.update",
        json!({
            "projectId": project_id,
            "sessionId": session_id,
            "title": title,
        }),
    )?;
    let send_id = Uuid::new_v4().to_string();
    call_rpc(
        ctx,
        "commands.dispatch",
        json!({
            "type": "send",
            "commandId": send_id,
            "sessionId": session_id,
            "text": prompt,
        }),
    )?;
    let mut value = json!({
        "sessionId": session_id,
        "projectId": project_id,
        "title": title,
        "harness": harness,
        "model": model,
        "mode": mode,
        "status": "running",
    });
    let mut status = "running".to_string();
    if wait {
        let (final_status, reply) = wait_for_session(ctx, session_id, &send_id, timeout_secs)?;
        status = final_status;
        value["status"] = json!(status);
        if let Some(reply) = reply {
            value["reply"] = json!(reply);
        }
    }
    let text = format!(
        "Started session {session_id} ({title}) — {harness} / {model} [{status}]"
    );
    Ok(ok_outcome(value, text))
}

// JavaScript trim includes the BOM and excludes Unicode NEXT LINE.
fn js_whitespace(ch: char) -> bool {
    ch == '\u{feff}' || (ch != '\u{85}' && ch.is_whitespace())
}

fn resolve_prompt(ctx: &mut Context, raw: &str) -> Result<String, CliError> {
    let text = if raw == "-" {
        ctx.read_stdin()?
    } else {
        raw.to_string()
    };
    let trimmed = text.trim_matches(js_whitespace).to_string();
    if trimmed.is_empty() {
        return Err(CliError::usage("sessions: prompt must not be empty"));
    }
    if trimmed.contains('\0') || trimmed.encode_utf16().count() > 256_000 {
        return Err(CliError::usage("sessions: prompt must be at most 256,000 characters and contain no NUL"));
    }
    Ok(trimmed)
}

fn resolve_harness(
    ctx: &mut Context,
    flag: Option<&str>,
    settings: &Value,
) -> Result<String, CliError> {
    if let Some(h) = flag {
        return Ok(h.to_string());
    }
    if let Some(h) = settings.get("sessions.harness").and_then(Value::as_str) {
        if !h.trim().is_empty() {
            return Ok(h.to_string());
        }
    }
    let env = call_rpc(
        ctx,
        "environment.describe",
        json!({ "supportedProviders": super::SUPPORTED_PROVIDERS }),
    )?;
    let providers = env
        .get("providers")
        .and_then(Value::as_array)
        .ok_or_else(|| CliError::failed("environment.describe returned no providers"))?;
    let first = providers
        .first()
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed("No harness providers are available"))?;
    Ok(first.to_string())
}

fn resolve_model(
    ctx: &mut Context,
    flag: Option<&str>,
    settings: &Value,
    project_id: &str,
    harness: &str,
) -> Result<String, CliError> {
    if let Some(m) = flag {
        return Ok(m.to_string());
    }
    if let Some(m) = settings.get("sessions.model").and_then(Value::as_str) {
        if !m.trim().is_empty() {
            return Ok(m.to_string());
        }
    }
    let catalog = call_rpc(ctx, "models.list", json!({ "projectId": project_id, "harness": harness }))?;
    let models = catalog
        .get("models")
        .and_then(|m| m.get(harness))
        .and_then(Value::as_array);
    let first = models
        .and_then(|list| list.first())
        .and_then(|m| m.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed(format!("No models available for harness {harness}")))?;
    Ok(first.to_string())
}

fn resolve_mode(flag: Option<&str>, settings: &Value) -> Result<String, CliError> {
    let mode = if let Some(m) = flag {
        m
    } else if let Some(m) = settings.get("sessions.mode").and_then(Value::as_str) {
        if m.trim().is_empty() {
            "supervised"
        } else {
            m
        }
    } else {
        "supervised"
    };
    if SESSION_MODES.contains(&mode) {
        Ok(mode.to_string())
    } else {
        Err(CliError::usage(format!(
            "sessions: mode must be one of: {}",
            SESSION_MODES.join(", ")
        )))
    }
}

fn title_from_prompt(prompt: &str) -> String {
    let first_line = prompt.lines().next().unwrap_or(prompt);
    let chars: Vec<char> = first_line.chars().collect();
    if chars.len() <= 60 {
        first_line.to_string()
    } else {
        let cut: String = chars.into_iter().take(59).collect();
        format!("{cut}…")
    }
}

/// Waits for the turn this command started: the one whose user message has the
/// command's id. Another client's later turn never extends or replaces the
/// outcome.
fn wait_for_session(
    ctx: &mut Context,
    session_id: &str,
    command_id: &str,
    timeout_secs: u64,
) -> Result<(String, Option<String>), CliError> {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let mut snapshot = fetch_session(ctx, session_id)?;
    // The engine's watch returns at once while its list revision or boot id
    // differs from ours, so carry both forward or the loop spins.
    let mut list_revision: Option<Value> = None;
    let mut boot_id: Option<Value> = None;
    while !turn_over(&snapshot, command_id) {
        if Instant::now() >= deadline {
            return Err(CliError::failed(format!(
                "Session still running after {timeout_secs} s"
            )));
        }
        let revision = snapshot
            .get("revision")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let remaining_ms = deadline
            .saturating_duration_since(Instant::now())
            .as_millis()
            .min(u128::from(u64::MAX)) as u64;
        let timeout_ms = remaining_ms.min(25_000);
        let mut params = json!({
            "known": { session_id: revision },
            "timeoutMs": timeout_ms,
        });
        if let Some(value) = &list_revision {
            params["listRevision"] = value.clone();
        }
        if let Some(value) = &boot_id {
            params["bootId"] = value.clone();
        }
        let watched = call_rpc(ctx, "sessions.watch", params)?;
        list_revision = watched.get("listRevision").cloned().or(list_revision);
        boot_id = watched.get("bootId").cloned().or(boot_id);
        snapshot = fetch_session(ctx, session_id)?;
    }
    let blocks = turn_blocks(&snapshot, command_id);
    let Some(blocks) = blocks else {
        if session_has_id(&snapshot, "queuedMessages", command_id) {
            return Err(CliError::failed(
                "Your message is still queued and may run later. Do not resend it.",
            ));
        }
        return Err(CliError::failed(
            "The engine never recorded this turn; it may have failed to start",
        ));
    };
    let reply = last_assistant_text(blocks);
    // A failed, cancelled or interrupted turn settles idle with a system note,
    // even after streaming part of a reply.
    let ours_is_last = is_last_turn(&snapshot, command_id);
    if let Some(message) = turn_failure_text(&snapshot, blocks, ours_is_last) {
        let partial = reply
            .map(|text| format!(" Partial reply: {text}"))
            .unwrap_or_default();
        return Err(CliError::failed(format!("The turn did not finish: {}.{partial}", message.trim_end_matches('.'))));
    }
    let status = if ours_is_last {
        snapshot.get("status").and_then(Value::as_str).unwrap_or("unknown")
    } else {
        "idle"
    };
    Ok((status.to_string(), reply))
}

/// Our turn has ended once the session stops running, or another client has
/// already sent a later message. A turn the engine never recorded counts as
/// over once the session is idle, so the wait reports it instead of hanging.
fn turn_over(snapshot: &Value, command_id: &str) -> bool {
    let running = snapshot.get("status").and_then(Value::as_str) == Some("running");
    !running || !is_last_turn(snapshot, command_id)
}

fn fetch_session(ctx: &mut Context, session_id: &str) -> Result<Value, CliError> {
    session_get(ctx, session_id, false)
}

fn session_get(ctx: &mut Context, reference: &str, allow_prefix: bool) -> Result<Value, CliError> {
    let params = json!({ "sessionId": reference, "revision": -1 });
    match call_rpc(ctx, "sessions.get", params.clone()) {
        Ok(value) => Ok(value),
        Err(err) if allow_prefix && reference.len() >= 4 && is_session_missing(&err) => {
            let resolved = resolve_session_prefix(ctx, reference)?;
            call_rpc(ctx, "sessions.get", json!({ "sessionId": resolved, "revision": -1 }))
        }
        Err(err) => Err(err),
    }
}

fn is_session_missing(err: &CliError) -> bool {
    err.kind == ErrorKind::NotFound
        || err.message.to_ascii_lowercase().contains("not found")
}

fn resolve_session_prefix(ctx: &mut Context, prefix: &str) -> Result<String, CliError> {
    let projects = call_rpc(ctx, "projects.list", json!({}))?;
    let projects = projects.as_array().ok_or_else(|| CliError::failed("invalid projects.list"))?;
    let mut matches = Vec::new();
    for project in projects {
        let project_id = match project.get("id").and_then(Value::as_str) {
            Some(id) => id,
            None => continue,
        };
        let sessions = call_rpc(
            ctx,
            "sessions.list",
            json!({ "projectId": project_id }),
        )?;
        if let Some(items) = sessions.as_array() {
            for item in items {
                if let Some(id) = item.get("id").and_then(Value::as_str) {
                    if id.starts_with(prefix) {
                        matches.push(id.to_string());
                    }
                }
            }
        }
    }
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => Err(CliError::not_found(format!("No session {prefix}"))),
        _ => Err(CliError::not_found(format!(
            "Session prefix {prefix} is ambiguous"
        ))),
    }
}

fn session_has_id(snapshot: &Value, key: &str, id: &str) -> bool {
    snapshot
        .get("session")
        .and_then(|s| s.get(key))
        .and_then(Value::as_array)
        .is_some_and(|items| items.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(id)))
}

fn exec_sessions_send(
    ctx: &mut Context,
    reference: &str,
    prompt_raw: &str,
    wait: bool,
    timeout_secs: u64,
) -> Result<Outcome, CliError> {
    let prompt = resolve_prompt(ctx, prompt_raw)?;
    let snapshot = session_get(ctx, reference, true)?;
    let session_id = snapshot
        .get("session")
        .and_then(|s| s.get("id"))
        .and_then(Value::as_str)
        .or_else(|| snapshot.get("sessionId").and_then(Value::as_str))
        .ok_or_else(|| CliError::failed("sessions.get returned no session id"))?;
    let status = snapshot
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let command_id = Uuid::new_v4().to_string();
    call_rpc(
        ctx,
        "commands.dispatch",
        json!({
            "type": "send",
            "commandId": command_id,
            "sessionId": session_id,
            "text": prompt,
        }),
    )?;
    // The status read before dispatch can be stale; ask the engine whether
    // this message is waiting in the queue now.
    let session_id = session_id.to_string();
    let session_id = session_id.as_str();
    let was_running = match session_get(ctx, session_id, false) {
        Ok(after) => {
            session_has_id(&after, "queuedMessages", &command_id)
                || (status == "running" && !session_has_id(&after, "blocks", &command_id))
        }
        Err(_) => status == "running",
    };
    let mut value = if was_running {
        json!({
            "sessionId": session_id,
            "status": "queued",
            "commandId": command_id,
        })
    } else {
        json!({ "sessionId": session_id, "status": "running" })
    };
    let mut final_status = if was_running {
        "queued".to_string()
    } else {
        "running".to_string()
    };
    if wait {
        let (st, reply) = wait_for_session(ctx, session_id, &command_id, timeout_secs)?;
        final_status = st;
        value["status"] = json!(final_status);
        if let Some(reply) = reply {
            value["reply"] = json!(reply);
        }
    }
    let text = if was_running && !wait {
        "Queued; it is sent when the current turn ends.".to_string()
    } else {
        format!("Sent to session {session_id} [{final_status}]")
    };
    Ok(ok_outcome(value, text))
}

fn exec_sessions_stop(ctx: &mut Context, reference: &str) -> Result<Outcome, CliError> {
    let snapshot = session_get(ctx, reference, true)?;
    let session_id = snapshot
        .get("session")
        .and_then(|s| s.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed("sessions.get returned no session id"))?;
    let status = snapshot
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    if status == "running" {
        let run_id = snapshot.get("runId").and_then(Value::as_str).unwrap_or("");
        let command_id = Uuid::new_v4().to_string();
        call_rpc(
            ctx,
            "commands.dispatch",
            json!({
                "type": "cancel",
                "commandId": command_id,
                "sessionId": session_id,
                "runId": run_id,
            }),
        )?;
        let value = json!({ "sessionId": session_id, "stopped": true });
        let text = format!("Stopped session {session_id}");
        return Ok(ok_outcome(value, text));
    }
    let value = json!({
        "sessionId": session_id,
        "stopped": false,
        "status": status,
    });
    let text = format!("Session {session_id} is {status} (not stopped)");
    Ok(ok_outcome(value, text))
}

fn exec_sessions_show(ctx: &mut Context, reference: &str, limit: usize) -> Result<Outcome, CliError> {
    let snapshot = session_get(ctx, reference, true)?;
    let session = snapshot
        .get("session")
        .ok_or_else(|| CliError::failed("sessions.get returned no session"))?;
    let session_id = session
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| CliError::failed("session missing id"))?;
    let status = snapshot
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let messages = extract_messages(session, limit);
    let value = json!({
        "id": session_id,
        "title": session.get("title"),
        "status": status,
        "harness": session.get("harness"),
        "model": session.get("model"),
        "mode": session.get("runtimeMode"),
        "projectId": snapshot.get("projectId"),
        "cwd": session.get("cwd"),
        "messages": messages,
    });
    let mut text = format!(
        "{}\nStatus: {}",
        session.get("title").and_then(Value::as_str).unwrap_or(session_id),
        status
    );
    for msg in &messages {
        let role = msg.get("role").and_then(Value::as_str).unwrap_or("?");
        let body = msg.get("text").and_then(Value::as_str).unwrap_or("");
        text.push('\n');
        text.push_str(role);
        text.push_str(": ");
        text.push_str(body);
    }
    Ok(ok_outcome(value, text))
}

fn extract_messages(session: &Value, limit: usize) -> Vec<Value> {
    let blocks = session
        .get("blocks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut with_text: Vec<Value> = blocks
        .into_iter()
        .filter(|b| {
            matches!(
                (b.get("role").and_then(Value::as_str), b.get("text").and_then(Value::as_str)),
                (Some("user") | Some("assistant"), Some(t)) if !t.is_empty()
            )
        })
        .map(|b| {
            json!({
                "role": b.get("role"),
                "text": b.get("text"),
            })
        })
        .collect();
    if with_text.len() > limit {
        with_text = with_text.split_off(with_text.len() - limit);
    }
    with_text
}

fn session_blocks(snapshot: &Value) -> &[Value] {
    snapshot
        .get("session")
        .and_then(|session| session.get("blocks"))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn is_sent_user_block(block: &Value) -> bool {
    block.get("role").and_then(Value::as_str) == Some("user")
        && block.get("draft").and_then(Value::as_bool) != Some(true)
}

/// Index of the user message this command sent (the engine stores the
/// command id as the block id).
fn turn_start(blocks: &[Value], command_id: &str) -> Option<usize> {
    blocks
        .iter()
        .position(|block| block.get("id").and_then(Value::as_str) == Some(command_id))
}

/// True while no later message has been sent after ours.
fn is_last_turn(snapshot: &Value, command_id: &str) -> bool {
    let blocks = session_blocks(snapshot);
    match turn_start(blocks, command_id) {
        Some(start) => !blocks[start + 1..].iter().any(is_sent_user_block),
        None => true,
    }
}

/// Blocks after our user message and before the next one, so another turn's
/// reply is never passed off as this one's.
fn turn_blocks<'a>(snapshot: &'a Value, command_id: &str) -> Option<&'a [Value]> {
    let blocks = session_blocks(snapshot);
    let start = turn_start(blocks, command_id)? + 1;
    let end = blocks[start..]
        .iter()
        .position(is_sent_user_block)
        .map_or(blocks.len(), |offset| start + offset);
    Some(&blocks[start..end])
}

/// A failed turn leaves a system block marked `notice: "error"` (or
/// `"interrupt"` when stopped) after the user message; plain system blocks
/// are status notes, not failures.
fn turn_failure_text(snapshot: &Value, blocks: &[Value], ours_is_last: bool) -> Option<String> {
    let noted = blocks
        .iter()
        .rev()
        .find(|block| {
            block.get("role").and_then(Value::as_str) == Some("system")
                && matches!(
                    block.get("notice").and_then(Value::as_str),
                    Some("error" | "interrupt")
                )
        })
        .and_then(|block| block.get("text").and_then(Value::as_str))
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    if noted.is_some() {
        return noted;
    }
    if ours_is_last && snapshot.get("status").and_then(Value::as_str) == Some("interrupted") {
        return Some("the turn was interrupted".into());
    }
    None
}

fn last_assistant_text(blocks: &[Value]) -> Option<String> {
    for block in blocks.iter().rev() {
        if block.get("role").and_then(Value::as_str) == Some("assistant") {
            if let Some(text) = block.get("text").and_then(Value::as_str) {
                if !text.is_empty() {
                    return Some(text.to_string());
                }
            }
        }
    }
    None
}

fn exec_settings_get(ctx: &mut Context, key: Option<&str>) -> Result<Outcome, CliError> {
    let value = if let Some(key) = key {
        call_rpc(ctx, "settings.get", json!({ "key": key }))?
    } else {
        call_rpc(ctx, "settings.get", json!({}))?
    };
    let text = format_settings(&value);
    Ok(ok_outcome(value, text))
}

fn exec_settings_set(
    ctx: &mut Context,
    key: &str,
    value: Option<&str>,
) -> Result<Outcome, CliError> {
    let stored = match value {
        None => Value::Null,
        Some(v) if key == "projects.parent" => {
            if v != "~" && !v.starts_with("~/") && PathBuf::from(v).is_relative() {
                return Err(CliError::usage(
                    "projects.parent must be an absolute path (use ~/...)",
                ));
            }
            let path = expand_path(ctx, v)?;
            if !path.is_absolute() {
                return Err(CliError::usage(
                    "projects.parent must be an absolute path (use ~/...)",
                ));
            }
            json!(path.to_string_lossy())
        }
        Some(v) => json!(v),
    };
    let result = call_rpc(
        ctx,
        "settings.set",
        json!({ "key": key, "value": stored }),
    )?;
    let text = format!("Set {key}");
    Ok(ok_outcome(result, text))
}

fn format_projects_list(list: &Value) -> String {
    let Some(rows) = list.as_array() else {
        return String::new();
    };
    if rows.is_empty() {
        return "No projects.".into();
    }
    let mut ids = Vec::new();
    let mut names = Vec::new();
    let mut cwds = Vec::new();
    for row in rows {
        ids.push(
            row.get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        );
        names.push(
            row.get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        );
        cwds.push(
            row.get("cwd")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        );
    }
    format_columns(&[("ID", &ids), ("Name", &names), ("Path", &cwds)])
}

fn format_project_line(project: &Value) -> String {
    let id = project.get("id").and_then(Value::as_str).unwrap_or("");
    let name = project.get("name").and_then(Value::as_str).unwrap_or("");
    let cwd = project.get("cwd").and_then(Value::as_str).unwrap_or("");
    format!("{id}  {name}  {cwd}")
}

fn format_sessions_list(list: &Value, project_col: Option<&str>) -> String {
    let Some(rows) = list.as_array() else {
        return "No sessions.".into();
    };
    if rows.is_empty() {
        return "No sessions.".into();
    }
    let mut ids = Vec::new();
    let mut titles = Vec::new();
    let mut statuses = Vec::new();
    let mut projects = Vec::new();
    for row in rows {
        ids.push(row.get("id").and_then(Value::as_str).unwrap_or("").to_string());
        titles.push(
            row.get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        );
        statuses.push(
            row.get("status")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        );
        projects.push(
            row.get(project_col.unwrap_or("project"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        );
    }
    if project_col.is_some() {
        format_columns(&[
            ("ID", &ids),
            ("Title", &titles),
            ("Status", &statuses),
            ("Project", &projects),
        ])
    } else {
        format_columns(&[
            ("ID", &ids),
            ("Title", &titles),
            ("Status", &statuses),
        ])
    }
}

fn format_columns(columns: &[(&str, &[String])]) -> String {
    let mut widths: Vec<usize> = columns.iter().map(|(h, _)| h.len()).collect();
    for (i, (_, vals)) in columns.iter().enumerate() {
        for v in *vals {
            widths[i] = widths[i].max(v.len());
        }
    }
    let mut out = String::new();
    for (i, (header, _)) in columns.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        out.push_str(header);
        pad_spaces(&mut out, widths[i] - header.len());
    }
    out.push('\n');
    let row_count = columns[0].1.len();
    for row in 0..row_count {
        for (i, (_, vals)) in columns.iter().enumerate() {
            if i > 0 {
                out.push(' ');
            }
            let v = vals.get(row).map(String::as_str).unwrap_or("");
            out.push_str(v);
            pad_spaces(&mut out, widths[i].saturating_sub(v.len()));
        }
        out.push('\n');
    }
    out.trim_end_matches('\n').to_string()
}

fn pad_spaces(out: &mut String, count: usize) {
    for _ in 0..count {
        out.push(' ');
    }
}

fn format_settings(value: &Value) -> String {
    // One key comes back as {key, value}; all keys as a map.
    if let (Some(key), Some(single)) = (value.get("key").and_then(Value::as_str), value.get("value")) {
        return format!("{key} = {}", setting_display(single));
    }
    let obj = value.as_object();
    let mut lines = Vec::new();
    for key in super::SETTING_KEYS {
        let v = obj
            .and_then(|o| o.get(*key))
            .map(setting_display)
            .unwrap_or_else(|| "null".into());
        lines.push(format!("{key} = {v}"));
    }
    lines.join("\n")
}

fn setting_display(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}
