import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { DAY_MS, nextCardState } from "./schedule";
import { isRecord, jsonStore } from "./storage";
import { EXERCISE_XP } from "./types";
import type {
  CardResult,
  DerivedProgress,
  ExerciseResult,
  LearnEvent,
  LoadedPack,
  PackStep,
} from "./types";

/** localStorage key holding LearnEvent[] as JSON. */
export const PROGRESS_KEY = "monocode.learn.progress";

export function validEvent(event: unknown): event is LearnEvent
{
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
  if (event.type === "step-done" || event.type === "step-undone" || event.type === "exercise") {
    return typeof event.step === "string" && !!event.step &&
      (event.type !== "exercise" || event.result === "passed" || event.result === "failed");
  }
  return event.type === "card" && typeof event.card === "string" && !!event.card &&
    (event.result === "had" || event.result === "missed");
}

function validEvents(raw: unknown): LearnEvent[]
{
  return Array.isArray(raw) ? raw.filter(validEvent) : [];
}

const log = jsonStore(PROGRESS_KEY, validEvents);

function storedEvents(): LearnEvent[]
{
  try {
    return validEvents(JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "[]"));
  } catch {
    // A blocked store still has the in-memory events from loadEvents().
    return [];
  }
}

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
export function recordCard(pack: string, card: string, result: CardResult): void
{
  addEvents([{ ...stamp(), type: "card", pack, card, result }]);
}

function setStepDone(pack: string, step: string, done: boolean): void
{
  const events = loadEvents();
  const changes = events.filter(e => (e.type === "step-done" || e.type === "step-undone") &&
    e.pack === pack && e.step === step);
  const sorted = mergeEvents(changes, []);
  const last = sorted[sorted.length - 1];
  if ((last?.type === "step-done") === done) {
    return;
  }
  // Two local clicks in the same millisecond must keep their order across devices.
  const event = stamp();
  if (last && last.at >= event.at) {
    event.at = last.at + 1;
  }
  addEvents([{ ...event, type: done ? "step-done" : "step-undone", pack, step }]);
}

/** No-op when the step is already done. */
export function recordStepDone(pack: string, step: string): void
{
  setStepDone(pack, step, true);
}

export function recordStepUndone(pack: string, step: string): void
{
  setStepDone(pack, step, false);
}

export function recordExercise(pack: string, step: string, result: "passed" | "failed"): void
{
  addEvents([{ ...stamp(), type: "exercise", pack, step, result }]);
}

/** All writers merge by id without notifying listeners on an unchanged log. */
export function addEvents(events: readonly LearnEvent[]): number
{
  const local = loadEvents();
  const known = new Set(local.map(event => event.id));
  const pending = events.filter(event => validEvent(event) && !known.has(event.id));
  if (!pending.length) {
    return 0;
  }
  // Another window may have saved answers before its storage event reached us.
  const stored = storedEvents();
  for (const event of stored) {
    known.add(event.id);
  }
  const merged = mergeEvents(stored, [...local, ...pending]);
  const added = merged.length - known.size;
  if (added > 0) {
    log.write(merged);
  }
  return added;
}

export function recordRush(score: number, correct: number, missed: number): void
{
  addEvents([{ ...stamp(), type: "rush", score, correct, missed }]);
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
 * Step XP follows current status. Exercise XP survives failures and undo.
 * Both require a step still in the pack. Streak counts local calendar days.
 */
export function deriveProgress(
  events: readonly LearnEvent[],
  packs: readonly LoadedPack[],
  now: number,
): DerivedProgress
{
  const stepsDone = new Set<string>();
  const exercisesPassed = new Set<string>();
  const exerciseLast = new Map<string, ExerciseResult>();
  const steps = new Map<string, PackStep>();
  for (const { pack } of packs) {
    for (const unit of pack.units) {
      for (const step of unit.steps) {
        steps.set(`${pack.slug}/${step.id}`, step);
      }
    }
  }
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
      case "step-undone":
        stepsDone.delete(`${event.pack}/${event.step}`);
        break;
      case "exercise": {
        const key = `${event.pack}/${event.step}`;
        exerciseLast.set(key, event.result);
        if (event.result === "passed") {
          exercisesPassed.add(key);
        } else {
          for (const card of steps.get(key)?.cards ?? []) {
            const id = `${event.pack}/${card.id}`;
            cards.set(id, { stage: 0, due: event.at, seen: cards.get(id)?.seen ?? 0 });
          }
        }
        break;
      }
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
  for (const [key, step] of steps) {
    if (stepsDone.has(key)) {
      xp += step.xp;
    }
    if (exercisesPassed.has(key)) {
      xp += step.exercise?.xp ?? EXERCISE_XP;
    }
  }
  return {
    stepsDone, exercisesPassed, exerciseLast, cards, newToday, xp,
    streak: streakLength(days, today), rushBest,
  };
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
