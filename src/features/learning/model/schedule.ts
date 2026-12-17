// CONTRACT STUB, piece A fills the bodies. Keep every export and signature.
import type { CardResult, CardState } from "./types";

export const DAY_MS = 86_400_000;

/**
 * missed -> stage 0, due now + 1 day.
 * had    -> stage = (prev ? prev.stage + 1 : 1); stage 1 due + 3 days,
 *           stage 2 due + 7 days, stage 3 learned (due Infinity).
 * seen counts answers.
 */
export function nextCardState(
  _prev: CardState | undefined,
  _result: CardResult,
  _at: number,
): CardState {
  return { stage: 0, due: 0, seen: 0 };
}

export function isDue(_state: CardState | undefined, _now: number): boolean {
  return false;
}
