// Notion holds the steps you see and edit: week,
// status and exercise result. The app reads them every 30 s and writes back
// what changed here. See docs/plans/2026-12-17-learn-phase-2.md, "Notion".

import { useSyncExternalStore } from "react";
import { loadLearnSettings } from "../model/learnSettings";
import { packsSnapshot } from "../model/packs";
import { addEvents, deriveProgress, loadEvents, subscribeProgress } from "../model/progress";
import { isRecord, jsonStore } from "../model/storage";
import { notionEventId } from "../model/types";
import { NotionError, notionCall, parseNotionId, wait, type NotionTransport } from "./api";
import { notionStatus, tauriNotionTransport } from "./client";
import {
  PROP, databaseIds, localDate, monday, orderedSteps, plainText, queryPages, stepProperties, writePage,
  type NotionPage, type ProgressIds,
} from "./setup";
import type {
  DerivedProgress,
  LearnEvent,
  LoadedPack,
  NotionCache,
  NotionStepRow,
  PackStep,
  PackUnit,
} from "../model/types";

/** localStorage key of the NotionCache. */
export const NOTION_CACHE_KEY = "monocode.learn.notion";
export const NOTION_CHANGE_EVENT = "monocode:learn-notion-change";
const PUSHED_KEY = "monocode.learn.notionPushed";

// Extra comparison fields for a pass, outside the UI contract.
type SyncRow = NotionStepRow & { misses?: number; doneOn?: string; setupAuthor?: string };

function parseRow(page: NotionPage): SyncRow | undefined
{
  const props = page.properties;
  const key = plainText(props[PROP.key]?.rich_text).trim();
  if (!key) {
    return;
  }
  const start = props[PROP.week]?.date?.start;
  const status = props[PROP.status]?.select?.name;
  const exercise = props[PROP.exercise]?.select?.name;
  return {
    key, pageId: page.id, title: plainText(props[PROP.name]?.title),
    week: start?.includes("T") ? localDate(new Date(start)) : start,
    status: status === "Done" || status === "Doing" ? status : "To do",
    exercise: exercise === "Passed" || exercise === "Failed" ? exercise : undefined,
    misses: props[PROP.misses]?.number ?? 0,
    doneOn: props[PROP.doneOn]?.date?.start,
    setupAuthor: status === "To do" && page.created_by?.id === page.last_edited_by?.id &&
      props[PROP.order]?.number != null && props[PROP.xp]?.number != null ? page.created_by?.id : undefined,
    editedAt: Date.parse(page.last_edited_time),
  };
}

/** Every row of the database (all pages of the query), parsed. Rows without a Key are skipped. */
export async function readNotionRows(
  transport: NotionTransport,
  databaseId: string,
): Promise<ProgressIds & { rows: NotionStepRow[] }>
{
  const ids = await databaseIds(transport, databaseId);
  const pages = await queryPages(transport, ids);
  return { ...ids, rows: pages.map(parseRow).filter((row): row is SyncRow => !!row) };
}

function latestSteps(events: readonly LearnEvent[])
{
  const latest = new Map<string, LearnEvent>();
  for (const event of events) {
    if (event.type === "step-done" || event.type === "step-undone") {
      const key = `${event.pack}/${event.step}`;
      const before = latest.get(key);
      if (!before || event.at > before.at || (event.at === before.at && event.id > before.id)) {
        latest.set(key, event);
      }
    }
  }
  return latest;
}

/**
 * Pure. Status edits made in Notion, as events. For each row whose done-ness
 * differs from `progress`, and whose editedAt is later than both
 * `pushedAt[key]` and the newest local step event for that key: one
 * step-done or step-undone event with id notionEventId(pageId, editedAt) and
 * at = editedAt. Ids already in `events` are skipped.
 */
export function notionEvents(
  rows: readonly NotionStepRow[],
  events: readonly LearnEvent[],
  progress: DerivedProgress,
  pushedAt: Readonly<Record<string, number>>,
): LearnEvent[]
{
  const seen = new Set(events.map(event => event.id));
  const latest = latestSteps(events);
  const edits: LearnEvent[] = [];
  for (const { key, status, pageId, editedAt } of rows) {
    const done = status === "Done";
    const id = notionEventId(pageId, editedAt);
    const slash = key.indexOf("/");
    if (slash < 1 || slash === key.length - 1 || seen.has(id) || done === progress.stepsDone.has(key) ||
        !(editedAt > (pushedAt[key] ?? 0) && editedAt > (latest.get(key)?.at ?? 0))) {
      continue;
    }
    seen.add(id);
    edits.push({
      id, at: editedAt, type: done ? "step-done" : "step-undone",
      pack: key.slice(0, slash), step: key.slice(slash + 1),
    });
  }
  return edits;
}

/** One write to make so Notion matches the app. `pageId` undefined = create the row. */
export type NotionPatch = {
  key: string;
  pageId?: string;
  status?: "To do" | "Done";
  doneOn?: number | null;
  exercise?: "Passed" | "Failed";
  misses?: number;
};

/**
 * Pure. What to write: Status and Done on when done-ness differs, Exercise
 * when the latest run differs, Misses (missed card answers on the step's
 * cards) when it differs. A done step with no row gets a create. Steps that
 * are not done and have no row are left alone.
 */
export function notionPatches(
  rows: readonly NotionStepRow[],
  packs: readonly LoadedPack[],
  events: readonly LearnEvent[],
  progress: DerivedProgress,
): NotionPatch[]
{
  const byKey = new Map<string, SyncRow>(rows.map(row => [row.key, row]));
  const latest = latestSteps(events);
  const missed = new Map<string, number>();
  for (const event of events) {
    if (event.type === "card" && event.result === "missed") {
      const card = `${event.pack}/${event.card}`;
      missed.set(card, (missed.get(card) ?? 0) + 1);
    }
  }
  const patches: NotionPatch[] = [];
  for (const { key, pack, step } of orderedSteps(packs)) {
    const row = byKey.get(key);
    const done = progress.stepsDone.has(key);
    if (!row && !done) {
      continue;
    }
    const patch: NotionPatch = { key, pageId: row?.pageId };
    const event = latest.get(key);
    if (done !== (row?.status === "Done")) {
      patch.status = done ? "Done" : "To do";
      patch.doneOn = done ? event?.at : null;
    } else if (row && event?.id === notionEventId(row.pageId, row.editedAt) && done !== !!row.doneOn) {
      // After importing a human status edit, only its completion date may still need a write.
      patch.doneOn = done ? event.at : null;
    }
    const result = progress.exerciseLast?.get(key);
    if (result) {
      const exercise = result === "passed" ? "Passed" : "Failed";
      if (row?.exercise !== exercise) {
        patch.exercise = exercise;
      }
    }
    const misses = step.cards.reduce((n, card) => n + (missed.get(`${pack.pack.slug}/${card.id}`) ?? 0), 0);
    if (misses !== (row?.misses ?? 0)) {
      patch.misses = misses;
    }
    if (patch.status || patch.doneOn !== undefined || patch.exercise || patch.misses !== undefined) {
      patches.push(patch);
    }
  }
  return patches;
}

/** Pure. Steps whose row's Week is the current local week (Monday to Sunday), in pack order. */
export function thisWeekSteps(
  rows: readonly NotionStepRow[],
  packs: readonly LoadedPack[],
  now: number,
): { pack: LoadedPack; unit: PackUnit; step: PackStep; row: NotionStepRow }[]
{
  const start = monday(new Date(now));
  const end = monday(new Date(now), 1);
  const byKey = new Map(rows.filter(row => row.week && row.week >= start && row.week < end)
    .map(row => [row.key, row]));
  const steps = [];
  for (const { pack, unit, step, key } of orderedSteps(packs)) {
    const row = byKey.get(key);
    if (row) {
      steps.push({ pack, unit, step, row });
    }
  }
  return steps;
}

const empty: NotionCache = { databaseId: "", readAt: 0, rows: [] };
const cache = jsonStore<NotionCache>(NOTION_CACHE_KEY, value => {
  if (!isRecord(value) || typeof value.databaseId !== "string" ||
      !Array.isArray(value.rows) || typeof value.readAt !== "number") {
    return empty;
  }
  return {
    databaseId: value.databaseId, readAt: value.readAt,
    rows: value.rows.filter(row => isRecord(row) && typeof row.key === "string"),
    error: typeof value.error === "string" ? value.error : undefined,
  };
});
const pushed = jsonStore<Record<string, number>>(PUSHED_KEY, value =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((pair): pair is [string, number] =>
    typeof pair[1] === "number")) : {});
const pushedDatabase = jsonStore(`${PUSHED_KEY}Database`, value => typeof value === "string" ? value : "");

function publish(value: NotionCache): void
{
  cache.write(value);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(NOTION_CHANGE_EVENT, { detail: value }));
  }
}

export function notionCache(): NotionCache
{
  return cache.read();
}

export function subscribeNotion(onChange: () => void): () => void
{
  return cache.subscribe(onChange);
}

export function useNotionCache(): NotionCache
{
  return useSyncExternalStore(subscribeNotion, notionCache, () => empty);
}

function errorMessage(error: unknown): string
{
  if (error instanceof NotionError) {
    if (error.status === 401) {
      return "Notion token is not valid. Connect again in Settings.";
    }
    if (error.status === 403 || error.status === 404) {
      return "Share the Learn progress database with the MonoCode connection in Notion.";
    }
    if (error.status === 400) {
      return "Check the Learn progress database and its properties in Notion.";
    }
    if (error.status === 429) {
      return "Notion is busy. Trying again soon.";
    }
  }
  return "Notion is offline. Showing the last copy.";
}

function patchProperties(patch: NotionPatch)
{
  const properties: Record<string, unknown> = {};
  if (patch.status) {
    properties[PROP.status] = { select: { name: patch.status } };
  }
  if (patch.doneOn !== undefined) {
    properties[PROP.doneOn] = { date: patch.doneOn === null ? null : { start: localDate(new Date(patch.doneOn)) } };
  }
  if (patch.exercise) {
    properties[PROP.exercise] = { select: { name: patch.exercise } };
  }
  if (patch.misses !== undefined) {
    properties[PROP.misses] = { number: patch.misses };
  }
  return properties;
}

function selectDatabase(databaseId: string)
{
  const previous = pushedDatabase.read() || notionCache().databaseId;
  if (previous && previous !== databaseId) {
    pushed.write({});
  }
  if (pushedDatabase.read() !== databaseId) {
    pushedDatabase.write(databaseId);
  }
}

async function editedRows(rows: SyncRow[], done: Set<string>): Promise<SyncRow[]>
{
  // Week, title and other metadata edits advance the page clock too. A newer
  // revision with the same status must not overwrite an offline completion.
  const previous = new Map(notionCache().rows.map(row => [row.pageId, row]));
  const changed = rows.filter(row => {
    const before = previous.get(row.pageId);
    return !before || before.key !== row.key || before.status !== row.status || before.editedAt === row.editedAt;
  });
  // Setup may create and schedule in separate runs. Check the author only when
  // an initial "To do" could undo work that predates the database.
  const writes = pushed.read();
  const candidates = changed.filter(row => row.setupAuthor && done.has(row.key) && !writes[row.key] &&
    (!previous.has(row.pageId) || previous.get(row.pageId)?.status === "To do"));
  if (!candidates.length) {
    return changed;
  }
  const bot = await notionCall<{ id: string }>(tauriNotionTransport, { method: "GET", path: "/v1/users/me" });
  const defaults = new Set(candidates.filter(row => row.setupAuthor === bot.id));
  return changed.filter(row => !defaults.has(row));
}

let nextWrite = 0;

async function writePatches(
  data: ProgressIds & { rows: NotionStepRow[] }, packs: LoadedPack[], patches: NotionPatch[], current: () => boolean,
): Promise<NotionStepRow[]>
{
  if (!patches.length) {
    return data.rows;
  }
  const steps = new Map(Array.from(orderedSteps(packs), item => [item.key, item]));
  const rows = new Map(data.rows.map(row => [row.pageId, row]));
  for (const patch of patches) {
    const delay = Math.min(334, nextWrite - Date.now());
    if (delay > 0) {
      await wait(delay);
    }
    if (!current()) {
      break;
    }
    const base = patch.pageId ? {} : stepProperties(steps.get(patch.key)!);
    nextWrite = Date.now() + 334;
    const page = await writePage(tauriNotionTransport, data, { ...base, ...patchProperties(patch) }, patch.pageId);
    const row = parseRow(page);
    if (!row) {
      throw new Error("Notion returned a page without a Key.");
    }
    // A metadata-only write can return a concurrent human status edit. Leave
    // that edit eligible for import instead of marking it as our own.
    const expected = patch.status ?? rows.get(row.pageId)?.status;
    if (row.status === expected) {
      pushed.write({ ...pushed.read(), [row.key]: row.editedAt });
    }
    rows.set(row.pageId, row);
  }
  return [...rows.values()];
}

async function syncPass(): Promise<void>
{
  const setting = loadLearnSettings().notionDatabase;
  if (!setting) {
    return;
  }
  const current = () => loadLearnSettings().notionDatabase === setting;
  try {
    if (!(await notionStatus()).connected) {
      return;
    }
    const databaseId = parseNotionId(setting);
    if (!databaseId) {
      publish({ ...notionCache(), error: "Check the Notion database link in Settings." });
      return;
    }
    const data = await readNotionRows(tauriNotionTransport, databaseId);
    if (!current()) {
      return;
    }
    selectDatabase(databaseId);
    const packs = packsSnapshot().packs;
    const now = Date.now();
    const local = loadEvents();
    let progress = deriveProgress(local, packs, now);
    const edited = await editedRows(data.rows, progress.stepsDone);
    if (!current()) {
      return;
    }
    let events = loadEvents();
    if (events !== local) {
      progress = deriveProgress(events, packs, now);
    }
    const edits = notionEvents(edited, events, progress, pushed.read());
    if (edits.length) {
      addEvents(edits);
      events = loadEvents();
      progress = deriveProgress(events, packs, now);
    }
    const patches = notionPatches(data.rows, packs, events, progress);
    const rows = await writePatches(data, packs, patches, current);
    if (current()) {
      publish({ databaseId, rows, readAt: Date.now() });
    }
  } catch (error) {
    if (current()) {
      publish({ ...notionCache(), error: errorMessage(error) });
    }
  }
}

let running: Promise<void> | undefined;

/**
 * One full pass with the app transport and LearnSettings.notionDatabase:
 * read rows, add notionEvents to the local log, write notionPatches, update
 * the cache. No-op when Notion is off or not connected.
 */
export async function syncNotionNow(): Promise<void>
{
  running ??= syncPass().finally(() => { running = undefined; });
  return running;
}

/** Sync at start, 2 s after a local event, and every 30 s while the window has focus. Returns stop. */
export function startNotionSync(): () => void
{
  let pending: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = subscribeProgress(() => {
    clearTimeout(pending);
    const timer = setTimeout(async () => {
      // An in-flight batch may already have taken its local snapshot.
      await running;
      if (pending === timer) {
        void syncNotionNow();
      }
    }, 2000);
    pending = timer;
  });
  const timer = setInterval(() => {
    if (document.hasFocus()) {
      void syncNotionNow();
    }
  }, 30_000);
  void syncNotionNow();
  return () => {
    unsubscribe();
    clearTimeout(pending);
    pending = undefined;
    clearInterval(timer);
  };
}
