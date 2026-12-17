// Phase 2 contract (stub). Notion holds the steps you see and edit: week,
// status and exercise result. The app reads them every 30 s and writes back
// what changed here. See docs/plans/2026-12-17-learn-phase-2.md, "Notion".

import type { NotionTransport } from "./api";
import type { ProgressIds } from "./setup";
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

/** Every row of the database (all pages of the query), parsed. Rows without a Key are skipped. */
export async function readNotionRows(
  transport: NotionTransport,
  databaseId: string,
): Promise<ProgressIds & { rows: NotionStepRow[] }>
{
  throw new Error(`not built: readNotionRows ${typeof transport} ${databaseId}`);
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
  throw new Error(`not built: notionEvents ${rows.length} ${events.length} ${progress.xp} ${Object.keys(pushedAt).length}`);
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
  throw new Error(`not built: notionPatches ${rows.length} ${packs.length} ${events.length} ${progress.xp}`);
}

/** Pure. Steps whose row's Week is the current local week (Monday to Sunday), in pack order. */
export function thisWeekSteps(
  rows: readonly NotionStepRow[],
  packs: readonly LoadedPack[],
  now: number,
): { pack: LoadedPack; unit: PackUnit; step: PackStep; row: NotionStepRow }[]
{
  throw new Error(`not built: thisWeekSteps ${rows.length} ${packs.length} ${now}`);
}

export function notionCache(): NotionCache
{
  throw new Error("not built: notionCache");
}

export function subscribeNotion(onChange: () => void): () => void
{
  throw new Error(`not built: subscribeNotion ${typeof onChange}`);
}

export function useNotionCache(): NotionCache
{
  throw new Error("not built: useNotionCache");
}

/**
 * One full pass with the app transport and LearnSettings.notionDatabase:
 * read rows, add notionEvents to the local log, write notionPatches, update
 * the cache. No-op when Notion is off or not connected.
 */
export async function syncNotionNow(): Promise<void>
{
  throw new Error("not built: syncNotionNow");
}

/** Sync at start, 2 s after a local event, and every 30 s while the window has focus. Returns stop. */
export function startNotionSync(): () => void
{
  throw new Error("not built: startNotionSync");
}
