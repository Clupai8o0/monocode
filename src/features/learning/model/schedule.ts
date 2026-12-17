import { REVIEW_DAYS, type CardResult, type CardState } from "./types";

export const DAY_MS = 86_400_000;

/**
 * missed -> stage 0, due now + 1 day.
 * had    -> stage = (prev ? prev.stage + 1 : 1); stage 1 due + 3 days,
 *           stage 2 due + 7 days, stage 3 learned (due Infinity).
 * seen counts answers.
 */
export function nextCardState(
  prev: CardState | undefined,
  result: CardResult,
  at: number,
): CardState {
  const stage = result === "missed" ? 0 : ([1, 2, 3, 3] as const)[prev?.stage ?? 0];
  return {
    stage,
    due: stage === 3 ? Infinity : at + REVIEW_DAYS[stage] * DAY_MS,
    seen: (prev?.seen ?? 0) + 1,
  };
}

export function isDue(state: CardState | undefined, now: number): boolean {
  return state !== undefined && state.stage !== 3 && state.due <= now;
}
