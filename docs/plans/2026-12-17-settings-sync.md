# Settings follow you across devices: plan and contract (17 Dec 2026)

**In one line:** the always-on Vivobook host keeps one "profile" document; each desktop pushes its non-secret
setup there and pulls it on launch, so a second Mac gets the same Monos, pins, groups and settings.

Sam's call (17 Dec 2026): use the Vivobook home server, not an online database or a git repo.

## What syncs (v1)

| Section | Source on the desktop | Notes |
|---|---|---|
| `monos` | localStorage `monocode:mono-roster` | Drop `sessionId` (machine-local). `projects[]` paths become project keys |
| `souls` | `<app data>/monos/<id>/SOUL.md` | Text only. Not `MEMORY.md`, not `memory/` |
| `projects` | `monocode.projectRailOrder`, `monocode.projectRailPinned`, `monocode.archivedProjects`, `monocode.projectGroups`, `monocode.projectGroupAssignments` | Paths become project keys |
| `settings` | An explicit allowlist of `monocode.*` keys from `settings.ts`, `appearance.ts`, `displayPrefs.ts`, `uiScale.ts`, `sounds.ts`, `featureSwitches.ts` | Allowlist, never "all keys" |

## Never syncs

- Tokens, API keys, provider accounts and their folders (`monocode.providerAccounts*`, binary paths, meter accounts),
  `remote-machines.json`, Jira and Linear credentials or lists.
- Chats and transcripts, Mono `sessionId`, `MEMORY.md` and `memory/`, `projectLocations`, remote tabs, inbox seen state,
  usage, power state.
- **Habits (`habits.json`).** Two machines would both run them. Later: one machine owns habits.
- **Client work.** Any project under `~/Documents/projects/upwork/` is left out entirely (no key, no name, no group
  entry, no Mono link), matching the hub rule "nothing from client work leaves the Mac".

## Project keys

A project is matched across machines by its normalized git `origin` URL (`github.com/owner/repo`, lower-case host, no
scheme, no `.git`, no credentials). A project with no origin uses `name:<folder name>`. On pull, a key maps to every
local project with the same key; a key with no local match is kept in the document and ignored on this machine.

## Hub contract (host/)

- New sqlite table in `host/store.ts`: `sync_docs(name TEXT PRIMARY KEY, body TEXT NOT NULL, rev INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, device TEXT)`.
- `sync.get { name }` → `{ body: string | null, rev: number }` (rev 0 when missing).
- `sync.put { name, body, baseRev }` → `{ ok: true, rev }` when `baseRev` equals the stored rev, else
  `{ ok: false, conflict: true, body, rev }`. Body must be JSON text and at most 2 MB. `name` must match `^[a-z0-9-]{1,40}$`.
- Same bearer auth as every `/rpc` method. Add both to the Rust allowlist `supported_remote_method()` in
  `src-tauri/src/remote.rs`. Additive only: old clients and the phone app keep working.

## Document shape

```json
{ "schema": 1, "updatedAt": 0, "device": "Mac name",
  "sections": { "monos": {...}, "souls": {...}, "projects": {...}, "settings": {...} } }
```

## Desktop behaviour

- Off by default. Settings → Sync: pick a paired machine as the hub, turn it on, see "Last synced …", "Sync now",
  and the last error in plain words.
- Pull at launch and on window focus (at most once a minute). Push 5 s after a synced value changes.
- Merge per section, using the hash of each section at the last successful sync (kept locally):
  - only one side changed → take that side;
  - both changed → `monos` and `souls` merge by Mono id (this machine wins per Mono); `projects` and `settings`
    merge per key (this machine wins per key).
- Pulled values are written through the existing stores so the UI updates without a reload.
- A failed sync never blocks the app or deletes local data.

## Done means

Unit tests for key normalization, the client-folder filter, the secret allowlist, merge rules, and the host
`sync.get`/`sync.put` (including conflict and size limit); tsc and vitest clean; a Codex review; then deploy the host
to the Vivobook and try it with two machines.
