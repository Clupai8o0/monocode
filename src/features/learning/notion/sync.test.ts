// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import demo from "../model/__fixtures__/demo-pack.json";
import { deriveProgress } from "../model/progress";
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
vi.mock("../model/progress", async importOriginal => ({
  ...await importOriginal<typeof import("../model/progress")>(),
  loadEvents: () => app.events,
  addEvents: (events: LearnEvent[]) => app.events.push(...events),
  subscribeProgress: (listener: () => void) => {
    app.change.mockImplementation(listener);
    return () => app.change.mockReset();
  },
}));

const packs: LoadedPack[] = [{ dir: "demo", pack: demo as Pack }];
const firstUnit = packs[0].pack.units[0];
const oneStep = [{ ...packs[0], pack: {
  ...packs[0].pack, units: [{ ...firstUnit, steps: [firstUnit.steps[0]] }],
} }];
const key = "demo/pairs";
const row: NotionStepRow = { pageId: "row", key, title: "Pairs", status: "Done", editedAt: 200 };
const done: LearnEvent = { id: "local", type: "step-done", pack: "demo", step: "pairs", at: 100 };
const undo: LearnEvent = { ...done, id: "undo", at: 200, type: "step-undone" };
const failed: LearnEvent = { id: "fail", type: "exercise", pack: "demo", step: "pairs", result: "failed", at: 120 };
const missed: LearnEvent = { type: "card", id: "1", at: 90, pack: "demo", card: "twins", result: "missed" };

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
  expect(notionEvents([row], [])).toEqual([event]);
  expect(notionEvents([row], [event])).toEqual([]);
  expect(notionEvents([row], [done])).toEqual([event]);
  expect(notionEvents([{ ...row, synced: " Done@100   Passed@150 " }], [])).toEqual([]);
  for (const synced of ["Done@bad", "Done@100 Passed@", "Done@100 extra", "Done@999999999999999999"]) {
    expect(notionEvents([{ ...row, synced }], [])).toEqual([event]);
  }
  const undone = { ...row, status: "Doing" as const };
  expect(notionEvents([undone], [done])).toEqual([{ ...event, type: "step-undone" }]);
  expect(notionEvents([undone], [{ ...done, at: 201 }, done])).toEqual([]);
});

it("creates missing steps, counts misses on their own cards, and skips equal values", () => {
  const events = [
    failed, missed, { ...missed, id: "2", card: "count" }, { ...missed, id: "3", pack: "elsewhere" },
    { ...missed, id: "4", card: "line" }, { ...missed, id: "5", result: "had" as const }, done,
  ];
  const completed = { ...row, synced: "Done@100" };
  expect(notionPatches([], packs, events)).toEqual([
    { key, status: "Done", doneOn: 100, exercise: "Failed", misses: 2, synced: "Done@100 Failed@120" },
    { key: "demo/rows", misses: 1, synced: "To do@0" },
    { key: "demo/turn", synced: "To do@0" },
  ]);
  expect(notionPatches([completed], oneStep, events)).toEqual([
    { key, pageId: "row", exercise: "Failed", misses: 2, synced: "Done@100 Failed@120" },
  ]);
  // Equal values still get the run's time in the marker, once, written with the result it describes.
  const equal = { ...completed, exercise: "Failed" as const, misses: 2 };
  expect(notionPatches([equal], oneStep, events)).toEqual([
    { key, pageId: "row", exercise: "Failed", synced: "Done@100 Failed@120" },
  ]);
  expect(notionPatches([{ ...equal, synced: "Done@100 Failed@120" }], oneStep, events)).toEqual([]);
  expect(notionPatches([{ ...equal, synced: "Done@100 Failed@120", editedAt: done.at }], oneStep, events)).toEqual([]);
  expect(notionPatches([completed], oneStep, [undo])).toEqual([
    { key, pageId: "row", status: "To do", doneOn: null, synced: "To do@200" },
  ]);
  expect(notionPatches([{ ...row, status: "Doing" }], oneStep, [])).toEqual([]);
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

it("writes newer local events over older human edits without losing the exercise time", () => {
  const human = { ...row, status: "Doing" as const, editedAt: 90, synced: "To do@0 Passed@300" };
  const events = [done, failed];
  expect(notionEvents([human], events)).toEqual([]);
  expect(notionPatches([human], oneStep, events)).toEqual([
    { key, pageId: "row", status: "Done", doneOn: 100, exercise: "Passed", synced: "Done@100 Passed@300" },
  ]);
});

it("keeps newer results even if the status clocks tie on an unmarked row", () => {
  const human = { ...row, status: "Doing" as const, editedAt: done.at };
  const events = [done, missed, failed];
  expect(notionEvents([human], events)).toEqual([]);
  expect(notionPatches([human], oneStep, events)).toEqual([
    { key, pageId: "row", exercise: "Failed", misses: 1, synced: "Doing@100 Failed@120" },
  ]);
});

it("advances an exercise time even if a newer run has the same result", () => {
  const current = { ...row, synced: "Done@100 Failed@110", exercise: "Failed" as const };
  const passed: LearnEvent = { ...failed, result: "passed", id: "pass", at: 115 };
  expect(notionPatches([current], oneStep, [failed, passed])).toEqual([
    { key, pageId: "row", exercise: "Failed", synced: "Done@100 Failed@120" },
  ]);
});

it("puts back an Exercise value that no longer matches the marker", () => {
  const current = { ...row, synced: "Done@100 Failed@120", exercise: "Passed" as const };
  expect(notionPatches([current], oneStep, [done, failed])).toEqual([
    { key, pageId: "row", exercise: "Failed", synced: "Done@100 Failed@120" },
  ]);
  expect(notionPatches([{ ...current, status: "Doing" as const }], oneStep, [done, failed])).toEqual([]);
});

it("writes a marker only together with the values it describes", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  await pass(fake, [done, { ...failed, at: 110 }]);
  // Another laptop writes a newer run between this laptop's read and its write.
  fake.afterGet = () => fake.editRow(page.id, {
    Exercise: { select: { name: "Passed" } },
    Synced: { rich_text: [{ text: { content: "Done@100 Passed@115" } }] },
  }, 400);
  await pass(fake, [done, failed]);
  expect(page.properties.Status.select).toEqual({ name: "Done" });
  expect(page.properties.Exercise.select).toEqual({ name: "Failed" });
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("Done@100 Failed@120");
  expect(await pass(fake, [done, failed])).toEqual([]);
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

// Each laptop brings its own log and has no access to the other's cache.
async function pass(fake: FakeNotion, events: LearnEvent[])
{
  localStorage.clear();
  app.events = events;
  fake.calls.length = 0;
  await syncNotionNow();
  expect(notionCache().error).toBeUndefined();
  return fake.calls.filter(call => call.method === "PATCH" || call.path === "/v1/pages");
}

it("orders writes across laptops by event time, with no imports or echoes after the hub catches up", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  const a: LearnEvent[] = [done];
  const b = [undo];
  expect(await pass(fake, a)).toHaveLength(1);
  expect(Date.parse(page.last_edited_time)).toBeGreaterThan(undo.at);
  expect(await pass(fake, b)).toHaveLength(1);
  expect(page.properties.Status.select).toEqual({ name: "To do" });
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("To do@200");
  expect(await pass(fake, a)).toEqual([]);
  expect(a).toEqual([done]);
  expect(b).toEqual([undo]);
  a.push(undo);
  expect(await pass(fake, a)).toEqual([]);
  expect(await pass(fake, b)).toEqual([]);
});

it("ignores Week and title edits on every pass, even when an older completion arrives later", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  await syncNotionNow();
  fake.calls.length = 0;
  fake.editRow(page.id, { Week: { date: { start: "2026-12-21" } } }, 300);
  await syncNotionNow();
  await syncNotionNow();
  fake.editRow(page.id, { Name: { title: [{ text: { content: "New" } }] } }, 400);
  await syncNotionNow();
  expect(fake.calls.some(call => call.method === "PATCH")).toBe(false);
  expect(app.events).toEqual([]);
  app.events.push(done);
  await syncNotionNow();
  expect(app.events).toEqual([done]);
  expect(notionCache().rows[0]).toMatchObject({ title: "New", status: "Done" });
});

it("records a human undo even on a laptop with no completion, and absorbs it without setting Status", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  await pass(fake, [done]);
  fake.editRow(page.id, { Status: { select: { name: "To do" } } }, 300);
  const local: LearnEvent[] = [];
  const writes = await pass(fake, local);
  expect(local).toEqual([{ ...undo, id: notionEventId(page.id, 300), at: 300 }]);
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ properties: { Synced: expect.anything() } });
  expect(writes[0].body).not.toHaveProperty("properties.Status");
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("To do@300");
  local.push(done);
  expect(await pass(fake, local)).toEqual([]);
  expect(deriveProgress(local, packs, Date.now()).stepsDone.has(key)).toBe(false);
  expect(page.properties.Status.select).toEqual({ name: "To do" });
});

it("retries a failed marker write without importing the human edit twice", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  fake.editRow(page.id, { Status: { select: { name: "Done" } } }, 300);
  app.request.mockImplementation(request => request.method === "PATCH"
    ? Promise.resolve({ status: 503, body: null })
    : fake.transport(request));
  await syncNotionNow();
  expect(notionCache().error).toBeTruthy();
  expect(app.events).toEqual([{ ...done, id: notionEventId(page.id, 300), at: 300 }]);
  app.request.mockImplementation(fake.transport);
  expect(await pass(fake, app.events)).toHaveLength(1);
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("Done@300");
  expect(await pass(fake, app.events)).toEqual([]);
  expect(app.events).toHaveLength(1);
});

it("skips a queued Status write when a person edits the page after the query", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  fake.afterQuery = () => fake.editRow(page.id, { Status: { select: { name: "Doing" } } }, 300);
  const local = [done];
  expect(await pass(fake, local)).toEqual([]);
  expect(fake.calls.at(-1)).toEqual({ method: "GET", path: `/v1/pages/${page.id}` });
  expect(page.properties.Status.select).toEqual({ name: "Doing" });
  await pass(fake, local);
  expect(local.at(-1)).toMatchObject({ type: "step-undone", at: 300 });
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("Doing@300");
});

it("plans a queued patch again when another laptop writes a newer marker first", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  fake.afterQuery = () => fake.editRow(page.id, { Synced: { rich_text: [{ text: { content: "To do@300" } }] } }, 400);
  const writes = await pass(fake, [done, missed]);
  expect(writes).toHaveLength(1);
  expect(Object.keys((writes[0].body as { properties: object }).properties)).toEqual(["Misses"]);
  expect(page.properties.Status.select).toEqual({ name: "To do" });
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("To do@300");
});

it("never writes a stale marker over another laptop's newer status", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  await pass(fake, [done]);
  fake.afterQuery = () => fake.editRow(page.id, {
    Status: { select: { name: "To do" } }, Synced: { rich_text: [{ text: { content: "To do@200" } }] },
  }, 400);
  await pass(fake, [done, failed]);
  expect(page.properties.Status.select).toEqual({ name: "To do" });
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("To do@200 Failed@120");
  expect(await pass(fake, [done, failed])).toEqual([]);
});

it("keeps a person's Status edit made between the read and an exercise write", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  await pass(fake, [done, { ...failed, at: 110 }]);
  fake.afterGet = () => fake.editRow(page.id, { Status: { select: { name: "Doing" } } }, 400);
  await pass(fake, [done, failed]);
  expect(page.properties.Status.select).toEqual({ name: "Doing" });
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("Done@100 Failed@120");
  // The next pass reads the mismatch as the person's edit.
  const { rows } = await readNotionRows(fake.transport, app.database);
  expect(notionEvents(rows, [done, failed])).toEqual([
    expect.objectContaining({ type: "step-undone", pack: "demo", step: "pairs" }),
  ]);
});

it("never lowers Misses written by another laptop after the query", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  fake.afterQuery = () => fake.editRow(page.id, { Misses: { number: 5 } }, 400);
  expect(await pass(fake, [missed, { ...missed, id: "2" }])).toEqual([]);
  expect(page.properties.Misses.number).toBe(5);
});

it("only raises Misses", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  const a = [missed, { ...missed, id: "2" }];
  const b = [missed];
  expect(await pass(fake, a)).toHaveLength(1);
  expect(await pass(fake, b)).toEqual([]);
  expect(await pass(fake, a)).toEqual([]);
  expect(await pass(fake, [])).toEqual([]);
  expect(page.properties.Misses.number).toBe(2);
});

it("keeps a higher miss count found during the Status recheck", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  fake.afterQuery = () => fake.editRow(page.id, { Misses: { number: 3 } }, 300);
  const writes = await pass(fake, [done, missed]);
  expect(writes).toHaveLength(1);
  expect(writes[0].body).not.toHaveProperty("properties.Misses");
  expect(page.properties.Status.select).toEqual({ name: "Done" });
  expect(page.properties.Misses.number).toBe(3);
});

it("orders exercise results independently and preserves both times across partial updates", async () => {
  const fake = await database();
  const [page] = fake.pages.values();
  const passed: LearnEvent = { ...failed, id: "pass", result: "passed", at: 180 };
  const a: LearnEvent[] = [done, failed];
  const b = [passed];
  expect(await pass(fake, a)).toHaveLength(1);
  expect(await pass(fake, b)).toHaveLength(1);
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("Done@100 Passed@180");
  expect(await pass(fake, a)).toEqual([]);
  expect(await pass(fake, b)).toEqual([]);
  a.push(undo);
  await pass(fake, a);
  expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("To do@200 Passed@180");
  expect(page.properties.Exercise.select).toEqual({ name: "Passed" });
  expect(await pass(fake, b)).toEqual([]);
});

it.each(["oldest", "tie", "reversed tie"])("chooses one duplicate across pages by age then id (%s)", async order => {
  const fake = await database();
  fake.pageSize = 1;
  const [first, second] = [...fake.pages.values()];
  const tie = order !== "oldest";
  const keep = tie ? first : second;
  const ignore = tie ? second : first;
  first.created_time = new Date(tie ? 1 : 2).toISOString();
  second.created_time = new Date(1).toISOString();
  if (order === "reversed tie") {
    fake.pages.delete(first.id);
    fake.pages.set(first.id, first);
  }
  fake.editRow(second.id, { Key: { rich_text: [{ text: { content: key } }] } }, 300);
  fake.editRow(ignore.id, {
    Week: { date: { start: "2026-12-21" } }, Status: { select: { name: "Doing" } },
  }, 400);
  const local = [done];
  const writes = await pass(fake, local);
  expect(local).toEqual([done]);
  // Reusing the first step's key leaves the second step without a row.
  expect(writes.map(call => call.path)).toEqual([`/v1/pages/${keep.id}`, "/v1/pages"]);
  expect(notionCache().rows).toHaveLength(3);
  expect(thisWeekSteps(notionCache().rows, packs, new Date(2026, 11, 21).getTime())).toEqual([]);
  expect(fake.pages.size).toBe(4);
  expect(ignore.properties.Status.select).toEqual({ name: "Doing" });
});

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
  expect(fake.pages.get(first.pageId)?.properties.Synced.rich_text?.[0].plain_text).toBe(`Done@${app.events[0].at}`);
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

it("still imports an undo on an unmarked row created and edited by the same person", async () => {
  app.events.push(done);
  const fake = await database();
  const [page] = fake.pages.values();
  page.created_by = { id: "person" };
  fake.editRow(page.id, { Status: { select: { name: "To do" } }, Synced: { rich_text: [] } }, done.at + 100);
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

it("creates To do rows for new steps on the next sync without marking progress", async () => {
  const fake = await database(false);
  expect(await pass(fake, [])).toHaveLength(3);
  expect(notionCache().rows.map(row => [row.key, row.status])).toEqual([
    ["demo/pairs", "To do"], ["demo/rows", "To do"], ["demo/turn", "To do"],
  ]);
  expect(await pass(fake, [])).toEqual([]);
  expect(app.events).toEqual([]);
});

it("keeps a step id's trailing space so the next sync finds its existing row", async () => {
  const fake = await database();
  const extra = { id: "end ", title: "End", xp: 10, cards: [] };
  firstUnit.steps.push(extra);
  try {
    expect(await pass(fake, [])).toHaveLength(1);
    expect(await pass(fake, [])).toHaveLength(0);
    expect(notionCache().rows.map(row => row.key)).toContain("demo/end ");
  } finally {
    firstUnit.steps.pop();
  }
});

it("creates a missing row, then keeps it across failures", async () => {
  const fake = await database(false);
  app.events.push(done);
  await syncNotionNow();
  expect(fake.pages.size).toBe(3);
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
  expect(fake.pages.size).toBe(3);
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

it("serializes a seed run with sync creating the same step", async () => {
  const fake = await database(false);
  const [dataSourceId] = fake.sources.keys();
  app.events.push(done);
  const [, seeded] = await Promise.all([
    syncNotionNow(),
    seedSteps(fake.transport, { databaseId: app.database, dataSourceId }, [packs[0].pack]),
  ]);
  expect(seeded.created).toBe(0);
  expect(fake.pages.size).toBe(3);
  expect([...fake.pages.values()][0].properties.Synced.rich_text?.[0].plain_text).toBe("Done@100");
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
  await vi.advanceTimersByTimeAsync(3000);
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
  expect([...fake.pages.values()].map(page => page.properties.Synced.rich_text?.[0].plain_text))
    .toEqual([`Done@${app.events[0].at}`, `Done@${app.events[1].at}`, "To do@0"]);
});
