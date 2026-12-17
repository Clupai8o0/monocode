// CONTRACT STUB, piece A fills the bodies. Keep every export and signature.
import type {
  CardResult,
  DerivedProgress,
  LearnEvent,
  LoadedPack,
} from "./types";

/** localStorage key holding LearnEvent[] as JSON. */
export const PROGRESS_KEY = "monocode.learn.progress";

export function loadEvents(): LearnEvent[] {
  return [];
}

/** Union by id, sorted by `at` then id. Same input twice gives the same output. */
export function mergeEvents(
  _a: readonly LearnEvent[],
  _b: readonly LearnEvent[],
): LearnEvent[] {
  return [];
}

/** Append one event with a fresh id (crypto.randomUUID) and `at` = now. */
export function recordCard(_pack: string, _card: string, _result: CardResult): void {}
/** No-op when the step is already done. */
export function recordStepDone(_pack: string, _step: string): void {}
export function recordRush(_score: number, _correct: number, _missed: number): void {}

export function subscribeProgress(_onChange: () => void): () => void {
  return () => {};
}

/**
 * Fold the log. XP: a step's xp once per step (first step-done wins, and only
 * for steps that still exist in `packs`), +1 per "had" card event, +1 per 100
 * rush points. Card states come from schedule.nextCardState in event order.
 * Streak counts local calendar days.
 */
export function deriveProgress(
  _events: readonly LearnEvent[],
  _packs: readonly LoadedPack[],
  _now: number,
): DerivedProgress {
  return { stepsDone: new Set(), cards: new Map(), xp: 0, streak: 0, rushBest: 0 };
}

/** React hook: deriveProgress over the stored log, re-run on change and once a minute. */
export function useProgress(_packs: readonly LoadedPack[]): DerivedProgress {
  return deriveProgress([], [], Date.now());
}
