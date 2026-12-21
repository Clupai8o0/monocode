# Usage-aware routing (contract, 22 Dec 2026)

**Goal:** when MonoCode picks a model for a role (Orchestrator task, `sessions.start` role, reviewer), the pick follows
live usage, not only the fixed weight:

1. **Use up before reset.** A plan whose weekly or monthly window resets soon and still has room goes first, and keeps
   going first until it is used up. Then the others.
2. **Pace.** Otherwise the weight is scaled by how far behind or ahead of pace the plan is. Percent used is relative
   to the plan's size, so a big plan stays "behind pace" longer and a small one drops fast. This is how plan size counts.
3. **Reserve.** A protected harness (Cursor by default: the owner's Grok access depends on Cursor usage) is never
   used up before reset, never promoted, and is skipped once it has used its share.

Weights per model already exist (Settings → Models and roles, 0-100 per role row). They stay the base.

Owner's words: "add a variable weight setting per model, and also a configuration whereby if a model is closer to
having its usage reset soon then we spam use that model only till its usage is finished then use others ... account
for the model plans ... with cursor grok that subscription is interdependent and if u finish cursor usage I will lose
grok access so make sure to not burn through that too much".

## Settings (global, in the Operator policy)

```ts
// src/features/orchestration/model/routingPolicy.ts (pure: no React, Tauri or DOM)
export type RoutingSettings = {
  burn: { enabled: boolean; hours: number; minLeft: number };
  pace: boolean;
  /** Harness -> percent of its window kept back. A harness listed here is "protected". */
  reserve: Partial<Record<HarnessId, { keep: number }>>;
};
export const DEFAULT_ROUTING: RoutingSettings = {
  burn: { enabled: true, hours: 36, minLeft: 10 },
  pace: true,
  reserve: { cursor: { keep: 50 } },
};
```

- Stored as `OperatorPolicy.routing?` (global only). `parseRoutingSettings(raw)` is lenient and never throws: missing
  or bad fields take the default; `hours` clamps to 1-336, `minLeft` and `keep` to 0-100 (rounded); unknown harnesses
  in `reserve` are dropped. `reserve: {}` is valid (nothing protected). A missing `routing` means `DEFAULT_ROUTING`.
- The Rust side that validates or saves the policy must keep the field (check `src-tauri` for a policy schema).

## Readings

```ts
export type MeterReading = {
  /** Account id, pool group, or "cursor". */
  id: string;
  label?: string;
  plan?: string | null;
  /** The long window: weekly, else monthly (windowMinutes >= 1440). */
  usedPercent: number | null;
  resetsAt: number | null;
  windowMinutes: number | null;
  /** Percent left of the tightest window (existing accountHeadroom); null when unknown. */
  headroom: number | null;
  /** Cannot be used here (signed out, meter-only seat outside its folder). */
  blocked?: boolean;
  updatedAt: number;
};
```

- Claude, Codex: one reading per account. Long window = `weekly ?? monthly` from `ProviderRateLimits`.
- Cursor: one reading from the bar with the highest `usedPercent`; `windowMinutes` = monthly (43200).
- Antigravity, Grok, OpenCode: one reading per pool group. The long pool is the one with the latest `resetsAt` in a
  group of two or more; a group with a single pool has `windowMinutes: null` unless the parser knows its length
  (so a lone 5-hour pool never triggers "use up"). Use `windowMinutes` = reset distance rounded up to weekly when
  the long pool resets more than a day out, else null.
- A reading older than an hour says nothing (same rule as the quota snapshot), with one exception: a protected
  harness that was already past its share stays in reserve until that window's reset (see below).
- A window whose `resetsAt` has passed counts as fresh (0% used, no reset time), but only when the reset came after
  the reading was taken (`updatedAt < resetsAt <= now`). A reset that had already passed when the reading was taken, or
  a junk value like 0, says nothing: the usage stands and only the reset time is dropped. Otherwise a bad timestamp
  would wipe Cursor's usage and lift its reserve.

## State of one reading

`meterState(reading, protectedKeep | undefined, settings, now)` returns
`{ burn: boolean; burnUntil?: number; reserve: boolean; unknown: boolean; pace: number; left: number | null }`:

- `unknown` = no reading, `usedPercent` null, `now − updatedAt` over an hour, or `updatedAt` more than five minutes
  ahead of `now` (a broken clock or file must not pin a reading forever; the same goes for a snapshot's `savedAt`). Then `left` is null, `pace` is 1 and
  nothing else is true.
- `left` = 100 − usedPercent, clamped to 0-100. A `resetsAt` that passed after the reading was taken makes the reading fresh first (0% used, no reset).
- **reserve** (protected only): `usedPercent >= 100 − keep`. Usage only goes up inside a window, so this outlives
  the reading's age: a reading older than an hour (but not from the future) with `resetsAt` still ahead and
  `usedPercent >= 100 − keep` is `reserve`, not `unknown` (`pace` 1, `left` from the reading). The same goes for a
  snapshot older than an hour: the engine and the shared scripts keep only the protected readings still past their
  share. The window's snapshot writer carries such a reading into a new window, and asks Cursor for a fresh one at
  start and on each 20-minute beat while Cursor is protected, so the reserve never depends on a usage chip being on
  screen. After a restart the window's own picks use that saved reading too, until a new one arrives.
- **burn**: `settings.burn.enabled`, not protected, not blocked, `headroom` is null or > 0, `windowMinutes >= 1440`,
  `0 < resetsAt − now <= hours`, and `left >= minLeft`.
- **pace** (1 when `settings.pace` is off, the reset time or window length is unknown, or `windowMinutes < 1440`): `timeLeft = clamp((resetsAt − now) /
  (windowMinutes · 60000), 0.02, 1)`, `pace = clamp((left / 100) / timeLeft, 0.5, 2)`. Protected: `min(pace, 1)`.

A harness with several accounts (Claude, Codex) takes, over its usable accounts (not blocked; headroom null or > 0,
or a bar that was full when read and whose reset has come since: `updatedAt < resetsAt <= now`, in the window and the
engine alike):
`burn` if any burns (`burnUntil` = the soonest), `pace` = the highest, `unknown` only when all are.

A protected harness is judged before that filter: it is in `reserve` when any known reading is over its share,
blocked or out of headroom or not (its most-used bar decides). Staleness never lifts a quota block: a harness that
was out stays out until its `resetsAt` passes, whatever the age of the reading.

The settings in force are the Operator policy's (`policy.routing ?? DEFAULT_ROUTING`) in the window and the engine
alike; the copy in the snapshot is for outside readers (the shared agent scripts) only.

Account picks: with no burn in play the pick is exactly what it was before this feature (same headroom numbers,
same account kept for reviews and workers). A different login is chosen only when Auto account is on for that
provider: onto a login that is about to reset with room left, or off a login that is out. With Auto off the engine
never moves a run, even off a login that is out. The window scores the login the asking session runs on, as
the engine does. For a run, each side scores the login it starts workers on: the window the project's login, the
engine the lead's (both as before this feature). A review starts on the default login, as before, and follows the
same Auto rule.

Not changed on purpose: for a Claude or Codex login, and for a pool's dated quota block, a full bar whose reset time is
already behind the reading still counts as open, as before this feature. A provider can keep showing a finished window
until the next message, so the login is tried once rather than locked out. Cursor is not affected: its reserve goes by
usage, never by headroom.

## Ranking

`rankForRole(entries, stateOf)` replaces the plain weight sort inside `pickForRole` when `availability.routing` is
given (without it, behaviour is exactly as today):

1. Burn rows with weight > 0, soonest `burnUntil` first; ties by plan size × left, then weight, then list order.
   A row with weight 0 never burns: that is the per-model opt-out.
2. Other rows by `weight × pace`, highest first; ties keep list order.
3. Protected rows with an unknown reading go after every unprotected row. This is the one place where a user with
   no readings sees a different order than before the feature (Cursor listed first with no reading now goes last):
   protecting the plan wins over keeping the old order.

Reserve rows are not ranked: `blockedReason` returns a new reason `"reserve"` for them, checked after quota.
`blockedText`: `"kept in reserve (62% used, keeps 50%)"`. `skippedText` works unchanged.

`RolePick` gains `why?: string` when the pick came first because of burn or pace rather than plain weight, e.g.
`"Claude first: 43% left, resets in 14h"`. Callers that build a `note` append it, so the task card and
`sessions.start` reply say why.

Plan size (tie-breaks and display only): `planUnits(provider, plan)` from `planRank`: rank 1 → 20, 2 → 10, 3 → 5,
4 → 5, 5 → 3, 6 → 1, 7 → 1, 9 → 0.2.

## Account pick

`PickCandidate` gains `burnUntil?: number`. In `pickAccount`, inside the "room" group, candidates with `burnUntil`
come first for both roles (soonest first), then the existing order. Chip `"Ultra · resets in 14h"`, reason
`"Auto picked Ultra: 43% left and it resets in 14h."`. `accountCandidates` fills it from `meterState`.

## Where readings come from

- Window: `windowModelAvailability` passes `routing: { settings, stateOf(harness, model) }` built from the caches
  (`getCachedRateLimits`, `getCursorUsage`, `getHarnessUsage`, the plan cache). Never the network.
- Engine: `harness-quota.json` gains `meters?: Record<harness, MeterReading[]>` and `routing?: RoutingSettings`
  (additive, `v` stays 1; `parseQuotaSnapshot` cleans both and old files still parse). The writer fills them from
  the same caches and rewrites when they change. `host/orchestration.ts` builds the same `routing` from the file.
- `models.list`: each harness gains `routing: { state: "burn" | "reserve" | "normal" | "unknown", left?, resetsAt?,
  pace?, note? }`, each account gains `resetsAt?` and `burn?`, and the result gains `routing: { settings, notes:
  string[] }` (one line per burn or reserve harness). Update `docs/agent-access.md` and the CLI help text.

## Settings UI (Settings → Models and roles)

A compact "Usage" block above the role lists. Follow the screen's existing components and spacing; no new dividers.

- Switch: "Use up a plan before it resets", with "within [36] hours" and "when at least [10]% is left".
- Switch: "Balance by pace".
- "Keep in reserve": one line per protected harness with a percent field and remove; an "Add" picker for others.
  Cursor's line says "Grok access depends on Cursor usage".
- Live state, one line per installed harness that has a reading: plan, percent left, "resets in 14h", and a state
  word (`Using up first`, `In reserve`, `Ahead of pace`, `Behind pace`). Role rows that are first because of burn
  show the same `why` text.

## Tests

- `routingPolicy.test.ts`: every rule above, including: burn beats a higher weight; weight 0 never burns; a passed
  reset is fresh; a lone short pool never burns; protected never burns and pace never exceeds 1; reserve at the
  boundary; unknown protected goes last; pace clamps; two burn rows order by reset.
- `modelRoles.test.ts`: without `routing`, every existing test passes unchanged; with it, reserve skip text and `why`.
- `accountPick.test.ts`: burn first for lead and worker; excluded and blocked still win over burn.
- Snapshot: old file parses; `meters` and `routing` round-trip; stale readings ignored.
- Shared vectors: `tests/fixtures/routing-vectors.json` (already written; do not change its cases, add new ones at
  the end if needed). `settings: null` means `DEFAULT_ROUTING`; `protectedKeep: null` means not protected; numbers
  compare within 0.001; `burnUntil` is checked only when `expect.burn` is true. `routingPolicy.test.ts` runs every
  case through `meterState`. The Python port in the shared agent layer reads the same file.
- Smoke (`tests/smoke/usage-routing.json`): with seeded accounts (extend `monocode.smoke.accounts` with `usedPercent`,
  `windowMinutes`, `resetsAt`), Settings shows "Using up first" for the seeded plan, and a `sessions.start` by role
  picks it and says why; pick time under 50 ms.

## Out of scope

Per-project routing settings; changing a running session's model; fetching usage for harnesses that report none.
