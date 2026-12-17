// CONTRACT STUB, piece A fills the bodies. Keep every export and signature.
import type {
  DerivedProgress,
  LoadedPack,
  PathUnit,
  ReviewItem,
  TodayPlan,
} from "./types";

/**
 * Today's review: every due card (oldest due first), then new cards, at most
 * `newPerDay`. New cards come only from steps that are done or are the
 * current step of their pack, in path order.
 */
export function reviewQueue(
  _packs: readonly LoadedPack[],
  _progress: DerivedProgress,
  _now: number,
  _newPerDay: number,
): ReviewItem[] {
  return [];
}

/** `next` comes from `currentPack` when it has an unfinished step, else the first pack that has one. */
export function todayPlan(
  _packs: readonly LoadedPack[],
  _progress: DerivedProgress,
  _now: number,
  _newPerDay: number,
  _currentPack = "",
): TodayPlan {
  return { review: [] };
}

/**
 * One row per unit. "done" when every step is done; the first unit that is
 * not done is "now"; the one after is "next"; later ones "locked".
 * Locked units can still be opened; it is only a label.
 */
export function packPath(_pack: LoadedPack, _progress: DerivedProgress): PathUnit[] {
  return [];
}

/** Whole-number percent of steps done. 0 for an empty pack. */
export function packPercent(_pack: LoadedPack, _progress: DerivedProgress): number {
  return 0;
}
