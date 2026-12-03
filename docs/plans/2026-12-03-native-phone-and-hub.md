# Native phone app and the Vivobook hub: plan (3 Dec 2026)

**Status (3 Dec 2026): parked until the MonoCode reset reaches it (slot 7).**

**In one line:** make the 24/7 Vivobook the hub every device talks to. The Mac becomes one worker that reports to it.
A new Kotlin app talks only to the hub. iOS comes later on the same shared core.

Codex critiqued the first draft against the code (12 findings, all folded in below; marked "Codex").

## What exists already (build on it)

| Piece | Where | Gap |
|---|---|---|
| Vivobook host, 24/7, phone protocol (35 calls) over Tailscale HTTPS | `host/mobile.ts` | Phone asks for the list every 5 s (cheap when unchanged); one long-poll per open chat. Sees only Vivobook sessions |
| Expo phone app, Android and iOS, about 38k lines | `mobile/` | React Native. Talks to the Mac (QUIC) or the Vivobook, never both |
| Desktop answers the same phone protocol | `src/features/mobile`, `mobile_access.rs` | Reachable only inbound (router port mapping) |
| Move a session Mac ↔ Vivobook: code, chat, subagent files, verified pack | `fork_session_move.rs`, `host/session-move.ts` | Needs the Mac awake. The moved session runs in tmux, which the phone can only read |
| Messages between sessions on both machines | `host/relay.ts` | Fine |
| Push to the ntfy app (one topic) | `host/notify.ts` | Can't wake our own app yet |
| Vault synced through the Vivobook every 10 min | `vault_sync.py` | Fine |
| Handoffs, `.claude/handoff.md` | each checkout | Git-ignored, so they never leave the machine |

## The shape

```
Phone (Kotlin) ── HTTPS + live stream ──▶  VIVOBOOK HUB  ◀── outbound link ── Mac (MonoCode desktop)
                                            · runs its own agents (as today)
                                            · one list of every session, on any machine
                                            · checkpoints (code + chat) from the Mac
                                            · project context: handoff, decisions, notes, open asks
                                            · push that wakes the app when it is closed
```

- **The phone talks only to the hub.** One pairing, one address.
- **The Mac dials out to the hub.** No router mapping, works on any wifi.
- **One owner per session, with a generation number.** The hub sends commands only to the owner. A machine that
  wakes up checks the generation before it runs anything, so two copies never write.
- **The Mac checkpoints after every turn** (code and chat), so the Vivobook can carry on with the Mac shut.
- **Nothing from client work leaves the Mac**: no list rows, no chat, no checkpoints. The Mac
  filters every outbound channel, and the hub checks again.

## Why it will be fast

Today's transport is already incremental (etag on the list, text suffixes on watched chats). The gains are elsewhere:

| Today | New |
|---|---|
| A request every 5 s, plus one long-poll per open chat | One live stream for everything; nothing to ask for |
| Fetches when a screen opens | Draws from a local database first, then updates |
| JS bridge, markdown on the UI thread | Compose lists; markdown parsed once per block, off the UI thread |

Budgets on the Nothing Phone 3a, measured on the device with Macrobenchmark at the end of every phase:

| Measure | Budget |
|---|---|
| Cold start to the session list | ≤ 500 ms |
| Open a session | ≤ 100 ms |
| Agent text to phone screen, after the hub has it | ≤ 200 ms |
| Scroll a 2,000-block chat | no frame over 8 ms (120 Hz) |
| App size | ≤ 10 MB |
| App closed | no open connection; a push wakes it |

Phase 0 measures the Expo app on the same phone, so every number has a "before".

## Tech choices

| Choice | Pick | Why |
|---|---|---|
| UI | Jetpack Compose, Material 3 themed to MonoCode | Native lists, fast start |
| Shared core | Kotlin Multiplatform: protocol, sync, cache, state | iOS reuses all of it; only the screens are new (SwiftUI) |
| Network | Ktor client (OkHttp on Android): one SSE stream plus POST commands | Plain HTTP; resuming is one header. Phase 0 proves it through Tailscale Serve |
| Cache | SQLDelight | Works on Android and iOS |
| Push | UnifiedPush with the ntfy app as distributor | No Google account; wakes the app. New host work (Codex) |
| Reach | Tailscale on phone and Mac | Already in use |
| Code | `phone/` (`shared`, `android`, later `ios`); package `com.clupai.monocode` | Installs beside the Expo app |

## Phases

Each phase ends with tests, the speed budget on the real phone, a Codex review, then a commit.

| # | Phase | What you can try after it | Rough size |
|---|---|---|---|
| 0 | Contract and spikes | Kotlin app lists projects from the Vivobook (today's API). A test SSE stream through Tailscale Serve. Expo app speed numbers | 2 days |
| 1 | Hub stream (host v2) | Live updates for Vivobook sessions. The old APK keeps working | 4 days |
| 2 | Android first version | Pair, projects, sessions, live chat, send, stop, model and effort, approvals, questions, push | 2 weeks |
| 3 | Mac joins the hub | Mac sessions on the phone, driven from it while the Mac is awake | 1 week |
| 4 | Handover | "Continue on Vivobook" from the phone, even with the Mac shut. "Bring back" on the Mac | 2 weeks |
| 5 | Shared context | A project brief on the phone. Agents on every machine read and write it | 1 week |
| 6 | Parity | Files, changes and commit, terminal, usage and accounts, Monos, Home lab. Then retire the Expo app | 2 weeks |
| 7 | iOS | SwiftUI on the shared core, TestFlight | 2 weeks |

---

## Detail

### Phase 1: hub protocol v2

- **New route path (Codex).** The server takes only `POST /rpc` and `/mobile` today and gzips whole bodies. The
  stream gets its own branch: same bearer check, `text/event-stream`, no gzip helper, a frame flushed per event, a
  heartbeat every 15 s, a cap on unsent bytes (a slow phone gets `reset`, not an ever-growing buffer), and cleanup on
  disconnect.
- **Calls:**
  - `GET /v2/snapshot`: the session list plus a watermark `{epoch, seq}`, taken in one step.
  - `GET /v2/stream?epoch=E&since=N` (SSE). Events: `session` (added, changed, gone), `blocks` (watched chats only),
    `ask` (approval or question opened or closed), `machine` (online, offline), `context`, and `reset`.
  - `POST /v2/watch`: which chats the phone is looking at. A newly watched chat starts with a baseline, as watches do
    today.
  - `POST /v2/command {id, …}`: send, stop, approve, answer, start, configure, move.
  - `GET /v2/sessions/:id/blocks?before=…`: older pages.
- **Cursor = epoch plus sequence (Codex),** as `relay-traffic.ts` does: a host restart changes the epoch, so the phone
  knows to take a new snapshot. The host keeps about 10 minutes of events to resume from.
- **Reuse, don't redo (Codex):** chat deltas come from the existing watch code (`mobileWatch.ts`: field edits and text
  suffixes), not a second block protocol.
- **No double sends (Codex):** command ids go into the host's durable `receipts` table, so a retry after a host restart
  returns the first answer. A command whose result is unknown when ownership changes is shown as "may not have run",
  never replayed.
- **Scopes on every route (Codex).** Devices get a scope column: `client` (phone), `node` (Mac), `desktop`. `/rpc`,
  `/mobile` and `/v2` all check it, so a node credential can't use an old route to do more.
- **Revoking closes live connections (Codex).** The host keeps a list of open streams and node links per device and
  closes them on revoke; queued commands for a revoked node are dropped.
- Behind the capability `hub.v2`. `/mobile` v1 stays as it is, so the installed APK keeps working.

### Phase 2: push that wakes the app

- The Kotlin app registers with the ntfy app as its UnifiedPush distributor and gives the hub its endpoint.
- The host stores one endpoint per phone device and sends small "something changed" pings; the app wakes, syncs from
  its cursor and shows the notification itself (it opens straight into the session).
- If no distributor is installed, the host's current ntfy topic keeps working as today.

### Phase 3: the Mac joins

- The desktop keeps one outbound connection to the hub: Tailscale HTTPS, or the SSH tunnel it already holds to the
  Vivobook.
- It publishes its session list and watched chats with the phone-protocol code it already has (`src/features/mobile`),
  and runs the commands the hub forwards.
- **The project allow list filters everything that leaves the Mac (Codex):** list rows, chat, asks, checkpoints and
  context. Client projects are never on it (one approved exception, set on the Mac), and the hub refuses them again on arrival.
- The Mac's credential has scope `node`: it publishes and takes commands for its own sessions only.
- The hub keeps the Mac's last list and recent chat, so the phone still shows Mac sessions ("Mac asleep since 10:42")
  when the Mac is off.

### Phase 4: checkpoints and handover

- **Checkpoint = one generation, complete or invisible (Codex).** When a turn ends on the Mac, and when the Mac is
  about to sleep:
  - Code: the worktree (commits, uncommitted and untracked files; never ignored files like `.env`) into a hidden ref
    `refs/mono/ckpt/<session>/<gen>` through a temporary index, never `git stash` (g82), pushed to a bare copy of the
    repo on the Vivobook.
  - Chat: every provider file the session move already packs (main transcript, subagent files, tool results, edit
    history), sent as a manifest of file hashes; only changed files travel, and deletions are recorded (Codex).
  - The manifest (ref, file hashes, the turn it ends) is sent last. The hub shows a generation only once every piece
    has arrived and matches. It reuses the session move's pack check (`verifyPack`).
- **Ownership (Codex).** Each session has an owner and a generation number on the hub.
  - Every command and every publish carries the generation; the hub drops ones from an old generation.
  - A Mac that wakes or reconnects asks the hub first. If the session moved, the Mac tab turns into the "Moved to
    Vivobook" card and refuses sends.
  - The Mac can't tell the hub "I'm asleep" reliably (it may just be off the network). So taking over from a
    checkpoint is allowed only when the Mac's last report said the session was idle at a turn end. If it was mid-turn,
    the phone says "the Mac may still be working on this" and asks before going ahead.
- **Continue on Vivobook** (phone button):
  - Mac online: the live session move that exists today (waits for the turn to end, stops the source).
  - Mac offline: from the last complete checkpoint, with a note "from 10:42; later Mac edits are not included".
  - **The moved session must be phone-controllable (Codex).** Today a moved session runs in tmux through `lab-session`,
    which the phone can only read. Phase 4 adopts it into the host instead: the host's own Claude adapter resumes it
    with `--resume`, still queued through the agent gate so account limits apply.
- **Bring back:** the Mac shows "Running on Vivobook since …" and moves it back into a new worktree. The Mac's old copy
  is never deleted.
- Paths differ (`/Users/clupa` and `/home/clupai`): map the project key as the session move does; test a real resume.
- Claude first (the session move already does Claude); Codex next.

### Phase 5: shared context on the hub, per project

| Item | Written by | Read by |
|---|---|---|
| Handoff, every version kept | A hook mirrors `.claude/handoff.md` writes | New sessions on any machine; the phone |
| Decisions: what, who, when, why | You, ticking "Decisions for you" on the phone; agents | Every new session in that project |
| Status notes | `claims.py note` also posts to the hub | The phone; other machines |
| Open asks | Approvals and questions from any machine | The phone; answered once, wherever |

- Agents keep using `.claude/handoff.md`. The hub copy carries it to other machines and the phone, and keeps every
  version, because whole-file writes have lost a handoff before (g107).
- Same allow list as Phase 3: client project context stays on the Mac.
- Auto-memory stays per machine. Durable lessons keep going to the vault, which already syncs through the Vivobook.

### Who builds what (multi-model rule)

| Piece | Built by | Reviewed by |
|---|---|---|
| Contract (protocol, Kotlin models), screen design | Opus | Codex |
| Host v2, Mac link, checkpoints, ownership | `codex:gpt-6.1-sol`, then `dsh:deepseek-flash` | Opus high, DeepSeek, Grok |
| Kotlin core (sync, cache, client); tests decide | Sol or `cursor:composer-2.5` | Codex, Grok |
| Compose screens | `cursor:composer-2.5`, `agy:gemini-4-neon-high` | Codex, Grok |
| Speed harness, tests | Sonnet or Haiku, low effort | one pass |

### Risks

| Risk | Plan |
|---|---|
| Vivobook down means the phone sees nothing | systemd restarts it; the Expo app's direct Mac link stays installed until Phase 6 |
| Tailscale off (off on the Mac right now) | The desktop and phone both say "Mac can't reach the hub" |
| Two machines run one session after a network split | Generation check on every command and on wake; offline takeover only from an idle turn end |
| A checkpoint half-arrives | Manifest last; the hub shows only complete generations |
| One token drives agents on two machines | Scopes on every route, revoke closes live links, Mac-side allow list |
| The rewrite is big (Expo app is about 38k lines) | First version covers daily use; the Expo app stays until parity |
| Upstream merges | New code in fork folders; host changes only add |

### Guardrails that apply

- g82: no `git stash`. Checkpoints use git plumbing with a temporary index.
- g85, g127: no `pkill` or guessed PIDs (Gradle daemons, dev servers).
- g107: the handoff file gets overwritten whole; the hub keeps versions.
- g121, g126: use `stacks.py up android`; never `down` a device another session drives.
- g122: after `adb install`, compile the app before timing a cold start, or it reads about 40% slow.
- g155, g158: timeouts for Grok and Antigravity; `--write` briefs start with "NON-INTERACTIVE".
