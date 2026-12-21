import { useSyncExternalStore } from "react";
import { refreshAccountIdentity, smokeAccounts } from "../../providers/model/autoAccount";
import { loadCursorUsage } from "../../providers/model/cursorUsage";
import { loadHarnessUsage } from "../../providers/model/harnessUsage";
import { supportsAccountProfiles, supportsProviderAccounts } from "../../providers/model/providerAccounts";
import { loadRateLimits } from "../../providers/model/rateLimitsCache";
import type { HarnessId } from "../../sessions/model/session";
import { evaluateHealth, signInState, type HealthInputs, type HealthIssue } from "./accountHealth";
import { cachedLogin, gatherHealthInputs } from "./healthInputs";

const KEY = "monocode.accountHealth.v1";
const HOUR = 3_600_000;
export type HealthSettings = {
  remind: boolean;
  everyMinutes: number;
  warnHours: number;
  muted: string[];
  snoozedUntil: Record<string, number>;
  remindedAt: number;
  seen: string[];
  /** Sign-outs the last full check found, so a restart followed by a failed read still shows them. */
  knownOut: string[];
  /** When a muted, snoozed, seen or known issue was last found fixed. Shared by all windows. */
  goneAt: Record<string, number>;
};
export type HealthRow = HealthIssue & { muted: boolean; snoozed: boolean };
type Login = { harness: HarnessId; accountId?: string };
type CheckOptions = { force?: boolean; login?: Login };

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
}

function settingsFrom(value: Partial<HealthSettings> | null): HealthSettings {
  const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
  return {
    remind: typeof value?.remind === "boolean" ? value.remind : true,
    everyMinutes: positive(value?.everyMinutes) ? value.everyMinutes : 30,
    warnHours: positive(value?.warnHours) ? value.warnHours : 72,
    muted: ids(value?.muted),
    snoozedUntil: Object.fromEntries(Object.entries(value?.snoozedUntil ?? {}).filter(([, n]) => positive(n))),
    remindedAt: positive(value?.remindedAt) ? value.remindedAt : 0,
    seen: ids(value?.seen),
    knownOut: ids(value?.knownOut),
    goneAt: Object.fromEntries(Object.entries(value?.goneAt ?? {}).filter(([, n]) => positive(n))),
  };
}

let stored: string | null = null;
let settings = settingsFrom(null);
let inputs: HealthInputs | undefined;
let checkedAt = 0;
let issues: HealthRow[] = [];
let signInsKey = "[]";
let wake: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const settingsListeners = new Set<() => void>();

export function loadHealthSettings(): HealthSettings {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return settings;
  }
  if (raw !== stored) {
    stored = raw;
    try {
      settings = settingsFrom(raw && JSON.parse(raw));
    } catch {
      settings = settingsFrom(null);
    }
  }
  return settings;
}

function writeSettings(next: HealthSettings): boolean {
  const raw = JSON.stringify(next);
  if (raw === stored) return true;
  try {
    localStorage.setItem(KEY, raw);
  } catch {
    // A failed claim must not result in one banner from every window.
    return false;
  }
  stored = raw;
  settings = next;
  for (const listener of settingsListeners) listener();
  return true;
}

/** How long an issue must stay away before its mute, snooze and "seen" mark are forgotten. */
const FORGET_MS = 15 * 60_000;

/** The one lock for every write of the shared settings that another window could be making too. */
export const HEALTH_LOCK = "account-health";

/**
 * One check without an issue proves little: a network error, a cold window or a failed native read hides it
 * for a while. Forgetting its mute then would un-mute it and send a new banner when it returns. So the time
 * it went away is kept (for every window), and the rest is forgotten a quarter of an hour on.
 */
function forget(active: ReadonlySet<string>) {
  const now = Date.now();
  const prefs = loadHealthSettings();
  const goneAt: Record<string, number> = {};
  const gone = (id: string) => {
    if (active.has(id)) return false;
    // A clock set back starts the wait again.
    const since = Math.min(prefs.goneAt[id] ?? now, now);
    if (now - since >= FORGET_MS) return true;
    goneAt[id] = since;
    return false;
  };
  const muted = prefs.muted.filter((id) => !gone(id));
  const seen = prefs.seen.filter((id) => !gone(id));
  // Kept whether or not reminders are on: `seen` is only written when a banner is claimed.
  const out = [...active].filter((id) => id.startsWith("signedOut:"));
  const knownOut = [...new Set([...prefs.knownOut, ...out])].filter((id) => !gone(id));
  const snoozedUntil = Object.fromEntries(
    Object.entries(prefs.snoozedUntil).filter(([id, until]) => until > now && !gone(id)),
  );
  writeSettings({ ...prefs, muted, seen, knownOut, snoozedUntil, goneAt });
}

function publish(now: number, clean = false) {
  if (!inputs) return;
  const prefs = loadHealthSettings();
  const rows = evaluateHealth({ ...inputs, warnHours: prefs.warnHours }, now);
  const active = new Set(rows.map(({ id }) => id));
  // A snooze ends by the clock.
  const snoozedUntil = Object.fromEntries(Object.entries(prefs.snoozedUntil).filter(([, until]) => until > now));
  if (clean) {
    // Under the reminder's lock, so this never overwrites a claim another window is making just now.
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks) void locks.request(HEALTH_LOCK, () => forget(active)).catch(() => {});
    else forget(active);
  }
  clearTimeout(wake);
  const earliest = Math.min(...Object.values(snoozedUntil));
  if (Number.isFinite(earliest)) {
    wake = setTimeout(() => publish(Date.now(), true), Math.min(earliest - now, 2_147_483_647));
  }
  const next = rows.map((row) => ({
    ...row, muted: prefs.muted.includes(row.id), snoozed: snoozedUntil[row.id] > now,
  }));
  const key = JSON.stringify(currentSignIns(now));
  if (key === signInsKey && JSON.stringify(issues) === JSON.stringify(next)) return;
  signInsKey = key;
  issues = next;
  for (const listener of listeners) listener();
}

export function saveHealthSettings(patch: Partial<HealthSettings>): boolean {
  const before = loadHealthSettings();
  if (!writeSettings(settingsFrom({ ...before, ...patch }))) return false;
  if (patch.muted || patch.snoozedUntil || patch.warnHours != null) {
    publish(Date.now(), settings.warnHours !== before.warnHours);
  }
  return true;
}

export function muteIssue(id: string, on: boolean) {
  const muted = loadHealthSettings().muted.filter((other) => other !== id);
  if (on) muted.push(id);
  saveHealthSettings({ muted });
}

export function snoozeIssues(ids: string[], now: number) {
  const snoozedUntil = { ...loadHealthSettings().snoozedUntil };
  for (const id of ids) snoozedUntil[id] = now + HOUR;
  saveHealthSettings({ snoozedUntil });
}

function onStorage(event: StorageEvent) {
  if (event.key !== KEY && event.key !== null) return;
  loadHealthSettings();
  publish(Date.now());
  for (const listener of settingsListeners) listener();
}

function subscribe(set: Set<() => void>, listener: () => void) {
  set.add(listener);
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    set.delete(listener);
    if (!listeners.size && !settingsListeners.size && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function subscribeHealth(listener: () => void) {
  return subscribe(listeners, listener);
}

function subscribeSettings(listener: () => void) {
  return subscribe(settingsListeners, listener);
}

export function useHealthSettings() {
  return useSyncExternalStore(subscribeSettings, loadHealthSettings);
}

export function currentHealth(): HealthRow[] {
  return issues;
}

export function useHealthIssues() {
  return useSyncExternalStore(subscribeHealth, currentHealth);
}

/** For the loop's stop: no timer may outlive the window's last listener. */
export function stopHealthTimers() {
  clearTimeout(wake);
  wake = undefined;
}

export function lastHealthCheck() {
  return checkedAt;
}

export function currentSignIns(now: number) {
  return inputs?.logins.map(({ harness, accountId }) => ({
    harness, accountId, ...accountSignIn(harness, accountId, now),
  })) ?? [];
}

export function accountSignIn(harness: HarnessId, accountId: string, now: number) {
  const checked = inputs?.logins.find((l) => l.harness === harness && l.accountId === accountId);
  const seeds = smokeAccounts();
  const cached = cachedLogin(harness, accountId, checked ? checkedAt : now, seeds);
  const login = checked && !seeds ? { ...checked, usage: cached.usage } : cached;
  return {
    signIn: signInState(login, now),
    ...(login.endsAt != null ? { signInEndsAt: login.endsAt } : {}),
  };
}

async function refreshLogin({ harness, accountId = "default" }: Login) {
  if (smokeAccounts()) return;
  if (supportsProviderAccounts(harness)) {
    await Promise.all([
      loadRateLimits(harness, accountId, true),
      supportsAccountProfiles(harness) && refreshAccountIdentity(harness, accountId),
    ]);
  } else if (harness === "cursor") {
    await loadCursorUsage(true);
  } else if (harness === "antigravity" || harness === "grok" || harness === "opencode") {
    await loadHarnessUsage(harness, true);
  }
}

let pending: Promise<HealthRow[]> | undefined;
const refreshes = new Map<string, Login>();

function previousOut() {
  // A login some window has since found signed in is not "known signed out", though its mute is still kept.
  const { seen, muted, snoozedUntil, knownOut, goneAt } = loadHealthSettings();
  return [...seen, ...muted, ...Object.keys(snoozedUntil), ...knownOut, ...issues.map((row) => row.id)]
    .filter((id) => id.startsWith("signedOut:") && !Object.prototype.hasOwnProperty.call(goneAt, id));
}

// A little under the 5-minute timer that drives the checks, so a check that starts a moment early still reads.
const OUT_REREAD_MS = 5 * 60_000 - 30_000;
let outReadAt = 0;
/** Logins already read once because their sign-in was gone from disk while usage still said fine. */
const contradictionRead = new Set<string>();

/** The 5-minute usage refresh (`primeAccountCandidates`) covers Claude and Codex accounts only: no meter seat, no Devin. */
export function refreshedByTimer({ harness, accountId }: { harness: HarnessId; accountId: string }) {
  return (harness === "claude" || harness === "codex") && !accountId.startsWith("meter-");
}

/**
 * Nothing reads the usage of a meter seat, or of a harness without accounts, until its meter is opened, and
 * most of them keep no sign-in file this check can look at. So each is read the ordinary way once an hour,
 * or a sign-out would go unseen. Not awaited: a slow command must not hold up what is already known.
 */
const ROUTINE_READ_MS = 60 * 60_000;
const routineReadAt = new Map<string, number>();

function routineReads(logins: HealthInputs["logins"], now: number) {
  if (smokeAccounts()) return;
  const reads: Promise<unknown>[] = [];
  for (const { harness, accountId } of logins) {
    const key = `${harness}:${accountId}`;
    if (refreshedByTimer({ harness, accountId })) continue;
    const last = routineReadAt.get(key);
    // A clock set back must not stop the reads.
    if (last != null && now >= last && now - last < ROUTINE_READ_MS) continue;
    routineReadAt.set(key, now);
    // Already being read by this check.
    if (refreshes.has(key)) continue;
    reads.push(refreshLogin({ harness, accountId }).catch(() => undefined));
  }
  if (!reads.length) return;
  void Promise.all(reads)
    .then(() => pending)
    .then(() => recheckHealth())
    .catch(() => undefined);
}

/**
 * Nothing else re-reads a meter seat or a harness without accounts once it says "signed out", so a sign-in
 * done outside the app would never clear it.
 */
function rereadKnownOut(now: number) {
  // A clock set back must not stop the re-reads.
  if (now >= outReadAt && now - outReadAt < OUT_REREAD_MS) return;
  outReadAt = now;
  for (const { kind, harness, accountId } of issues) {
    if (kind !== "signedOut" || !harness || !accountId) continue;
    if (refreshedByTimer({ harness, accountId })) continue;
    const key = `${harness}:${accountId}`;
    if (!refreshes.has(key)) refreshes.set(key, { harness, accountId });
  }
}

async function check() {
  let next: HealthInputs;
  let confirmed = false;
  rereadKnownOut(Date.now());
  for (;;) {
    // A sign-in can finish while the periodic check is waiting on the native reads.
    const requested = [...refreshes.values()];
    for (const { harness, accountId } of requested) routineReadAt.set(`${harness}:${accountId ?? "default"}`, Date.now());
    await Promise.all(requested.map((login) => refreshLogin(login).catch(() => undefined)));
    next = await gatherHealthInputs(loadHealthSettings().warnHours);
    for (const login of requested) {
      // A newer request for the same login may have arrived while this one was being read.
      const key = `${login.harness}:${login.accountId ?? "default"}`;
      if (refreshes.get(key) === login) refreshes.delete(key);
    }
    if (refreshes.size) continue;
    // A cold window can have no usage yet when another has already reported a sign-out.
    next.previousOut = previousOut();
    if (confirmed) break;
    confirmed = true;
    const now = Date.now();
    for (const login of next.logins) {
      const { harness, accountId, endsAt } = login;
      const key = `${harness}:${accountId}`;
      if (endsAt != null && endsAt <= now) continue;
      // A slow Keychain or a half-written file reads like a sign-out, so a first "signed out" is read
      // once more before anyone is told.
      const firstOut = signInState(login, now) === "out" && !next.previousOut.includes(`signedOut:${key}`);
      // The sign-in is gone from disk but an old usage reading still says fine: only a new read can tell.
      // Read once, not on every check: a harness that keeps its sign-in somewhere this check does not
      // look would otherwise run its usage command for good.
      const contradicts = !refreshedByTimer(login) && login.usage === "ok" && login.credential === "absent";
      const reread = contradicts && !contradictionRead.has(key);
      if (contradicts) contradictionRead.add(key);
      else contradictionRead.delete(key);
      if (firstOut || reread) refreshes.set(key, { harness, accountId });
    }
    routineReads(next.logins, now);
    if (!refreshes.size) break;
  }
  inputs = next;
  checkedAt = Date.now();
  publish(checkedAt, true);
  return issues;
}

export function recheckHealth(opts: CheckOptions = {}): Promise<HealthRow[]> {
  if (opts.force && opts.login) {
    const { harness, accountId } = opts.login;
    refreshes.set(`${harness}:${accountId ?? "default"}`, opts.login);
  }
  return pending ??= check().finally(() => { pending = undefined; });
}
