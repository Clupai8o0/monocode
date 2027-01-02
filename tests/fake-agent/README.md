# Fake coding agents

Deterministic, offline fakes for Claude stream-JSON, Codex app-server and
the ACP protocols used by Antigravity, Grok Build and Cursor. They use Node 20+
with no package dependencies.

## Use in Clupiler

In Settings → Providers, set the provider's **CLI path** to the absolute path of
`tests/fake-agent/fake-claude.mjs` or `tests/fake-agent/fake-codex.mjs`, save, and
restart Clupiler (binary paths are read at startup). Start a fresh conversation
with that provider. The scripts are executable and accept the app's CLI arguments.
Node must be on the app process's `PATH` for the `/usr/bin/env node` shebang.

Send `[[fake:tool secs=240]]` to exercise a four-minute tool, or choose any scenario
below. There is no three-minute cutoff. Restore the original CLI path and restart
when finished. No app source changes are needed.

Environment options must be inherited by the app process. To set them with a GUI
launch, configure a small executable wrapper as the CLI path, for example:

```sh
#!/bin/sh
export FAKE_AGENT_HOME=/tmp/monocode-fake-sessions
export FAKE_AGENT_LOG=/tmp/monocode-fake-claude.jsonl
export FAKE_AGENT_SPEED=1
exec /absolute/path/tests/fake-agent/fake-claude.mjs "$@"
```

Use a separate log for Codex. Create the log's parent directory first.

## Scenarios

The first `[[fake:NAME key=value ...]]` token anywhere in the user's text wins;
otherwise `FAKE_AGENT_SCENARIO`, otherwise `reply`. Environment values accept
either `tool secs=2` or the full `[[fake:tool secs=2]]` form. Options can be quoted:
`[[fake:edit path="nested/a file.txt"]]`. `secs` accepts any finite, non-negative
number. Unknown scenarios or invalid durations fail explicitly.
Quoted options support `[ ]`, individual `]` characters, backticks and URLs;
`]]` ends the scenario token even inside quotes and cannot appear in option text.

| Scenario     | Options and behavior                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reply`      | Short streamed Markdown reply in about one second, followed by usage and turn completion.                                                                                                              |
| `long`       | `secs=20`: streams numbered text deltas for this duration.                                                                                                                                             |
| `memory` | `[[fake:memory mb=200 secs=60]]` says “Holding 200 MB” and holds real memory in the agent until stopped or the time runs out (default 30 seconds). Add `grow=10` to reach the target in equal steps over 10 seconds before the hold. A finished turn says “Memory released”. `mb` is required. Both `mb` and `grow` must be above 0 and at most 4096. One MB is 1,048,576 bytes. Naming prompts skip this scenario. |
| `say`        | `text="exact reply"`: streams only this text, with `\n` converted to a newline, then completes (Claude and Codex). |
| `plan`       | **Codex only**, `text="1. Do it"`: completes a plan item with this text, which the app shows as a plan card with Build. |
| `tool`       | `secs=1`: one simulated `Bash` / `commandExecution` tool, output, then a reply; any duration is allowed.                                                                                               |
| `edit`       | `path=fake-agent.txt`: one `Write` / `fileChange` tool; creates parent directories and writes `Written by fake-agent.\n` relative to the child process's cwd.                                          |
| `shell-write` | `path=x.txt text="hello" mode=755`: shown as a `Bash` / `commandExecution` tool (`printf ... > x.txt`) and really writes the file through a child `/bin/sh -c` in the agent cwd; no edit event. `text` defaults to `Written by shell.\n` (`\n` becomes a newline); `mode` (octal) is optional. |
| `shell-rm`   | `path=x.txt`: shown as a shell tool and really runs `rm -f` on the path through `/bin/sh -c`. Paths are single-quote escaped. |
| `pr-create`  | Shown as a `Bash` / `commandExecution` tool whose command is `gh pr create --fill`. Runs `$MONOCODE_FAKE_AGENTS/gh pr create --fill` by absolute path (no shell and no `PATH` lookup); the tool output is what that command printed, then the reply is `Opened the pull request.`. If `MONOCODE_FAKE_AGENTS` is unset or that folder has no `gh` file, nothing runs, the tool output is `fake gh not available`, and the reply is `No pull request opened.`. Skipped inside `Do not call tools.` prompts. |
| `app`        | `action=sessions.list json='{}'`, optional `project=`, or `to=other prompt="..."`: finds ``Run `<cli> --help` `` in the received text (else replies `App CLI note missing.`), shows and runs `<cli> <action> --json '<json>'` through `/bin/sh -c` (20 s timeout, environment untouched, never printed). `to=other` lists sessions, picks the first not `MONOCODE_SESSION_ID` (or not busy), then sends; none: `No other session.`. Replies `App CLI <action> exit <code>` plus output in a fenced block. Skipped inside `Do not call tools.` prompts. `repeat=N` (max 10) runs the action N times in one turn, with `%n%` in the JSON replaced by 1..N; `<<fake:...>>` in the JSON becomes `[[fake:...]]` so a started session gets its own scenario. |
| `approval`   | Requests shell permission; allow runs the simulated tool, deny reports denial. Full access skips the request unless `ask=always`.                                                                                          |
| `question`   | Asks “Which color?” with Red/Blue options; quotes the selected or custom answer. Skipped answers become `"skipped"`.                                                                                   |
| `slow-start` | `secs=8`: with the environment selector, delays **all initialization output**. A message token delays that turn's first output; it cannot retroactively delay an initialization that already happened. |
| `crash`      | Streams `Before crash.`, writes `fake-agent: scripted crash` to stderr, exits 1.                                                                                                                       |
| `hang`       | Starts a turn and streams one text delta, then waits indefinitely for interruption.                                                                                                                    |
| `background` | **Claude only**, `secs=5`: starts a background Bash tool and ends the foreground turn, then reports completion and starts a separate `Job finished.` wake turn after this delay; the job survives interrupt. `wake=hang` keeps that turn open until it is interrupted, `wake=limit` ends it at the usage limit.                                                             |
| `checklist-tool` | **Claude only**, `json='<op json>'`: one `mcp__side-checklist__checklist` tool call with that input, a successful tool result, then a short reply. |
| `limit`      | Claude reports a rejected `rate_limit_event` and Codex reports `usageLimitExceeded`. Both fail the turn. `[[fake:limit reset=45]]` sets the reset 45 seconds ahead, in whole epoch seconds. Omit `reset` for the year 2100. |
| `dropped` | **Claude only**: half a reply, then the lost-connection error Claude Code ends a turn with (`subtype: "success"`, `is_error: true`, `terminal_reason: "api_error"`). |
| `killed` | **Claude only**: half a reply, saves the transcript, then kills itself with SIGKILL, as macOS does when memory runs out. |
| `garbage` | **Codex only**: mid-stream emits a non-JSON line and an unknown-method notification, then finishes its reply normally. |
| `double-complete` | **Codex only**: repeats the terminal frame once the next turn starts (or 1 s after completion). |
| `deaf` | Hangs and acknowledges interrupt without ending; requires the host's kill fallback (Claude and Codex). |
| `compact` | Claude and Codex reply normally to the arming prompt. `[[fake:compact secs=N]]` makes the next manual compaction take N seconds. `[[fake:compact deaf]]` makes it ignore interrupts until killed. Unarmed compactions take about 50 ms. Delays scale with `FAKE_AGENT_SPEED`. |
| `recall` | **Claude only**: reads the saved transcript and reports the previous user message, current model and effort. |
| `late` | **Codex only**: emits `OLD TURN LATE TEXT` with the old turn id once the next turn starts (or 1 s after completion). |

`edit` writes the selected file, including an absolute path if supplied.
`shell-write` and `shell-rm` change files through a child shell. `pr-create`
runs the fake `gh` by absolute path. `app` and `control` run the CLI named in
the prompt. Other tool commands are simulated.

## Timing, persistence, and controls

| Setting               | Default and effect                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FAKE_AGENT_SCENARIO` | `reply`; default scenario for each user message.                                                                                                                                    |
| `FAKE_AGENT_SPEED`    | `1`; multiplies every delay, including startup and background jobs (`0.05` is 20× faster, `0` yields without waiting).                                                              |
| `FAKE_AGENT_HOME`     | `os.tmpdir()/fake-agent`; JSON transcripts separated by provider, keyed by a hash of session/thread ID.                                                                             |
| `FAKE_AGENT_COST`     | `0.01`; USD added to each Claude result, cumulative per process (resets on resume). |
| `FAKE_CLAUDE_REMOTE_CONTROL` | `off` (default): initialize reports Remote Control available with auto off; `auto`: auto on; `unavailable`: not available. Answers `remote_control` with an https `session_url` when enabled. |
| `FAKE_AGENT_LOG`      | Unset; Claude first logs `{ "pid": N }`, then append every received stdin line and emitted stdout line as `{ "t": millisecondsSinceStart, "at": epochMilliseconds, "dir": "in"\|"out", "line": "original line" }`. Also records `--version` output. |

- Claude accepts `--session-id`, `--resume`, `--model`, `--effort`,
  `--permission-mode`, and `--dangerously-skip-permissions`; other args are ignored.
- Claude acknowledges `initialize`, `list_models`, `interrupt`, `stop_task`, `set_model`, and
  `set_permission_mode`, `apply_flag_settings`, and `get_context_usage`, with matching `request_id`. `set_model` also emits a `<local-command-stdout>` user echo. Questions use `can_use_tool` for `AskUserQuestion` and the
  app's `updatedInput.answers` response. Permission bypass never skips questions.
- Codex accepts `app-server`; model/effort defaults can be passed as `--model`,
  `--effort`, or `-c model='"name"' -c model_reasoning_effort='"high"'`.
  Thread/turn params and collaboration settings override defaults. `initialize`,
  `thread/start`, `thread/resume`, `thread/compact/start`, `turn/start`, `turn/steer`, `turn/interrupt`, and
  server-request responses are supported; unsupported RPC methods return errors.
- Claude full access means `bypassPermissions` or `--dangerously-skip-permissions`.
  Codex skips shell approval for `approvalPolicy: "never"` or the app's
  `sandboxPolicy: { type: "dangerFullAccess" }`.
- Interruption cancels pending timers, permissions, and questions promptly,
  acknowledges the request, and emits an interrupted terminal frame with usage.
  Claude interrupt affects only the active turn; `stop_task` cancels the specified
  job before acknowledging it. Idle interrupt returns `still_queued: []`.
- Claude queues mid-turn messages as separate turns, including behind a stopped
  turn. Codex steers join the running turn; an overlapping start or stale steer
  returns an explicit error rather than discarding input.
- Resume opens a saved transcript in a new process and adds `resumed, N earlier
turns` to replies. Each terminal turn (including failed/interrupted turns)
  counts once; steers count as part of their turn. A crashed turn is not saved.
- Replies include `model=X effort=Y`. Usage is fixed per terminal turn: Claude
  input/output/cache read/cache write = 100/20/40/10; Codex = 140/20/40/10, with
  cumulative thread totals. Context window is 200,000. No usage costs money.

Claude emits `background_tasks_changed`, backgrounded `task_started`, then the
Bash tool result. Completion emits `task_updated`, `task_notification`, and the
empty full list, followed by a separate wake turn (`system/init`, `Job finished.`,
`result` with `origin.kind: "task-notification"`). A wake waits behind an active
turn. Results carry `queued_turn_count` for waiting user messages and `num_turns`.
Jobs never hold the foreground turn open.

## Antigravity, Grok Build and Cursor ACP fakes

`bin/agy`, `bin/grok` and `bin/cursor-agent` (also linked as `bin/agent`) run
`fake-acp.mjs`. The flavour comes from `FAKE_ACP_FLAVOR=agy|grok|cursor` or
the executable name.

Use `agy acp` for ACP JSON-RPC; `agy` without a subcommand exits `1` with an error.

- Non-ACP subcommands:
  - `agy -p /quota --output-format json`: emits the Antigravity usage JSON with
    `FAKE_AGY_GEMINI_LEFT` (fraction, default `0.6`) and `FAKE_AGY_CLAUDE_LEFT`
    (default `0`), resetting in 3 days (weekly) and 4 hours (5h).
  - `agy models`: tab-separated `<id>\t<name>` lines (`gemini-4-neon-high`,
    `gemini-4-carbon-high`, `claude-opus-5-5-high`).
  - `grok usage --json`: emits weekly `used_percent` (`FAKE_GROK_USED`, default
    `30`, reset in 2 days); `FAKE_GROK_USAGE=none` writes the real CLI error to
    stderr and exits `1`.
  - `grok models`: emits `Default model: grok-4.7` and `Available models:`
    (`grok-4.7`, `grok-4.7-build-fast`).
  - `cursor-agent --list-models` lists Composer 2.5 (default), Auto and GPT-6.3 Astra.
  - `--version`: prints `fake-<flavor> 0.0.1`.
- Extra model discovery: `FAKE_AGENT_NEW_MODEL` or `$FAKE_AGENT_HOME/new-model`
  appends that model ID to CLI and ACP model lists.
- `cursor-agent acp` exposes the same models through `cursor/list_available_models`
  and echoes steering messages in the active turn. The smoke usage bars come
  from `monocode.smoke.cursorUsage`.
- ACP stdio mode: handles `initialize` (no auth required), `session/new` /
  `session/resume` / `session/load` (`configOptions` + `models`),
  `session/set_config_option`, `session/set_model`, `session/set_mode`,
  `session/prompt` (`Fake <flavor> reply.` chunks + `usage_update` with
  `used` from `[[fake:reply context=N]]` or `50000` and `size: 200000` +
  `stopReason: "end_turn"`), and `session/cancel` (`stopReason: "cancelled"`).

## fx, Hermes Agent and DeepSeek ACP fakes

`bin/fx`, `bin/hermes` and `bin/dsh` run `fake-acp.mjs` with
`FAKE_ACP_FLAVOR=fx|hermes|deepseek`.

- `fx`: one-shot `fx models --json`, `fx status --json` and `fx --help`;
  long-lived `fx acp [--model <id>]`. `session/new`, `session/resume`,
  `session/load` return `configOptions` with a `model` option.
  `session/set_config_option` and `session/set_mode` (`code`, `ask`) succeed.
- `hermes`: long-lived `hermes acp`. `session/new` and `session/load` return
  a `models` state (`fake-model` / `Fake Hermes`); `session/set_model` and
  `session/set_mode` (`default`, `accept_edits`, `dont_ask`) succeed. A second
  `session/prompt` mid-turn is a steer: answered at once with `end_turn` while
  the running turn emits `Steer received: <text>`.
- `deepseek`: long-lived `dsh --profile acp`. `session/new` and
  `session/resume` return `configOptions` for `model` (`deepseek-flash` and
  `deepseek-v4-pro`) and `reasoning_effort` (`off`, `low`, `high`, `max`).
  `session/set_config_option` returns the updated options; `session/prompt`
  answers `end_turn` and a cancelled `hang` answers `cancelled`.
- All three accept the usual scenarios and report `[[fake:limit]]` as a
  JSON-RPC error whose message says `Usage limit reached`. fx and hermes accept
  the next prompt after a cancel, abandoning a deaf turn without answering it;
  deepseek keeps a deaf turn open after cancel until the host kills it.

## Devin ACP fake

`bin/devin` runs `fake-acp.mjs` with `FAKE_ACP_FLAVOR=devin`.

- `devin --version`: prints `fake-devin 0.0.1`.
- `devin auth status`: writes `api_key = "fake-devin-key"` to
  `$FAKE_AGENT_HOME/devin/credentials.toml` (default `os.tmpdir()/fake-agent`)
  and prints only `Credentials path: <that file>`, so the app never reads this
  machine's real Devin login.
- Long-lived `devin acp` or `devin --config <path> acp` (the config is ignored).
  `initialize` advertises the `devin-browser` auth method; `authenticate`
  answers `{}` and its `_meta.api_key` is logged as `"[redacted]"` when
  `FAKE_AGENT_LOG` is set. `session/new` and `session/load` return
  `configOptions` for `model` (`fake-model` / `Fake Devin`) and `thought_level`.
  `session/load` answers `Session not found: <id>` for ids listed in the
  comma-separated `FAKE_DEVIN_MISSING`. `session/set_config_option`,
  `session/set_mode` (`plan`, `bypass`, `smart`, `accept-edits`) and
  `session/delete` succeed.
- `session/prompt` replies `Fake devin reply.` plus `You said: <text>`; a whole
  message `/compact` waits about 50 ms and answers `end_turn` with no text.
  `session/cancel` answers listening turns with `cancelled` and abandons a deaf
  turn so the next prompt runs at once. The usual scenarios apply, and
  `[[fake:limit]]` returns the `Usage limit reached` error.

## Pi and OMP fake

`bin/pi` and `bin/omp` run `fake-pi.mjs` with `FAKE_PI_FLAVOR=pi` or `omp`. Both speak
the same `--mode rpc` NDJSON protocol the app uses for Pi and oh-my-pi.

- `--version`: prints `0.0.1`.
- `--help`: mentions `--mode` and `rpc`; the Pi wrapper's text also includes
  `pi-coding-agent`.
- Long-lived `pi --mode rpc` or `omp --mode rpc` with the usual isolate flags
  (`--no-session`, `--no-extensions`, `--no-tools`, `--no-skills`,
  `--no-context-files` / `--no-rules`, optional `--model`, `--session` / `--resume`).
  Requests are one JSON object per line; replies use `{type:"response", id, command,
  success, data?}`. Everything else on stdout is an event (`message_update`,
  `message_end`, `agent_end`).
- `get_state` exposes `sessionId` and a fake model. `get_available_models` lists
  `fake/fake-model`. User messages persist under `$FAKE_AGENT_HOME/pi` or `omp`
  unless `--no-session`. Resume reloads prior user messages for `get_fork_messages`.
  `FAKE_PI_MISSING` lists session ids that fail `get_state` with not found.
- `prompt` answers immediately, then runs the usual fake scenarios as `text_delta`
  events. A normal turn ends with `message_end` (usage) then `agent_end`.
  `abort` stops listening turns and emits `agent_end`; `deaf` never answers
  `abort`. `steer` streams `Steered: <message>` into the active turn.
- `[[fake:slow-start secs=N]]` (or `FAKE_AGENT_SCENARIO`) delays only the first
  `get_state` reply; later turns use `reply`.

## OpenCode fake

`bin/opencode` runs `fake-opencode.mjs`, a fake OpenCode v1 CLI and server for
the agent-set smokes. One-shot commands:

- `--version`: prints `1.19.6`.
- `models --verbose`: prints `fake/fake-model` and the model JSON with a
  200,000-token context.
- `agent list`: prints `build (primary)` and `plan (primary)`.
- Unknown commands exit `0` quietly.

`serve --hostname=127.0.0.1 --port=N` prints
`opencode server listening on http://127.0.0.1:N` once listening (or after
`FAKE_AGENT_SCENARIO="slow-start secs=S"`). It implements `POST /session`,
`GET`/`PATCH`/`DELETE /session/<id>`, `GET /session/<id>/message`,
`POST /session/<id>/message` (plain title reply), `POST /session/<id>/prompt_async`,
`POST /session/<id>/abort`, and the `GET /event` SSE stream. Events emitted
before a stream connects are buffered and flushed to the next stream.

Scenarios: `reply` (default), `say`, `long`, `memory`, `hang`, `deaf`, `crash`, `limit`,
and `slow-start`. A prompt arriving during a running turn is treated as a
steer: both answers stream before the single idle event. Aborts answer `204`
and emit no events when no turn is running.

## Added agents

Use the absolute path to `bin/fake-any` as the approved command in a disposable
folder. It runs `fake-any.mjs` with arguments only. By default it advertises
models, reasoning, fast mode, planning, images, resume and load. Try `what are you`
to see the current choices, `edit sample.txt` to request permission to write a
file, `recall` to read earlier messages from the working folder's `.fake-any/`, or
`out of credit` for a failed reply.

- `--without=models,modes,resume,load,images,config` disables any listed features.
- `--old-models` uses the older model list. `--text-ids` uses text permission IDs.
- `--free` starts in a mode that edits without asking and offers one that asks. `--never-asks` never asks.
- `--signed-out` requires sign-in on startup. `--version=2` changes the protocol version.
- `--silent` never answers. `--crash-mid-turn` exits during a reply.
- `--slow-stop` sends a late update and waits seven seconds before confirming a stop.

## Run and verify

```sh
tests/fake-agent/fake-claude.mjs --version
tests/fake-agent/fake-codex.mjs --version

FAKE_AGENT_SPEED=0.05 tests/fake-agent/fake-claude.mjs <<'JSONL'
{"type":"control_request","request_id":"init","request":{"subtype":"initialize"}}
{"type":"user","session_id":"","parent_tool_use_id":null,"message":{"role":"user","content":[{"type":"text","text":"[[fake:reply]] hello"}]}}
JSONL

npx vitest run tests/fake-agent
npx tsc --noEmit
```

For a sandbox with read-only shared `node_modules`, avoid Vite's config-bundle and
cache writes with `npx vitest run tests/fake-agent --configLoader runner --no-cache`.
Tests spawn real executable children, copy requests through the app's builders,
and feed responses to the real Claude/Codex parsers and question-response builders.

## Contract limits and assumptions

These are scripted protocol fixtures, derived from the checked-in provider code
and its real-frame tests; they do not claim complete CLI implementations.

- Codex overlapping-start/stale-steer errors use `-32600` and descriptive text;
  this repo has no captured real-server rejection to establish exact wording.
- Startup response ordering, synthetic versions/model metadata, fixed usage,
  IDs, reset timestamps, and shell/file text are fixture choices. Interrupt uses
  the terminal shapes the parsers recognize, without reproducing every internal
  tool-cleanup frame emitted by a particular CLI version.
- Transcript storage and counting terminal failed/interrupted turns are local
  fixture conventions, not the real CLIs' on-disk formats. Text and usage are
  deterministic; generated session IDs, log times, and filesystem paths vary.
- Codex `account/read` always reports a signed-in account, and `model/list`
  returns one page with the launch model (`fake-codex` by default), so the app's
  model discovery finds Codex without any real login.
- Codex steer acknowledgement is a scripted text response within the same turn;
  it does not change an in-flight tool or release a pending approval/question.
- A background shell's completion delay starts after the foreground result,
  making the after-turn timing deterministic even at `secs=0`.
- The app maps Codex full access to `on-request` plus `dangerFullAccess`, rather
  than `never`; both representations are accepted here to exercise no-prompt mode.
- `mapCodexNotification` emits an agentMessage's final snapshot even when deltas
  were streamed. `codex.ts` deduplicates those snapshots; tests use the small real
  mapper directly and assert content without assuming concatenation is unique.
- `tsconfig.json` excludes tests, as it does existing `src` tests; the requested
  `tsc --noEmit` checks app code, while Vitest compiles and executes these tests.
