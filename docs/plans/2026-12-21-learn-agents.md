# Learn for agents: plan and contract (21 Dec 2026)

**In one line:** agents can read the learning system and add roadmaps, steps and links to it, so Grok Bot (or any
agent) can keep Sam's learning plan current. Agents edit the roadmap; they never touch progress, commands or tutor
prompts.

Builds on Learn & Play phase 2 (`docs/plans/2026-12-17-learn-phase-2.md`). App code stays generic: no pack, note or
roadmap text in this repo. Tests use made-up packs.

## Why

Sam (21 Dec): "allow grok bot to connect into monocode and update the learning system put links setup roadmaps".
Grok Bot's bots already plan his study in Notion. They can run a local MCP server on this Mac (its config takes
`mcpServers` with stdio), which is how they reach MonoCode: Settings > MCP access already hands out a token and a
config block for `monocode mcp`.

## Pack schema (stays `schema: 1`)

New optional fields. Older builds drop unknown fields, so packs stay readable everywhere.

| Field | Shape | Rules |
|---|---|---|
| `PackStep.links` | `PackLink[]` | up to 12 |
| `Pack.links` | `PackLink[]` | up to 12; the roadmap's own references |
| `PackLink` | `{ url: string; label?: string }` | `url` http(s) only, up to 2,000 characters; `label` up to 80 |

The phone deck (`learn-deck`) is unchanged: cards and step titles only.

## Actions

The same three actions serve sessions inside MonoCode (`monocode app learn.*`) and outside agents (`monocode mcp`
tools `monocode_learn_status`, `monocode_learn_pack_read`, `monocode_learn_roadmap_save`). No `project` argument.

### `learn.status {}`

Answers from the cached packs snapshot and progress log (no disk read on the call path unless nothing is cached
yet). Budget: under 50 ms.

```json
{
  "folder": "/abs/courses",
  "notion": true,
  "hub": "Vivobook",
  "xp": 120,
  "streak": 3,
  "packs": [
    { "slug": "demo", "title": "Demo", "units": 2, "steps": 9, "stepsDone": 4, "percent": 44, "cardsDue": 6 }
  ],
  "thisWeek": [{ "pack": "demo", "step": "s1", "title": "First step", "done": false }],
  "problems": [{ "file": "/abs/courses/bad/pack.json", "message": "..." }]
}
```

`thisWeek` uses the same source the Learn screen shows (Notion's week when connected, else the next steps).
No Courses folder set: `folder: null`, empty lists, and `learn.roadmap.save` fails with "Pick a Courses folder in
Settings > Learn first."

### `learn.pack.read { "pack": "<slug>", "cards": false }`

The pack as units and steps in order. Each step: `id`, `title`, `minutes`, `video`, `links`, `note` (the relative
path only, never the note text), `exercise` (`title`, `url`, `runnable`, `result`), `xp`, `done`, `misses`,
`cards` (a count; the full cards only when `cards: true`). Also the pack's `title` and `links`. Never `tutor`,
never `dir`, `file`, `test` or `tests`.

### `learn.roadmap.save { "pack": { ... }, "mode": "merge" }`

`pack`: `{ slug, title?, links?, units: [{ id, title?, steps: [{ id, title?, minutes?, video?, links?,
exercise?: { title, url? }, cards?, xp? }] }] }`. `mode`: `"merge"` (default) or `"create"` (fails when the slug
exists).

Merge rules, matched by id:

1. A unit or step that does not exist is added, in the order given, after the existing ones. `title` is required
   for anything new; a new step's `xp` defaults to 10.
2. For an existing unit or step, each field that is present replaces the old value. A field that is absent is kept.
   `links: []` clears the links.
3. Cards merge by `id`: same id replaces, new id is added. One card per kind per step still holds.
4. Nothing is ever removed, reordered or renamed by id. There is no delete.
5. Refused, with a message naming the field: `tutor`, `note`, `exercise.dir`, `exercise.file`, `exercise.test`,
   `exercise.tests`, and any unknown field. Existing values of these are kept untouched.
6. The merged pack must pass `checkedPack`. Any failure writes nothing.

Limits: input up to 256 KB; up to 60 units and 400 steps per call; `title` 120, card `prompt` 400, `answer` 600,
`why` 300, `example` 600 characters.

Writing (Rust command `learn_pack_write`, in a new file `src-tauri/src/learn_pack.rs`):

- Target is always `<Courses folder>/<slug>/pack.json`. After resolving links, the pack folder must sit directly
  inside the Courses folder; otherwise refuse. A new slug makes its folder.
- If a pack exists, first copy it to `<slug>/.history/pack-<UTC yyyymmddThhmmssZ>.json`, then keep the newest 20.
- Write a temp file beside the target, then rename.
- The caller passes the text it read (or its hash); if the file on disk changed since, refuse and let the action
  re-read and merge again (up to 3 tries). Two agents saving at once never lose a step.

Result: `{ slug, created, added: { units, steps, cards }, updated: { units, steps, cards }, file, backup }`.
Saving the same input again changes nothing: no write, no backup, all counts 0.

After a write the packs snapshot refreshes, so the Learn screen and the hub deck pick it up by the existing timers.
If Notion is connected, new steps must get rows in "Learn progress" by the next sync; if that needs more than a
small change, leave it and say so in the handback.

## Who may call

| Caller | Read (`status`, `pack.read`) | `roadmap.save` |
|---|---|---|
| Ordinary chat or Mono in a non-client project | yes | yes |
| Any session in a client project | no | no |
| Outside agent (MCP client) | when its Learning setting is Read or Edit | when it is Edit |

- New per-client field `learn: "off" | "read" | "edit"`, default `"off"`, stored with the client in Rust
  (`mcp_access.rs`), chosen when the client is made in Settings > MCP access (a "Learning" row: Off, Read,
  Edit roadmaps) and shown on the client's row. Old client files without the field read as `"off"`.
- A client may have no projects when Learning is not Off. A client whose project list holds a client project gets
  no learn tools.
- `tools/list` shows a learn tool only to a client allowed to call it. Rust refuses a call above the client's
  setting before the app sees it; the app checks again (`mcpAccess.ts`).
- Learn calls go in the existing MCP access log like every other call.
- `roadmap.save` takes an optional `requestId` like the other writes.

## Screens

- Step panel: a step's links sit under its video and note buttons, one row each: the label (or the site name when
  there is none) and an open-in-browser arrow. No dividers between rows.
- Learn screen, pack header: the pack's links in the same style, behind one "Links" button when there are more
  than three.
- Settings > MCP access: the Learning row above.
- `monocode app --help` and `docs/agent-access.md` list the three actions.

## Acceptance checks (fake fs, fake Notion, made-up packs)

| # | Check |
|---|---|
| 1 | `learn.status` lists packs with % done, due cards and this week's steps, from cache |
| 2 | `learn.pack.read` returns links and progress, and never commands, tutor or note text |
| 3 | `learn.roadmap.save` makes a new pack; the Learn screen shows it without a restart |
| 4 | A merge adds a step and a link and keeps the value of every existing step, card, command and tutor prompt. The file itself is written again as 2-space JSON |
| 5 | Input with `test`, `tutor`, `note` or an unknown field is refused and nothing is written |
| 6 | Saving twice writes once; a backup exists after the second real change; only 20 backups are kept |
| 7 | A slug or link that would leave the Courses folder is refused (Rust test, with a symlink) |
| 8 | An MCP client with Learning Off sees no learn tools and is refused; Read cannot save; Edit can |
| 9 | A session in a client project is refused all three |
| 10 | Step links show in the step panel and open in the browser |
| 11 | The repo guard test (no course content in the repo) still passes |

## Added after review (21 Dec)

- Outside agents get paths inside the Courses folder only, `hub` as true or false, and a fixed message for a pack
  that cannot be read. In-app sessions still get the full paths.
- A learning-only client (no projects) is shown the three learn tools only.
- A save that failed may be retried with the same request ID and the same input.
- A replaced `pack.json` keeps its file mode; a new one is 0644.
- An error that names a place on this Mac reaches an outside agent as one fixed message. Errors about its own
  input pass through.
- A save refused before it ran (Learning setting, client project) may be retried with the same request ID once
  access is fixed. Every retry is checked again.
- The pack folder's name must equal the slug exactly, so a link or a folder named `Demo` for slug `demo` is refused.
- A `video` sent without a label drops the old label, as a link does.
- Old backups are deleted only after the new pack is in place.
- Known limit: Learning limits the three tools, not what a session started by a Supervised or Full client can do.
- Known limit: two laptops syncing to Notion at the same moment can each create a row for a new step. Nothing is
  deleted and the oldest row wins.

## Left out

- Agents marking steps done or changing XP. Progress is Sam's.
- Deleting or reordering from an agent.
- Week planning in MonoCode. Weeks stay in Notion, where Grok Bot already plans.
- An iPhone Recall screen. Android has Recall; iPhone waits for the SwiftUI app.
