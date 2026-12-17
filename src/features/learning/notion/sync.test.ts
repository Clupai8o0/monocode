// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import demo from "../model/__fixtures__/demo-pack.json";
import { notionEventId, type LearnEvent, type LoadedPack, type NotionStepRow, type Pack } from "../model/types";
import type { NotionTransport } from "./api";
import { FakeNotion } from "./fakeNotion";
import { seedSteps, setupProgressDatabase } from "./setup";
import {
  notionCache, notionEvents, notionPatches, readNotionRows, startNotionSync, subscribeNotion,
  syncNotionNow, thisWeekSteps,
} from "./sync";

const app = vi.hoisted(() => ({
  events: [] as LearnEvent[],
  database: "",
  connected: true,
  change: vi.fn(),
  status: vi.fn(),
  request: vi.fn<NotionTransport>(),
}));
vi.mock("./client", () => ({ notionStatus: app.status, tauriNotionTransport: app.request }));
vi.mock("../model/learnSettings", () => ({ loadLearnSettings: () => ({ notionDatabase: app.database }) }));
vi.mock("../model/packs", () => ({ packsSnapshot: () => ({ packs }) }));
vi.mock("../model/progress", () => ({
  loadEvents: () => app.events,
  addEvents: (events: LearnEvent[]) => app.events.push(...events),
  deriveProgress: (events: LearnEvent[]) => {
    const state = progress(false);
    for (const event of events) {
      if (event.type === "step-done") {
        state.stepsDone.add(`${event.pack}/${event.step}`);
      } else if (event.type === "step-undone") {
        state.stepsDone.delete(`${event.pack}/${event.step}`);
      }
    }
    return state;
  },
  subscribeProgress: (listener: () => void) => {
    app.change.mockImplementation(listener);
    return () => app.change.mockReset();
  },
}));

const packs: LoadedPack[] = [{ dir: "demo", pack: demo as Pack }];
const key = "demo/pairs";
const row: NotionStepRow = { pageId: "row", key, title: "Pairs", status: "Done", editedAt: 200 };
const done: LearnEvent = { id: "local", type: "step-done", pack: "demo", step: "pairs", at: 100 };

function progress(isDone: boolean)
{
  return { stepsDone: new Set(isDone ? [key] : []), cards: new Map(), xp: 0, streak: 0, rushBest: 0 };
}

beforeEach(() => {
  localStorage.clear();
  app.events = [];
  app.connected = true;
  app.status.mockReset().mockImplementation(async () => ({ connected: app.connected }));
  app.request.mockReset();
  app.database = "11111111-2222-3333-4444-555555555555";
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("imports newer edits once with an ID shared by all laptops", () => {
  const event: LearnEvent = { ...done, id: "notion:row:200", at: 200 };
  expect(notionEvents([row], [], progress(false), { [key]: 199 })).toEqual([event]);
  expect(notionEvents([row], [event], progress(false), {})).toEqual([]);
  expect(notionEvents([row], [], progress(false), { [key]: 200 })).toEqual([]);
  expect(notionEvents([row], [], progress(true), {})).toEqual([]);
  const undone = { ...row, status: "Doing" as const };
  expect(notionEvents([undone], [done], progress(true), {})).toEqual([{ ...event, type: "step-undone" }]);
  expect(notionEvents([undone], [{ ...done, at: 201 }, done], progress(true), {})).toEqual([]);
});

it("only creates done steps, counts misses on their own cards, and skips equal values", () => {
  const missed: LearnEvent = { type: "card", id: "1", at: 90, pack: "demo", card: "twins", result: "missed" };
  const events = [
    missed, { ...missed, id: "2", card: "count" }, { ...missed, id: "3", pack: "elsewhere" },
    { ...missed, id: "4", card: "line" }, { ...missed, id: "5", result: "had" as const }, done,
  ];
  const completed = { ...progress(true), exerciseLast: new Map([[key, "failed" as const]]) };
  expect(notionPatches([], packs, events, completed)).toEqual([
    { key, status: "Done", doneOn: 100, exercise: "Failed", misses: 2 },
  ]);
  expect(notionPatches([row], packs, events, completed)).toEqual([
    { key, pageId: "row", exercise: "Failed", misses: 2 },
  ]);
  const equal = { ...row, exercise: "Failed" as const, misses: 2 };
  expect(notionPatches([equal], packs, events, completed)).toEqual([]);
  expect(notionPatches([{ ...equal, editedAt: done.at }], packs, events, completed)).toEqual([]);
  expect(notionPatches([row], packs, [], progress(false))).toEqual([
    { key, pageId: "row", status: "To do", doneOn: null },
  ]);
  expect(notionPatches([{ ...row, status: "Doing" }], packs, [], progress(false))).toEqual([]);
});

it("changes weeks at local Monday midnight and uses pack order", () => {
  const rows = [
    { ...row, key: "demo/turn", week: "2026-12-21" },
    { ...row, key: "demo/rows", week: "2026-12-20" },
    { ...row, week: "2026-12-14" },
  ];
  const steps = (now: Date) => thisWeekSteps(rows, packs, now.getTime()).map(item => item.step.id);
  expect(steps(new Date(2026, 11, 20, 23, 59))).toEqual(["pairs", "rows"]);
  expect(steps(new Date(2026, 11, 21))).toEqual(["turn"]);
});

async function database(seed = true)
{
  const fake = new FakeNotion();
  const ids = await setupProgressDatabase(fake.transport, { parentPageId: "home" });
  if (seed) {
    await seedSteps(fake.transport, ids, [packs[0].pack]);
  }
  app.database = ids.databaseId;
  app.request.mockImplementation(fake.transport);
  return fake;
}

it("parses date-times locally, defaults Status and ignores keyless pages", async () => {
  const fake = await database();
  const [first, second] = [...fake.pages.keys()];
  fake.editRow(first, {
    Name: { title: [{ text: { content: "A" } }, { text: { content: "B" } }] },
    Status: { select: null }, Exercise: { select: { name: "Passed" } },
    Week: { date: { start: new Date(2026, 11, 21, 0, 5).toISOString() } },
  }, 1234);
  fake.editRow(second, { Key: { rich_text: [] } }, 1235);
  const { rows } = await readNotionRows(fake.transport, app.database);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    key, pageId: first, title: "AB", editedAt: 1234, week: "2026-12-21", status: "To do", exercise: "Passed",
  });
});

it("pushes a local completion and imports the next human undo without echoing it", async () => {
  const fake = await database();
  app.events.push({ ...done, at: Date.now() + 100 });
  const listener = vi.fn();
  const stop = subscribeNotion(listener);
  await syncNotionNow();
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
  const first = notionCache().rows[0];
  expect(first.status).toBe("Done");
  expect(fake.pages.get(first.pageId)?.properties.Status.select).toEqual({ name: "Done" });
  expect(JSON.parse(localStorage.getItem("monocode.learn.notionPushed")!)[key]).toBe(first.editedAt);
  const at = Date.now() + 500;
  fake.editRow(first.pageId, { Status: { select: { name: "To do" } } }, at);
  await syncNotionNow();
  await syncNotionNow();
  expect(app.events.slice(1)).toEqual([{
    type: "step-undone", at, id: notionEventId(first.pageId, at), pack: "demo", step: "pairs",
  }]);
  expect(notionCache().rows[0].status).toBe("To do");
  expect(fake.pages.get(first.pageId)?.properties["Done on"].date).toBeNull();
  expect(fake.pages.size).toBe(3);
});

it("keeps completions that predate untouched setup rows", async () => {
  app.events.push(done);
  const fake = await database();
  await syncNotionNow();
  expect(app.events).toEqual([done]);
  const page = [...fake.pages.values()][0];
  expect(page.properties.Status.select).toEqual({ name: "Done" });
});

it("does not treat a later scheduling run as a human undo on first sync", async () => {
  app.events.push(done);
  const fake = await database();
  const [dataSourceId] = fake.sources.keys();
  await seedSteps(fake.transport, { databaseId: app.database, dataSourceId }, [packs[0].pack], {
    start: "2026-12-17", perWeek: 2,
  });
  await syncNotionNow();
  expect(app.events).toEqual([done]);
  expect(notionCache().rows[0]).toMatchObject({ status: "Done", week: "2026-12-14" });
});

it("still imports an undo on a row created and edited by the same person", async () => {
  app.events.push(done);
  const fake = await database();
  const [page] = fake.pages.values();
  page.created_by = { id: "person" };
  fake.editRow(page.id, { Status: { select: { name: "To do" } } }, done.at + 100);
  await syncNotionNow();
  expect(app.events.at(-1)?.type).toBe("step-undone");
});

it("does not undo an offline completion when the person changed only Week", async () => {
  const fake = await database();
  await syncNotionNow();
  const before = notionCache().rows[0];
  app.events.push({ ...done, at: before.editedAt + 100 });
  fake.editRow(before.pageId, { Week: { date: { start: "2026-12-21" } } }, before.editedAt + 200);
  await syncNotionNow();
  expect(app.events).toHaveLength(1);
  expect(notionCache().rows[0]).toMatchObject({ status: "Done", week: "2026-12-21" });
});

it("does not suppress a newer edit in a different database", async () => {
  const fake = await database(false);
  app.events.push(done);
  await syncNotionNow();
  const other = await setupProgressDatabase(fake.transport, { parentPageId: "second" });
  await seedSteps(fake.transport, other, [packs[0].pack]);
  const page = [...fake.pages.values()].find(p => p.parent.data_source_id === other.dataSourceId)!;
  fake.editRow(page.id, { Status: { select: { name: "Doing" } } }, done.at + 50);
  app.database = other.databaseId;
  await syncNotionNow();
  expect(app.events.at(-1)?.type).toBe("step-undone");
});

it("imports a human status change made while writing a miss", async () => {
  const fake = await database();
  const [pageId] = fake.pages.keys();
  app.events.push({ type: "card", id: "miss", at: 100, pack: "demo", card: "twins", result: "missed" });
  let edited = false;
  app.request.mockImplementation(request => {
    if (request.method === "PATCH" && !edited) {
      edited = true;
      fake.editRow(pageId, { Status: { select: { name: "Done" } } }, Date.now() + 5);
    }
    return fake.transport(request);
  });
  await syncNotionNow();
  await syncNotionNow();
  expect(app.events.at(-1)?.type).toBe("step-done");
  expect(fake.pages.get(pageId)?.properties["Done on"].date).toBeTruthy();
  expect(fake.pages.get(pageId)?.properties.Misses.number).toBe(1);
});

it("creates a missing row, then keeps it across failures", async () => {
  const fake = await database(false);
  app.events.push(done);
  await syncNotionNow();
  expect(fake.pages.size).toBe(1);
  const cached = notionCache();
  expect(cached.rows[0]).toMatchObject({ key, title: "Pairs", status: "Done" });
  for (const [status, error] of [
    [401, "Notion token is not valid. Connect again in Settings."],
    [404, "Share the Learn progress database with the MonoCode connection in Notion."],
    [503, "Notion is offline. Showing the last copy."],
  ] as const) {
    app.request.mockResolvedValueOnce({ status, body: {} });
    await syncNotionNow();
    expect(notionCache()).toEqual({ ...cached, error });
  }
  app.request.mockRejectedValueOnce(new Error("network failure"));
  await syncNotionNow();
  expect(notionCache().rows).toEqual(cached.rows);
  await syncNotionNow();
  expect(notionCache().error).toBeUndefined();
  expect(fake.pages.size).toBe(1);
});

it("skips disabled and disconnected settings", async () => {
  app.connected = false;
  await syncNotionNow();
  app.database = "";
  app.connected = true;
  await syncNotionNow();
  expect(app.status).toHaveBeenCalledTimes(1);
  expect(app.request).not.toHaveBeenCalled();
});

it("debounces progress, polls only in focus, and stops", async () => {
  vi.useFakeTimers();
  await database();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const stop = startNotionSync();
  await vi.advanceTimersByTimeAsync(0);
  expect(app.status).toHaveBeenCalledTimes(1);
  app.change();
  await vi.advanceTimersByTimeAsync(1500);
  app.change();
  await vi.advanceTimersByTimeAsync(1999);
  expect(app.status).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(26501);
  expect(app.status).toHaveBeenCalledTimes(2);
  focus.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(app.status).toHaveBeenCalledTimes(3);
  app.change();
  stop();
  await vi.advanceTimersByTimeAsync(60000);
  expect(app.status).toHaveBeenCalledTimes(3);
});

it("shares one in-flight pass across callers", async () => {
  await database();
  await Promise.all([syncNotionNow(), syncNotionNow()]);
  expect(app.status).toHaveBeenCalledTimes(1);
});

it("flushes a debounced event that lands in a slow pass, without overlapping", async () => {
  vi.useFakeTimers();
  await database(false);
  let release!: () => void;
  app.status.mockReturnValueOnce(new Promise(resolve => { release = () => resolve({ connected: true }); }));
  const stop = startNotionSync();
  app.change();
  await vi.advanceTimersByTimeAsync(3000);
  expect(app.status).toHaveBeenCalledTimes(1);
  release();
  await vi.advanceTimersByTimeAsync(0);
  stop();
  expect(app.status).toHaveBeenCalledTimes(2);
});

it("paces a batch and retains prior cache and successful timestamps when a later write fails", async () => {
  vi.useFakeTimers();
  const fake = await database();
  await syncNotionNow();
  const cached = notionCache();
  const times: number[] = [];
  app.request.mockImplementation(request => {
    if (request.method === "PATCH") {
      times.push(Date.now());
      if (times.length === 3) {
        return Promise.resolve({ status: 503, body: null });
      }
    }
    return fake.transport(request);
  });
  for (const step of ["pairs", "rows", "turn"]) {
    app.events.push({ ...done, id: step, step, at: Date.now() + 50 });
  }
  const pass = syncNotionNow();
  await vi.advanceTimersByTimeAsync(3000);
  await pass;
  expect(times).toHaveLength(3);
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(334);
  expect(times[2] - times[1]).toBeGreaterThanOrEqual(334);
  expect(notionCache().rows).toEqual(cached.rows);
  expect(notionCache().error).toBeTruthy();
  expect(Object.keys(JSON.parse(localStorage.getItem("monocode.learn.notionPushed")!))).toEqual([key, "demo/rows"]);
});
