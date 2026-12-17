import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { DAY_MS, nextCardState } from "./schedule";
import { isRecord, jsonStore } from "./storage";
import type {
  CardResult,
  DerivedProgress,
  LearnEvent,
  LoadedPack,
} from "./types";

/** localStorage key holding LearnEvent[] as JSON. */
export const PROGRESS_KEY = "monocode.learn.progress";

function validEvent(event: unknown): event is LearnEvent {
  if (!isRecord(event) || typeof event.id !== "string" || !event.id ||
      typeof event.at !== "number" || !Number.isFinite(new Date(event.at).getTime())) {
    return false;
  }
  if (event.type === "rush") {
    return [event.score, event.correct, event.missed].every(
      n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    );
  }
  if (typeof event.pack !== "string" || !event.pack) {
    return false;
  }
  if (event.type === "step-done") {
    return typeof event.step === "string" && !!event.step;
  }
  return event.type === "card" && typeof event.card === "string" && !!event.card &&
    (event.result === "had" || event.result === "missed");
}

const log = jsonStore(PROGRESS_KEY, raw => Array.isArray(raw) ? raw.filter(validEvent) : []);

export function loadEvents(): LearnEvent[] {
  return log.read();
}

/** Union by id, sorted by `at` then id. Same input twice gives the same output. */
export function mergeEvents(
  a: readonly LearnEvent[],
  b: readonly LearnEvent[],
): LearnEvent[] {
  const unique = new Map<string, LearnEvent>();
  for (const event of [...a, ...b]) {
    if (!unique.has(event.id)) {
      unique.set(event.id, event);
    }
  }
  return [...unique.values()].sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

function stamp() {
  return { id: crypto.randomUUID(), at: Date.now() };
}

/** Append one event with a fresh id (crypto.randomUUID) and `at` = now. */
export function recordCard(pack: string, card: string, result: CardResult): void {
  log.write([...loadEvents(), { ...stamp(), type: "card", pack, card, result }]);
}

/** No-op when the step is already done. */
export function recordStepDone(pack: string, step: string): void {
  const events = loadEvents();
  if (events.some(e => e.type === "step-done" && e.pack === pack && e.step === step)) {
    return;
  }
  log.write([...events, { ...stamp(), type: "step-done", pack, step }]);
}

export function recordRush(score: number, correct: number, missed: number): void {
  log.write([...loadEvents(), { ...stamp(), type: "rush", score, correct, missed }]);
}

export function subscribeProgress(onChange: () => void): () => void {
  return log.subscribe(onChange);
}

function localDay(at: number): number {
  const date = new Date(at);
  // Index local dates without assuming every day has a midnight or lasts 24 hours.
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

function streakLength(days: Set<number>, today: number): number {
  const last = days.has(today) ? today : today - 1;
  let streak = 0;
  while (days.has(last - streak)) {
    streak++;
  }
  return streak;
}

/**
 * Fold the log. XP: a step's xp once per step (first step-done wins, and only
 * for steps that still exist in `packs`), +1 per "had" card event, +1 per 100
 * rush points. Card states come from schedule.nextCardState in event order.
 * Streak counts local calendar days.
 */
export function deriveProgress(
  events: readonly LearnEvent[],
  packs: readonly LoadedPack[],
  now: number,
): DerivedProgress {
  const stepsDone = new Set<string>();
  const cards: DerivedProgress["cards"] = new Map();
  const days = new Set<number>();
  const today = localDay(now);
  let newToday = 0;
  let xp = 0;
  let rushBest = 0;
  for (const event of mergeEvents(events, [])) {
    const day = localDay(event.at);
    days.add(day);
    switch (event.type) {
      case "step-done":
        stepsDone.add(`${event.pack}/${event.step}`);
        break;
      case "card": {
        const key = `${event.pack}/${event.card}`;
        const before = cards.get(key);
        if (!before && day === today) {
          newToday++;
        }
        cards.set(key, nextCardState(before, event.result, event.at));
        if (event.result === "had") {
          xp++;
        }
        break;
      }
      case "rush":
        rushBest = Math.max(rushBest, event.score);
        xp += Math.floor(event.score / 100);
        break;
    }
  }
  for (const { pack } of packs) {
    for (const unit of pack.units) {
      for (const step of unit.steps) {
        if (stepsDone.has(`${pack.slug}/${step.id}`)) {
          xp += step.xp;
        }
      }
    }
  }
  return { stepsDone, cards, newToday, xp, streak: streakLength(days, today), rushBest };
}

/** React hook: deriveProgress over the stored log, re-run on change and once a minute. */
export function useProgress(packs: readonly LoadedPack[]): DerivedProgress {
  const events = useSyncExternalStore(subscribeProgress, loadEvents, loadEvents);
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute(value => value + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => deriveProgress(events, packs, Date.now()), [events, packs, minute]);
}

// Phase 2 contract (stubs). See docs/plans/2026-12-17-learn-phase-2.md.

/** No-op when the step is not done now (by the last step-done / step-undone event). */
export function recordStepUndone(pack: string, step: string): void
{
  throw new Error(`not built: recordStepUndone ${pack} ${step}`);
}

export function recordExercise(pack: string, step: string, result: "passed" | "failed"): void
{
  throw new Error(`not built: recordExercise ${pack} ${step} ${result}`);
}

/** Merge events from the hub or Notion into the stored log (mergeEvents). Writes only when something is new. */
export function addEvents(events: readonly LearnEvent[]): number
{
  throw new Error(`not built: addEvents ${events.length}`);
}
