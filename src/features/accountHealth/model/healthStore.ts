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

function publish(now: number, clean = false) {
  if (!inputs) return;
  const prefs = loadHealthSettings();
  const rows = evaluateHealth({ ...inputs, warnHours: prefs.warnHours }, now);
  const active = new Set(rows.map(({ id }) => id));
  const snoozedUntil = Object.fromEntries(Object.entries(prefs.snoozedUntil)
    .filter(([id, until]) => until > now && (!clean || active.has(id))));
  if (clean) {
    const muted = prefs.muted.filter((id) => active.has(id));
    const seen = prefs.seen.filter((id) => active.has(id));
    if (muted.length !== prefs.muted.length || seen.length !== prefs.seen.length ||
        Object.keys(snoozedUntil).length !== Object.keys(prefs.snoozedUntil).length) {
      writeSettings({ ...prefs, muted, seen, snoozedUntil });
    }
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
  const { seen, muted, snoozedUntil } = loadHealthSettings();
  return [...seen, ...muted, ...Object.keys(snoozedUntil), ...issues.map((row) => row.id)]
    .filter((id) => id.startsWith("signedOut:"));
}

async function check() {
  let next: HealthInputs;
  let confirmed = false;
  for (;;) {
    // A sign-in can finish while the periodic check is waiting on the native reads.
    const requested = [...refreshes.values()];
    await Promise.all(requested.map((login) => refreshLogin(login).catch(() => undefined)));
    next = await gatherHealthInputs(loadHealthSettings().warnHours);
    for (const { harness, accountId } of requested) refreshes.delete(`${harness}:${accountId ?? "default"}`);
    if (refreshes.size) continue;
    // A cold window can have no usage yet when another has already reported a sign-out.
    next.previousOut = previousOut();
    if (confirmed) break;
    confirmed = true;
    // A slow Keychain or a half-written file reads like a sign-out, so a first "signed out" is read
    // once more before anyone is told.
    const now = Date.now();
    for (const login of next.logins) {
      const { harness, accountId, endsAt } = login;
      const ended = endsAt != null && endsAt <= now;
      if (ended || signInState(login, now) !== "out" || next.previousOut.includes(`signedOut:${harness}:${accountId}`)) {
        continue;
      }
      refreshes.set(`${harness}:${accountId}`, { harness, accountId });
    }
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
