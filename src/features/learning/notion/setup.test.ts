import { expect, it } from "vitest";
import demo from "../model/__fixtures__/demo-pack.json";
import type { Pack } from "../model/types";
import type { NotionTransport } from "./api";
import { FakeNotion } from "./fakeNotion";
import { PROP, PROGRESS_TITLE, seedSteps, setupProgressDatabase } from "./setup";
import { readNotionRows } from "./sync";

const pack = demo as Pack;
const parentPageId = "11111111-2222-3333-4444-555555555555";

it("creates the database, schema and three views, and reruns with only GETs", async () => {
  const fake = new FakeNotion({ pageSize: 1 });
  const first = await setupProgressDatabase(fake.transport, { parentPageId });
  expect(first.created).toEqual(["database", "view:This week", "view:Board", "view:By pack"]);
  expect(first.viewErrors).toEqual([]);
  const schema = fake.sources.get(first.dataSourceId)!.properties;
  expect(Object.keys(schema)).toEqual(Object.values(PROP));
  expect(schema.Synced).toMatchObject({ type: "rich_text" });
  for (const view of fake.views) {
    expect(view).toMatchObject({
      configuration: { properties: expect.arrayContaining([{ property_id: schema.Synced.id, visible: false }]) },
    });
  }
  expect(schema.Status).toMatchObject({ select: { options: [{ name: "To do" }, { name: "Doing" }, { name: "Done" }] } });
  expect(fake.databases.get(first.databaseId)?.title[0].plain_text).toEqual(PROGRESS_TITLE);
  expect(fake.views).toMatchObject([
    { name: "This week", type: "table", filter: { property: "Week", date: { this_week: {} } },
      sorts: [{ property: "Order", direction: "ascending" }] },
    { name: "Board", type: "board", configuration: { group_by: { type: "select", property_id: schema.Status.id } } },
    { name: "By pack", type: "table", configuration: { group_by: { type: "select", property_id: schema.Pack.id } } },
  ]);
  fake.calls.length = 0;
  const second = await setupProgressDatabase(fake.transport, { parentPageId });
  expect(second).toEqual({ ...first, created: [] });
  expect(fake.calls.every(call => call.method === "GET")).toBe(true);
});

it("uses the right child across paged lookups and the restricted desktop search", async () => {
  const fake = new FakeNotion({ pageSize: 1 });
  await setupProgressDatabase(fake.transport, { parentPageId: "another-page" });
  await setupProgressDatabase(fake.transport, { parentPageId, title: "Something else" });
  const first = await setupProgressDatabase(fake.transport, { parentPageId });
  expect(fake.databases.size).toBe(3);
  for (const searchOnly of [false, true]) {
    fake.transport.searchOnly = searchOnly;
    expect(await setupProgressDatabase(fake.transport, { parentPageId })).toEqual({ ...first, created: [] });
  }
});

it("repairs only the missing property on an explicit database", async () => {
  const fake = new FakeNotion();
  const { databaseId, dataSourceId } = await setupProgressDatabase(fake.transport, { parentPageId });
  delete fake.sources.get(dataSourceId)!.properties.Misses;
  fake.calls.length = 0;
  const result = await setupProgressDatabase(fake.transport, { databaseId });
  expect(result.created).toEqual(["property:Misses"]);
  expect(fake.calls.filter(call => call.method !== "GET")).toEqual([{
    method: "PATCH", path: `/v1/data_sources/${dataSourceId}`, body: { properties: { Misses: { number: {} } } },
  }]);
});

it("adds Synced once to a database made before markers", async () => {
  const fake = new FakeNotion();
  const ids = await setupProgressDatabase(fake.transport, { parentPageId });
  const schema = fake.sources.get(ids.dataSourceId)!.properties;
  delete schema.Synced;
  expect((await setupProgressDatabase(fake.transport, ids)).created).toEqual(["property:Synced"]);
  expect(schema.Synced).toMatchObject({ type: "rich_text" });
  expect((await setupProgressDatabase(fake.transport, ids)).created).toEqual([]);
});

it("serializes setup and seeding, rechecking keys after the previous run", async () => {
  const fake = new FakeNotion({ pageSize: 1 });
  const setup = () => setupProgressDatabase(fake.transport, { parentPageId });
  const [first, second] = await Promise.all([setup(), setup()]);
  expect(second).toEqual({ ...first, created: [] });
  expect(fake.databases.size).toBe(1);
  const seed = () => seedSteps(fake.transport, first, [pack]);
  expect(await Promise.all([seed(), seed()])).toEqual([
    { created: 3, scheduled: 0 }, { created: 0, scheduled: 0 },
  ]);
  expect(fake.pages.size).toBe(3);
  for (const page of fake.pages.values()) {
    expect(page.properties.Synced.rich_text?.[0].plain_text).toBe("To do@0");
  }
});

it("lets the next seed run proceed when a queued run fails", async () => {
  const fake = new FakeNotion();
  const ids = await setupProgressDatabase(fake.transport, { parentPageId });
  const bad = seedSteps(fake.transport, ids, [pack], { start: "2026-02-30", perWeek: 1 });
  const retry = seedSteps(fake.transport, ids, [pack]);
  await expect(bad).rejects.toThrow("start date");
  await expect(retry).resolves.toEqual({ created: 3, scheduled: 0 });
});

it("reuses a desktop creation while Notion search is still indexing", async () => {
  const fake = new FakeNotion();
  const desktop = Object.assign(async (request: Parameters<typeof fake.transport>[0]) =>
    request.path === "/v1/search"
      ? { status: 200, body: { results: [], has_more: false, next_cursor: null } }
      : fake.transport(request), { searchOnly: true });
  const first = await setupProgressDatabase(desktop, { parentPageId });
  expect(await setupProgressDatabase(desktop, { parentPageId })).toEqual({ ...first, created: [] });
  expect(fake.databases.size).toBe(1);
});

it("reports view errors without losing the database, then retries missing views", async () => {
  const fake = new FakeNotion();
  fake.failViews = true;
  const first = await setupProgressDatabase(fake.transport, { parentPageId });
  expect(first.viewErrors).toHaveLength(3);
  expect(first.viewErrors[1]).toMatch(/Board.*refused/);
  fake.failViews = false;
  const second = await setupProgressDatabase(fake.transport, { databaseId: first.databaseId });
  expect(second.viewErrors).toEqual([]);
  expect(fake.views).toHaveLength(3);
});

it("reads every page before seeding, and schedules only missing dates in pack order", async () => {
  const fake = new FakeNotion({ pageSize: 1 });
  const ids = await setupProgressDatabase(fake.transport, { parentPageId });
  expect(await seedSteps(fake.transport, ids, [pack])).toEqual({ created: 3, scheduled: 0 });
  const [pageId] = fake.pages.keys();
  fake.editRow(pageId, { Week: { date: { start: "2027-05-12" } }, Status: { select: { name: "Doing" } } }, Date.now());
  const schedule = { start: "2026-12-20", perWeek: 2 };
  expect(await seedSteps(fake.transport, ids, [pack], schedule)).toEqual({ created: 0, scheduled: 2 });
  fake.calls.length = 0;
  expect(await seedSteps(fake.transport, ids, [pack], schedule)).toEqual({ created: 0, scheduled: 0 });
  expect(fake.calls.map(call => call.path)).toEqual(Array(3).fill(`/v1/data_sources/${ids.dataSourceId}/query`));
  const { rows } = await readNotionRows(fake.transport, ids.databaseId);
  expect(rows).toMatchObject([
    { key: "demo/pairs", title: "Pairs", week: "2027-05-12", status: "Doing" },
    { key: "demo/rows", week: "2026-12-14", status: "To do" },
    { key: "demo/turn", week: "2026-12-21" },
  ]);
});

it("seeds a new schedule in one write per step, even for a repeated pack", async () => {
  const fake = new FakeNotion();
  const ids = await setupProgressDatabase(fake.transport, { parentPageId });
  const schedule = { start: "2026-10-04", perWeek: 1 };
  expect(await seedSteps(fake.transport, ids, [pack, pack], schedule)).toEqual({ created: 3, scheduled: 3 });
  expect(fake.calls.filter(call => call.method === "PATCH")).toHaveLength(0);
  const { rows } = await readNotionRows(fake.transport, ids.databaseId);
  expect(rows.map(row => row.week)).toEqual(["2026-09-28", "2026-10-05", "2026-10-12"]);
});

it("fails unknown endpoints clearly", async () => {
  const response = await new FakeNotion().transport({ method: "GET", path: "/v1/no-such-endpoint" });
  expect(response).toMatchObject({ status: 400, body: { message: expect.stringContaining("GET /v1/no-such-endpoint") } });
});

it("makes the views without the hidden column when Notion refuses the column list", async () => {
  const fake = new FakeNotion();
  const transport: NotionTransport = request => {
    const body = request.body as { configuration?: { properties?: unknown } } | undefined;
    if (request.method === "POST" && request.path === "/v1/views" && body?.configuration?.properties) {
      return Promise.resolve({ status: 400, body: { object: "error", code: "validation_error", message: "No" } });
    }
    return fake.transport(request);
  };
  const result = await setupProgressDatabase(transport, { parentPageId });
  expect(result.viewErrors).toEqual([]);
  expect(fake.views).toHaveLength(3);
  expect(fake.views.every(view => !(view.configuration as { properties?: unknown } | undefined)?.properties)).toBe(true);
  const again = await setupProgressDatabase(transport, { parentPageId });
  expect(again.created).toEqual([]);
  expect(fake.views).toHaveLength(3);
});

it("leaves a row with an unread Status edit unscheduled", async () => {
  const fake = new FakeNotion();
  const ids = await setupProgressDatabase(fake.transport, { parentPageId });
  await seedSteps(fake.transport, ids, [pack]);
  const [first, second] = fake.pages.values();
  fake.editRow(first.id, { Status: { select: { name: "Done" } } }, 500);
  const result = await seedSteps(fake.transport, ids, [pack], { start: "2026-12-14", perWeek: 2 });
  expect(first.properties.Week?.date?.start).toBeFalsy();
  expect(second.properties.Week?.date?.start).toBe("2026-12-14");
  expect(result.scheduled).toBe(fake.pages.size - 1);
});

it("reads a row again before giving it a week", async () => {
  const fake = new FakeNotion();
  const ids = await setupProgressDatabase(fake.transport, { parentPageId });
  await seedSteps(fake.transport, ids, [pack]);
  const [first, second] = fake.pages.values();
  fake.afterQuery = () => fake.editRow(first.id, { Status: { select: { name: "Done" } } }, 500);
  // A cleared Status reads as To do, which the seeded marker still describes.
  fake.editRow(second.id, { Status: { select: null } }, 400);
  await seedSteps(fake.transport, ids, [pack], { start: "2026-12-14", perWeek: 2 });
  expect(first.properties.Week?.date?.start).toBeFalsy();
  expect(second.properties.Week?.date?.start).toBe("2026-12-14");
});
