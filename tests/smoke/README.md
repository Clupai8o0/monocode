# Smoke scripts

Run a JSON script against a debug **Clupiler Smoke** build (`com.monocode.smoke` data dir).

## Run

```bash
node scripts/smoke.mjs tests/smoke/hello.json
```

Options:

- `--out <absolute-dir>` — proof output (default `.claude/proof/<name>/<timestamp>/`)
- `--no-build` — reuse an existing debug bundle
- `--keep-data` — skip deleting smoke app support dirs (second script on same profile)

The app stays behind your other windows for the whole run and never takes the keyboard, so you can keep
using the Mac. Its window keeps drawing while it is covered, so pictures and timings still work. For a check
that needs the real front, set `MONOCODE_SMOKE_FRONT=1`, and only when nobody is using the Mac.

## Run them all

Use Node 24 and run one suite or individual smoke at a time because they share app data.

```bash
npm run smoke:suite             # All scripts, then the agent set
npm run smoke:suite -- --short  # The subset used in CI
npm run smoke:suite -- --list   # Print the script order without running anything
```

The suite builds once and updates `.claude/proof/suite/<timestamp>/summary.json` after each run.

In [suite.json](suite.json), `short` selects scripts for CI and includes their earlier chain parts automatically.
`skip` lists scripts to leave out and why. `known` lists expected failures and their reasons.
When a known failure passes, the suite fails until you remove it from `known`.

## Step verbs

| `do` | Purpose |
| --- | --- |
| `waitFor` / `expect` | Poll until visible text appears |
| `expectNot` | Poll until text disappears |
| `click` | Click by visible text or CSS selector |
| `contextmenu` | Right-click a CSS `selector`, to open its menu |
| `hover` | Move the pointer onto a CSS `selector`; `"off": true` moves it away. Works inside `measure` |
| `type` | Fill input/textarea/contenteditable |
| `paste` | Paste plain `text` (optional non-negative `repeat`) into `selector` or the first textarea; append when no handler prevents default |
| `press` | Dispatch key events |
| `pressure` | `{"do":"pressure","memoryPercent":95}` fakes a 16 GB Mac. Pressure is normal below 80%, warning from 80% and critical from 90%. CPU, swap and idle counts are zero. Use `{"do":"pressure","off":true}` to resume live readings. Both work inside `measure`. |
| `windowHide` / `windowShow` | Hide or show the main window while the script continues. Both work as `measure` actions |
| `snapshot` | Save PNG via `smoke_snapshot` |
| `wait` | Sleep `ms` |
| `mark` | Record ms since app launch |
| `measure` | Time from a nested action until the screen or message matches |
| `lag` | Sample main-thread stall over `ms` (`<name>.p95` / `<name>.max`) |
| `rss` | Record the app's resident memory |
| `processMemory` | `{"do":"processMemory","name":"busy"}` saves `pids`, `appBytes` and `psBytes` under `result.json` → `processMemory.busy[sessionId]`. Compare the two byte totals for the same agent and its children. The step fails if a process changes between readings. |
| `quit` | Write `result.json` and exit |

Waiting steps (`waitFor`, `expect`, `expectNot`, `measure`) target `"text"` (optional `"in"` selector), `"selector"`, or `"message": "..."` (matches `window.postMessage` string or `JSON.stringify` data; `measure` only counts messages after its action starts).

Optional top-level `env` (an object of strings) is added to the app's environment, e.g. `"env": {"FAKE_GROK_USAGE": "none"}`.

Optional `seed.localStorage` runs once, then reloads before steps.

## Proof

Each run writes `<outDir>/result.json`, step PNGs named in the script, and `fail-<i>.png` on failure.



## Temp project and host steps

Optional top-level `project` makes `scripts/smoke.mjs` build a fresh temp folder before launch and start the app with it as its working folder (so it is the project the app opens), instead of the repo root:

```json
"project": { "git": true, "files": { "a.txt": "one\n" }, "ignore": ["*.log"] }
```

`files` are written (`ignore` becomes `.gitignore`); with `git: true` it runs `git init -b main`, `add -A`, `commit -m init`. `{{project}}` in the script becomes the folder's path. Without `project`, nothing changes.

| `do` | Fields | Purpose |
| --- | --- | --- |
| `file` | `path`, `equals` or `missing: true`, `timeout` (5000 ms) | Poll until the file (or any glob match: `*`, `?`, `**`) holds exactly `equals`, or does not exist |
| `git` | `args`, `cwd` (`{{project}}`), `expect` or `expectNot`, `timeout` | Run git and poll until trimmed stdout contains (or lacks) the text |
| `write` | `path`, `text` (optional `repeat`) or `delete: true` | Write the file by temp file + rename (how agents and editors save), or delete it, from outside the app. Also allowed as a `measure` action |
| `node` | `name`, repo-relative `script`, optional `args` (strings), `env`, `expect`, `until`, `timeout` | Run Node from the repo root. Require exit 0 and, if given, `expect` in stdout. Record total ms under `marks[name]`. Also allowed as a `measure` action |

`path` and `cwd` accept `{{project}}` and `{{worktree}}`. Any step may use `{{appData}}`, the smoke app's data folder (e.g. `{{appData}}/operator-policy.json`). `{{worktree}}` resolves when the step runs to the newest non-main entry of `git -C {{project}} worktree list --porcelain`, else the newest folder in `<project parent>/<project name>-worktrees/`.

Only `file`, `git` and `write` need a `project`. The app drops `host-<id>.req.json` in the proof folder via `smoke_write` and polls `smoke_read` for the `.res.json` reply from `scripts/smoke-host.mjs`.

A `node` step runs once by default. Set `until` in ms to retry failures every 250 ms. Each attempt gets `timeout` ms (default 60000, 0 for no limit), capped by the remaining `until` time. The mark includes retries.

`{"do":"mcp","token":"...","calls":[{"tool":"monocode_projects_list","arguments":{},"expect":"/repo","expectError":false}],"name":"mcp"}` runs the stdio client against the smoke binary and `{{appData}}/mcp-endpoint`.
Each call checks text and `isError` (`expectError` defaults to false), and records round-trip milliseconds as marks `mcp.0`, `mcp.1`, etc. in `result.json`; no `project` is needed.
The Node runner routes MCP steps through the existing host-file handshake; access must already be enabled and the token created in the smoke profile.

## Phone hub

`node scripts/phone-hub-smoke.mjs <script.json> [smoke options]` starts a temporary local hub with fake agents, opens a hub project, pairs a Mac and phone, then runs the script and cleans up the hub.
The wrapper sets `SMOKE_HUB_JSON` so any script string can use `{{hub.url}}`, `{{hub.phoneToken}}`, `{{hub.macToken}}` or `{{hub.environmentId}}`. Use the Mac token for app pairing and the phone token for `tests/phone-hub/phone.mjs`.

```json
{
  "do": "node", "name": "phone-ask", "script": "tests/phone-hub/phone.mjs",
  "args": ["ask", "--url", "{{hub.url}}", "--token", "{{hub.phoneToken}}",
    "--env", "{{hub.environmentId}}", "--project-machine", "Mac", "--save", "{{project}}/ask.json"],
  "until": 1500
}
```

With the same connection flags, `projects --expect-machine Mac` checks for both machines and `approve --load {{project}}/ask.json --decision allow` answers the saved request. Use `until` on reads only, since repeating an approval sends another command.

## Fake gh
Smoke runs `tests/fake-agent/bin/gh`. Set `FAKE_GH` in the script `env` to `{"prs":{"owner/repo#7":{"views":[PrJson,...]}},"create":{"repo":"owner/repo","number":7}}`, where `PrJson` is `{number,title,url,state,headRefOid,mergedAt,statusCheckRollup,reviews}` and `state` is `OPEN`, `MERGED` or `CLOSED`. A view may also carry `"at": <seconds>`.
`gh pr view <n> --repo <owner/repo> --json <fields>` prints the next view for that pull request (asked fields only) and then repeats the last; without `--repo` it uses `create.repo`. When any view of a pull request has `at`, the call count is ignored and the command prints the last view whose `at` (0 when missing) is at most the seconds since the first `gh pr view` of that pull request. `at` is never printed.
`gh pr create` prints `https://github.com/<create.repo>/pull/<create.number>`, `gh pr list --head <branch>` prints `[]`, and `--version` and `auth status` succeed with no script.
View counts, and the first-view time for a timed pull request, stick per pull request in `$MONOCODE_SMOKE_OUT/fake-gh-calls.json` (the system temp folder when that is unset).
