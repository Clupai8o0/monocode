use super::*;
use serde_json::json;
use std::time::Duration;
use tempfile::TempDir;

const NOW: i64 = 1_793_176_523_000;
const MAIN: &str = ".claude/sessions";
const ID: &str = "session-001";

fn write(path: impl AsRef<Path>, data: impl AsRef<[u8]>) {
    let path = path.as_ref();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, data).unwrap();
    set_age(path, 0);
}

fn set_age(path: &Path, age: i64) {
    let time = UNIX_EPOCH + Duration::from_millis((NOW - age) as u64);
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

fn project(root: &Path) -> ProjectRef {
    let cwd = root.to_str().unwrap().to_owned();
    ProjectRef {
        project_id: cwd.clone(),
        cwd,
    }
}

struct Fixture {
    _temp: TempDir,
    env: Env,
    root: PathBuf,
    projects: Vec<ProjectRef>,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let root = home.join("my repo");
        write(root.join(".git/HEAD"), "ref: refs/heads/feature/one\n");
        Self {
            _temp: temp,
            env: Env {
                home,
                now: NOW,
                processes: HashMap::new(),
                own_pids: HashSet::from([999]),
                engine_marker: "/App Data/engine".into(),
                own_ids: HashSet::new(),
                clients: Vec::new(),
            },
            projects: vec![project(&root)],
            root,
        }
    }

    fn register(&mut self, dir: &str, pid: u32, id: &str, extra: Value) -> PathBuf {
        self.env.processes.entry(pid).or_insert(Process {
            parent: 1,
            start_ms: NOW - 65_000,
            args: "claude".into(),
        });
        let mut data =
            json!({"pid":pid, "sessionId":id, "cwd":self.root, "updatedAt":NOW + pid as i64});
        data.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let path = self.env.home.join(dir).join(format!("{pid}-{id}.json"));
        write(&path, data.to_string());
        path
    }

    fn notes(&self, notes: &[Value]) {
        let history: String = notes.iter().map(|v| format!("{v}\n")).collect();
        write(self.root.join(".git/claude-claims-history.jsonl"), history);
    }

    fn handoff(&self, rel: &str, age: i64) {
        let path = self.root.join(rel);
        write(&path, "handoff contents");
        set_age(&path, age);
    }

    fn transcript(&self, body: &str) {
        write(
            self.env
                .home
                .join(format!(".claude/projects/other/{ID}.jsonl")),
            body,
        );
    }

    fn rows(&self) -> Vec<ElsewhereSession> {
        list(
            &self.env,
            &self.projects,
            &[self.projects[0].project_id.clone()],
        )
    }

    fn page(
        &self,
        id: &str,
        before: Option<u64>,
        limit: Option<u32>,
    ) -> Result<TranscriptPage, String> {
        read(
            &self.env,
            &self.projects,
            &self.projects[0].project_id,
            id,
            before,
            limit,
        )
    }
}

fn note(id: &str, age: i64, text: &str) -> Value {
    json!({"event":"note", "session":id, "at": (NOW-age) as f64 / 1000.0, "text":text, "branch":"from-note", "name":"?"})
}

fn user(message: &str) -> String {
    format!(
        "{}\n",
        json!({"type":"user", "message":{"content":message}})
    )
}

#[test]
fn every_registry_account_and_wire_shape() {
    let mut f = Fixture::new();
    let cases = [
        (MAIN, "claude", Some("main")),
        (".claude-exec/sessions", "claude", Some("cx")),
        (".claude-cx/sessions", "claude", Some("cx")),
        (".codex/agent-sessions", "codex", Some("main")),
        (".codex-plus/agent-sessions", "codex", Some("plus")),
        (".codex-3/agent-sessions", "codex", Some("codex-3")),
        (".local/state/opencode/agent-sessions", "opencode", None),
        (".dsh/agent-sessions", "dsh", None),
        (".kimi-code/agent-sessions", "kimi", None),
        (".grok/agent-sessions", "grok", None),
        (".gemini/agent-sessions", "agy", None),
    ];
    for (i, (dir, _, _)) in cases.iter().enumerate() {
        f.register(
            dir,
            10 + i as u32,
            &format!("agent_{i:02}"),
            json!({"status":"idle", "startedAt":123, "name":"my name"}),
        );
    }
    let rows = f.rows();
    assert_eq!(rows.len(), cases.len());
    for (row, (_, agent, account)) in rows.iter().zip(cases.into_iter().rev()) {
        assert_eq!((row.agent, row.account), (agent, account));
    }
    let row = serde_json::to_value(&rows[0]).unwrap();
    assert_eq!(
        row,
        json!({"id":"agent_10", "projectId":f.root, "agent":"agy", "name":"my name",
        "cwd":f.root, "branch":"feature/one", "state":"idle", "startedAt":123, "updatedAt":NOW+20, "hasTranscript":false})
    );
}

#[test]
fn excludes_mirrors_relays_and_bad_ids_then_deduplicates_across_accounts() {
    let mut f = Fixture::new();
    let copy = f.register(MAIN, 10, "mirrored", json!({}));
    write(
        f.env.home.join(".local/state/session-mirror.json"),
        json!({(copy.to_str().unwrap()):true}).to_string(),
    );
    f.register(MAIN, 11, "relay-id", json!({"relay":true}));
    f.register(MAIN, 12, "machine-id", json!({"machine":null}));
    f.register(MAIN, 13, "short", json!({}));
    f.register(MAIN, 14, "dots.invalid", json!({}));
    f.register(MAIN, 15, &"a".repeat(65), json!({}));
    f.register(MAIN, 16, "older-pid", json!({"updatedAt":1}));
    f.register(".codex/agent-sessions", 16, ID, json!({"updatedAt":2}));
    f.register(".codex-plus/agent-sessions", 17, ID, json!({"updatedAt":3}));
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].id.as_str(), rows[0].account, rows[0].updated_at),
        (ID, Some("plus"), Some(3))
    );
}

#[test]
fn ps_liveness_checks_start_and_executable() {
    assert_eq!(proc_start("Wed Oct 28 08:34:18 2026"), Some(NOW - 65_000));
    assert_eq!(
        proc_start("Mon Dec  7 12:46:20 2026"),
        proc_start("Mon Dec 7 12:46:20 2026")
    );
    assert!(proc_start("Mon Dec 7 12:46:20 2026").is_some());
    let mut f = Fixture::new();
    for pid in 10..=15 {
        f.register(
            MAIN,
            pid,
            &format!("session-{pid}"),
            json!({"procStart":"Wed Oct 28 08:34:18 2026"}),
        );
    }
    f.register(MAIN, 16, "session-16", json!({"procStart":"1234"}));
    f.env.processes = parse_ps(
        " 10   1  01:05 /bin/sh -c claude\n11 1 00:59 claude\n12 1 01:10 /usr/bin/node /bin/codex --flag\n\
        13 1 01:05 grok-macos-arm64 start\n14 1 01:05 /usr/bin/agy\n16 1 2-01:00:00 other", NOW);
    assert_eq!(f.env.processes[&16].start_ms, NOW - 176_400_000);
    assert_eq!(
        f.rows().iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        ["session-16", "session-14", "session-13", "session-12"]
    );
    assert!(!agent_args("node other.js --agent claude"));
    assert!(!agent_args("claudette"));
    let spaced = f.root.join("Agent Tools/bin");
    write(spaced.join("claude"), "");
    write(spaced.join("codex"), "");
    write(spaced.join("node"), "");
    let at = |name: &str| spaced.join(name).display().to_string();
    assert!(agent_args(&format!("{} --resume", at("claude"))));
    assert!(agent_args(&format!("{} --flag {}", at("node"), at("codex"))));
    assert!(agent_args(&format!("node {} x", at("codex"))));
    assert!(!agent_args(&format!("{} claude", at("other"))));
    assert!(!agent_args("other /tmp/claude"));
    assert!(agent_args("node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume"));
    assert!(!agent_args("node /x/script.js /tmp/claude"));
}

#[test]
fn own_ancestors_engine_and_ids_never_reappear_as_notes_or_reads() {
    let mut f = Fixture::new();
    for pid in 10..=13 {
        f.register(MAIN, pid, &format!("session-{pid}"), json!({}));
    }
    f.env.processes = parse_ps(
        "10 20 01:00 claude\n20 999 02:00 shell\n11 21 00:10 agy\n21 22 01:00 sh\n\
        22 1 01:05 /App Data/engine run\n12 1 01:05 codex\n13 1 01:05 claude",
        NOW,
    );
    f.env.own_ids.insert("session-12".into());
    f.notes(&[
        note("session-10", 0, "handed over"),
        note("session-12", 0, "handed over"),
    ]);
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "session-13");
    for id in ["session-10", "session-11", "session-12", "no-such-id"] {
        assert_eq!(
            f.page(id, None, None).err().as_deref(),
            Some("Session not found")
        );
    }
}

#[test]
fn deepest_project_wins_before_only_and_worktree_reads_its_own_head() {
    let mut f = Fixture::new();
    let nested = f.root.join("nested");
    fs::create_dir_all(nested.join("src")).unwrap();
    f.projects.push(project(&nested));
    f.register(MAIN, 10, "nested-id", json!({"cwd":nested.join("src")}));
    assert!(f.rows().is_empty());
    let wt = f.env.home.join("sibling");
    write(
        wt.join(".git"),
        "gitdir: ../my repo/.git/worktrees/sibling\n",
    );
    write(f.root.join(".git/worktrees/sibling/commondir"), "../..\n");
    write(
        f.root.join(".git/worktrees/sibling/HEAD"),
        "ref: refs/heads/sibling\n",
    );
    f.register(MAIN, 11, "relative-wt", json!({"cwd":wt}));
    f.notes(&[note("relative-wt", 12, "working")]);
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].branch.as_deref(), Some("sibling"));
    assert_eq!(rows[0].note.as_deref(), Some("working"));
    let both = list(
        &f.env,
        &f.projects,
        &f.projects
            .iter()
            .map(|p| p.project_id.clone())
            .collect::<Vec<_>>(),
    );
    assert_eq!(both[1].project_id, f.projects[1].project_id);
    assert_eq!(both[1].branch.as_deref(), Some("feature/one"));
    write(f.root.join(".git/worktrees/sibling/HEAD"), "deadbeef\n");
    assert_eq!(f.rows()[0].branch.as_deref(), Some("from-note"));
    f.notes(&[]);
    assert!(f.rows()[0].branch.is_none());
}

#[test]
fn client_policy_blocks_parent_including_history_and_reads_but_allows_client() {
    let mut f = Fixture::new();
    let client = f.root.join("client");
    fs::create_dir_all(&client).unwrap();
    let policy = json!({"projects":{(client.to_str().unwrap()):{"client":true}}, "clientFolders":[f.root.join("clients")]});
    f.env.clients = client_folders(&f.env.home, &policy);
    assert!(f
        .env
        .client(&f.env.home.join("Documents/projects/upwork/a")));
    assert!(f.env.client(&f.root.join("clients/b")));
    let mut old = note("old-client", 1, "handed over");
    old["worktree"] = json!(client);
    f.notes(&[old]);
    #[cfg(unix)]
    let alias = {
        let link = f.root.join("alias");
        std::os::unix::fs::symlink(&client, &link).unwrap();
        link
    };
    #[cfg(not(unix))]
    let alias = client.clone();
    f.register(MAIN, 10, ID, json!({"cwd":alias}));
    f.transcript(&user("private"));
    assert!(f.rows().is_empty());
    assert_eq!(
        f.page(ID, None, None).err().as_deref(),
        Some("Session not found")
    );
    f.projects.insert(0, project(&client));
    assert_eq!(f.rows().len(), 2);
    assert_eq!(f.page(ID, None, None).unwrap().turns[0].text, "private");
}

#[test]
fn note_written_in_a_client_worktree_stays_off_a_live_row_elsewhere() {
    let mut f = Fixture::new();
    let client = f.root.join("clients/acme");
    fs::create_dir_all(&client).unwrap();
    f.env.clients = vec![f.root.join("clients")];
    let mut secret = note(ID, 5, "client secret");
    secret["worktree"] = json!(client);
    f.notes(&[secret]);
    f.register(MAIN, 10, ID, json!({}));
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].note, None);
}

#[test]
fn latest_notes_week_window_relative_and_home_paths() {
    let mut f = Fixture::new();
    f.register(MAIN, 10, ID, json!({}));
    let rel = "nested/.claude/handoff one.md";
    f.handoff(rel, 100);
    f.handoff(".claude/handoff.md", 100);
    f.handoff(".claude/handoff-old.md", WEEK_MS + 1);
    f.handoff(".claude/other.md", 1);
    let mut relative = note("relative-1", 5, "HANDED OVER: .claude/handoff one.md");
    relative["name"] = json!("repo-cx4d");
    relative["worktree"] = json!(f.root.join("nested"));
    f.notes(&[
        note(ID, 20, "newest"),
        note(ID, 21, "older"),
        note("obsolete", 20, "handed over"),
        note("obsolete", 10, "resumed"),
        note("too-old-1", WEEK_MS + 1, "handed over"),
        relative,
        note(
            "home-file",
            WEEK_MS,
            "handed over: ~/my repo/.claude/handoff.md",
        ),
    ]);
    let rows = f.rows();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].note.as_deref(), Some("newest"));
    assert_eq!(rows[0].state, "running");
    assert_eq!(rows[1].agent, "codex");
    assert_eq!(rows[1].branch.as_deref(), Some("from-note"));
    assert_eq!(rows[1].handoff_path.as_deref(), Some(rel));
    assert_eq!(rows[1].updated_at, Some(NOW - 5));
    assert_eq!(rows[2].name, None);
    assert_eq!(rows[2].handoff_path.as_deref(), Some(".claude/handoff.md"));
    let handoff = f.page("relative-1", None, None).unwrap().handoff.unwrap();
    assert_eq!(handoff.path, rel);
    assert_eq!(handoff.text, "handoff contents");
    assert!(f
        .page("relative-1", Some(0), None)
        .unwrap()
        .handoff
        .is_none());
    for (suffix, agent) in [
        ("oc01", "opencode"),
        ("ds99", "dsh"),
        ("kmaf", "kimi"),
        ("gkFF", "grok"),
        ("cx1", "claude"),
    ] {
        assert_eq!(note_agent(Some(&format!("x-{suffix}"))), agent);
    }
}

#[test]
fn history_is_bounded_and_only_note_events_count() {
    let f = Fixture::new();
    let mut other = note("not-note", 0, "handed over");
    other["event"] = json!("release");
    f.notes(&[
        note("outside-tail", 0, "handed over"),
        json!({"padding":"x".repeat(1024 * 1024)}),
        other,
        note("inside-tail", 10, "handed over"),
    ]);
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "inside-tail");
}

#[test]
fn standalone_handoff_age_and_read_limit() {
    let f = Fixture::new();
    let rel = ".claude/handoff-more.md";
    f.handoff(".claude/handoff-old.md", WEEK_MS + 1);
    f.handoff(rel, WEEK_MS);
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, format!("handoff:{rel}"));
    assert_eq!(rows[0].name.as_deref(), Some("handoff-more.md"));
    assert!(!rows[0].has_transcript);
    write(f.root.join(rel), "a".repeat(70 * 1024));
    let page = f.page(&rows[0].id, None, None).unwrap();
    assert_eq!(page.handoff.unwrap().text.len(), 64 * 1024);
    assert!(page.turns.is_empty());
}

#[cfg(unix)]
#[test]
fn symlink_escape_is_never_listed_or_read() {
    let f = Fixture::new();
    let external = f.env.home.join("other/.claude/handoff.md");
    write(&external, "outside");
    fs::create_dir(f.root.join(".claude")).unwrap();
    std::os::unix::fs::symlink(external, f.root.join(".claude/handoff.md")).unwrap();
    f.notes(&[note(ID, 1, "handed over: .claude/handoff.md")]);
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].handoff_path, None);
    assert!(f.page(ID, None, None).unwrap().handoff.is_none());
    assert!(f.page("handoff:.claude/handoff.md", None, None).is_err());
}

#[test]
fn twenty_newest_handovers_per_project_after_live_sessions() {
    let mut f = Fixture::new();
    let second = f.env.home.join("another");
    fs::create_dir_all(second.join(".git")).unwrap();
    f.projects.push(project(&second));
    f.register(MAIN, 11, ID, json!({"updatedAt":1}));
    f.notes(
        &(0..25)
            .map(|i| note(&format!("handed-{i}"), i * 1000, "handed over"))
            .collect::<Vec<_>>(),
    );
    for i in 0..21 {
        write(second.join(format!(".claude/handoff-{i}.md")), "text");
    }
    let only = f
        .projects
        .iter()
        .map(|p| p.project_id.clone())
        .collect::<Vec<_>>();
    let rows = list(&f.env, &f.projects, &only);
    assert_eq!(rows.len(), 41);
    assert_eq!(rows[0].id, ID);
    assert!(rows[1..]
        .windows(2)
        .all(|w| w[0].updated_at >= w[1].updated_at));
    assert_eq!(rows.last().unwrap().id, "handed-19");
}

#[test]
fn claude_fallback_prefers_own_account_and_codex_has_no_transcript() {
    let mut f = Fixture::new();
    f.register(".claude-exec/sessions", 10, ID, json!({}));
    f.transcript(&user("main"));
    assert_eq!(f.page(ID, None, None).unwrap().turns[0].text, "main");
    write(
        f.env
            .home
            .join(format!(".claude-cx/projects/different/{ID}.jsonl")),
        user("cx"),
    );
    assert_eq!(f.page(ID, None, None).unwrap().turns[0].text, "cx");
    let key = f
        .root
        .to_str()
        .unwrap()
        .replace(|c: char| !c.is_ascii_alphanumeric(), "-");
    let direct = f
        .env
        .home
        .join(format!(".claude-exec/projects/{key}/{ID}.jsonl"));
    write(direct, user("direct"));
    assert_eq!(f.page(ID, None, None).unwrap().turns[0].text, "direct");
    f.register(".codex/agent-sessions", 11, ID, json!({}));
    assert!(!f.rows()[0].has_transcript);
    assert!(f.page(ID, None, None).unwrap().turns.is_empty());
}

#[test]
fn reminders_metadata_and_tool_summaries() {
    let mut f = Fixture::new();
    f.register(MAIN, 10, ID, json!({}));
    let mut data = String::from("bad json\n");
    for value in [
        json!({"type":"user","isMeta":true,"message":{"content":"ignore"}}),
        json!({"type":"user","isSidechain":true,"message":{"content":"ignore"}}),
        json!({"type":"user","timestamp":"2026-10-28T08:00:00.123Z","message":{"content":[
            {"type":"text","text":"hi<system-reminder>private</system-reminder> there"},
            {"type":"tool_result","content":"omit"},{"type":"text","text":"more<system-reminder>hidden"}]}}),
        json!({"type":"assistant","message":{"content":[
            {"type":"thinking","text":"omit"},{"type":"text","text":"Done."},
            {"type":"tool_use","name":"Bash","input":{"command":"echo hi\nnext","description":"fallback"}},
            {"type":"tool_use","name":"Read","input":{"file_path":"a/b"}},
            {"type":"tool_use","name":"Task","input":{"prompt":"o".repeat(250)}}]}}),
    ] {
        data.push_str(&format!("{value}\n"));
    }
    for tag in [
        "local-command-stdout",
        "local-command-caveat",
        "command-name",
        "command-message",
        "command-args",
        "task-notification",
    ] {
        data.push_str(&user(&format!("<{tag}>omit")));
    }
    f.transcript(&data);
    let turns = f.page(ID, None, None).unwrap().turns;
    assert_eq!(turns.len(), 5);
    assert_eq!(turns[0].text, "hi there\nmore");
    assert_eq!(turns[0].at, Some(1_793_174_400_123));
    assert_eq!(turns[1].text, "Done.");
    assert_eq!(turns[2].role, "tool");
    assert_eq!(turns[2].text, "Bash: echo hi");
    assert_eq!(turns[3].text, "Read: a/b");
    assert_eq!(turns[4].text.chars().count(), 200);
    assert!(turns[4].text.ends_with('…'));
}

#[test]
fn default_pages_walk_back_by_byte_offset_without_gaps() {
    let mut f = Fixture::new();
    f.register(MAIN, 10, ID, json!({}));
    let mut data = String::new();
    let mut offsets = Vec::new();
    for i in 0..241 {
        offsets.push(data.len() as u64);
        data.push_str(&user(&format!("turn-{i} 🙂")));
        data.push_str(&format!(
            "{}\n",
            json!({"type":"ignored","body":"x".repeat(10000)})
        ));
    }
    f.transcript(data.trim_end());
    let mut before = None;
    let mut end = 241usize;
    loop {
        let page = f.page(ID, before, None).unwrap();
        let start = end.saturating_sub(60);
        assert_eq!(page.turns.len(), end - start);
        for (turn, i) in page.turns.iter().zip(start..end) {
            assert_eq!(turn.text, format!("turn-{i} 🙂"));
        }
        if start == 0 {
            assert_eq!(page.before, None);
            break;
        }
        assert_eq!(page.before, Some(offsets[start]));
        before = page.before;
        end = start;
    }
    assert_eq!(f.page(ID, None, Some(0)).unwrap().turns.len(), 1);
    assert_eq!(f.page(ID, None, Some(999)).unwrap().turns.len(), 200);
}

#[test]
fn page_cap_whole_assistant_lines_and_long_unicode_turn() {
    let mut f = Fixture::new();
    f.register(MAIN, 10, ID, json!({}));
    let group = format!(
        "{}\n",
        json!({"type":"assistant","message":{"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}})
    );
    f.transcript(&group.repeat(2));
    let page = f.page(ID, None, Some(3)).unwrap();
    assert_eq!(page.turns.len(), 2);
    assert_eq!(page.before, Some(group.len() as u64));
    assert_eq!(f.page(ID, page.before, Some(3)).unwrap().turns.len(), 2);
    // A record is kept whole even when it holds more turns than the page limit.
    let page = f.page(ID, None, Some(1)).unwrap();
    assert_eq!(page.turns.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    assert_eq!(page.truncated, None);
    f.transcript(&user(&"x".repeat(4000)).repeat(60));
    let page = f.page(ID, None, None).unwrap();
    assert_eq!(page.turns.len(), 200 * 1024 / 4000);
    assert_eq!(
        f.page(ID, page.before, None).unwrap().turns.len(),
        60 - page.turns.len()
    );
    f.transcript(&(user("first") + &user(&"界".repeat(CHUNK))));
    let page = f.page(ID, None, None).unwrap();
    assert_eq!(page.turns[0].text, "first");
    assert_eq!(page.turns[1].text.chars().count(), 4000);
    assert!(page.turns[1].text.ends_with('…'));
    assert_eq!(page.truncated, Some(true));
    assert_eq!(page.before, None);
}

#[test]
fn scan_limit_still_makes_progress_over_an_oversize_line() {
    let mut f = Fixture::new();
    f.register(MAIN, 10, ID, json!({}));
    f.transcript(&(user("first") + &"x".repeat(SCAN_MAX + 100) + "\n" + &user("last")));
    let last = f.page(ID, None, None).unwrap();
    assert_eq!(last.turns[0].text, "last");
    let cut = f.page(ID, last.before, None).unwrap();
    assert_eq!(cut.truncated, Some(true));
    assert_eq!(cut.before.unwrap(), last.before.unwrap() - SCAN_MAX as u64);
    let first = f.page(ID, cut.before, None).unwrap();
    assert_eq!(first.turns[0].text, "first");
    assert!(first.before.is_none());
}

#[test]
fn a_line_crossing_the_scan_limit_is_read_on_the_next_page() {
    let mut f = Fixture::new();
    f.register(MAIN, 10, ID, json!({}));
    let ignored = format!("{}\n", json!({"type":"ignored","body":"y".repeat(SCAN_MAX - 1000)}));
    let crossing = user(&format!("crossing {}", "z".repeat(3000)));
    f.transcript(&(user("first") + &crossing + &ignored + &user("last")));
    let last = f.page(ID, None, None).unwrap();
    assert_eq!(last.turns[0].text, "last");
    let empty = f.page(ID, last.before, None).unwrap();
    assert!(empty.turns.is_empty());
    let next = f.page(ID, empty.before, None).unwrap();
    assert!(next.turns.iter().any(|t| t.text.starts_with("crossing")));
    assert_eq!(next.turns[0].text, "first");
}

#[test]
fn git_without_commondir_and_a_removed_worktree_keep_their_rows() {
    let mut f = Fixture::new();
    let sub = f.root.join("sub");
    write(sub.join(".git"), "gitdir: ../.git/modules/sub\n");
    write(f.root.join(".git/modules/sub/HEAD"), "ref: refs/heads/sub-branch\n");
    f.projects = vec![project(&sub)];
    f.register(MAIN, 10, ID, json!({"cwd":sub}));
    assert_eq!(f.rows()[0].branch.as_deref(), Some("sub-branch"));

    let mut f = Fixture::new();
    let mut gone = note("gone-worktree-1", 5, "handed over");
    gone["worktree"] = json!(f.root.parent().unwrap().join("removed-wt"));
    f.notes(&[gone]);
    let rows = f.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].state, "handed-over");
}

#[test]
fn transcript_search_skips_client_folders() {
    let mut f = Fixture::new();
    f.env.clients = vec![PathBuf::from("/x/acme")];
    f.register(MAIN, 10, ID, json!({}));
    let mut lookalike = f.rows().remove(0);
    lookalike.cwd = "/x/acme-sub".into();
    write(f.env.home.join(format!(".claude/projects/-x-acme-sub/{ID}.jsonl")), user("private"));
    assert!(find_transcript(&f.env, &lookalike, &["-x-acme".into()], false).is_none());
    assert!(!f.rows()[0].has_transcript);
    f.transcript(&user("fine"));
    assert!(f.rows()[0].has_transcript);
}

#[test]
fn transcript_wall_checks_resolved_path_and_recorded_cwd() {
    let mut f = Fixture::new();
    let client = f.root.join("clients/acme");
    fs::create_dir_all(&client).unwrap();
    f.env.clients = vec![f.root.join("clients")];
    f.register(MAIN, 10, ID, json!({}));
    // Started in the client folder, resumed outside it.
    let line = json!({"type":"user","cwd":client,"message":{"content":"private"}});
    f.transcript(&format!("{line}\n"));
    assert!(!f.rows()[0].has_transcript);
    // Moved into the client folder after the first 64 KB: listed, but never read.
    let filler = user(&"f".repeat(70 * 1024));
    f.transcript(&format!("{}{filler}{line}\n", user("start")));
    assert!(f.rows()[0].has_transcript);
    assert_eq!(f.page(ID, None, None).err().as_deref(), Some("Session not found"));
    f.transcript(&format!("{}{filler}", user("start")));
    assert!(f.page(ID, None, None).is_ok());
    // A symlink out of the projects folder is refused even without a client cwd.
    let outside = f.root.join("outside.jsonl");
    write(&outside, user("outside"));
    let link = f.env.home.join(format!(".claude/projects/other/{ID}.jsonl"));
    fs::remove_file(&link).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(unix)]
    assert!(!f.rows()[0].has_transcript);
}

#[test]
fn shared_history_shows_under_the_first_known_project_only() {
    let mut f = Fixture::new();
    let sibling = f.root.parent().unwrap().join("sibling");
    write(sibling.join(".git"), format!("gitdir: {}\n", f.root.join(".git/worktrees/s").display()));
    write(f.root.join(".git/worktrees/s/commondir"), "../..\n");
    write(f.root.join(".git/worktrees/s/HEAD"), "ref: refs/heads/s\n");
    f.notes(&[note("shared-note-1", 5, "handed over")]);
    assert_eq!(f.rows().len(), 1);
    f.projects.push(project(&sibling));
    let asked_sibling = list(&f.env, &f.projects, &[f.projects[1].project_id.clone()]);
    assert!(asked_sibling.is_empty());
}

#[test]
fn history_tail_that_starts_on_a_line_keeps_that_line() {
    let f = Fixture::new();
    let first = format!("{}\n", note("tail-first-1", 5, "handed over"));
    let filler = format!("{}\n", json!({"event":"other","pad":"p".repeat(1000)}));
    let mut rest = first.clone();
    while rest.len() + filler.len() <= 1024 * 1024 {
        rest.push_str(&filler);
    }
    let pad = 1024 * 1024 - rest.len();
    rest.push_str(&format!("{}\n", "q".repeat(pad - 1)));
    assert_eq!(rest.len(), 1024 * 1024);
    let head = format!("{}\n", json!({"event":"other"}));
    write(f.root.join(".git/claude-claims-history.jsonl"), head + &rest);
    assert!(f.rows().iter().any(|r| r.id == "tail-first-1"));
}

#[test]
fn client_folder_names_block_only_themselves_and_lookalikes() {
    assert!(same_or_inside("-work-acme", "-work-acme"));
    assert!(same_or_inside("-work-acme-x", "-work-acme"));
    assert!(!same_or_inside("-work-acme2", "-work-acme"));
}

#[test]
fn removed_worktree_of_another_known_project_stays_with_it() {
    let mut f = Fixture::new();
    let other = f.root.parent().unwrap().join("removed-project");
    f.projects.push(project(&other));
    let mut gone = note("gone-worktree-2", 5, "handed over");
    gone["worktree"] = json!(other.join("sub"));
    f.notes(&[gone]);
    assert!(f.rows().is_empty());
}

#[test]
fn fifty_files_and_five_megabytes_fit_the_time_budgets() {
    let mut f = Fixture::new();
    for pid in 10..60 {
        f.register(MAIN, pid, &format!("session-{pid}"), json!({}));
    }
    let line = user(&"x".repeat(1024));
    let body = line.repeat((5 * 1024 * 1024usize).div_ceil(line.len()));
    write(
        f.env.home.join(".claude/projects/other/session-10.jsonl"),
        body,
    );
    let start = Instant::now();
    let rows = f.rows();
    let list_time = start.elapsed();
    assert_eq!(rows.len(), 50);
    let start = Instant::now();
    let page = f.page("session-10", None, None).unwrap();
    let read_time = start.elapsed();
    eprintln!("50 files {list_time:?}, 5 MiB first page {read_time:?}");
    assert_eq!(page.turns.len(), 60);
    assert!(list_time < Duration::from_millis(200), "{list_time:?}");
    assert!(read_time < Duration::from_millis(300), "{read_time:?}");
}
