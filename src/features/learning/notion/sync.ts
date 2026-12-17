// Notion holds the steps you see and edit: week,
// status and exercise result. The app reads them every 30 s and writes back
// what changed here. See docs/plans/2026-12-17-learn-phase-2.md, "Notion".

import { useSyncExternalStore } from "react";
import { loadLearnSettings } from "../model/learnSettings";
import { packsSnapshot } from "../model/packs";
import { addEvents, loadEvents, subscribeProgress } from "../model/progress";
import { isRecord, jsonStore } from "../model/storage";
import { notionEventId } from "../model/types";
import { NotionError, notionCall, parseNotionId, wait, type NotionTransport } from "./api";
import { notionStatus, tauriNotionTransport } from "./client";
import {
  PROP, databaseIds, localDate, monday, orderedSteps, pageKey, plainText, queryPages, stepProperties,
  text, withNotionLock, writePage,
  type NotionPage, type ProgressIds,
} from "./setup";
import type {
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

// Extra comparison fields for a pass, outside the UI contract.
type SyncRow = NotionStepRow & { misses?: number; doneOn?: string; synced?: string };

type Marker = { status: string; at: number; exercise?: { result: string; at: number } };

function parseMarker(value?: string): Marker | undefined
{
  const parts = value?.trim().match(/^(To do|Doing|Done)@(\d+)(?:\s+(Passed|Failed)@(\d+))?$/);
  if (!parts) {
    return;
  }
  const at = Number(parts[2]);
  const exercise = parts[3] ? { result: parts[3], at: Number(parts[4]) } : undefined;
  if (!Number.isSafeInteger(at) || (exercise && !Number.isSafeInteger(exercise.at))) {
    return;
  }
  return { status: parts[1], at, exercise };
}

function markerText({ status, at, exercise }: Marker): string
{
  return `${status}@${at}` + (exercise ? ` ${exercise.result}@${exercise.at}` : "");
}

function parseRow(page: NotionPage): SyncRow | undefined
{
  const props = page.properties;
  const key = pageKey(page);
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
    synced: plainText(props[PROP.sync]?.rich_text),
    editedAt: Date.parse(page.last_edited_time),
  };
}

/** One row per Key across all pages of the query. */
export async function readNotionRows(
  transport: NotionTransport,
  databaseId: string,
): Promise<ProgressIds & { rows: SyncRow[] }>
{
  const ids = await databaseIds(transport, databaseId);
  const pages = await queryPages(transport, ids);
  return { ...ids, rows: Array.from(pages.values(), parseRow).filter((row): row is SyncRow => !!row) };
}

type StepEvent = Extract<LearnEvent, { type: "step-done" | "step-undone" }>;
type ExerciseEvent = Extract<LearnEvent, { type: "exercise" }>;

function keepLatest<T extends StepEvent | ExerciseEvent>(latest: Map<string, T>, event: T)
{
  const key = `${event.pack}/${event.step}`;
  const before = latest.get(key);
  if (!before || event.at > before.at || (event.at === before.at && event.id > before.id)) {
    latest.set(key, event);
  }
}

function latestSteps(events: readonly LearnEvent[])
{
  const latest = new Map<string, StepEvent>();
  for (const event of events) {
    if (event.type === "step-done" || event.type === "step-undone") {
      keepLatest(latest, event);
    }
  }
  return latest;
}

/** Import human edits even when an earlier, opposing event is still offline. */
export function notionEvents(
  rows: readonly SyncRow[],
  events: readonly LearnEvent[],
): LearnEvent[]
{
  const seen = new Set(events.map(event => event.id));
  const latest = latestSteps(events);
  const edits: LearnEvent[] = [];
  for (const { key, status, pageId, editedAt, synced } of rows) {
    if (parseMarker(synced)?.status === status || !(editedAt > (latest.get(key)?.at ?? 0))) {
      continue;
    }
    const id = notionEventId(pageId, editedAt);
    const slash = key.indexOf("/");
    if (slash < 1 || slash === key.length - 1 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    edits.push({
      id, at: editedAt, type: status === "Done" ? "step-done" : "step-undone",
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
  synced?: string;
};

function rowPatch(
  key: string, row: SyncRow | undefined, step: StepEvent | undefined, run: ExerciseEvent | undefined, misses: number,
): NotionPatch | undefined
{
  if (!row && step?.type !== "step-done") {
    return;
  }
  const patch: NotionPatch = { key, pageId: row?.pageId };
  const marker = parseMarker(row?.synced);
  const marked = marker && marker.status === row?.status;
  let next = marker;
  if (step && (!row || step.at > (marked ? marker.at : row.editedAt))) {
    patch.status = step.type === "step-done" ? "Done" : "To do";
    patch.doneOn = patch.status === "Done" ? step.at : null;
    next = { ...marker, status: patch.status, at: step.at };
  } else if (row && !marked) {
    // The import or a tied local event anchors the page time. Keep the person's
    // Status on a tie, even if writing other fields advances last_edited_time.
    if (step?.at !== row.editedAt) {
      return;
    }
    next = { ...marker, status: row.status, at: row.editedAt };
    if (step.id === notionEventId(row.pageId, row.editedAt) && (row.status === "Done") !== !!row.doneOn) {
      patch.doneOn = row.status === "Done" ? row.editedAt : null;
    }
  }
  if (run && next && (!next.exercise || run.at > next.exercise.at)) {
    // Record the run's time even when Notion already shows its result, so an older run elsewhere can't replace it.
    const result = run.result === "passed" ? "Passed" : "Failed";
    if (result !== row?.exercise) {
      patch.exercise = result;
    }
    next = { ...next, exercise: { result, at: run.at } };
  }
  if (next && next !== marker) {
    patch.synced = markerText(next);
  }
  if (misses > (row?.misses ?? 0)) {
    patch.misses = misses;
  }
  if (patch.synced || patch.misses !== undefined) {
    return patch;
  }
}

type Planner = { keys: string[]; plan: (key: string, row: SyncRow | undefined) => NotionPatch | undefined };

/** What this laptop's log says about each step, so a patch can be planned again against a fresh row. */
function patchPlanner(packs: readonly LoadedPack[], events: readonly LearnEvent[]): Planner
{
  const steps = latestSteps(events);
  const runs = new Map<string, ExerciseEvent>();
  const missed = new Map<string, number>();
  for (const event of events) {
    if (event.type === "exercise") {
      keepLatest(runs, event);
    } else if (event.type === "card" && event.result === "missed") {
      const card = `${event.pack}/${event.card}`;
      missed.set(card, (missed.get(card) ?? 0) + 1);
    }
  }
  const misses = new Map<string, number>();
  for (const { key, pack, step } of orderedSteps(packs)) {
    misses.set(key, step.cards.reduce((n, card) => n + (missed.get(`${pack.pack.slug}/${card.id}`) ?? 0), 0));
  }
  return {
    keys: [...misses.keys()],
    plan: (key, row) => rowPatch(key, row, steps.get(key), runs.get(key), misses.get(key) ?? 0),
  };
}

/** Plan writes after importing edits. Only a completed step in a loaded pack can create a row. */
export function notionPatches(
  rows: readonly SyncRow[],
  packs: readonly LoadedPack[],
  events: readonly LearnEvent[],
): NotionPatch[]
{
  const { keys, plan } = patchPlanner(packs, events);
  const byKey = new Map(rows.map(row => [row.key, row]));
  // A laptop can absorb a Notion edit even if the pack isn't installed here.
  const patches: NotionPatch[] = [];
  for (const key of new Set([...byKey.keys(), ...keys])) {
    const patch = plan(key, byKey.get(key));
    if (patch) {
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
  if (patch.synced) {
    properties[PROP.sync] = { rich_text: text(patch.synced) };
  }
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

// Notion allows about 3 requests a second on average.
const REQUEST_GAP = 334;
let nextRequest = 0;

async function writePatches(
  data: ProgressIds & { rows: SyncRow[] }, packs: LoadedPack[], events: LearnEvent[], current: () => boolean,
): Promise<NotionStepRow[]>
{
  const planned = notionPatches(data.rows, packs, events);
  if (!planned.length) {
    return data.rows;
  }
  const { plan } = patchPlanner(packs, events);
  const steps = new Map(Array.from(orderedSteps(packs), item => [item.key, item]));
  const rows = new Map(data.rows.map(row => [row.pageId, row]));
  for (const first of planned) {
    const delay = Math.min(2 * REQUEST_GAP, nextRequest - Date.now());
    if (delay > 0) {
      await wait(delay);
    }
    if (!current()) {
      break;
    }
    let patch: NotionPatch | undefined = first;
    let requests = 0;
    if (first.pageId) {
      requests++;
      nextRequest = Date.now() + REQUEST_GAP;
      // Another laptop or a person may have written since the query. Plan again
      // against the row as it is now, as close as possible to the write.
      const fresh = parseRow(await notionCall<NotionPage>(tauriNotionTransport, {
        method: "GET", path: `/v1/pages/${first.pageId}`,
      }));
      if (!current()) {
        break;
      }
      if (!fresh || fresh.key !== first.key) {
        rows.delete(first.pageId);
        continue;
      }
      rows.set(first.pageId, fresh);
      patch = plan(first.key, fresh);
    }
    if (!patch) {
      continue;
    }
    const base = patch.pageId ? {} : stepProperties(steps.get(patch.key)!);
    // The write follows its read at once; the next pair waits for both.
    nextRequest = Date.now() + REQUEST_GAP * (requests + 1);
    const page = await writePage(tauriNotionTransport, data, { ...base, ...patchProperties(patch) }, patch.pageId);
    const row = parseRow(page);
    if (!row) {
      throw new Error("Notion returned a page without a Key.");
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
    const packs = packsSnapshot().packs;
    const edits = notionEvents(data.rows, loadEvents());
    if (edits.length) {
      addEvents(edits);
    }
    const rows = await writePatches(data, packs, loadEvents(), current);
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
  running ??= withNotionLock(syncPass).finally(() => { running = undefined; });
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
