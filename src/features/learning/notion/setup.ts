// Phase 2 contract (stub). Creates the Progress database and its views, and
// adds one row per pack step. Running it twice changes nothing the second time.
// Type-only imports here, plus ./api (see the note in api.ts).

import type { Pack } from "../model/types";
import type { NotionTransport } from "./api";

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
} as const;

export const STATUS_OPTIONS = ["To do", "Doing", "Done"] as const;
export const EXERCISE_OPTIONS = ["Passed", "Failed"] as const;

/** View names the setup makes: a "This week" table, a board by Status, a table grouped by Pack. */
export const PROGRESS_VIEWS = ["This week", "Board", "By pack"] as const;

export type ProgressIds = { databaseId: string; dataSourceId: string };

export type SetupResult = ProgressIds & {
  /** What this run made, e.g. ["database", "property:Misses", "view:Board"]. Empty on a second run. */
  created: string[];
  /** Views the API refused, with Notion's message. The database still works without them. */
  viewErrors: string[];
};

/**
 * Find the "Learn progress" database under the parent page (or the one given
 * by `databaseId`), else create it there. Then add missing properties and
 * missing views by name. Never deletes or renames anything.
 */
export async function setupProgressDatabase(
  transport: NotionTransport,
  options: { parentPageId?: string; databaseId?: string; title?: string },
): Promise<SetupResult>
{
  throw new Error(`not built: setupProgressDatabase ${typeof transport} ${JSON.stringify(options)}`);
}

/**
 * One row per pack step whose Key is missing (Name, Key, Pack, Unit, Order,
 * Status "To do"). With start + perWeek, rows that have no Week get one in
 * pack order: the first perWeek steps the week of `start`, the next the week after.
 */
export async function seedSteps(
  transport: NotionTransport,
  ids: ProgressIds,
  packs: readonly Pack[],
  options?: { start?: string; perWeek?: number },
): Promise<{ created: number; scheduled: number }>
{
  throw new Error(`not built: seedSteps ${typeof transport} ${ids.dataSourceId} ${packs.length} ${options?.start}`);
}
