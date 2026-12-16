import { invoke } from "@tauri-apps/api/core";
import {
  mapLocalStorage,
  parkedSummary,
  type LocalStorageMapResult,
  type MoveInSkip,
} from "./mapLocalStorage";

/** Set once Sam imports or says "Not now", so first start offers only once. */
export const MOVE_IN_KEY = "monocode.moveIn.v1";

export type MoveInStatus = {
  sourceFound: boolean;
  oldAppRunning: boolean;
  targetHasData: boolean;
  source: string;
};

type KindCount = { found: number; imported: number; existing: number };

export type MoveInReport = {
  counts: Record<string, KindCount>;
  skipped: MoveInSkip[];
  parked: MoveInSkip[];
  oldAppRunning: boolean;
  dryRun: boolean;
};

export type MoveInRow = KindCount & { kind: string; label: string };

export type MoveInSummary = {
  rows: MoveInRow[];
  skipped: MoveInSkip[];
  parked: MoveInSkip[];
  oldAppRunning: boolean;
  dryRun: boolean;
};

const LABELS: Record<string, string> = {
  projects: "Projects",
  railOrder: "Rail order",
  sessionFolders: "Session folders",
  sessions: "Sessions",
  monos: "Monos",
  monoTranscripts: "Mono chats",
  monoTurns: "Mono turns",
  monoBlocks: "Mono messages",
  notes: "Notes",
  automations: "Automations",
  automationRuns: "Automation runs",
  reminders: "Reminders",
  orchestration: "Orchestration",
  accounts: "Accounts",
  settings: "Settings",
  files: "Files",
  parked: "Parked",
};

const ORDER = Object.keys(LABELS);

/**
 * Offer only on a fresh new build (no sessions yet) with old data next to it,
 * once. Projects alone don't count: the build may open its launch folder.
 */
export function shouldOfferMoveIn(
  status: MoveInStatus,
  storage: Pick<Storage, "getItem">,
): boolean {
  return (
    status.sourceFound &&
    !status.targetHasData &&
    storage.getItem(MOVE_IN_KEY) == null
  );
}

export function readCurrentStorage(storage: Storage): Record<string, string> {
  const out: Record<string, string> = {};
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key == null) continue;
    const value = storage.getItem(key);
    if (value != null) out[key] = value;
  }
  return out;
}

/** Joins the Rust report (data folder) and the localStorage mapping into one table. */
export function summarize(
  report: MoveInReport,
  mapped: LocalStorageMapResult,
): MoveInSummary {
  const counts: Record<string, KindCount> = { ...report.counts };
  const add = (kind: string, found: number, imported: number) => {
    const prev = counts[kind] ?? { found: 0, imported: 0, existing: 0 };
    counts[kind] = {
      found: prev.found + found,
      imported: prev.imported + imported,
      existing: prev.existing + Math.max(0, found - imported),
    };
  };
  const wrote = (key: string) => key in mapped.writes;
  const c = mapped.counts;
  add("projects", c.projects, wrote("monocode.recentProjects") ? c.projects : 0);
  add("railOrder", c.railOrder, wrote("monocode.projectRailOrder") ? c.railOrder : 0);
  add(
    "sessionFolders",
    c.sessionFolders,
    wrote("monocode.sessionFolders") ? c.sessionFolders : 0,
  );
  add("monos", c.monos, wrote("monocode:mono-roster") ? c.monos : 0);
  // Accounts are counted once, by the links Rust recreates.
  add("settings", c.settings + c.existing, c.settings);
  const parkedStorage = parkedSummary(mapped.parked).map((group) => ({
    item: `${group.feature} (${group.keys.length} saved setting${group.keys.length === 1 ? "" : "s"})`,
    reason: "not in the new build yet; kept in imported-parked/local-storage.json",
  }));
  const rows = Object.entries(counts)
    .filter(([, count]) => count.found > 0 || count.imported > 0)
    .map(([kind, count]) => ({ kind, label: LABELS[kind] ?? kind, ...count }))
    .sort((a, b) => rank(a.kind) - rank(b.kind));
  return {
    rows,
    skipped: [...report.skipped, ...mapped.skipped],
    parked: [...report.parked, ...parkedStorage],
    oldAppRunning: report.oldAppRunning,
    dryRun: report.dryRun,
  };
}

function rank(kind: string): number {
  const index = ORDER.indexOf(kind);
  return index < 0 ? ORDER.length : index;
}

export function moveInStatus(): Promise<MoveInStatus> {
  return invoke<MoveInStatus>("move_in_status");
}

async function mapOld(storage: Storage): Promise<LocalStorageMapResult> {
  const entries = await invoke<[string, string][]>("move_in_read_local_storage");
  return mapLocalStorage(Object.fromEntries(entries), readCurrentStorage(storage));
}

/** Counts what an import would bring over; writes nothing. */
export async function previewMoveIn(
  storage: Storage = localStorage,
): Promise<MoveInSummary> {
  const mapped = await mapOld(storage);
  const report = await invoke<MoveInReport>("move_in_preview");
  return summarize(report, mapped);
}

/**
 * Imports the old app's data. The data folder goes first (Rust), then
 * localStorage, so a failed folder import leaves the new build's settings
 * untouched. Safe to run again: everything merges by id or path.
 */
export async function runMoveIn(
  storage: Storage = localStorage,
): Promise<MoveInSummary> {
  const entries = await invoke<[string, string][]>("move_in_read_local_storage");
  const old = Object.fromEntries(entries);
  const parked = mapLocalStorage(old, readCurrentStorage(storage)).parked;
  const report = await invoke<MoveInReport>("move_in_import", {
    parkedLocalStorage: parked,
  });
  // Map again against storage as it is now, so changes made while the
  // folder import ran are merged rather than overwritten.
  const mapped = mapLocalStorage(old, readCurrentStorage(storage));
  for (const [key, value] of Object.entries(mapped.writes)) {
    storage.setItem(key, value);
  }
  const summary = summarize(report, mapped);
  storage.setItem(
    MOVE_IN_KEY,
    JSON.stringify({ state: "imported", at: Date.now() }),
  );
  return summary;
}

export function dismissMoveIn(storage: Storage = localStorage): void {
  storage.setItem(MOVE_IN_KEY, JSON.stringify({ state: "dismissed", at: Date.now() }));
}
