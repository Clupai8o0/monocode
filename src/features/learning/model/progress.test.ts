// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import demo from "./__fixtures__/demo-pack.json";
import vectors from "./__fixtures__/learn-vectors.json";
import { reviewQueue } from "./plan";
import {
  addEvents, deriveProgress, loadEvents, mergeEvents, PROGRESS_KEY, recordCard, recordExercise, recordRush,
  recordStepDone, recordStepUndone, subscribeProgress, useProgress,
} from "./progress";
import { DAY_MS } from "./schedule";
import type { LearnEvent, LoadedPack, Pack } from "./types";

const packs: LoadedPack[] = [{ pack: demo as Pack, dir: "/demo" }];
const midnight = new Date(2026, 0, 1).getTime();
const card: LearnEvent = {
  id: "a", at: midnight, type: "card", pack: "demo", card: "twins", result: "had",
};
const step: LearnEvent = { id: "b", at: midnight, type: "step-done", pack: "demo", step: "pairs" };
const rush: LearnEvent = { id: "c", at: midnight - 1, type: "rush", score: 275, correct: 2, missed: 1 };

it.each(vectors)("$name", ({ packs, events, now, newPerDay, expect: expected }) => {
  const loaded = packs.map(pack => ({ pack: pack as Pack, dir: "/demo" }));
  const progress = deriveProgress(events as LearnEvent[], loaded, now);
  const queue = reviewQueue(loaded, progress, now, newPerDay);
  expect({
    stepsDone: [...progress.stepsDone],
    exercisesPassed: [...(progress.exercisesPassed ?? [])],
    xp: progress.xp,
    newToday: progress.newToday,
    cards: Object.fromEntries([...progress.cards].map(([key, state]) => [
      key, { ...state, due: state.due === Infinity ? "learned" : state.due },
    ])),
    queue: queue.map(item => `${item.pack}/${item.card.id}`),
  }).toEqual(expected);
});

it("only writes new valid events and supports doing a step again after undo", () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight);
  const changed = vi.fn();
  const stop = subscribeProgress(changed);
  try {
    recordStepUndone("demo", "pairs");
    expect(addEvents([step, step, { ...card, result: "bad" } as unknown as LearnEvent])).toBe(1);
    expect(addEvents([step])).toBe(0);
    recordStepDone("demo", "pairs");
    recordStepUndone("demo", "pairs");
    recordStepUndone("demo", "pairs");
    expect(deriveProgress(loadEvents(), packs, midnight).stepsDone.size).toBe(0);
    recordStepDone("demo", "pairs");
    expect(deriveProgress(loadEvents(), packs, midnight).stepsDone.has("demo/pairs")).toBe(true);
    expect(changed).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
});

it("keeps a pass after a later failure, skips XP for removed steps and reloads the new events", () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight);
  recordExercise("demo", "pairs", "passed");
  vi.advanceTimersByTime(1);
  recordExercise("demo", "pairs", "failed");
  recordExercise("demo", "removed", "passed");
  const undone = { ...step, type: "step-undone" };
  localStorage.setItem(PROGRESS_KEY, JSON.stringify([...loadEvents(), undone, { ...undone, type: "exercise" }]));
  expect(loadEvents()).toHaveLength(4);
  const result = deriveProgress(loadEvents(), packs, midnight);
  expect(result.exerciseLast?.get("demo/pairs")).toBe("failed");
  expect(result.exercisesPassed?.has("demo/pairs")).toBe(true);
  expect(result.xp).toBe(10);
});

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["sync", () => addEvents([card, card])],
  ["card", () => recordCard("demo", "twins", "had")],
  ["exercise", () => recordExercise("demo", "pairs", "failed")],
  ["step", () => recordStepDone("demo", "rows")],
  ["undo", () => recordStepUndone("demo", "pairs")],
  ["rush", () => recordRush(100, 1, 0)],
] as const)("keeps a second window's event between the %s read and write", (_, write) => {
  addEvents([step]);
  const storage = localStorage;
  const get = storage.getItem.bind(storage);
  vi.stubGlobal("localStorage", {
    getItem: vi.fn(get).mockImplementationOnce(key => {
      const before = get(key);
      storage.setItem(PROGRESS_KEY, JSON.stringify([rush, step]));
      return before;
    }),
    setItem: storage.setItem.bind(storage),
  });
  write();
  const stored = JSON.parse(get(PROGRESS_KEY)!) as LearnEvent[];
  expect(stored).toHaveLength(3);
  expect(stored).toEqual(expect.arrayContaining([rush, step]));
  expect(stored).toEqual(mergeEvents(stored, []));
});

it("merges logs idempotently by id, sorting ties by id without mutating inputs", () => {
  const log = [step, rush, step];
  const merged = mergeEvents(log, [card, rush]);
  expect(merged).toEqual([rush, card, step]);
  expect(mergeEvents(merged, merged)).toEqual(merged);
  expect(log).toEqual([step, rush, step]);
});

it("counts a step once, ignores removed steps for XP and folds each answer and round once", () => {
  const progress = deriveProgress([
    step, { ...step, id: "b2" }, { ...step, id: "x", step: "removed" },
    card, card, rush, rush, { ...rush, id: "d", score: 125 },
    { ...card, id: "e", at: midnight - 1, result: "missed" },
  ], packs, midnight);
  expect(progress.stepsDone.has("demo/pairs")).toBe(true);
  expect(progress.xp).toBe(10 + 1 + 2 + 1);
  expect(progress.rushBest).toBe(275);
  expect(progress.cards.get("demo/twins")).toMatchObject({ stage: 1, due: midnight + 3 * DAY_MS, seen: 2 });
});

it("counts consecutive local days across midnight through today or yesterday", () => {
  const events = [rush, card, step, { ...card, id: "old", at: new Date(2025, 11, 29).getTime() }];
  expect(deriveProgress(events, packs, midnight).streak).toBe(2);
  expect(deriveProgress(events, packs, new Date(2026, 0, 2, 23).getTime()).streak).toBe(2);
  expect(deriveProgress(events, packs, new Date(2026, 0, 3).getTime()).streak).toBe(0);
});

it("counts consecutive dates even when daylight saving skips local midnight", () => {
  // America/Santiago skips the midnight hour on 6 September 2026.
  const events = [5, 6, 7].map(day => ({
    ...card, id: String(day), at: new Date(2026, 8, day, 12).getTime(),
  }));
  expect(deriveProgress(events, packs, events[2].at).streak).toBe(3);
});

it("records fresh events, persists them and only publishes real changes", () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight);
  const changed = vi.fn();
  const stop = subscribeProgress(changed);
  recordStepDone("demo", "pairs");
  recordStepDone("demo", "pairs");
  recordCard("demo", "twins", "had");
  stop();
  recordRush(200, 2, 1);
  expect(changed).toHaveBeenCalledTimes(2);
  const log = loadEvents();
  expect(log.map(e => e.type).sort()).toEqual(["card", "rush", "step-done"]);
  expect(log).toEqual(mergeEvents(log, []));
  expect(new Set(log.map(e => e.id)).size).toBe(3);
  expect(log.every(e => e.at === midnight)).toBe(true);
  expect(JSON.parse(localStorage.getItem(PROGRESS_KEY)!)).toEqual(log);
});

it("tolerates malformed JSON and drops invalid events without losing valid ones", () => {
  localStorage.setItem(PROGRESS_KEY, "{");
  expect(loadEvents()).toEqual([]);
  localStorage.setItem(PROGRESS_KEY, JSON.stringify([null, 42, card, { ...rush, score: "x" }, { ...card, result: "x" }]));
  expect(loadEvents()).toEqual([card]);
});

it("updates the hook on answers and rolls the daily count over on the next minute", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 1000);
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe()
  {
    const { xp, newToday } = useProgress(packs);
    return `${xp} / ${newToday}`;
  }
  try {
    act(() => root.render(createElement(Probe)));
    expect(host.textContent).toBe("0 / 0");
    act(() => recordCard("demo", "twins", "had"));
    expect(host.textContent).toBe("1 / 1");
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(host.textContent).toBe("1 / 0");
  } finally {
    act(() => root.unmount());
  }
});
