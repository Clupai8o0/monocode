# Learn & Play phase 2: plan and contract (17 Dec 2026)

**In one line:** Learn talks to Notion and the phone. Notion holds the steps you see and edit; the hub
keeps a merged log of answers so the phone works offline; laptop exercises run their tests in a scratch folder.

Phase 1 (on integrate/astra) has the Learn screen, cards, Pattern Rush, the companion and settings, with
progress as an append-only event log in localStorage (`monocode.learn.progress`). Phase 2 keeps that log and
shares it. App code stays generic: no pack, note or roadmap text in this repo. Tests use made-up packs and a
fake Notion.

## Decisions

| Question | Answer |
|---|---|
| Where progress lives | Notion holds each step: week, status, exercise result, misses. Card answers stay in the event log, shared through the hub; Notion shows their per-step totals |
| How the phone gets cards and progress | Two documents on the hub through the existing `sync.get` / `sync.put`: `learn-log` and `learn-deck` |
| Which machine is the hub | `LearnSettings.hub`, a paired machine id. The settings screen suggests the Settings-sync hub |
| Never counted twice | Every event has an id; logs merge by union of ids. A Notion edit becomes an event with id `notion:<page>:<edited ms>` |
| Who wins a step's status | The newest step event by time. A person's status change in Notion counts at its edit time |
| Where exercises run | A scratch folder per step, `<app data>/learn-scratch/<pack>/<step>`, its own git repo, outside every project |

## Event log (shared with the phone)

Types in `src/features/learning/model/types.ts`. Events: `card`, `step-done`, `step-undone` (new), `exercise`
(new), `rush`. Folding rules (TypeScript `deriveProgress` and the Kotlin port must agree; shared vectors in
`src/features/learning/model/__fixtures__/learn-vectors.json`):

1. Sort by `at`, then `id`. Merge = union by id.
2. A step is done when its last `step-done` / `step-undone` event is `step-done`. Step XP counts for steps done now.
3. `exercise` passed: the step's exercise XP (`exercise.xp`, default 10) once per step, ever.
4. `exercise` failed at `t`: every card of that step becomes stage 0, due at `t` (due now). `seen` is unchanged
   and it is not a new card. This is how a laptop miss reaches the phone.
5. `card`: as phase 1 (missed -> back in 1 day; had -> 3, then 7, then learned). +1 XP per "had".
6. `rush`: as phase 1.

Review queue (`reviewQueue`, both platforms): due cards oldest first, then new cards up to
`newPerDay - newToday`, new ones only from done steps or each pack's first unfinished step.

## Hub documents

Through `sync.get {name}` -> `{rev, body}` and `sync.put {name, body, baseRev}` -> `{ok, rev}` or
`{ok: false, conflict: true, rev, body}` (host/server.ts, 2 MB per body).

| Name | Body | Written by |
|---|---|---|
| `learn-log` | `{schema: 1, events}` | Laptops and phones: read, union with local events, write with the read rev; on conflict union again (3 tries) |
| `learn-deck` | `{schema: 1, updatedAt, newPerDay, packs}`: cards and step titles only | Laptops. Each keeps a hash per pack it published (`monocode.learn.publishedDecks`, keys sorted before hashing); it replaces a pack only when its own copy changed, deletes a pack it removed only while the hub still holds its copy, puts back its packs the hub lacks, and sets newPerDay only when it changed locally |

Laptop timing: at start, 3 s after a local event, every 60 s while focused. A failed sync never blocks the app
and never drops local events. Open risk: the log grows ~110 bytes per answer, about a year to 2 MB at 50 a day;
compaction is left for later.

## Notion

- Rust `src-tauri/src/notion.rs`: `notion_status`, `notion_set_token` (checks `GET /v1/users/me`),
  `notion_clear_token`, `notion_request {method, path, body}` -> `{status, body}`. Token in a 0600 file in the
  app data folder, like Linear. `Notion-Version: 2026-03-11`. Paths limited to `/v1/databases`,
  `/v1/data_sources`, `/v1/pages`, `/v1/views`, `/v1/search`, `/v1/users/me`. 20 s timeout; a 429 waits
  `Retry-After` and retries up to 3 times.
- TypeScript in `src/features/learning/notion/`: `api.ts` (transport type, `notionCall`, id parsing, fetch
  transport), `setup.ts` (database, properties, views, seed rows), `sync.ts` (read rows, events from edits,
  patches, cache, timers), `client.ts` (Tauri transport and token commands), `fakeNotion.ts` (tests).
- Progress database "Learn progress", one row per step. Properties: Name (title), Key (`<pack>/<step>`), Pack
  (select), Unit (text), Order (number), Week (date), Status (select: To do, Doing, Done), Done on (date),
  Exercise (select: Passed, Failed), XP (number), Misses (number), Synced (rich text).
- Views: "This week" (table, Week is this week, by Order), "Board" (board by Status), "By pack" (table grouped
  by Pack). If the views API refuses, setup reports it and the database still works.
- Setup: `npm run learn:notion-setup -- --parent <page URL> [--pack <pack.json>]... [--start YYYY-MM-DD
  --per-week N]` with `NOTION_TOKEN` set, or "Create in a Notion page" in Learn settings. Re-running it makes no
  changes.
- Sync: every 30 s while focused, at start, and 2 s after a local event. Reads all rows into
  `monocode.learn.notion`, turns status edits into events, writes back Status, Done on, Exercise and Misses.
  The Learn screen shows "This week" from the cache at once, then refreshes. No rows this week -> phase 1's
  next step.

Synced records the status and optional exercise result with their event times in milliseconds, for example
`Done@1765400000000 Passed@1765400100000`. New rows start at `To do@0`. When Status matches the marker,
laptops wait for the event through the hub and ignore changes to Week or Name. A missing or mismatched marker
means a person edited Status. The app records a newer edit in the log and updates Synced without rewriting Status.

Known limits, accepted for now:

- A row with no Synced value counts as a person's edit. Every database the app makes has the column, so this only
  matters if someone clears it by hand.
- An imported edit is dated at the row's last edited time, so a later Week or Name edit can date it a little late.
- Before each write the app reads the row again and plans the change against it. An exercise result always goes
  with its marker; Status is written only when it changes, so a person's edit made between that read and the
  write still shows as an edit. If another laptop writes in that moment instead, the next sync imports its Status
  as an edit dated at our write, a few milliseconds late.
- Setup reads a row again before giving it a Week, and leaves alone a row whose Status a person changed but no
  laptop has read yet; a later run fills it.

## Exercises

- Pack: `exercise {title, url?, dir?, file?, test?, tests?, xp?}`. Runnable when `dir` and `test` are set;
  otherwise it stays a link.
- Rust `src-tauri/src/learn_exercise.rs`: `learn_exercise_open {packDir, pack, step, dir}` -> `{scratch,
  created}` copies the starter files on first open (never overwrites your work), `git init` plus one commit.
  `learn_exercise_run {packDir, pack, step, dir, test, tests, runId}` copies `tests` fresh, then runs `test`
  with `sh -c` in the scratch folder through the operator verify runner (120 s, output capped, env scrubbed).
  `learn_exercise_cancel {runId}`. Ids must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`; `dir` must stay inside
  the pack folder.
- A pass records `exercise passed` (XP once per step); a fail records `exercise failed` (no XP, the step's cards
  go to the phone).
- Running a pack's command needs a yes first ("Trust and run"). The yes covers the pack folder, slug and commands
  (`monocode.learn.trust`), not the test files' contents.
- Progress writes re-read storage and merge, which narrows but does not remove a race between two MonoCode
  windows writing in the same instant.

## Phone (Android first)

On `feat/phone`, `phone/`. Recall tab: the five card kinds, tap to reveal, "Missed" / "Had it". Cards and the
log come from disk first (cold start budget 500 ms), then from the paired host's `learn-deck` and `learn-log`.
Answers go to an outbox and merge into `learn-log` like the laptop's; the outbox empties only after a good
write. Kotlin port of the folding rules, tested with the same vectors. iPhone in January.

## Play while agents work

A docked panel at the right edge of the window with Pattern Rush and a short card review. A small game button
in the title bar opens it; it pulses while any agent runs. Esc closes it.

## Speed budgets

Learn opens in under 300 ms from cache (Notion and hub never block the first paint). Phone cold start to
first card: 500 ms or less.

## Pieces

| Piece | Built by | Files |
|---|---|---|
| Contract and glue | Opus | this doc, `types.ts`, stubs, App wiring |
| Log rules, hub sync, deck, exercise runner, repo content test | Astra (`pool:backend` fallback) | `model/*`, `learn_exercise.rs` |
| Notion API, setup script, sync, fake Notion | Astra (`pool:backend` fallback) | `notion/*`, `notion.rs`, `scripts/learn-notion-setup.ts` |
| Laptop screens: This week, exercise panel, settings, Play panel | Astra (`pool:frontend` fallback) | `ui/*` |
| Android Recall tab, core and screens | Astra (`pool:backend` / `pool:frontend` fallback) | `phone/` on `feat/phone` |
