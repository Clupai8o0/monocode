# Elsewhere: contract (22 Dec 2026)

Spec: `monocode/.claude/plans/specs/port-elsewhere.md`. Old code to read for behaviour (do not copy wholesale):
`git show "mine:src-tauri/src/fork_external_sessions.rs"` and `git show "mine:src/fork/externalSessions/<file>"`.

Elsewhere lists agent sessions on the open project that MonoCode Next did not start, plus recent hand-overs,
and shows one session's transcript. Read-only: nothing drives, kills or messages a session.

## Rust: `src-tauri/src/elsewhere.rs` (tests in `src-tauri/src/elsewhere/tests.rs`)

Two async Tauri commands (run the work in `tauri::async_runtime::spawn_blocking`):

```rust
#[tauri::command]
pub async fn elsewhere_list(app: AppHandle, projects: Vec<ProjectRef>, only: Vec<String>, own_ids: Vec<String>)
    -> Result<ElsewhereList, String>;
#[tauri::command]
pub async fn elsewhere_read(app: AppHandle, projects: Vec<ProjectRef>, project_id: String, session_id: String,
    before: Option<u64>, limit: Option<u32>, own_ids: Vec<String>) -> Result<TranscriptPage, String>;
```

All shapes serialize camelCase, `Option`s skipped when None.

- `ProjectRef { project_id: String, cwd: String }`. `project_id` is the project's path as the app knows it.
- `ElsewhereList { sessions: Vec<ElsewhereSession>, took_ms: u64 }` (`tookMs`: wall time of the whole list).
- `ElsewhereSession { id, project_id, agent, account?, name?, cwd, branch?, state, started_at?, updated_at?,
  note?, handoff_path?, has_transcript }`
  - `agent`: `"claude" | "codex" | "opencode" | "dsh" | "kimi" | "grok" | "agy"`.
  - `account`: `"main" | "cx"` for Claude, `"main" | "plus" | "codex-3"` for Codex, absent otherwise.
  - `state`: `"running" | "idle" | "handed-over"`.
  - Times are ms since epoch. `handoff_path` is relative to the project folder (`.claude/handoff.md`).
  - `id` is the agent's session id, or `handoff:<rel>` for a handoff file alone.
- `TranscriptPage { turns: Vec<Turn>, before?: u64, handoff?: {path, text}, truncated?: bool, took_ms: u64 }`,
  `Turn { role: "user"|"assistant"|"tool", text, at? }`, turns oldest first.

### Environment (an `Env` struct so tests inject everything)
- **home**: env var `MONOCODE_ELSEWHERE_HOME` when set and non-empty (smoke and tests), else the real home.
- **client folders**: `clientFolders` from `<app data>/operator-policy.json` (missing or bad file = none) plus
  `<real home>/Documents/projects/upwork` always; also any `projects[path].client == true` entry. Compare
  canonical paths (`std::fs::canonicalize`, falling back to the given path).
- **process table**: one `ps -Ao pid=,ppid=,etime=,args=` per call.
- **own processes**: this process (`std::process::id()`) and any process whose args contain
  `<app data dir>/engine` (the app's background engine). A registry record whose pid descends (by ppid chain,
  max 64 hops) from one of these is MonoCode's own and is dropped. Also drop records whose session id is in
  `own_ids`.

### Registries (one JSON file per session; keep the newest `updatedAt` per pid, then per session id)
| Folder under home | agent | account |
|---|---|---|
| `.claude/sessions` | claude | main |
| `.claude-exec/sessions`, `.claude-cx/sessions` | claude | cx |
| `.codex/agent-sessions` | codex | main |
| `.codex-plus/agent-sessions` | codex | plus |
| `.codex-3/agent-sessions` | codex | codex-3 |
| `.local/state/opencode/agent-sessions` | opencode | |
| `.dsh/agent-sessions` | dsh | |
| `.kimi-code/agent-sessions` | kimi | |
| `.grok/agent-sessions` | grok | |
| `.gemini/agent-sessions` | agy | |

Record fields: `pid`, `sessionId`, `cwd` (required), `startedAt`, `procStart`, `name`, `status`
(`"idle"` → idle, anything else → running), `updatedAt`. Skip files listed as keys of
`<home>/.local/state/session-mirror.json` (copies the session mirror made into the other account), and records
with `"relay": true` or a `"machine"` field (copies of sessions on other machines).
Session ids: 8-64 chars of `[A-Za-z0-9_-]`, else skip.

**Live**: pid in the process table, and when `procStart` is a UTC date like `"Mon Dec 21 14:36:56 2026"`, the
process start (now - etime) is within 5 s of it and its args name an agent binary (basename `claude`, `codex`,
`opencode`, `dsh`, `kimi`, `grok`, `agy`, `node` running one of those, or `grok-macos-*`). `procStart` that is
all digits (Linux clock ticks): on macOS, treat as live when the pid exists.

### Projects
A session belongs to the project whose folder holds its `cwd` (deepest wins), else to the first project in the
same git repo. Git repo = the common dir found **without running git**: walk up from the folder to the first
`.git`; a directory is the common dir; a file holds `gitdir: <path>` and that dir's `commondir` file (relative
to it) gives the common dir. Cache by folder for the process lifetime.
**Wall**: a session whose canonical cwd is inside a client folder never matches a project that is not itself
inside a client folder (checked on canonical paths).

### Row details
- **branch**: read `HEAD` of the cwd's git dir (`ref: refs/heads/<b>` → `<b>`; detached → absent). No git.
- **note / branch fallback**: the latest `"event": "note"` per `session` in the last 7 days from
  `<common dir>/claude-claims-history.jsonl` (read only its last 1 MB). Live rows get `note`.
- **hand-overs**: a note session that is not live, whose latest note starts with "handed over" (any case),
  gives a `handed-over` row: `name` from the note (`"?"` = none), `cwd` = note's `worktree` or the project,
  `branch` from the note, `updated_at` = note time, `handoff_path` = the path after "handed over:" made
  relative to the project (`~/` = home; relative paths are against the worktree), only when it is a real
  `.claude/handoff*.md` file inside the project (canonical check, symlinks may not escape).
  Agent from the note's name suffix `-cxNN`/`-ocNN`/`-dsNN`/`-kmNN`/`-gkNN` (NN 2 hex/digits) → codex,
  opencode, dsh, kimi, grok; else claude.
- **handoff files**: every `<project>/.claude/handoff*.md` changed in the last 7 days that no hand-over row names
  → row `id = "handoff:<rel>"`, `name` = file name, `state = handed-over`, `has_transcript = false`.
- At most 20 hand-over rows per project, newest first; live rows first, newest `updated_at` first.
- `has_transcript`: Claude only, when `<home>/<account dir>/projects/<key>/<id>.jsonl` exists (`key` = cwd with
  every non-alphanumeric char replaced by `-`; fall back to scanning `projects/*/<id>.jsonl` across the
  `.claude`, `.claude-exec`, `.claude-cx` accounts, preferring the row's own account).
- `only`: rows only for these project ids, but sessions are matched against **all** `projects`.

### Read
- Re-run the list for that one project and find the row by id (so walls and own-session rules apply the same);
  unknown → `Err("Session not found")`.
- First page (`before` None) carries `handoff` (file text, first 64 KB) when the row has `handoff_path`.
- Claude transcript JSONL, read **backwards** from `before` (byte offset, or the end) in 512 KB chunks, max
  16 MB scanned, whole lines only, `limit` default 60, clamp 1..200 turns, page text max 200 KB. `before` in the
  answer = byte offset of the oldest line returned (absent at the start of the file).
- Line parsing as the old `parse_line`: skip `isSidechain`/`isMeta`; `user` text with `<system-reminder>`
  blocks removed and command/caveat/task-notification lines skipped; `assistant` text parts and
  `tool_use` as one `tool` line `"<name>: <first line of command|file_path|path|pattern|description|prompt>"`
  (200 chars); each turn max 4000 chars with `…`; `at` from `timestamp`.

### Speed
`elsewhere_list` under 200 ms with 50 registry files on disk (a test builds 50 and asserts it, release or
debug); `elsewhere_read` under 300 ms for a 5 MB transcript.

## TypeScript: `src/features/elsewhere/`
- `model/types.ts`: the shapes above.
- `data/elsewhereApi.ts`: `listElsewhere(projects, only, ownIds)`, `readElsewhere(...)` via `invoke`
  (`elsewhere_list`, `elsewhere_read`); argument names camelCase (`projectId`, `sessionId`, `ownIds`).
- `model/elsewhere.ts`: pure helpers: `agentLabel(row)` ("Claude · cx", "Codex · plus", "agy"), `ageLabel`,
  `sortRows`, `rowKey`.
- `model/useElsewhere.ts`: hook `useElsewhere(cwd, ownIds, enabled)`: list for `only=[cwd]`, projects from
  `knownProjectPaths()` (plus `cwd`), remote (`isRemoteProjectPath`) or `~` → no polling, empty. Polls with
  `powerTimer(run, 4000, "poll")`; while `document.hidden` no calls; on `visibilitychange` to visible it lists
  at once. One call in flight at a time. Keeps last good rows on error. Exposes `{rows, tookMs}`.
- `ui/ElsewhereGroup.tsx`: hidden when there are no rows. A section label "Elsewhere" (use the sidebar's own
  label look: small, muted) that folds (fold state in localStorage `monocode.elsewhereFolded`), then rows:
  state dot (running = green pulse via existing classes, idle = muted, handed over = none), name (or "Untitled"),
  secondary line `agentLabel · branch` or for hand-overs `Handed over · <age> · <handoff path>`. Data attributes:
  `data-elsewhere-group`, `data-elsewhere-row="<id>"`, `data-elsewhere-state`, `data-elsewhere-took-ms` on the group.
- `ui/ElsewhereTranscript.tsx`: `ModalPanel` size `lg`, title = row name, description = agent label + cwd.
  Handoff text first (pre-wrapped, monospace off), then turns (user right-ish bubble look as plain blocks,
  assistant plain, tool one muted line). Scroll to the top loads the next page (`before`), keeping the scroll
  position. No transcript → a line "No transcript for this agent yet." Read-only: no inputs. Attributes:
  `data-elsewhere-transcript`, `data-elsewhere-turn` per turn, `data-elsewhere-page-ms` (last page `tookMs`).
- Hook-up (Claude does it): one element in `src/app/shell/Sidebar.tsx` below the session list.

## Smoke: `tests/smoke/port-elsewhere.json`
Fake home inside the temp project (env `MONOCODE_ELSEWHERE_HOME={{project}}/.fakehome`; `scripts/smoke.mjs`
substitutes `{{project}}` in `env`). Helper `tests/smoke/elsewhere-fake.mjs` starts/stops a fake agent process
(a `claude`-named link to `/bin/sleep`), writes its registry record and a transcript, and seeds 50 records.
