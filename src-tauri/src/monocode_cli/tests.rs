//! Slot 10 contract tests, written before the code. They pin the argument
//! grammar, help, exit codes, output and the engine calls each command makes.
use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde_json::{json, Value};

use super::*;

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

fn parsed(values: &[&str]) -> Invocation {
    match parse(&args(values)) {
        Ok(invocation) => invocation,
        Err(error) => panic!("{values:?} did not parse: {}", error.message),
    }
}

fn refused(values: &[&str]) -> CliError {
    match parse(&args(values)) {
        Ok(invocation) => panic!("{values:?} parsed as {invocation:?}"),
        Err(error) => error,
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("monocode-cli-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// ---------------------------------------------------------------- fake engine

type Calls = Rc<RefCell<Vec<(String, Value)>>>;

/// Answers each method from a queue of replies (the last reply repeats).
struct FakeRpc {
    calls: Calls,
    replies: Rc<RefCell<Vec<(String, VecDeque<Result<Value, CliError>>)>>>,
}

impl Rpc for FakeRpc {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, CliError> {
        self.calls.borrow_mut().push((method.to_string(), params));
        let mut replies = self.replies.borrow_mut();
        let Some((_, queue)) = replies.iter_mut().find(|(name, _)| name == method) else {
            return Err(CliError::failed(format!("Unsupported host method {method}")));
        };
        let reply = if queue.len() > 1 {
            queue.pop_front().unwrap()
        } else {
            queue.front().cloned().unwrap()
        };
        // A test's snapshot names its own turn "@sent": the engine stores the
        // send command's id as that user block's id.
        let sent = self
            .calls
            .borrow()
            .iter()
            .rev()
            .find(|(name, params)| name == "commands.dispatch" && params["type"] == "send")
            .and_then(|(_, params)| params["commandId"].as_str().map(str::to_string));
        match (method, reply, sent) {
            ("sessions.get", Ok(value), Some(id)) => {
                Ok(serde_json::from_str(&value.to_string().replace("\"@sent\"", &format!("\"{id}\""))).unwrap())
            }
            (_, reply, _) => reply,
        }
    }
}

struct Harness {
    calls: Calls,
    replies: Rc<RefCell<Vec<(String, VecDeque<Result<Value, CliError>>)>>>,
    connects: Rc<RefCell<usize>>,
    home: TempDir,
}

impl Harness {
    fn new() -> Self {
        Self {
            calls: Rc::default(),
            replies: Rc::default(),
            connects: Rc::default(),
            home: TempDir::new(),
        }
    }

    fn on(&self, method: &str, reply: Value) -> &Self {
        self.on_result(method, Ok(reply))
    }

    fn on_result(&self, method: &str, reply: Result<Value, CliError>) -> &Self {
        let mut replies = self.replies.borrow_mut();
        if let Some((_, queue)) = replies.iter_mut().find(|(name, _)| name == method) {
            queue.push_back(reply);
        } else {
            replies.push((method.to_string(), VecDeque::from([reply])));
        }
        self
    }

    fn context(&self, stdin: &str) -> Context {
        let calls = self.calls.clone();
        let replies = self.replies.clone();
        let connects = self.connects.clone();
        let stdin = stdin.to_string();
        Context::new(
            Box::new(move || {
                *connects.borrow_mut() += 1;
                Ok(Box::new(FakeRpc {
                    calls: calls.clone(),
                    replies: replies.clone(),
                }) as Box<dyn Rpc>)
            }),
            Box::new(move || Ok(stdin.clone())),
            self.home.path().to_path_buf(),
            self.home.path().to_path_buf(),
        )
    }

    fn run(&self, values: &[&str]) -> Result<commands::Outcome, CliError> {
        self.run_with_stdin(values, "")
    }

    fn run_with_stdin(&self, values: &[&str], stdin: &str) -> Result<commands::Outcome, CliError> {
        let invocation = parse(&args(values))?;
        execute(&invocation, &mut self.context(stdin))
    }

    fn methods(&self) -> Vec<String> {
        self.calls.borrow().iter().map(|(method, _)| method.clone()).collect()
    }

    fn params(&self, method: &str) -> Vec<Value> {
        self.calls
            .borrow()
            .iter()
            .filter(|(name, _)| name == method)
            .map(|(_, params)| params.clone())
            .collect()
    }

    fn home(&self) -> &Path {
        self.home.path()
    }
}

fn project(id: &str, name: &str, cwd: &Path) -> Value {
    json!({ "id": id, "name": name, "cwd": cwd.to_string_lossy() })
}

fn unset_settings() -> Value {
    json!({ "sessions.harness": null, "sessions.model": null, "sessions.mode": null, "projects.parent": null })
}

fn host_session(id: &str, status: &str, revision: u64) -> Value {
    json!({
        "projectId": "p1",
        "revision": revision,
        "status": status,
        "runId": if status == "running" { json!("run-1") } else { Value::Null },
        "updatedAt": 1,
        "session": {
            "id": id,
            "title": "Fix the build",
            "harness": "codex",
            "model": "codex:gpt-test",
            "runtimeMode": "supervised",
            "cwd": "/work/demo",
            "blocks": [
                { "id": "b1", "role": "user", "text": "first question" },
                { "id": "b2", "role": "assistant", "text": "first answer" },
                { "id": "b3", "role": "user", "text": "second question" },
                { "id": "b4", "role": "assistant", "text": "**Fake reply** second answer" }
            ]
        }
    })
}

/// A new session after its first send: one user message and the reply.
fn first_turn_session(status: &str, revision: u64) -> Value {
    let mut value = host_session("s1", status, revision);
    let blocks = value["session"]["blocks"].as_array_mut().unwrap();
    blocks.drain(0..2);
    blocks[0]["id"] = json!("@sent");
    value
}

fn canonical(path: &Path) -> String {
    std::fs::canonicalize(path).unwrap().to_string_lossy().into_owned()
}

// ---------------------------------------------------------------- parsing

#[test]
fn cli_words_select_the_cli_and_nothing_else() {
    for word in [
        "cli", "projects", "sessions", "settings", "help", "models", "--help", "-h",
    ] {
        assert!(is_cli_invocation(Some(word)), "{word}");
    }
    for other in [None, Some("mcp"), Some("control"), Some("app"), Some("/tmp/project"), Some("foo")] {
        assert!(!is_cli_invocation(other), "{other:?}");
    }
}

#[test]
fn global_help_flags_parse_to_top_level_help() {
    assert_eq!(parsed(&["--help"]).command, Command::Help(None));
    assert_eq!(parsed(&["-h"]).command, Command::Help(None));
    assert_eq!(parsed(&["help"]).command, Command::Help(None));
    assert_eq!(parsed(&["models", "--help"]).command, Command::Help(Some("models".into())));
}

#[test]
fn parses_every_command() {
    assert_eq!(parsed(&["projects", "list"]).command, Command::ProjectsList);
    assert!(!parsed(&["projects", "list"]).json);
    assert!(parsed(&["projects", "list", "--json"]).json);
    assert!(parsed(&["--json", "projects", "list"]).json);
    assert_eq!(
        parsed(&["projects", "create", "demo", "--parent", "/tmp/p"]).command,
        Command::ProjectsCreate {
            name: Some("demo".into()),
            parent: Some("/tmp/p".into()),
            path: None
        }
    );
    assert_eq!(
        parsed(&["projects", "create", "--path", "/tmp/existing"]).command,
        Command::ProjectsCreate {
            name: None,
            parent: None,
            path: Some("/tmp/existing".into())
        }
    );
    assert_eq!(
        parsed(&["projects", "show", "demo"]).command,
        Command::ProjectsShow { project: "demo".into() }
    );
    assert_eq!(
        parsed(&["sessions", "list"]).command,
        Command::SessionsList { project: None }
    );
    assert_eq!(
        parsed(&["sessions", "list", "--project", "demo"]).command,
        Command::SessionsList { project: Some("demo".into()) }
    );
    assert_eq!(
        parsed(&[
            "sessions", "start", "--project", "demo", "--prompt", "hi", "--harness", "codex",
            "--model", "codex:m", "--mode", "auto", "--title", "T", "--wait", "--timeout", "90"
        ])
        .command,
        Command::SessionsStart {
            project: "demo".into(),
            prompt: "hi".into(),
            harness: Some("codex".into()),
            model: Some("codex:m".into()),
            mode: Some("auto".into()),
            title: Some("T".into()),
            wait: true,
            timeout_secs: 90,
        }
    );
    assert_eq!(
        parsed(&["sessions", "send", "abc", "--prompt", "more"]).command,
        Command::SessionsSend {
            session: "abc".into(),
            prompt: "more".into(),
            wait: false,
            timeout_secs: 600,
        }
    );
    assert_eq!(
        parsed(&["sessions", "stop", "abc"]).command,
        Command::SessionsStop { session: "abc".into() }
    );
    assert_eq!(
        parsed(&["sessions", "show", "abc"]).command,
        Command::SessionsShow { session: "abc".into(), limit: 6 }
    );
    assert_eq!(
        parsed(&["sessions", "show", "abc", "--limit", "2"]).command,
        Command::SessionsShow { session: "abc".into(), limit: 2 }
    );
    assert_eq!(parsed(&["settings", "get"]).command, Command::SettingsGet { key: None });
    assert_eq!(
        parsed(&["settings", "get", "sessions.mode"]).command,
        Command::SettingsGet { key: Some("sessions.mode".into()) }
    );
    assert_eq!(
        parsed(&["settings", "set", "sessions.mode", "auto"]).command,
        Command::SettingsSet { key: "sessions.mode".into(), value: Some("auto".into()) }
    );
    assert_eq!(
        parsed(&["settings", "set", "sessions.mode", "--reset"]).command,
        Command::SettingsSet { key: "sessions.mode".into(), value: None }
    );
    assert_eq!(parsed(&["models", "list"]).command, Command::ModelsList { harness: None, project: None });
    assert_eq!(
        parsed(&["models", "list", "--harness", "codex", "--project", "demo"]).command,
        Command::ModelsList {
            harness: Some("codex".into()),
            project: Some("demo".into()),
        }
    );
    assert!(parsed(&["models", "list", "--json"]).json);
}

#[test]
fn cli_word_is_dropped_by_run_and_help_has_topics() {
    assert_eq!(parsed(&["help"]).command, Command::Help(None));
    assert_eq!(parsed(&["help", "sessions"]).command, Command::Help(Some("sessions".into())));
    assert_eq!(
        parsed(&["help", "sessions", "start"]).command,
        Command::Help(Some("sessions start".into()))
    );
    assert_eq!(
        parsed(&["sessions", "start", "--help"]).command,
        Command::Help(Some("sessions start".into()))
    );
    // --help wins over missing required options.
    assert_eq!(parsed(&["sessions", "--help"]).command, Command::Help(Some("sessions".into())));
    assert_eq!(parsed(&["projects"]).command, Command::Help(Some("projects".into())));
    assert_eq!(parsed(&[]).command, Command::Help(None));
}

#[test]
fn refuses_bad_arguments_with_usage_errors() {
    let cases: &[(&[&str], &str)] = &[
        (&["nope"], "monocode help"),
        (&["projects", "explode"], "projects"),
        (&["projects", "show"], "PROJECT"),
        (&["projects", "create"], "NAME"),
        (&["projects", "create", "a", "--path", "/x"], "--path"),
        (&["sessions", "start", "--prompt", "hi"], "--project"),
        (&["sessions", "start", "--project", "demo"], "--prompt"),
        (&["sessions", "send", "--prompt", "hi"], "SESSION"),
        (&["sessions", "send", "abc"], "--prompt"),
        (&["sessions", "stop"], "SESSION"),
        (&["sessions", "show", "abc", "--limit", "abc"], "--limit"),
        (&["sessions", "show", "abc", "--limit", "0"], "--limit"),
        (&["sessions", "start", "--project", "d", "--prompt", "p", "--timeout", "0"], "--timeout"),
        (&["sessions", "start", "--project", "d", "--prompt", "p", "--timeout", "99999"], "--timeout"),
        (&["sessions", "start", "--project", "d", "--prompt"], "--prompt"),
        (&["sessions", "list", "--bogus"], "--bogus"),
        (&["settings", "set", "sessions.mode"], "VALUE"),
        (&["settings", "set"], "KEY"),
        (&["projects", "list", "extra"], "extra"),
        (&["models", "list", "--harness", "nope"], "harness"),
        (&["models", "explode"], "models"),
    ];
    for (values, needle) in cases {
        let error = refused(values);
        assert_eq!(error.kind, ErrorKind::Usage, "{values:?}: {}", error.message);
        assert!(
            error.message.contains(needle),
            "{values:?}: {:?} lacks {needle:?}",
            error.message
        );
    }
}

#[test]
fn unknown_setting_keys_are_not_found() {
    for values in [&["settings", "get", "theme"][..], &["settings", "set", "theme", "dark"][..]] {
        let error = refused(values);
        assert_eq!(error.kind, ErrorKind::NotFound, "{values:?}");
        assert!(error.message.contains("sessions.harness"), "lists the keys: {}", error.message);
    }
}

#[test]
fn exit_codes_and_codes_are_fixed() {
    assert_eq!(ErrorKind::Usage.exit_code(), 2);
    assert_eq!(ErrorKind::NotFound.exit_code(), 3);
    assert_eq!(ErrorKind::Failed.exit_code(), 1);
    assert_eq!(ErrorKind::Engine.exit_code(), 4);
    assert_eq!(ErrorKind::NotFound.code(), "not_found");
}

// ---------------------------------------------------------------- help

#[test]
fn every_command_has_help_with_usage() {
    for topic in [
        "projects", "projects list", "projects create", "projects show", "sessions", "sessions list",
        "sessions start", "sessions send", "sessions stop", "sessions show", "settings", "settings get",
        "settings set", "models", "models list",
    ] {
        let text = help::help_text(Some(topic)).unwrap_or_else(|| panic!("no help for {topic}"));
        assert!(text.contains(&format!("Usage: monocode {topic}")), "{topic}: {text}");
        assert!(text.contains("--json"), "{topic} mentions --json");
    }
    let top = help::help_text(None).unwrap();
    let app = help::help_text(Some("app")).unwrap();
    for action in ["monos.list", "monos.configure"] {
        assert!(top.contains(action));
        assert!(app.contains(action));
    }
    let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let product = config["productName"].as_str().unwrap();
    assert!(top.contains(&format!("ln -s \"/Applications/{product}.app/Contents/MacOS/monocode\" ")));
    for word in ["projects list", "sessions start", "settings set", "Exit codes", "MONOCODE_CLI_NO_START"] {
        assert!(top.contains(word), "top help lacks {word}");
    }
    assert!(help::help_text(Some("teleport")).is_none());
    let settings = help::help_text(Some("settings set")).unwrap();
    for key in SETTING_KEYS {
        assert!(settings.contains(key), "settings help lists {key}");
    }
}

#[test]
fn help_never_connects_to_the_engine() {
    let harness = Harness::new();
    let outcome = harness.run(&["sessions", "start", "--help"]).unwrap();
    assert!(outcome.text.contains("Usage: monocode sessions start"));
    assert_eq!(outcome.value["help"].as_str().unwrap(), outcome.text);
    assert_eq!(*harness.connects.borrow(), 0);
    assert!(harness.run(&["nope"]).is_err());
    assert_eq!(*harness.connects.borrow(), 0);
}

// ---------------------------------------------------------------- output

#[test]
fn renders_json_success_and_failure_on_one_line() {
    let ok = commands::Outcome {
        value: json!({"a": 1}),
        text: "a is 1".into(),
        exit_code: 0,
    };
    let (stdout, stderr, code) = render(true, Ok(ok.clone()));
    assert_eq!(serde_json::from_str::<Value>(&stdout).unwrap(), json!({"ok": true, "result": {"a": 1}}));
    assert!(!stdout.contains('\n'));
    assert_eq!((stderr.as_str(), code), ("", 0));
    let (stdout, _, code) = render(false, Ok(ok));
    assert_eq!((stdout.as_str(), code), ("a is 1", 0));

    let error = CliError::not_found("No project named demo");
    let (stdout, stderr, code) = render(true, Err(error.clone()));
    assert_eq!(
        serde_json::from_str::<Value>(&stdout).unwrap(),
        json!({"ok": false, "error": "No project named demo", "code": "not_found"})
    );
    assert_eq!((stderr.as_str(), code), ("", 3));
    let (stdout, stderr, code) = render(false, Err(error));
    assert_eq!(stdout, "");
    assert!(stderr.starts_with("monocode: No project named demo"), "{stderr}");
    assert_eq!(code, 3);
}

#[test]
fn scrub_removes_the_token() {
    let token = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
    assert_eq!(scrub(&format!("bad {token} here"), token), "bad [redacted] here");
    assert_eq!(scrub("nothing", ""), "nothing");
}

// ---------------------------------------------------------------- projects

#[test]
fn projects_list_returns_the_engine_list() {
    let harness = Harness::new();
    harness.on(
        "projects.list",
        json!([{ "id": "p1", "name": "demo", "cwd": "/work/demo", "origin": "cli", "createdAt": 5 }]),
    );
    let outcome = harness.run(&["projects", "list"]).unwrap();
    assert_eq!(outcome.value[0]["id"], "p1");
    assert!(outcome.text.contains("demo") && outcome.text.contains("/work/demo"), "{}", outcome.text);
    assert_eq!(harness.methods(), ["projects.list"]);
}

#[test]
fn projects_create_makes_the_folder_and_registers_it_as_cli() {
    let harness = Harness::new();
    let parent = harness.home().join("work");
    std::fs::create_dir_all(&parent).unwrap();
    harness.on("projects.open", project("p9", "demo", &parent.join("demo")));
    let outcome = harness
        .run(&["projects", "create", "demo", "--parent", parent.to_str().unwrap()])
        .unwrap();
    assert!(parent.join("demo").is_dir());
    assert_eq!(outcome.value["id"], "p9");
    let opened = harness.params("projects.open");
    assert_eq!(opened, [json!({ "cwd": canonical(&parent.join("demo")), "origin": "cli" })]);
}

#[test]
fn projects_create_defaults_to_the_parent_setting_then_documents_projects() {
    let harness = Harness::new();
    harness.on("settings.get", unset_settings());
    harness.on("projects.open", json!({ "id": "p1", "name": "fresh", "cwd": "/x" }));
    harness.run(&["projects", "create", "fresh"]).unwrap();
    let expected = harness.home().join("Documents").join("projects").join("fresh");
    assert!(expected.is_dir(), "made under ~/Documents/projects");

    let custom = harness.home().join("elsewhere");
    std::fs::create_dir_all(&custom).unwrap();
    let harness2 = Harness::new();
    harness2.on(
        "settings.get",
        json!({ "sessions.harness": null, "sessions.model": null, "sessions.mode": null,
                "projects.parent": custom.to_string_lossy() }),
    );
    harness2.on("projects.open", json!({ "id": "p2", "name": "two", "cwd": "/x" }));
    harness2.run(&["projects", "create", "two"]).unwrap();
    assert!(custom.join("two").is_dir());
}

#[test]
fn projects_create_refuses_an_existing_folder_and_bad_names() {
    let harness = Harness::new();
    let parent = harness.home().join("work");
    std::fs::create_dir_all(parent.join("taken")).unwrap();
    let error = harness
        .run(&["projects", "create", "taken", "--parent", parent.to_str().unwrap()])
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Failed);
    assert!(error.message.contains("already exists"), "{}", error.message);
    assert!(error.message.contains("--path"), "suggests --path: {}", error.message);
    for name in ["a/b", "..", ".", "a\\b"] {
        let error = harness
            .run(&["projects", "create", name, "--parent", parent.to_str().unwrap()])
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Usage, "{name}");
    }
    let long = "x".repeat(101);
    assert_eq!(
        harness
            .run(&["projects", "create", &long, "--parent", parent.to_str().unwrap()])
            .unwrap_err()
            .kind,
        ErrorKind::Usage
    );
    assert!(harness.params("projects.open").is_empty());
}

#[test]
fn projects_create_path_registers_an_existing_folder() {
    let harness = Harness::new();
    let existing = harness.home().join("old");
    std::fs::create_dir_all(&existing).unwrap();
    harness.on("projects.open", project("p3", "old", &existing));
    harness
        .run(&["projects", "create", "--path", existing.to_str().unwrap()])
        .unwrap();
    assert_eq!(
        harness.params("projects.open"),
        [json!({ "cwd": canonical(&existing), "origin": "cli" })]
    );
    let missing = harness
        .run(&["projects", "create", "--path", harness.home().join("gone").to_str().unwrap()])
        .unwrap_err();
    assert_eq!(missing.kind, ErrorKind::NotFound);
}

#[test]
fn projects_are_found_by_id_name_or_path() {
    let harness = Harness::new();
    let path = harness.home().join("demo");
    std::fs::create_dir_all(&path).unwrap();
    let list = json!([
        { "id": "p1", "name": "demo", "cwd": canonical(&path) },
        { "id": "p2", "name": "twin", "cwd": "/a/twin" },
        { "id": "p3", "name": "twin", "cwd": "/b/twin" }
    ]);
    harness.on("projects.list", list);
    harness.on("sessions.list", json!([]));
    for reference in ["p1", "demo", path.to_str().unwrap()] {
        let outcome = harness.run(&["projects", "show", reference]).unwrap();
        assert_eq!(outcome.value["project"]["id"], "p1", "{reference}");
        assert!(outcome.value["sessions"].is_array());
    }
    let ambiguous = harness.run(&["projects", "show", "twin"]).unwrap_err();
    assert_eq!(ambiguous.kind, ErrorKind::Usage);
    assert!(ambiguous.message.contains("p2") && ambiguous.message.contains("p3"));
    let missing = harness.run(&["projects", "show", "ghost"]).unwrap_err();
    assert_eq!(missing.kind, ErrorKind::NotFound);
    assert!(missing.message.contains("monocode projects list"), "{}", missing.message);
}

// ---------------------------------------------------------------- sessions

#[test]
fn sessions_list_covers_every_project_or_one() {
    let harness = Harness::new();
    harness.on(
        "projects.list",
        json!([{ "id": "p1", "name": "demo", "cwd": "/a" }, { "id": "p2", "name": "other", "cwd": "/b" }]),
    );
    harness.on(
        "sessions.list",
        json!([{ "id": "s1", "title": "Fix", "harness": "codex", "status": "idle", "projectId": "p1" }]),
    );
    let all = harness.run(&["sessions", "list"]).unwrap();
    assert_eq!(all.value.as_array().unwrap().len(), 2, "one per project from the fake");
    assert_eq!(all.value[0]["project"], "demo");
    assert_eq!(harness.params("sessions.list"), [json!({"projectId": "p1"}), json!({"projectId": "p2"})]);
    let one = harness.run(&["sessions", "list", "--project", "other"]).unwrap();
    assert_eq!(one.value.as_array().unwrap().len(), 1);
    assert!(one.text.contains("s1") && one.text.contains("Fix"), "{}", one.text);
}

#[test]
fn sessions_start_rejects_oversized_input_before_contacting_the_engine() {
    let harness = Harness::new();
    let args = ["sessions", "start", "--project", "demo", "--prompt", "-", "--title"];
    for (title, prompt) in [
        ("😀".repeat(101), "ok".to_string()),
        ("ok".to_string(), "😀".repeat(128_001)),
        (" ".to_string(), "ok".to_string()),
        ("\u{feff} ".to_string(), "ok".to_string()),
        ("ok".to_string(), " \u{feff}\n".to_string()),
        ("ok".to_string(), "bad\0input".to_string()),
    ] {
        let mut values = args.to_vec();
        values.push(&title);
        let error = harness.run_with_stdin(&values, &prompt).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Usage);
        assert!(harness.methods().is_empty());
    }
}

#[test]
fn sessions_start_creates_titles_and_sends_with_defaults() {
    let harness = Harness::new();
    harness.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    harness.on("settings.get", unset_settings());
    harness.on("environment.describe", json!({ "providers": ["codex", "claude"], "capabilities": [] }));
    harness.on(
        "models.list",
        json!({ "models": { "codex": [{ "id": "codex:first", "name": "First" }, { "id": "codex:second" }] }, "errors": {} }),
    );
    harness.on("commands.dispatch", json!({ "sessionId": "s-new", "revision": 1 }));
    harness.on("sessions.update", json!({}));
    let prompt = "Fix the failing build in the parser module and explain the cause in detail please";
    let outcome = harness
        .run(&["sessions", "start", "--project", "demo", "--prompt", prompt])
        .unwrap();
    let dispatched = harness.params("commands.dispatch");
    assert_eq!(dispatched.len(), 2);
    assert_eq!(dispatched[0]["type"], "create");
    assert_eq!(dispatched[0]["projectId"], "p1");
    assert_eq!(dispatched[0]["harness"], "codex");
    assert_eq!(dispatched[0]["model"], "codex:first");
    assert_eq!(dispatched[0]["runtimeMode"], "supervised");
    assert!(dispatched[0]["commandId"].as_str().is_some_and(|id| id.len() >= 16));
    assert_eq!(dispatched[1]["type"], "send");
    assert_eq!(dispatched[1]["sessionId"], "s-new");
    assert_eq!(dispatched[1]["text"], prompt);
    assert_ne!(dispatched[0]["commandId"], dispatched[1]["commandId"]);
    let update = &harness.params("sessions.update")[0];
    assert_eq!(update["sessionId"], "s-new");
    assert_eq!(update["projectId"], "p1");
    let title = update["title"].as_str().unwrap();
    assert!(title.chars().count() <= 60 && prompt.starts_with(title.trim_end_matches('…')), "{title}");
    assert_eq!(outcome.value["sessionId"], "s-new");
    assert_eq!(outcome.value["projectId"], "p1");
    assert_eq!(outcome.value["harness"], "codex");
    assert_eq!(outcome.value["model"], "codex:first");
    assert!(outcome.text.contains("s-new"), "{}", outcome.text);
}

#[test]
fn sessions_start_prefers_flags_then_settings() {
    let harness = Harness::new();
    harness.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    harness.on(
        "settings.get",
        json!({ "sessions.harness": "claude", "sessions.model": "claude:set", "sessions.mode": "auto", "projects.parent": null }),
    );
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    harness.on("sessions.update", json!({}));
    harness
        .run(&["sessions", "start", "--project", "p1", "--prompt", "go"])
        .unwrap();
    let create = &harness.params("commands.dispatch")[0];
    assert_eq!((create["harness"].as_str(), create["model"].as_str(), create["runtimeMode"].as_str()),
        (Some("claude"), Some("claude:set"), Some("auto")));
    assert!(!harness.methods().contains(&"models.list".to_string()), "a set model skips the catalog");

    let flags = Harness::new();
    flags.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    flags.on("settings.get", unset_settings());
    flags.on("commands.dispatch", json!({ "sessionId": "s2" }));
    flags.on("sessions.update", json!({}));
    flags
        .run(&["sessions", "start", "--project", "demo", "--prompt", "go", "--harness", "codex",
            "--model", "codex:flag", "--mode", "full-access", "--title", "Mine"])
        .unwrap();
    let create = &flags.params("commands.dispatch")[0];
    assert_eq!((create["harness"].as_str(), create["model"].as_str(), create["runtimeMode"].as_str()),
        (Some("codex"), Some("codex:flag"), Some("full-access")));
    assert_eq!(flags.params("sessions.update")[0]["title"], "Mine");
}

#[test]
fn sessions_start_reads_the_prompt_from_stdin_and_checks_the_mode() {
    let harness = Harness::new();
    harness.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    harness.on("settings.get", unset_settings());
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    harness.on("sessions.update", json!({}));
    harness
        .run_with_stdin(
            &["sessions", "start", "--project", "demo", "--prompt", "-", "--harness", "codex", "--model", "m"],
            "\u{feff}\r\nfrom stdin\n",
        )
        .unwrap();
    assert_eq!(harness.params("commands.dispatch")[1]["text"], "from stdin");
    assert_eq!(harness.params("sessions.update")[0]["title"], "from stdin");
    let error = harness
        .run(&["sessions", "start", "--project", "demo", "--prompt", "x", "--mode", "yolo"])
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Usage);
    assert!(error.message.contains("supervised"), "lists the modes: {}", error.message);
    let empty = harness
        .run_with_stdin(&["sessions", "start", "--project", "demo", "--prompt", "-"], "  \n")
        .unwrap_err();
    assert_eq!(empty.kind, ErrorKind::Usage);
}

#[test]
fn sessions_start_waits_on_the_watch_until_the_turn_ends() {
    let harness = Harness::new();
    harness.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    harness.on("settings.get", unset_settings());
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    harness.on("sessions.update", json!({}));
    harness.on("sessions.get", first_turn_session("running", 3));
    harness.on("sessions.get", first_turn_session("idle", 7));
    harness.on("sessions.watch", json!({ "bootId": "b", "listRevision": 2, "changed": [{ "id": "s1", "revision": 7 }], "timedOut": false }));
    let outcome = harness
        .run(&["sessions", "start", "--project", "demo", "--prompt", "go", "--harness", "codex", "--model", "m", "--wait"])
        .unwrap();
    let watched = harness.params("sessions.watch");
    assert!(!watched.is_empty(), "waits on the engine watch, not a timer");
    assert_eq!(watched[0]["known"], json!({ "s1": 3 }));
    assert!(watched[0]["timeoutMs"].as_u64().unwrap() <= 25_000);
    assert_eq!(outcome.value["status"], "idle");
    assert_eq!(outcome.value["reply"], "**Fake reply** second answer");
}

#[test]
fn sessions_send_wait_binds_to_its_own_turn() {
    // One earlier turn exists; ours is the second. Another client then starts a
    // third, so the session is running again, but our turn is already over.
    let harness = Harness::new();
    harness.on("sessions.get", turn_session(json!([
        { "role": "user", "text": "one" }, { "role": "assistant", "text": "old" }
    ])));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    let mut later = turn_session(json!([
        { "role": "user", "text": "one" }, { "role": "assistant", "text": "old" },
        { "id": "@sent", "role": "user", "text": "ours" }, { "role": "assistant", "text": "our answer" },
        { "role": "user", "text": "theirs" }, { "role": "assistant", "text": "their partial" }
    ]));
    later["status"] = json!("running");
    harness.on("sessions.get", later);
    let outcome = harness.run(&["sessions", "send", "s1", "--prompt", "ours", "--wait"]).unwrap();
    assert_eq!(outcome.value["reply"], "our answer");
    assert!(harness.params("sessions.watch").is_empty(), "no waiting on someone else's turn");
}

#[test]
fn sessions_send_wait_ignores_a_turn_another_client_slipped_in_before_ours() {
    let harness = Harness::new();
    harness.on("sessions.get", turn_session(json!([
        { "id": "u1", "role": "user", "text": "one" }, { "role": "assistant", "text": "old" }
    ])));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    harness.on("sessions.get", turn_session(json!([
        { "id": "u1", "role": "user", "text": "one" }, { "role": "assistant", "text": "old" },
        { "id": "u2", "role": "user", "text": "theirs" }, { "role": "assistant", "text": "their answer" },
        { "id": "@sent", "role": "user", "text": "ours" }, { "role": "assistant", "text": "our answer" }
    ])));
    let outcome = harness.run(&["sessions", "send", "s1", "--prompt", "ours", "--wait"]).unwrap();
    assert_eq!(outcome.value["reply"], "our answer");
}

#[test]
fn sessions_send_wait_keeps_waiting_while_its_own_turn_runs() {
    let harness = Harness::new();
    harness.on("sessions.get", turn_session(json!([{ "role": "user", "text": "one" }, { "role": "assistant", "text": "old" }])));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    let mut running = turn_session(json!([
        { "role": "user", "text": "one" }, { "role": "assistant", "text": "old" },
        { "id": "@sent", "role": "user", "text": "ours" }
    ]));
    running["status"] = json!("running");
    // The send reads the session once more to learn whether it was queued.
    harness.on("sessions.get", running.clone());
    harness.on("sessions.get", running);
    harness.on("sessions.watch", json!({ "bootId": "b", "listRevision": 1, "changed": [], "timedOut": false }));
    harness.on("sessions.get", turn_session(json!([
        { "role": "user", "text": "one" }, { "role": "assistant", "text": "old" },
        { "id": "@sent", "role": "user", "text": "ours" }, { "role": "assistant", "text": "new" }
    ])));
    let outcome = harness.run(&["sessions", "send", "s1", "--prompt", "ours", "--wait"]).unwrap();
    assert_eq!(outcome.value["reply"], "new");
    assert_eq!(harness.params("sessions.watch").len(), 1);
}

#[test]
fn wait_fails_a_cancelled_or_unrecorded_turn() {
    let cancelled = Harness::new();
    cancelled.on("sessions.get", turn_session(json!([])));
    cancelled.on("commands.dispatch", json!({ "sessionId": "s1" }));
    cancelled.on("sessions.get", turn_session(json!([
        { "id": "@sent", "role": "user", "text": "go" },
        { "role": "system", "text": "Stopped by you.", "notice": "interrupt" }
    ])));
    let error = cancelled.run(&["sessions", "send", "s1", "--prompt", "go", "--wait"]).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Failed);
    assert!(error.message.contains("Stopped by you"), "{}", error.message);

    let missing = Harness::new();
    missing.on("sessions.get", turn_session(json!([])));
    missing.on("commands.dispatch", json!({ "sessionId": "s1" }));
    missing.on("sessions.get", turn_session(json!([])));
    let error = missing.run(&["sessions", "send", "s1", "--prompt", "go", "--wait"]).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Failed);
    assert!(error.message.contains("never recorded"), "{}", error.message);
}

#[test]
fn sessions_send_queues_a_busy_session_and_sends_to_an_idle_one() {
    let harness = Harness::new();
    harness.on("sessions.get", host_session("s1", "running", 3));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    let queued = harness.run(&["sessions", "send", "s1", "--prompt", "more"]).unwrap();
    let sent = &harness.params("commands.dispatch")[0];
    assert_eq!(
        (sent["type"].as_str(), sent["sessionId"].as_str(), sent["text"].as_str()),
        (Some("send"), Some("s1"), Some("more"))
    );
    assert_eq!(queued.value["status"], "queued");
    assert!(queued
        .value
        .get("commandId")
        .and_then(Value::as_str)
        .is_some());
    assert!(queued.text.contains("Queued"));

    let idle = Harness::new();
    idle.on("sessions.get", host_session("s1", "idle", 3));
    idle.on("commands.dispatch", json!({ "sessionId": "s1" }));
    let outcome = idle.run(&["sessions", "send", "s1", "--prompt", "more"]).unwrap();
    let sent = &idle.params("commands.dispatch")[0];
    assert_eq!((sent["type"].as_str(), sent["sessionId"].as_str(), sent["text"].as_str()),
        (Some("send"), Some("s1"), Some("more")));
    assert_eq!(outcome.value["sessionId"], "s1");
    assert_eq!(outcome.value["status"], "running");
    // sessions.get is asked for the full session, never "unchanged since".
    assert_eq!(idle.params("sessions.get")[0], json!({ "sessionId": "s1", "revision": -1 }));
}

#[test]
fn sessions_send_wait_reports_a_follow_up_held_after_a_failed_or_cancelled_turn() {
    for notice in ["error", "interrupt"] {
        let harness = Harness::new();
        harness.on("sessions.get", host_session("s1", "running", 1));
        harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
        let mut held = turn_session(json!([
            { "role": "user", "id": "earlier", "text": "first" },
            { "role": "system", "notice": notice, "text": "Stopped" }
        ]));
        held["session"]["queuedMessages"] = json!([{ "id": "@sent", "text": "more" }]);
        harness.on("sessions.get", held);
        let error = harness.run(&["sessions", "send", "s1", "--prompt", "more", "--wait"]).unwrap_err();
        assert!(error.message.contains("still queued") && error.message.contains("may run later"));
        assert_eq!(harness.params("commands.dispatch").len(), 1);
    }
}

#[test]
fn sessions_send_wait_waits_for_a_queued_turn_after_the_current_one_finishes() {
    let harness = Harness::new();
    harness.on("sessions.get", host_session("s1", "running", 3));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    let mut idle_with_ours = turn_session(json!([
        { "id": "@sent", "role": "user", "text": "more" },
        { "role": "assistant", "text": "done" },
    ]));
    idle_with_ours["status"] = json!("running");
    harness.on("sessions.get", idle_with_ours.clone());
    harness.on("sessions.watch", json!({ "bootId": "b", "listRevision": 1, "changed": [], "timedOut": false }));
    idle_with_ours["status"] = json!("idle");
    harness.on("sessions.get", idle_with_ours);
    let outcome = harness
        .run(&["sessions", "send", "s1", "--prompt", "more", "--wait"])
        .unwrap();
    assert_eq!(outcome.value["reply"], "done");
}

#[test]
fn sessions_stop_cancels_the_running_turn_only() {
    let harness = Harness::new();
    harness.on("sessions.get", host_session("s1", "running", 3));
    harness.on("commands.dispatch", json!({}));
    let outcome = harness.run(&["sessions", "stop", "s1"]).unwrap();
    let cancel = &harness.params("commands.dispatch")[0];
    assert_eq!((cancel["type"].as_str(), cancel["runId"].as_str()), (Some("cancel"), Some("run-1")));
    assert_eq!(outcome.value["stopped"], true);

    let idle = Harness::new();
    idle.on("sessions.get", host_session("s1", "idle", 3));
    let outcome = idle.run(&["sessions", "stop", "s1"]).unwrap();
    assert_eq!(outcome.value["stopped"], false);
    assert!(idle.params("commands.dispatch").is_empty());
}

#[test]
fn sessions_show_returns_the_last_messages() {
    let harness = Harness::new();
    harness.on("sessions.get", host_session("s1", "idle", 3));
    let outcome = harness.run(&["sessions", "show", "s1", "--limit", "2"]).unwrap();
    assert_eq!(outcome.value["id"], "s1");
    assert_eq!(outcome.value["title"], "Fix the build");
    assert_eq!(outcome.value["status"], "idle");
    assert_eq!(outcome.value["harness"], "codex");
    let messages = outcome.value["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0], json!({ "role": "user", "text": "second question" }));
    assert_eq!(messages[1]["role"], "assistant");
    assert!(outcome.text.contains("second answer"), "{}", outcome.text);
}

#[test]
fn unknown_sessions_and_projects_from_the_engine_are_not_found() {
    let harness = Harness::new();
    harness.on_result("sessions.get", Err(CliError::failed("Session not found on this machine")));
    harness.on("projects.list", json!([]));
    let error = harness.run(&["sessions", "show", "zzz"]).unwrap_err();
    assert_eq!(error.kind, ErrorKind::NotFound, "{}", error.message);
}

#[test]
fn sessions_are_found_by_a_unique_id_prefix() {
    let harness = Harness::new();
    harness.on_result("sessions.get", Err(CliError::failed("Session not found on this machine")));
    harness.on("sessions.get", host_session("s1-long-id", "idle", 3));
    harness.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    harness.on(
        "sessions.list",
        json!([{ "id": "s1-long-id", "title": "Fix", "status": "idle" }, { "id": "s2-other", "title": "B", "status": "idle" }]),
    );
    let outcome = harness.run(&["sessions", "show", "s1-l"]).unwrap();
    assert_eq!(outcome.value["id"], "s1-long-id");
}

// ---------------------------------------------------------------- models

#[test]
fn models_list_calls_the_engine_with_optional_filters() {
    let harness = Harness::new();
    harness.on(
        "models.list",
        json!({
            "models": { "codex": [{ "id": "codex:a", "name": "Alpha", "harness": "codex", "nativeId": "a" }] },
            "errors": {}
        }),
    );
    harness.run(&["models", "list"]).unwrap();
    assert_eq!(harness.params("models.list"), [json!({})]);

    let scoped = Harness::new();
    scoped.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    scoped.on("models.list", json!({ "models": { "claude": [] }, "errors": {} }));
    scoped.run(&["models", "list", "--harness", "claude", "--project", "p1"]).unwrap();
    assert_eq!(
        scoped.params("models.list"),
        [json!({ "harness": "claude", "projectId": "p1" })]
    );
}

#[test]
fn models_list_text_shows_models_and_errors() {
    let harness = Harness::new();
    harness.on(
        "models.list",
        json!({
            "models": { "codex": [{ "id": "codex:x", "name": "X", "harness": "codex", "nativeId": "x" }] },
            "errors": { "claude": "not installed" }
        }),
    );
    let outcome = harness.run(&["models", "list"]).unwrap();
    assert!(outcome.text.contains("codex  codex:x  X"), "{}", outcome.text);
    assert!(outcome.text.contains("claude: unavailable: not installed"), "{}", outcome.text);
}

#[test]
fn models_list_exit_code_when_every_harness_fails() {
    let harness = Harness::new();
    harness.on(
        "models.list",
        json!({ "models": {}, "errors": { "codex": "offline" } }),
    );
    let outcome = harness.run(&["models", "list", "--harness", "codex"]).unwrap();
    assert_eq!(outcome.exit_code, 1);
    let (_, _, code) = render(false, Ok(outcome));
    assert_eq!(code, 1);

    let partial = Harness::new();
    partial.on(
        "models.list",
        json!({
            "models": { "codex": [{ "id": "codex:a", "name": "A", "harness": "codex", "nativeId": "a" }] },
            "errors": { "claude": "nope" }
        }),
    );
    let ok = partial.run(&["models", "list"]).unwrap();
    assert_eq!(ok.exit_code, 0);
}

// ---------------------------------------------------------------- settings

#[test]
fn settings_get_and_set_go_to_the_engine() {
    let harness = Harness::new();
    harness.on("settings.get", unset_settings());
    harness.on("settings.set", json!({ "key": "sessions.mode", "value": "auto" }));
    let all = harness.run(&["settings", "get"]).unwrap();
    assert_eq!(all.value, unset_settings());
    assert!(all.text.contains("sessions.harness"), "{}", all.text);
    harness.run(&["settings", "set", "sessions.mode", "auto"]).unwrap();
    harness.run(&["settings", "set", "sessions.mode", "--reset"]).unwrap();
    assert_eq!(
        harness.params("settings.set"),
        [json!({ "key": "sessions.mode", "value": "auto" }), json!({ "key": "sessions.mode", "value": null })]
    );
}

#[test]
fn settings_set_expands_home_in_the_parent_and_refuses_relative_paths() {
    let harness = Harness::new();
    harness.on("settings.set", json!({}));
    harness.run(&["settings", "set", "projects.parent", "~/code"]).unwrap();
    let expected: PathBuf = harness.home().join("code");
    assert_eq!(harness.params("settings.set")[0]["value"], expected.to_string_lossy().as_ref());
    let error = harness.run(&["settings", "set", "projects.parent", "rel/dir"]).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Usage);
}

fn turn_session(blocks: Value) -> Value {
    json!({ "revision": 9, "status": "idle", "session": { "id": "s1", "title": "t", "harness": "codex", "model": "m", "blocks": blocks } })
}

#[test]
fn wait_reports_a_failed_turn_instead_of_the_previous_reply() {
    let harness = Harness::new();
    harness.on("sessions.get", turn_session(json!([
        { "role": "user", "text": "first" },
        { "role": "assistant", "text": "old answer" }
    ])));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    harness.on(
        "sessions.get",
        turn_session(json!([
            { "role": "user", "text": "first" },
            { "role": "assistant", "text": "old answer" },
            { "id": "@sent", "role": "user", "text": "second" },
            { "role": "system", "text": "Provider exited", "notice": "error" }
        ])),
    );
    let error = harness.run(&["sessions", "send", "s1", "--prompt", "go", "--wait"]).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Failed);
    assert!(error.message.contains("Provider exited"), "{}", error.message);
    assert!(!error.message.contains("old answer"), "{}", error.message);
}

#[test]
fn settings_get_one_key_prints_that_key() {
    let harness = Harness::new();
    harness.on("settings.get", json!({ "key": "sessions.mode", "value": "full-access" }));
    let outcome = harness.run(&["settings", "get", "sessions.mode"]).unwrap();
    assert_eq!(outcome.text, "sessions.mode = full-access");
}

#[test]
fn a_leading_json_flag_is_a_cli_call() {
    assert!(is_cli_invocation(Some("--json")));
    assert!(!is_cli_invocation(Some("--flag")));
    let invocation = parsed(&["--json", "projects", "list"]);
    assert!(invocation.json);
}

#[test]
fn project_names_count_characters_not_bytes() {
    let name: String = "é".repeat(51);
    assert!(super::commands::validate_project_name_for_tests(&name).is_ok());
    assert!(super::commands::validate_project_name_for_tests(&"é".repeat(101)).is_err());
}

#[test]
fn a_flag_word_used_as_a_value_is_the_value() {
    let invocation = parsed(&["sessions", "send", "s1", "--prompt", "--help"]);
    match invocation.command {
        Command::SessionsSend { prompt, .. } => assert_eq!(prompt, "--help"),
        other => panic!("parsed as {other:?}"),
    }
}

#[test]
fn wait_reports_a_turn_that_failed_after_a_partial_reply() {
    let harness = Harness::new();
    harness.on("projects.list", json!([{ "id": "p1", "name": "demo", "cwd": "/a" }]));
    harness.on("settings.get", unset_settings());
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    harness.on("sessions.update", json!({}));
    harness.on(
        "sessions.get",
        turn_session(json!([
            { "id": "@sent", "role": "user", "text": "go" },
            { "role": "assistant", "text": "half" },
            { "role": "system", "text": "Provider exited", "notice": "error" }
        ])),
    );
    let error = harness
        .run(&["sessions", "start", "--project", "demo", "--prompt", "go", "--harness", "codex", "--model", "m", "--wait"])
        .unwrap_err();
    assert!(error.message.contains("Provider exited") && error.message.contains("half"), "{}", error.message);
}

#[test]
fn a_status_note_does_not_fail_the_wait() {
    let harness = Harness::new();
    harness.on("sessions.get", turn_session(json!([])));
    harness.on("sessions.get", turn_session(json!([
        { "id": "@sent", "role": "user", "text": "go" },
        { "role": "system", "text": "Restored the conversation" },
        { "role": "assistant", "text": "done" }
    ])));
    harness.on("commands.dispatch", json!({ "sessionId": "s1" }));
    let outcome = harness.run(&["sessions", "send", "s1", "--prompt", "more", "--wait"]).unwrap();
    assert_eq!(outcome.value["reply"], "done");
}

#[test]
fn the_home_folder_falls_back_to_userprofile_on_windows() {
    use std::ffi::OsString;
    let os = |text: &str| Some(OsString::from(text));
    assert_eq!(commands::home_from(os("/home/a"), os("C:/Users/a")), PathBuf::from("/home/a"));
    assert_eq!(commands::home_from(None, os("C:/Users/a")), PathBuf::from("C:/Users/a"));
    assert_eq!(commands::home_from(os(""), os("C:/Users/a")), PathBuf::from("C:/Users/a"));
    assert_eq!(commands::home_from(None, None), PathBuf::from("."));
}
