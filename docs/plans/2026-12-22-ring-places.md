# Contract: Ring only at saved places (22 Dec 2026)

Spec: `monocode/.claude/plans/specs/port-ring-places.md`. Behaviour ported from the old app's
`src-tauri/src/fork_location.rs` (branch `mine`, read with `git show "mine:src-tauri/src/fork_location.rs"`);
port the behaviour, not the code, and keep it small.

## Files
| Side | File | Owner |
|---|---|---|
| Rust | `src-tauri/src/ring_places.rs` (+ `ring_places/` submodules if wanted) | builder A |
| Rust glue | `lib.rs` (mod, `start` in setup, commands), `notifications.rs` (`sound && ring_places::ring_allowed()`), `Cargo.toml` (`objc2-core-location = "0.3.2"`), `Info.plist`, `Entitlements.plist` | lead |
| TS | `src/features/ringPlaces/model/ringPlaces.ts` (+ test), `src/features/ringPlaces/ui/RingButton.tsx` (+ test) | builder B |
| TS glue | `sounds.ts` (`playCue` returns false when `!ringAllowed()`), `UsageFooter.tsx` (mount the button) | lead |
| Smoke | `tests/smoke/port-ring-places.json`, `-b.json`, `tests/smoke/ring-places-check.mjs` | lead |

## Files on disk
- Folder: `$HOME/.local/state/monocode-fork/`. In **debug builds only**, env `MONOCODE_PLACES_DIR` replaces it.
- `places.json`: `{"mode":"places"|"always"|"never","places":[{"name","address"?,"lat"?,"lon"?,"radius"}]}`.
  Missing file = mode `places`, no places. Radius default 150, clamped 50..2000. Max 20 places, name max 40 chars.
  Unparseable file = `broken`: decide as if no places (ring), and every change command returns
  `Err("places.json can't be read. Fix or delete it, then try again.")`; never overwrite it.
  Save = write `places.json.tmp` then rename. Keep `address` when rewriting.
- `location.json`: exactly `{"at":<unix secs u64>,"place":<string|null>,"reason":<reason>,"ring":<bool>}`
  (serde_json `json!` gives this key order), written tmp + rename, every 60 s and on every status change.

## Decision (pure function, unit-tested)
`decide(config, fix, permission, now) -> Decision { ring, place, reason }`, in this order:
| Case | ring | reason |
|---|---|---|
| mode always | true | `always` |
| mode never | false | `never` |
| no place with lat and lon (or broken file) | true | `noPlaces` |
| permission denied or off | true | `denied` |
| no fix, or fix older than 15 min | true | `noFix` |
| fix inside a place (distance <= radius + min(accuracy, 100) m; nearest wins) | true | `atPlace` (+ place name) |
| otherwise | false | `away` |
Distance: haversine, earth radius 6 371 000 m.

## Rust API (`ring_places.rs`)
- `pub fn start(app: &AppHandle)` called once in setup. If `crate::smoke::is_enabled(app)` and `MONOCODE_PLACES_DIR`
  is unset: **inert** (no thread, no CoreLocation, no file writes; `ring_allowed()` true; commands return an inert
  status with `mode` from defaults, `reason:"always"`, `ring:true`, `error:"off in smoke runs"`).
  Otherwise one background thread: every 60 s (`MONOCODE_RING_TICK_MS` in debug builds, min 100) it writes
  `location.json`, emits the status event if the decision changed since last emit (a fix going stale), and requests a
  fix if mode is `places`, a located place exists, and the last request was >= poll ago. Poll = 180 s, 720 s while
  power saving (`MONOCODE_RING_POLL_MS` in debug builds overrides both, min 100). The thread is woken early
  (Condvar) by mode change, add, remove and saving change.
- Location source: macOS real = `CLLocationManager` on the main thread (`run_on_main_thread`), desired accuracy
  hundred metres, `requestWhenInUseAuthorization` when not determined, `requestLocation()` (one shot) when granted;
  delegate methods `didUpdateLocations`, `didFailWithError` (ignore code 0), `locationManagerDidChangeAuthorization`.
  The old module has a working objc2 delegate to copy. Not macOS: permission `off`, never a fix.
  **Fake source** (debug builds only): env `MONOCODE_FAKE_LOCATION=<path>`. Each fix request reads that file:
  `{"lat":n,"lon":n,"accuracy":n}` = a fix now with permission granted; `{"permission":"denied"|"off"|"prompt"}` =
  that permission, fix cleared; missing or unreadable = permission granted, no new fix. The real source is never
  created when the fake is set.
- `pub fn ring_allowed() -> bool`: one mutex read, `decide(...).ring`; true when inert or before start.
- Commands (all registered in `lib.rs` by the lead; names exact):
  - `ring_places_status() -> Status`
  - `ring_places_set_mode(mode: Mode) -> Result<Status, String>`
  - `ring_places_add_here(name: String, radius: Option<f64>) -> Result<Status, String>` (async): asks for a fix now,
    waits up to 10 s for a fix younger than 60 s; replaces a same-name place (case-insensitive). Errors:
    `"Give the place a name"`, `"Location is off for MonoCode. Allow it in System Settings."`,
    `"No location yet. Try again in a moment."`, `"At most 20 places"`.
  - `ring_places_remove(name: String) -> Result<Status, String>`
  - `ring_places_set_saving(on: bool)`
  - `ring_places_open_settings() -> Result<(), String>` (opens
    `x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices`)
- Event `ring-places://status`, payload `Status`, after every change (mode, places, fix, permission, error,
  decision going stale).
- `Status` (camelCase JSON): `mode`, `ring`, `place: string|null`, `reason`, `permission:
  "prompt"|"granted"|"denied"|"off"|"unknown"`, `fixAgeSecs: number|null`, `accuracy: number|null`,
  `places: [{name, radius, located, distance: number|null, here: bool}]` (no addresses), `error: string|null`,
  `saving: bool`, `pollSecs: number`.

## TS API (`src/features/ringPlaces/model/ringPlaces.ts`)
- Types `RingMode`, `RingReason`, `RingStatus`, `RingPlace` mirroring the above.
- Store: `ringStatus(): RingStatus | null`, `subscribeRing(fn): () => void`, `useRingStatus()`. Starts lazily on first
  subscribe or `ringAllowed()` call, only when `isTauri()` from `@tauri-apps/api/core` is true: listen to the event
  first, then invoke `ring_places_status`; subscribe to `subscribePower` (`src/features/power/model/powerMode.ts`)
  and send `ring_places_set_saving` with `powerSaving()` at start and on change (only when it changes).
  No timers in TS.
- `ringAllowed(): boolean`: no IPC; true when not in Tauri, when status is null (unknown fails open), else `status.ring`.
- Actions: `setRingMode(mode)`, `addHere(name)`, `removePlace(name)`, `openLocationSettings()`: invoke and put the
  returned status in the store.
- Words: `ringLabel(s)` (footer: place name when `atPlace`, `Ringing` when ring, `Silent` otherwise; `Alerts` when
  null), `ringSentence(s)`:
  - atPlace `Ringing: you are at Home.` · always `Ringing everywhere.` · never `Silent everywhere. Banners still show.`
  - away `Silent: not at a saved place. Banners still show.` · noPlaces `Ringing: no saved places yet.`
  - denied: permission off → `Ringing: Location Services are off on this Mac.`; else
    `Ringing: location is off for MonoCode.` · noFix: permission prompt → `Ringing until you allow location for MonoCode.`;
    else `Ringing: finding where you are…`
  - `formatDistance(m)`: `< 1000` → `"120 m away"`, else `"1.4 km away"`; null → null.
- Test helper `resetRingPlacesForTests()`.

## UI (`src/features/ringPlaces/ui/RingButton.tsx`)
- `export function RingButton({ inset }: { inset?: boolean })`: renders nothing when not in Tauri; else a footer
  button styled like the footer's Terminal button (`h-5`, `rounded-full px-2` when inset, `rounded-md px-1.5`
  otherwise), `Bell`/`BellOff` icon from `src/shared/ui/icons` + `ringLabel`, `data-ring-button`,
  `data-ring={String(ring)}`, `aria-label="Alert sounds: <label>"`, `aria-expanded`.
- Click opens a `Popover` (`src/shared/ui/Popover`, as `RunningTerminalChip` in `UsageFooter.tsx` uses it, side top,
  align end) with `data-ring-panel`, `aria-label="Alert sounds"`, width about 18rem:
  title `Alert sounds`, `ringSentence`, an `Open Location settings` link button when permission is denied or off
  and mode is places; `role="radiogroup"` with three `role="radio"` buttons **Saved places** / **Always** / **Never**;
  place rows (`data-ring-place-row`, name, `here` tag in accent when `here`, detail = distance or `No point saved`,
  remove `X` with `aria-label="Remove <name>"`); empty text `No places yet. Add this one below.`;
  a name input (`aria-label="Place name"`, placeholder `Name this place, e.g. Uni`, maxLength 40) and
  `Add this place` button (disabled while busy or empty name); errors in `role="alert"`.
- The panel renders from the cached status (no IPC before first paint). No dividers.

## Added after the shared "same shape" rule (22 Dec, lead)
- Feature switch `ringPlaces` in `featureSwitches.ts`, on by default, needs restart. Off = no footer chip, no
  location requests, no `location.json` writes (alerts.py then sees a stale file and rings), all sounds ring.
- Rust stays idle until the frontend calls `ring_places_set_enabled(on: bool)`; the TS store sends it at start with
  `isFeatureOn("ringPlaces")`. Before that `ring_allowed()` is true and nothing is written or requested.
- The footer entry uses `USAGE_CHIP_CLASSES` from `src/app/shell/UsageProviderChip.tsx` (footer / inset variants),
  so it looks like the usage chips.
