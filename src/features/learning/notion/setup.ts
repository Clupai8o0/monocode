// Creates the Progress database and its views, and
// adds one row per pack step. Running it twice changes nothing the second time.
// Type-only imports here, plus ./api (see the note in api.ts).

import type { Pack, PackStep, PackUnit } from "../model/types";
import { NotionError, listAll, notionCall, type NotionTransport } from "./api";

export const PROGRESS_TITLE = "Learn progress";

/** Property names. The app reads and writes only these. */
export const PROP = {
  name: "Name",
  key: "Key",
  pack: "Pack",
  unit: "Unit",
  order: "Order",
  week: "Week",
  status: "Status",
  doneOn: "Done on",
  exercise: "Exercise",
  xp: "XP",
  misses: "Misses",
  sync: "Synced",
} as const;

export const STATUS_OPTIONS = ["To do", "Doing", "Done"] as const;
export const EXERCISE_OPTIONS = ["Passed", "Failed"] as const;

/** View names the setup makes: a "This week" table, a board by Status, a table grouped by Pack. */
export const PROGRESS_VIEWS = ["This week", "Board", "By pack"] as const;

export type ProgressIds = { databaseId: string; dataSourceId: string };

type RichText = { plain_text: string }[];
type Database = {
  id: string;
  title: RichText;
  parent: { page_id?: string };
  in_trash?: boolean;
  data_sources: { id: string }[];
};
type Source = { properties: Record<string, { id: string }> };
export type NotionPage = {
  id: string;
  created_time: string;
  last_edited_time: string;
  properties: Record<string, {
    title?: RichText;
    rich_text?: RichText;
    date?: { start: string } | null;
    select?: { name: string } | null;
    number?: number | null;
  }>;
};

const schema = {
  [PROP.name]: { title: {} },
  [PROP.key]: { rich_text: {} },
  [PROP.pack]: { select: { options: [] } },
  [PROP.unit]: { rich_text: {} },
  [PROP.order]: { number: {} },
  [PROP.week]: { date: {} },
  [PROP.status]: { select: { options: STATUS_OPTIONS.map(name => ({ name })) } },
  [PROP.doneOn]: { date: {} },
  [PROP.exercise]: { select: { options: EXERCISE_OPTIONS.map(name => ({ name })) } },
  [PROP.xp]: { number: {} },
  [PROP.misses]: { number: {} },
  [PROP.sync]: { rich_text: {} },
};

export function text(content: string)
{
  return [{ type: "text", text: { content } }];
}

export function plainText(values?: RichText): string
{
  return values?.map(value => value.plain_text).join("") ?? "";
}

function getDatabase(transport: NotionTransport, id: string): Promise<Database>
{
  return notionCall(transport, { method: "GET", path: `/v1/databases/${id}` });
}

function progressIds(db: Database): ProgressIds
{
  const dataSourceId = db.data_sources[0]?.id;
  if (!dataSourceId) {
    throw new Error("The Learn progress database has no data source.");
  }
  return { databaseId: db.id, dataSourceId };
}

export async function databaseIds(transport: NotionTransport, id: string): Promise<ProgressIds>
{
  return progressIds(await getDatabase(transport, id));
}

// Desktop retries after a partial setup may precede search indexing. Recheck the
// returned ID directly, including its parent, before trusting it again.
const recent = new WeakMap<NotionTransport, Map<string, string>>();

async function findChild(transport: NotionTransport, parent: string, title: string)
{
  if (!transport.searchOnly) {
    // Block children are immediately visible, even before search indexes a new database.
    type Block = { id: string; child_database?: { title: string } };
    const blocks = await listAll<Block>(transport, `/v1/blocks/${parent}/children`);
    const child = blocks.find(block => block.child_database?.title === title);
    return child && getDatabase(transport, child.id);
  }
  const remembered = recent.get(transport)?.get(parent);
  if (remembered) {
    const db = await getDatabase(transport, remembered);
    if (!db.in_trash && db.parent.page_id === parent && plainText(db.title) === title) {
      return db;
    }
  }
  type Match = { parent: { database_id: string }; database_parent?: { page_id?: string } };
  const matches = await listAll<Match>(transport, "/v1/search", {
    query: title, filter: { property: "object", value: "data_source" },
  });
  for (const match of matches) {
    if (match.database_parent?.page_id === parent) {
      const db = await getDatabase(transport, match.parent.database_id);
      if (!db.in_trash && db.parent.page_id === parent && plainText(db.title) === title) {
        return db;
      }
    }
  }
}

function viewSettings(properties: Source["properties"])
{
  const hidden = [{ property_id: properties[PROP.sync].id, visible: false }];
  function grouped(type: string, name: string, property: string)
  {
    const group_by = { type: "select", property_id: properties[property].id, sort: { type: "manual" } };
    return { name, type, configuration: { type, group_by, properties: hidden } };
  }
  return [
    {
      name: PROGRESS_VIEWS[0], type: "table",
      configuration: { type: "table", properties: hidden },
      filter: { property: PROP.week, date: { this_week: {} } },
      sorts: [{ property: PROP.order, direction: "ascending" }],
    },
    grouped("board", PROGRESS_VIEWS[1], PROP.status),
    grouped("table", PROGRESS_VIEWS[2], PROP.pack),
  ];
}

// The list returns references ({ object, id }); read each view for its name.
async function viewNames(transport: NotionTransport, databaseId: string): Promise<{ name?: string }[]>
{
  const listed = await listAll<{ id: string; name?: string }>(transport, `/v1/views?database_id=${databaseId}`);
  const views = [];
  for (const view of listed) {
    views.push(view.name !== undefined ? view : await notionCall<{ name?: string }>(transport, {
      method: "GET", path: `/v1/views/${view.id}`,
    }));
  }
  return views;
}

type ViewBody = { configuration?: { type: string; properties?: unknown }; [field: string]: unknown };

// Hiding the Synced column is a nicety. If Notion rejects the column list, make the view without it.
async function createView(transport: NotionTransport, body: ViewBody)
{
  try {
    await notionCall(transport, { method: "POST", path: "/v1/views", body });
  } catch (error) {
    if (!(error instanceof NotionError && error.status === 400 && body.configuration?.properties)) {
      throw error;
    }
    const { properties: _hidden, ...configuration } = body.configuration;
    await notionCall(transport, { method: "POST", path: "/v1/views", body: { ...body, configuration } });
  }
}

export type SetupResult = ProgressIds & {
  /** What this run made, e.g. ["database", "property:Misses", "view:Board"]. Empty on a second run. */
  created: string[];
  /** Views the API refused, with Notion's message. The database still works without them. */
  viewErrors: string[];
};

// Setup, seeding and sync all check for missing objects before creating them.
// Queue the read as well as the write, and let the next run retry after a failure.
let pending = Promise.resolve();

export function withNotionLock<T>(run: () => Promise<T>): Promise<T>
{
  const result = pending.then(run);
  pending = result.then(() => undefined, () => undefined);
  return result;
}

type SetupOptions = { parentPageId?: string; databaseId?: string; title?: string };

/**
 * Find the "Learn progress" database under the parent page (or the one given
 * by `databaseId`), else create it there. Then add missing properties and
 * missing views by name. Never deletes or renames anything.
 */
export function setupProgressDatabase(transport: NotionTransport, options: SetupOptions): Promise<SetupResult>
{
  return withNotionLock(() => setupDatabase(transport, options));
}

async function setupDatabase(transport: NotionTransport, options: SetupOptions): Promise<SetupResult>
{
  const { databaseId, parentPageId, title = PROGRESS_TITLE } = options;
  const created: string[] = [];
  const viewErrors: string[] = [];
  let db: Database;
  if (databaseId) {
    db = await getDatabase(transport, databaseId);
  } else if (parentPageId) {
    const child = await findChild(transport, parentPageId, title);
    db = child ?? await notionCall<Database>(transport, {
      method: "POST", path: "/v1/databases",
      body: {
        parent: { type: "page_id", page_id: parentPageId },
        title: text(title), initial_data_source: { properties: schema },
      },
    });
    if (!child) {
      created.push("database");
    }
    if (transport.searchOnly) {
      const byParent = recent.get(transport) ?? new Map<string, string>();
      byParent.set(parentPageId, db.id);
      recent.set(transport, byParent);
    }
  } else {
    throw new Error("Choose a parent page or a database.");
  }
  const ids = progressIds(db);
  const path = `/v1/data_sources/${ids.dataSourceId}`;
  let source = await notionCall<Source>(transport, { method: "GET", path });
  const missing = Object.entries(schema).filter(([name]) => !source.properties[name]);
  if (missing.length) {
    source = await notionCall(transport, {
      method: "PATCH", path, body: { properties: Object.fromEntries(missing) },
    });
    created.push(...missing.map(([name]) => `property:${name}`));
  }

  const result = { ...ids, created, viewErrors };
  let views: { name?: string }[];
  try {
    views = await viewNames(transport, db.id);
  } catch (error) {
    viewErrors.push(`List views: ${error instanceof Error ? error.message : error}`);
    return result;
  }
  for (const view of viewSettings(source.properties)) {
    if (views.some(existing => existing.name === view.name)) {
      continue;
    }
    try {
      await createView(transport, { database_id: db.id, data_source_id: ids.dataSourceId, ...view });
      created.push(`view:${view.name}`);
    } catch (error) {
      viewErrors.push(`${view.name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return result;
}

export function pageKey(page: NotionPage): string
{
  // A step id can end in spaces. Keep the exact suffix used by orderedSteps.
  return plainText(page.properties[PROP.key]?.rich_text).trimStart();
}

/** Two laptops can create the same key. Always use the oldest page, without deleting the rest. */
export async function queryPages(transport: NotionTransport, ids: ProgressIds): Promise<Map<string, NotionPage>>
{
  const pages = await listAll<NotionPage>(transport, `/v1/data_sources/${ids.dataSourceId}/query`, {});
  const byKey = new Map<string, NotionPage>();
  for (const page of pages) {
    const key = pageKey(page);
    if (!key) {
      continue;
    }
    const previous = byKey.get(key);
    if (previous) {
      const age = Date.parse(page.created_time) - Date.parse(previous.created_time);
      if (age > 0 || (age === 0 && page.id >= previous.id)) {
        continue;
      }
    }
    byKey.set(key, page);
  }
  return byKey;
}

export function* orderedSteps<T extends { pack: Pack }>(packs: readonly T[])
{
  let order = 0;
  for (const pack of packs) {
    for (const unit of pack.pack.units) {
      for (const step of unit.steps) {
        yield { pack, unit, step, key: `${pack.pack.slug}/${step.id}`, order: ++order };
      }
    }
  }
}

type StepInfo = { pack: { pack: Pack }; unit: PackUnit; step: PackStep; key: string; order: number };

export function stepProperties({ pack, unit, step, key, order }: StepInfo)
{
  return {
    [PROP.name]: { title: text(step.title) },
    [PROP.key]: { rich_text: text(key) },
    [PROP.pack]: { select: { name: pack.pack.title } },
    [PROP.unit]: { rich_text: text(unit.title) },
    [PROP.order]: { number: order },
    [PROP.xp]: { number: step.xp },
    [PROP.status]: { select: { name: STATUS_OPTIONS[0] } },
    [PROP.sync]: { rich_text: text("To do@0") },
  };
}

export function writePage(
  transport: NotionTransport, ids: ProgressIds, properties: Record<string, unknown>, pageId?: string,
): Promise<NotionPage>
{
  if (pageId) {
    return notionCall(transport, { method: "PATCH", path: `/v1/pages/${pageId}`, body: { properties } });
  }
  const parent = { type: "data_source_id", data_source_id: ids.dataSourceId };
  return notionCall(transport, { method: "POST", path: "/v1/pages", body: { parent, properties } });
}

export function localDate(date: Date): string
{
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function monday(date: Date, weeks = 0): string
{
  const start = new Date(date);
  start.setDate(date.getDate() - (date.getDay() + 6) % 7 + weeks * 7);
  return localDate(start);
}

export function scheduleStart(start?: string, perWeek?: number): Date | undefined
{
  if (start === undefined && perWeek === undefined) {
    return;
  }
  const date = new Date(`${start}T12:00:00`);
  if (!start || localDate(date) !== start || !perWeek || perWeek < 1 || !Number.isSafeInteger(perWeek)) {
    throw new Error("Choose a start date (YYYY-MM-DD) and a positive whole number of steps per week.");
  }
  return date;
}

/**
 * One row per pack step whose Key is missing (Name, Key, Pack, Unit, Order,
 * Status "To do"). With start + perWeek, rows that have no Week get one in
 * pack order: the first perWeek steps the week of `start`, the next the week after.
 */
export function seedSteps(
  transport: NotionTransport,
  ids: ProgressIds,
  packs: readonly Pack[],
  options?: { start?: string; perWeek?: number },
): Promise<{ created: number; scheduled: number }>
{
  const { start, perWeek } = options ?? {};
  return withNotionLock(() => seedMissingSteps(transport, ids, packs, start, perWeek));
}

/** A Synced value: the status and optional exercise result the app wrote, with their event times. */
type Status = "To do" | "Doing" | "Done";
export type Marker = { status: Status; at: number; exercise?: { result: "Passed" | "Failed"; at: number } };

export function parseMarker(value?: string): Marker | undefined
{
  const parts = value?.trim().match(/^(To do|Doing|Done)@(\d+)(?:\s+(Passed|Failed)@(\d+))?$/);
  if (!parts) {
    return;
  }
  const at = Number(parts[2]);
  const exercise = parts[3] ? { result: parts[3] as "Passed" | "Failed", at: Number(parts[4]) } : undefined;
  if (!Number.isSafeInteger(at) || (exercise && !Number.isSafeInteger(exercise.at))) {
    return;
  }
  return { status: parts[1] as Status, at, exercise };
}

/** A row's Status; empty or unknown counts as To do. */
export function pageStatus(page: NotionPage): Status
{
  const status = page.properties[PROP.status]?.select?.name;
  return status === "Done" || status === "Doing" ? status : "To do";
}

/** True when the Synced marker still describes the row's Status, i.e. the app set it last. */
function appStatus(page: NotionPage): boolean
{
  return parseMarker(plainText(page.properties[PROP.sync]?.rich_text))?.status === pageStatus(page);
}

async function seedMissingSteps(
  transport: NotionTransport, ids: ProgressIds, packs: readonly Pack[], start?: string, perWeek?: number,
)
{
  const date = scheduleStart(start, perWeek);
  const existing = await queryPages(transport, ids);
  const seen = new Set<string>();
  let created = 0;
  let scheduled = 0;
  for (const item of orderedSteps(packs.map(pack => ({ pack })))) {
    if (seen.has(item.key)) {
      continue;
    }
    seen.add(item.key);
    let page = existing.get(item.key);
    if (page) {
      if (!date || !perWeek || page.properties[PROP.week]?.date?.start) {
        continue;
      }
      // Writing Week moves the page clock, which then dates a person's Status
      // edit the app hasn't read yet. Read the row just before writing, and
      // leave a row with such an edit for a later run.
      page = await notionCall<NotionPage>(transport, { method: "GET", path: `/v1/pages/${page.id}` });
      if (!appStatus(page) || page.properties[PROP.week]?.date?.start) {
        continue;
      }
    }
    const properties: Record<string, unknown> = page ? {} : stepProperties(item);
    if (date && perWeek && !page?.properties[PROP.week]?.date?.start) {
      const week = monday(date, Math.floor((item.order - 1) / perWeek));
      properties[PROP.week] = { date: { start: week } };
      scheduled++;
    }
    if (Object.keys(properties).length) {
      await writePage(transport, ids, properties, page?.id);
      if (!page) {
        created++;
      }
    }
  }
  return { created, scheduled };
}
