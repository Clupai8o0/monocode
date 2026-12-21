/** Usage rules shared by the window and the background engine. */
import { planRank, resetText, type PickCandidate } from "../../providers/model/accountPick";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import type { ModelRoleEntry } from "./modelRoles";

export { resetText };

export type RoutingSettings = {
  burn: { enabled: boolean; hours: number; minLeft: number };
  pace: boolean;
  reserve: Partial<Record<HarnessId, { keep: number }>>;
};

export const DEFAULT_ROUTING: RoutingSettings = {
  burn: { enabled: true, hours: 36, minLeft: 10 },
  pace: true,
  reserve: { cursor: { keep: 50 } },
};

const HOUR = 3_600_000;
export const METER_MAX_AGE_MS = HOUR;
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export function freshReading(at: number, now: number): boolean {
  return at >= now - METER_MAX_AGE_MS && at <= now + MAX_CLOCK_SKEW_MS;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function percent(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? clamp(Math.round(value), 0, 100) : fallback;
}

export function parseRoutingSettings(raw: unknown): RoutingSettings {
  const input = record(raw);
  const burn = record(input?.burn);
  const defaults = DEFAULT_ROUTING.burn;
  const entries = record(input?.reserve) ?? DEFAULT_ROUTING.reserve;
  const reserve: RoutingSettings["reserve"] = {};
  for (const harness of HARNESSES) {
    if (!(harness in entries)) continue;
    const entry = record(entries[harness]);
    const fallback = DEFAULT_ROUTING.reserve[harness];
    if (entry || fallback) reserve[harness] = { keep: percent(entry?.keep, fallback?.keep ?? 50) };
  }
  return {
    burn: {
      enabled: typeof burn?.enabled === "boolean" ? burn.enabled : defaults.enabled,
      hours: typeof burn?.hours === "number" && Number.isFinite(burn.hours)
        ? clamp(burn.hours, 1, 336) : defaults.hours,
      minLeft: percent(burn?.minLeft, defaults.minLeft),
    },
    pace: typeof input?.pace === "boolean" ? input.pace : DEFAULT_ROUTING.pace,
    reserve,
  };
}

export type MeterReading = {
  id: string;
  label?: string;
  plan?: string | null;
  usedPercent: number | null;
  resetsAt: number | null;
  windowMinutes: number | null;
  headroom: number | null;
  blocked?: boolean;
  updatedAt: number;
};

export type MeterState = {
  burn: boolean;
  burnUntil?: number;
  reserve: boolean;
  unknown: boolean;
  pace: number;
  left: number | null;
};

export type HarnessState = MeterState & {
  keep?: number;
  plan?: string | null;
  resetsAt?: number;
};

export type ModelRouting = {
  settings: RoutingSettings;
  stateOf: (harness: HarnessId, model?: string) => HarnessState;
  now?: number;
};

/** A plan renewed only if the reset came after the reading was taken; a reset already behind it says nothing. */
export function renewedSince(resetsAt: number | null | undefined, updatedAt: number, now: number): boolean {
  return resetsAt != null && resetsAt <= now && resetsAt > updatedAt;
}

function usable(reading: MeterReading, now: number): boolean {
  if (reading.blocked) return false;
  if (reading.headroom == null || reading.headroom > 0) return true;
  // A bar that was full when read is open again once its reset has come, in the window and the engine alike.
  return reading.usedPercent != null && reading.usedPercent >= 100 &&
    renewedSince(reading.resetsAt, reading.updatedAt, now);
}

export function meterState(
  reading: MeterReading | null | undefined,
  keep: number | undefined,
  settings: RoutingSettings,
  now: number,
): MeterState {
  const unknown: MeterState = { burn: false, reserve: false, unknown: true, pace: 1, left: null };
  if (reading?.usedPercent == null) return unknown;
  const { resetsAt, windowMinutes } = reading;
  if (!freshReading(reading.updatedAt, now)) {
    // Usage only goes up inside a window. So an old reading that was already past a protected plan's share
    // still holds until that window's reset: the reserve must not lapse because nothing refreshed it.
    const held = keep !== undefined && reading.updatedAt <= now + MAX_CLOCK_SKEW_MS &&
      resetsAt != null && resetsAt > now && reading.usedPercent >= 100 - keep;
    return held
      ? { burn: false, reserve: true, unknown: false, pace: 1, left: clamp(100 - reading.usedPercent, 0, 100) }
      : unknown;
  }
  const passed = resetsAt != null && resetsAt <= now;
  // The plan renewed only if the reset came after the reading was taken. A reset that had already passed
  // then (or a junk value like 0) says nothing: the usage stands and only the reset time is dropped.
  const renewed = renewedSince(resetsAt, reading.updatedAt, now);
  const left = renewed ? 100 : clamp(100 - reading.usedPercent, 0, 100);
  const remaining = resetsAt != null && !passed && windowMinutes != null && windowMinutes >= 1440
    ? resetsAt - now : 0;
  const burn = settings.burn.enabled && keep === undefined && usable(reading, now) &&
    remaining > 0 && remaining <= settings.burn.hours * HOUR && left >= settings.burn.minLeft;
  let pace = 1;
  if (settings.pace && remaining && windowMinutes) {
    const timeLeft = clamp(remaining / (windowMinutes * 60_000), 0.02, 1);
    pace = clamp(left / 100 / timeLeft, 0.5, keep === undefined ? 2 : 1);
  }
  return {
    burn, ...(burn && resetsAt != null ? { burnUntil: resetsAt } : {}),
    reserve: keep !== undefined && left <= keep, unknown: false, pace, left,
  };
}

/** The window and the engine apply the same reserve to each Auto login. */
export function meterCandidate(
  reading: MeterReading, keep: number | undefined, settings: RoutingSettings, now: number,
): PickCandidate {
  const { id, label, plan, headroom, blocked } = reading;
  const state = meterState(reading, keep, settings, now);
  return {
    id, label: label ?? id, plan, headroom,
    ...(blocked || state.reserve ? { blocked: true } : {}),
    ...(state.burn ? { burnUntil: state.burnUntil, burnLeft: state.left! } : {}),
  };
}

/** Show the account that burns first, otherwise the one with the most pace. */
export function harnessState(
  readings: readonly MeterReading[],
  keep: number | undefined,
  settings: RoutingSettings,
  now: number,
  accounts: { fixed?: string; autoPick?: string } = {},
): HarnessState {
  const states = readings.map((reading) => ({
    reading, state: meterState(reading, keep, settings, now),
  }));
  // The fullest known bar protects the entire harness, even on a blocked login.
  const reserved = states.filter(({ state }) => state.reserve)
    .sort((a, b) => a.state.left! - b.state.left!)[0];
  const available = states.filter(({ reading }) =>
    usable(reading, now) && (accounts.fixed === undefined || reading.id === accounts.fixed),
  );
  // Auto's burn selection does not change the highest pace across usable logins.
  const choices = accounts.autoPick ? available.filter(({ reading }) => reading.id === accounts.autoPick) : available;
  const first = reserved ?? choices.sort((a, b) =>
    (a.state.burnUntil ?? Infinity) - (b.state.burnUntil ?? Infinity) ||
    Number(a.state.unknown) - Number(b.state.unknown) || b.state.pace - a.state.pace,
  )[0];
  if (!first) return { ...meterState(null, keep, settings, now), keep };
  const { reading, state } = first;
  return {
    ...state, keep, plan: reading.plan ?? reading.label,
    pace: available.length ? Math.max(...available.map(({ state }) => state.pace)) : 1,
    ...(!state.unknown && reading.resetsAt != null && reading.resetsAt > now ? { resetsAt: reading.resetsAt } : {}),
  };
}

export function planUnits(harness: HarnessId, plan?: string | null): number {
  if (harness !== "claude" && harness !== "codex") return 1;
  const units: Record<number, number> = { 1: 20, 2: 10, 3: 5, 4: 5, 5: 3, 6: 1, 7: 1, 9: 0.2 };
  return units[planRank(harness, plan)] ?? 1;
}

/** Stable sort: equal scores keep the user's list order. */
export function rankForRole(
  entries: readonly ModelRoleEntry[],
  stateOf: ModelRouting["stateOf"],
): ModelRoleEntry[] {
  return entries.map((entry) => {
    const state = stateOf(entry.harness, entry.model);
    const burn = entry.weight > 0 && state.burn;
    return {
      entry, state,
      last: state.unknown && state.keep !== undefined,
      until: burn ? state.burnUntil : undefined,
      score: burn ? planUnits(entry.harness, state.plan) * (state.left ?? 0) : entry.weight * state.pace,
    };
  }).filter(({ state }) => !state.reserve).sort((a, b) =>
    Number(a.last) - Number(b.last) ||
    (a.until ?? Infinity) - (b.until ?? Infinity) ||
    b.score - a.score || (a.until != null ? b.entry.weight - a.entry.weight : 0),
  ).map(({ entry }) => entry);
}

export function stateWord(state: MeterState): string {
  if (state.unknown) return "Usage unknown";
  if (state.reserve) return "In reserve";
  if (state.burn) return "Using up first";
  if (state.pace > 1) return "Behind pace";
  if (state.pace < 1) return "Ahead of pace";
  return "Normal";
}

export function usageText(state: HarnessState, now: number): string {
  return [
    state.left != null ? `${Math.round(state.left)}% left` : undefined,
    state.resetsAt != null ? resetText(state.resetsAt, now) : undefined,
  ].filter(Boolean).join(", ");
}

export function firstText(harness: HarnessId, state: HarnessState, now: number): string {
  const name = harness === "claude" ? "Claude" : HARNESS_TITLE[harness];
  return `${name} first: ${usageText(state, now) || "balanced by pace"}`;
}
