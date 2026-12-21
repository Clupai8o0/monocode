# Account health reminders (22 Dec 2026)

Owner's request: "If an account is logged out or will be logged out soon or some configs are weird then notify to
constantly remind to fix."

MonoCode keeps a list of **health issues**. While the list is not empty it shows a notice that does not go away and
sends a banner every 30 minutes, until each issue is fixed (or the owner mutes it in Settings).

## 1. The issue list

```ts
// src/features/accountHealth/model/accountHealth.ts (pure, no imports from React, Tauri or stores)
export type HealthKind = "signedOut" | "expiring" | "setup";
export type HealthFix =
  | { type: "signIn"; harness: HarnessId; accountId?: string }
  | { type: "settings"; section: "providers" | "models" | "agents" }
  | { type: "none" };
export type HealthIssue = {
  id: string;          // stable for as long as the problem lasts (see table)
  kind: HealthKind;
  severity: 2 | 1;     // 2 = work is blocked now; 1 = soon, or odd
  harness?: HarnessId;
  accountId?: string;
  title: string;       // "Claude (Work) is signed out"
  detail: string;      // one sentence: what to do
  fix: HealthFix;
  until?: number;      // expiring: when the sign-in ends (unix ms)
};
export function evaluateHealth(inputs: HealthInputs, now: number): HealthIssue[];
```

Sorted by severity (2 first), then `id`. `HealthInputs` is plain data (see section 2), so every rule is unit-tested
without mocks.

| id | When | severity | Title | Detail | Fix |
|---|---|---|---|---|---|
| `signedOut:<harness>:<accountId>` | sign-in state is `out` (section 2) | 2 | `<Harness> (<label>) is signed out` (no brackets for a harness with one login) | `Sign in again so work can run on it.` | signIn |
| `expiring:<harness>:<accountId>` | sign-in state is `in` or `unknown`, `endsAt` is known, `now < endsAt <= now + warnHours` | 1 | `<Harness> (<label>) sign-in ends in 2 days` (`in 5 h`, `in 20 min`) | `Use it or sign in again before <day, time>.` | signIn |
| `setup:folder:<provider>:<accountId>` | a named account's folder is a broken link, missing or not a folder | 2 | `<label>'s account folder is missing` / `... points nowhere` | `Remove the account and add it again, or fix the link at <path>.` | settings providers |
| `setup:duplicate:<provider>:<accountIdA>+<accountIdB>` (the two ids sorted) | two accounts of one provider are signed in with the same email | 1 | `<Provider> accounts <A> and <B> are the same login` | `Sign one of them in with a different login, or remove it.` | settings providers |
| `setup:policy` | the agent rules file exists but cannot be read as rules | 2 | `The agent rules file can't be read` | `MonoCode is using the built-in rules. Fix or delete <path>.` plus the parse error, cut to 120 characters | settings agents |
| `setup:missing:<harness>` | a harness the model roles can pick is not installed | 1 | `<Harness> is in your model roles but isn't installed` | `Install it, or take it out of Settings, Models and roles.` | settings models |
| `setup:snapshot` | saving `harness-quota.json` failed on the last two tries | 1 | `MonoCode can't save usage for agents` | `Model picks outside the window use old numbers. <error>` | none |

A sign-in whose `endsAt` has passed counts as `out`.

### Which logins count

- Claude and Codex: every account the app lists, the default one and named ones, meter-only ones too.
- Cursor, Grok, Antigravity, Devin, OpenCode: only when installed **and** the model roles can pick them (a harness in a
  role list or with a weight above 0). A harness the owner does not route to is never nagged about.

## 2. Sign-in state

One state per login: `in`, `out` or `unknown`, plus an optional `endsAt`.

| Order | Evidence | State |
|---|---|---|
| 1 | the last usage read succeeded | `in` |
| 2 | the last usage read failed with a signed-out message (`signedOutText`, below) | `out` |
| 3 | the credential check says `absent` | `out` |
| 4 | anything else: network error, timeout, never read, "usage updates after your next Claude message" | `unknown` |

- `unknown` never makes a `signedOut` issue. It keeps an earlier one until a read says `in`, or until the credential
  check says `present` while no usage read says signed out (a login whose usage can't be read must not nag for good).
- A first `out` reading is read once more (usage forced) before anyone is told: a slow Keychain reads the same.
- The Claude credential check says `absent` only when nothing is there (no Keychain item, and no file or a whole file
  with no sign-in). A locked Keychain, a timeout or a damaged file is `unknown`.
- A signed-out meter seat, Cursor, Grok, Antigravity, Devin or OpenCode is re-read every 5 minutes, since the usual
  usage refresh covers Claude and Codex accounts only. One of these whose sign-in is gone from disk
  while an old usage reading still says fine is read again once.
- A deleted folder of a named account is made again on next use and then shows as signed out, so `missing` is only
  reported when the path itself can't be worked out.
- `signedOutText(message)` is the one test, exported from `rateLimits.ts` and used by `providerSignedOut`. Today's
  pattern plus `not logged in|log in again|login required|unauthenticated`. `needsProviderLogin` and
  `isHarnessAuthError` are left alone.
- Usage reads come from the caches the app already has: `getCachedRateLimits` (Claude, Codex), `lastCursorUsage`,
  `lastHarnessUsage` (Antigravity, Grok, OpenCode), Devin's rate limits. The check itself starts no harness CLI and makes no network call and never waits on one; a forced re-read (after a sign-in, a first `out`, or a stale signed-out login) is an ordinary usage read.
- A meter seat, Cursor, Grok, Antigravity, Devin or OpenCode has its usage read the ordinary way once an hour
  (at launch first), in the background, because nothing else reads it until its meter is opened and most keep no
  sign-in file to look at. When the read lands, a new check uses it.

### Credential check (new native command, section 5)

`provider_credential_status(provider, accountId?)` gives `{ state: "present" | "absent" | "unknown", endsAtMs?, renewable }`.

| Provider | Where | `absent` | `endsAtMs` |
|---|---|---|---|
| claude | the reader `fetch_claude_usage` already uses (Keychain, then `.credentials.json`) | no access token | `claudeAiOauth.refreshTokenExpiresAt` when there is a refresh token; else `expiresAt` |
| codex | `auth.json` in the account's folder (default: `CODEX_HOME` or `~/.codex`) | file missing, or no `tokens.access_token` and no `OPENAI_API_KEY` | none when there is a refresh token or an API key; else the access token's JWT `exp` |
| grok | `~/.grok/auth.json` | file missing, or no entry with a `key` or `refresh_token` | the entry's `expires_at` only when it has no refresh token |
| others | | always `unknown` | |

A token that renews itself is never "expiring". The command never returns, logs or prints a token. In a smoke run it
returns `unknown`.

## 3. Reminders

Settings, in `localStorage` key `monocode.accountHealth.v1`:
`{ remind: true, everyMinutes: 30, warnHours: 72, muted: string[], snoozedUntil: Record<id, ms>, remindedAt: ms, seen: string[], knownOut: string[], goneAt: Record<id, ms> }`.

- **Active issue** = not muted, not snoozed.
- **Notice** (section 4): on screen in every window while there is an active issue. It has no "dismiss for good".
- **Later**: snoozes every issue on the notice for 60 minutes. It comes back by itself.
- **Mute**: only in Settings. A muted issue stays listed there as muted.
- **Banner**, sent with the existing `show_notification` command and the session id `account-health`:
  - at once when an active issue's id is not in `seen` (title `Fix: <issue title>`, body the detail; several new
    ones at once: title `N things need fixing`, body their titles);
  - then one every `everyMinutes` while any issue is active: one issue uses its own title and detail; more than one
    use `N things need fixing` and the titles joined by a line break;
  - skipped while any window of the app is focused (the notice is on screen); `remindedAt` still moves;
    when the window list cannot be read, the window goes by its own focus;
  - its own switch (`remind`), separate from the session notification switch; it still needs the OS permission. Sound
    follows the sounds setting, as session banners do;
  - `remindedAt` and `seen` are shared by all windows, read and written in one step, so two windows never both send.
    The clean-up of fixed ids takes the same cross-window lock.
- A click on the banner brings the window forward and opens Settings, Providers.
- A snooze ends by the clock. A fixed issue's id leaves `seen`, `muted` and `snoozedUntil` only after it has stayed
  away for 15 minutes (`goneAt` holds when it went, for every window), so an issue that drops out for one check (a
  failed read, a cold window) keeps its mute and sends no new "first sight" banner when it returns. An id in `goneAt`
  no longer counts as "known signed out", so a later `unknown` reading does not bring it back. No "fixed" banner.
- Every check reads `operator-policy.json` again, so a file fixed or broken outside the app is noticed.
- `knownOut` holds the sign-outs the last full check found, whether or not reminders are on, so a restart followed
  by a read that cannot tell still shows them. It follows the same 15-minute rule.
- The Claude usage read says "Claude not signed in" only when nothing is there (no Keychain item and no file, or a
  blank item). A Keychain that did not answer or a file that could not be read says "could not be read", which is
  `unknown`, never a sign-out.
- `dueReminder(state, issues, now)` is a pure function with its own tests.

Checks run at start (after the first account read), on the existing 5-minute account timer, when the window regains
focus if the last check is over 60 seconds old, and straight after a sign-in from the notice or Settings finishes
(forced re-read of that login).

## 4. What the owner sees

- **Notice** `src/features/accountHealth/ui/AccountHealthNotice.tsx`: bottom right, the same card as
  `HarnessUpdateNotice` (340 px, `GlassBackdrop`, `rounded-xl`), stacked above it when both show.
  - Line 1: the top issue's title, 13 px semibold. Line 2: its detail, 12 px, `text-content/60`.
  - More issues: up to three more titles as plain 12 px lines under it, then `and N more`. No dividers, no icons row,
    no colour fill; a 6 px amber dot before the title for severity 1 and a red one for severity 2 is the only colour.
  - Buttons, right-aligned: `Later` (quiet), then the fix: `Sign in` or `Open Settings`. No fix button for `none`.
  - `Sign in` opens `ProviderSignInDialog` for that harness and account (the dialog gains an optional `accountId`).
    A harness with no sign-in flow in the app shows `Open Settings` instead.
  - When the OS permission is not granted: one 12 px line `Banners are off, so this only shows in the app.` with a
    `Turn on` text button (the existing permission request, then the OS settings page).
  - `role="status"`, focus-visible rings on both buttons, enter/exit 160 ms opacity and 4 px translate, none with
    `prefers-reduced-motion`.
- **Settings, Providers**: a block `Account reminders` above the accounts list
  (`src/features/accountHealth/ui/AccountHealthSettings.tsx`): the switch `Remind me until it's fixed`, `Every`
  (15 min, 30 min, 1 h, 3 h), `Warn before a sign-in ends` (1 day, 3 days, 7 days), then each current issue as a row:
  title, detail, the fix button and `Mute` / `Unmute`. With no issues: `Every account is signed in and set up.`
- The account rows in Settings keep their current status text.

## 5. Native side

`src-tauri/src/account_health.rs`, registered in `lib.rs`:

```rust
#[tauri::command] pub async fn provider_credential_status(app, provider: String, account_id: Option<String>) -> CredentialStatus
#[tauri::command] pub async fn provider_account_folders(app, accounts: Vec<AccountRef>) -> Vec<AccountFolder>
// CredentialStatus { state: "present" | "absent" | "unknown", ends_at_ms: Option<i64>, renewable: bool }   (camelCase to the window)
// AccountRef { provider, id }   AccountFolder { provider, id, state: "ok" | "missing" | "brokenLink" | "notFolder", path }
```

- `provider_account_folders` only looks (`symlink_metadata`, then `metadata`). It creates nothing. If the app makes an
  account's folder on first use, a folder that is merely not made yet reports `ok`; only a broken link or a file in
  its place is a problem then.
- Unit tests in the module: each provider's present, absent, renewable and ends-at cases from temp folders; a broken
  link; no token text in any `Debug` or error output.

## 6. For agents and scripts

- `harness-quota.json` gains `health: { id, kind, severity, harness?, accountId?, title, until? }[]` (active and muted
  alike, with `muted: true` on muted ones). Absent means an older app, not "no issues".
- `models.list` (`monocode app`): each account gains `signIn: "in" | "out" | "unknown"` and `signInEndsAt?`; the reply
  gains `health` (same rows). `docs/agent-access.md` says so.

## 7. Smoke seam and proof

- `monocode.smoke.accounts` entries gain `signedOut?: boolean` and `signInEndsAt?: number | "+2h"`.
- New key `monocode.smoke.health`: `{ folders?: Record<"provider:id", "missing" | "brokenLink">, policyError?: string, everySeconds?: number }`
  (`everySeconds` replaces `everyMinutes` so a run can see a repeat). Listed in `rebuildKeys.ts` beside the other
  smoke keys.
- Banner decisions are counted like session banners (`bannerCountsForSmoke`, kinds `health` and `health-again`).
- `tests/smoke/account-health.json`: a signed-out Claude account shows the notice; one `health` banner; a repeat
  arrives; `Later` hides it; signing in (seed flipped, forced check) clears it with no new banner; a sign-in ending
  in 2 h shows the "ends in" notice; Settings lists it; `Mute` hides the notice.

### Speed

| Check | Budget |
|---|---|
| `evaluateHealth` for 20 accounts and 6 harnesses | under 2 ms (unit test, average of 200 runs) |
| notice on screen after the seed changes and a check runs | under 1,000 ms (smoke step) |
| a routine health check | no harness CLI, no network; two native calls (the Claude one reads the Keychain with one `security` call, as the usage read does) |
| `ui-ready` in the smoke run | not slower than the usage-routing run's budget |

## 8. Not in this change

- `needsProviderLogin` and `isHarnessAuthError` keep their own tests.
- No phone push: the phone hub has no alert path yet.
- Only Claude says ahead of time when a sign-in ends. For the others a sign-out is caught on the next check.
