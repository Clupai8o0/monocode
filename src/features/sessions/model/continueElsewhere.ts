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
 * Candidates: the pool (CLIENT_POOL when `client`) minus `from`, installed,
 * and `hasRoom` not false. A candidate with `hasRoom === true` wins over an
 * unknown one; among equals the preferred pairing wins, then pool order.
 * `from` outside the pool gets null.
 */
export function continueElsewhereTarget(input: {
  from: HarnessId;
  client: boolean;
  installed: (harness: HarnessId) => boolean;
  /** true: an account has room; false: every account is out; null: unknown. */
  hasRoom: (harness: HarnessId) => boolean | null;
}): HarnessId | null {
  const pool = input.client ? CLIENT_POOL : CONTINUE_POOL;
  if (!CONTINUE_POOL.includes(input.from)) return null;
  const live = pool.filter(
    (harness) =>
      harness !== input.from &&
      input.installed(harness) &&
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
  cursorBars?: { usedPercent: number }[] | null;
}): boolean | null {
  const { headrooms, quotaUntil, cursorBars } = input;
  if (cursorBars && cursorBars.length) {
    return cursorBars.some((bar) => bar.usedPercent < 100);
  }
  if (headrooms.some((h) => h != null && h > 0)) return true;
  if (quotaUntil !== undefined) return false;
  return null;
}
