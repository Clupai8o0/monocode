/**
 * Slot 11b: at a usage limit with no other account of the same harness with
 * room, carry the work to a fresh session on another harness (6a's brief,
 * same working copy). Pure, plus one localStorage setting.
 */
import { useSyncExternalStore } from "react";
import type { HarnessId } from "./session";

/** Harnesses that can take a limited chat's work, in fallback order. */
export const CONTINUE_POOL: readonly HarnessId[] = ["claude", "codex", "cursor"];
/** Client projects only run Claude and Codex. */
export const CLIENT_POOL: readonly HarnessId[] = ["claude", "codex"];

const PREFERRED: Partial<Record<HarnessId, HarnessId>> = {
  claude: "codex",
  codex: "claude",
  cursor: "claude",
};

export const CONTINUE_AUTO_KEY = "monocode.handoff.continueElsewhere.auto";

/**
 * Where a limited chat on `from` should continue, or null.
 * Candidates: the pool (CLIENT_POOL when `client`) minus `from`, installed, visible,
 * and `hasRoom` not false. A candidate with `hasRoom === true` wins over an
 * unknown one; among equals the preferred pairing wins, then pool order.
 * `from` outside the pool gets null.
 */
export function continueElsewhereTarget(input: {
  from: HarnessId;
  client: boolean;
  installed: (harness: HarnessId) => boolean;
  hidden?: (harness: HarnessId) => boolean;
  /** true: an account has room; false: every account is out; null: unknown. */
  hasRoom: (harness: HarnessId) => boolean | null;
}): HarnessId | null {
  const pool = input.client ? CLIENT_POOL : CONTINUE_POOL;
  if (!CONTINUE_POOL.includes(input.from)) return null;
  const live = pool.filter(
    (harness) =>
      harness !== input.from &&
      !input.hidden?.(harness) &&
      input.installed(harness) &&
      !input.hidden?.(harness) &&
      input.hasRoom(harness) !== false,
  );
  if (!live.length) return null;
  const preferred = PREFERRED[input.from];
  const rank = (harness: HarnessId) =>
    (input.hasRoom(harness) === true ? 0 : 2) + (harness === preferred ? 0 : 1);
  return [...live].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

const listeners = new Set<() => void>();

/** "Continue in another harness automatically at a limit": off by default. */
export function continueElsewhereAuto(): boolean {
  try {
    return localStorage.getItem(CONTINUE_AUTO_KEY) === "1";
  } catch {
    // No storage (tests without a DOM): the safe default is off.
    return false;
  }
}

export function setContinueElsewhereAuto(enabled: boolean): void {
  localStorage.setItem(CONTINUE_AUTO_KEY, enabled ? "1" : "0");
  for (const listener of listeners) listener();
}

export function useContinueElsewhereAuto(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    continueElsewhereAuto,
    () => false,
  );
}

/**
 * Whether a harness has room, from what the caches know: true when a usable
 * account (or a Cursor plan bar) has room left, false when all are used up,
 * null when unknown.
 */
export function roomFrom(input: {
  headrooms: (number | null)[];
  quotaUntil: number | null | undefined;
  cursorBars?: {
    label: string;
    usedPercent: number;
    resetsAt?: number | null;
  }[] | null;
  now?: number;
}): boolean | null {
  const { headrooms, quotaUntil, cursorBars } = input;
  // A continued Cursor chat starts on the default (Auto pool) model, so the
  // API pool's room does not count.
  const autoBars = cursorBars?.filter((bar) => bar.label !== "API") ?? [];
  if (autoBars.length) {
    const now = input.now ?? Date.now();
    return autoBars.some(
      (bar) =>
        bar.usedPercent < 100 || (bar.resetsAt != null && bar.resetsAt <= now),
    );
  }
  if (headrooms.some((h) => h != null && h > 0)) return true;
  if (quotaUntil !== undefined) return false;
  return null;
}

const AUTO_TRIED_KEY = "monocode.handoff.continueElsewhere.tried";
const AUTO_TRIED_MAX = 5000;

/** Sessions an automatic continue started from or created (kept across restarts). */
export function loadAutoHandoffTried(): Set<string>
{
  try {
    const raw = JSON.parse(localStorage.getItem(AUTO_TRIED_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveAutoHandoffTried(ids: Set<string>): void
{
  try {
    localStorage.setItem(AUTO_TRIED_KEY, JSON.stringify([...ids].slice(-AUTO_TRIED_MAX)));
  } catch {
    // Storage full or blocked: the in-memory set still guards this run.
  }
}
