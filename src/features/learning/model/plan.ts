import { isDue } from "./schedule";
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
  packs: readonly LoadedPack[],
  progress: DerivedProgress,
  now: number,
  newPerDay: number,
): ReviewItem[] {
  const due: { item: ReviewItem; at: number }[] = [];
  const fresh: ReviewItem[] = [];
  const remaining = Math.floor(newPerDay) - (progress.newToday ?? 0);
  for (const { pack } of packs) {
    let foundCurrent = false;
    for (const unit of pack.units) {
      for (const step of unit.steps) {
        const done = progress.stepsDone.has(`${pack.slug}/${step.id}`);
        const canIntroduce = done || !foundCurrent;
        if (!done) {
          foundCurrent = true;
        }
        for (const card of step.cards) {
          const state = progress.cards.get(`${pack.slug}/${card.id}`);
          if (state && isDue(state, now)) {
            due.push({ item: { pack: pack.slug, card, step, unit, isNew: false }, at: state.due });
          } else if (!state && canIntroduce && fresh.length < remaining) {
            fresh.push({ pack: pack.slug, card, step, unit, isNew: true });
          }
        }
      }
    }
  }
  due.sort((a, b) => a.at - b.at);
  return due.map(({ item }) => item).concat(fresh);
}

/** `next` comes from `currentPack` when it has an unfinished step, else the first pack that has one. */
export function todayPlan(
  packs: readonly LoadedPack[],
  progress: DerivedProgress,
  now: number,
  newPerDay: number,
  currentPack = "",
): TodayPlan {
  const review = reviewQueue(packs, progress, now, newPerDay);
  const selected = packs.find(p => p.pack.slug === currentPack);
  const ordered = selected ? [selected, ...packs.filter(p => p !== selected)] : packs;
  for (const pack of ordered) {
    for (const unit of pack.pack.units) {
      const step = unit.steps.find(s => !progress.stepsDone.has(`${pack.pack.slug}/${s.id}`));
      if (step) {
        return { review, next: { pack, unit, step } };
      }
    }
  }
  return { review };
}

/**
 * One row per unit. "done" when every step is done; the first unit that is
 * not done is "now"; the one after is "next"; later ones "locked".
 * Locked units can still be opened; it is only a label.
 */
export function packPath(pack: LoadedPack, progress: DerivedProgress): PathUnit[] {
  let unfinished = 0;
  return pack.pack.units.map(unit => {
    const total = unit.steps.length;
    const done = unit.steps.filter(s => progress.stepsDone.has(`${pack.pack.slug}/${s.id}`)).length;
    if (done === total) {
      return { unit, done, total, status: "done" };
    }
    unfinished++;
    const status = unfinished === 1 ? "now" : unfinished === 2 ? "next" : "locked";
    return { unit, done, total, status };
  });
}

/** Whole-number percent of steps done. 0 for an empty pack. */
export function packPercent(pack: LoadedPack, progress: DerivedProgress): number {
  let done = 0;
  let total = 0;
  for (const row of packPath(pack, progress)) {
    done += row.done;
    total += row.total;
  }
  return total ? Math.round((100 * done) / total) : 0;
}
