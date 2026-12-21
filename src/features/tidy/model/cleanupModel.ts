import type { SessionSummary } from "../../sessions/data/sessionStore";
import { isMonoSession } from "../../monos/model/mono";
import { isHabitRun } from "../../monos/model/monoHabits";
import type { CloseKind } from "./closeState";
import { pathKey } from "../../../shared/lib/paths";

/**
 * Slot 5 (tidy sessions): the rules behind the Tidy panel, which archives
 * sessions from every project at once. Kept apart from the panel so the safety
 * rules can be tested on their own.
 */

export type CleanupFilter = "safe" | "handover" | "idle" | "stale" | "all" | "disk";

export const CLEANUP_FILTERS: readonly { id: CleanupFilter; label: string }[] =
  [
    { id: "safe", label: "Safe to close" },
    { id: "handover", label: "Handover" },
    { id: "idle", label: "Idle 7+ days" },
    { id: "stale", label: "Stale" },
    { id: "all", label: "Everything" },
    { id: "disk", label: "Disk" },
  ];

export const IDLE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export type CleanupHeld = {
  activeSessionId?: string;
  busy: ReadonlySet<string>;
  approval: ReadonlySet<string>;
};

/**
 * Whether a session is working, waiting on the user, or in focus. A session in
 * another split pane is not held: it counts as open, so it starts unticked.
 */
export function isHeld(sessionId: string, held: CleanupHeld): boolean {
  return (
    sessionId === held.activeSessionId ||
    held.busy.has(sessionId) ||
    held.approval.has(sessionId)
  );
}

/**
 * The sessions the panel may offer. Pinned ones were kept on purpose, drafts
 * hold unsent text, and Monos, habit runs and hidden launches never show in a
 * session list, so nobody would see them go.
 */
export function cleanupCandidates(
  rows: readonly SessionSummary[],
  held: CleanupHeld,
): SessionSummary[] {
  return rows.filter(
    (row) =>
      !row.archived &&
      !row.pinned &&
      !row.draft &&
      !row.sidebarHidden &&
      !row.orchestrationLeadId &&
      row.orchestration?.status !== "active" &&
      row.orchestration?.status !== "paused" &&
      !isMonoSession(row.id) &&
      !isHabitRun(row.id) &&
      !isHeld(row.id, held),
  );
}

export function inCleanupFilter(
  updatedAt: number,
  kind: CloseKind | undefined,
  filter: CleanupFilter,
  now: number,
): boolean {
  switch (filter) {
    case "safe":
      return kind === "safe";
    case "handover":
      return kind === "handover";
    case "idle":
      return kind !== "unsafe" && now - updatedAt >= IDLE_AFTER_MS;
    case "stale":
      return kind === "unsafe" && now - updatedAt >= IDLE_AFTER_MS;
    case "disk":
      return false; // Only archived folders, supplied by diskRows.
    case "all":
      return true;
  }
}

/**
 * What starts ticked. "Everything" is a browsing view, so nothing; a session
 * open in a tab or that said it is not safe waits for a deliberate tick. So
 * does one not read yet, which may turn out not safe (`checked` is false).
 */
export function tickedByDefault(
  kind: CloseKind | undefined,
  filter: CleanupFilter,
  open: boolean,
  checked: boolean,
  removable = false,
): boolean {
  if (filter === "disk") return removable;
  if (filter === "stale") return false;
  return checked && filter !== "all" && !open && kind !== "unsafe";
}

export type FolderInfo = {
  path: string;
  bytes: number | null;
  removable?: boolean;
  reason?: string | null;
};

/** A successful size read confirms that the folder is still there. */
export function diskRows(
  rows: readonly SessionSummary[],
  folders: ReadonlyMap<string, FolderInfo>,
): SessionSummary[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (!row.archived || row.worktreeRemoved || !row.worktreeCwd) return false;
    const path = pathKey(row.worktreeCwd);
    if (seen.has(path) || folders.get(row.id)?.bytes == null) return false;
    seen.add(path);
    return true;
  }).sort((a, b) => folders.get(b.id)!.bytes! - folders.get(a.id)!.bytes!);
}

/** Decimal units, like Finder. */
export function folderSize(bytes: number): string {
  const unit = bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : bytes >= 1e3 ? 1 : 0;
  return `${Number((bytes / 1000 ** unit).toFixed(1))} ${["B", "KB", "MB", "GB"][unit]}`;
}

export function cleanupAction(filter: CleanupFilter, selected: readonly (FolderInfo | undefined)[]) {
  const paths = new Set<string>();
  let total = 0;
  for (const folder of selected) {
    if (!folder?.removable || folder.bytes == null) continue;
    const key = pathKey(folder.path);
    if (paths.has(key)) continue;
    paths.add(key);
    total += folder.bytes;
  }
  const label = `${filter === "disk" ? "Remove" : "Archive"} ${selected.length}`;
  return total ? `${label} · frees ${folderSize(total)}` : label;
}

/** The tab the panel opens on: the first with something in it. */
export function firstFilledFilter(
  count: (filter: CleanupFilter) => number,
): CleanupFilter {
  return CLEANUP_FILTERS.find((choice) => count(choice.id) > 0)?.id ?? "safe";
}

/** How many said they can close: the title bar's count, Safe plus Handover. */
export function readyToClose(
  kinds: readonly (CloseKind | undefined)[],
): number {
  return kinds.filter((kind) => kind === "safe" || kind === "handover").length;
}

/** A handover's path, short: from the project when it sits inside the project. */
export function handoverLocation(detail: string, cwd: string): string {
  const root = cwd.replace(/\/+$/, "");
  return root && detail.startsWith(`${root}/`)
    ? detail.slice(root.length + 1)
    : detail;
}

export type CleanupGroup<T> = { cwd: string; rows: T[] };

/** Rows by project, in the order the projects were first seen. */
export function groupByProject<T extends { cwd: string }>(
  rows: readonly T[],
): CleanupGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.cwd);
    if (group) {
      group.push(row);
    } else {
      groups.set(row.cwd, [row]);
    }
  }
  return [...groups].map(([cwd, grouped]) => ({ cwd, rows: grouped }));
}

/** A row's age in one short unit: 12m, 5h, 3d. */
export function cleanupAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
}

/** The panel's one-line result: how many went, and how many stayed. */
export function cleanupResult(removed: number, kept: number): string {
  const done = `Archived ${removed}.`;
  if (kept === 0) {
    return done;
  }
  return `${done} Kept ${kept}, reason shown under each.`;
}
