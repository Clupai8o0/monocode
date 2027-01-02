import type { SessionSummary } from "../../sessions/data/sessionStore";
import { restoreSnooze } from "../../snooze/model/snoozeStore";

/**
 * One Undo for every archive. A second archive joins this batch and the
 * single wait starts again. This is one shot, not a poll: the wait is the
 * same setTimeout Tidy used, now 10 seconds, and it is cleared on Undo.
 */

export const ARCHIVE_UNDO_MS = 10_000;

export type ArchiveUndoRow = {
  id: string;
  index?: number;
  merged?: boolean;
  summary?: SessionSummary;
  /** Remove the worktree only after this wait, and only when Undo was not used. */
  deferFolder?: boolean;
  keepFolder?: boolean;
  /** A folder already archived. Undo cancels removal and leaves the chat archived. */
  disk?: boolean;
  /** The snooze the archive deleted. Undo puts it back while it is still ahead. */
  snoozedUntil?: number;
  /** What the toast says while this is the only row, in place of the count. */
  label?: string;
};

export type ArchiveUndoSnapshot = {
  rows: ArchiveUndoRow[];
  endsAt: number;
  merged: boolean;
  /** A lone row's own words for the toast. */
  label?: string;
};

type Batch = {
  rows: Map<string, ArchiveUndoRow>;
  endsAt: number;
};

type Restore = (row: ArchiveUndoRow) => Promise<boolean> | boolean;

let batch: Batch | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let version = 0;
/** The Undo under way. A second press gets the same answer. */
let undoRun: Promise<ArchiveUndoRow[]> | null = null;
let undoRuns = 0;
let restorer: Restore | null = null;
const listeners = new Set<() => void>();
const expireListeners = new Set<(rows: readonly ArchiveUndoRow[]) => void | Promise<void>>();
/**
 * What the list shows before the save lands. It only stands in for a write
 * that is under way, so it stops counting after PAINT_MS: a change made
 * later somewhere else (another window, an agent) must show.
 */
const PAINT_MS = 20_000;
const paint = new Map<string, { archived: boolean; at: number }>();

function painted(id: string): boolean | undefined {
  const entry = paint.get(id);
  if (!entry) {
    return undefined;
  }
  if (Date.now() - entry.at >= PAINT_MS) {
    paint.delete(id);
    return undefined;
  }
  return entry.archived;
}
const places = new Map<string, number>();
const pendingMerges = new Set<string>();

function emit() {
  version += 1;
  for (const listener of listeners) {
    listener();
  }
}

function liveBatch(now: number): Batch | null {
  if (!batch || batch.endsAt <= now) {
    return null;
  }
  return batch;
}

function arm() {
  if (timer) {
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    void expire();
  }, ARCHIVE_UNDO_MS);
  if (typeof timer === "object" && timer && "unref" in timer) {
    timer.unref();
  }
}

async function expire() {
  timer = null;
  // An Undo under way owns its rows. It starts the wait again when it ends.
  if (!batch || undoRun) {
    return;
  }
  const rows = [...batch.rows.values()];
  batch = null;
  emit();
  for (const listener of [...expireListeners]) {
    await listener(rows);
  }
}

function mergeRow(prev: ArchiveUndoRow | undefined, row: ArchiveUndoRow): ArchiveUndoRow {
  const next: ArchiveUndoRow = {
    id: row.id,
    index: row.index ?? prev?.index ?? places.get(row.id) ?? 0,
  };
  const merged = row.merged ?? prev?.merged ?? (pendingMerges.has(row.id) ? true : undefined);
  pendingMerges.delete(row.id);
  if (merged !== undefined) {
    next.merged = merged;
  }
  const summary = row.summary !== undefined ? row.summary : prev?.summary;
  if (summary !== undefined) {
    next.summary = summary;
  }
  const deferFolder = row.deferFolder !== undefined ? row.deferFolder : prev?.deferFolder;
  if (deferFolder !== undefined) {
    next.deferFolder = deferFolder;
  }
  const keepFolder = row.keepFolder !== undefined ? row.keepFolder : prev?.keepFolder;
  if (keepFolder !== undefined) {
    next.keepFolder = keepFolder;
  }
  // A chat archived in this wait is not a folder-only row, even when Tidy's
  // Disk tab offers its folder too: Undo must still unarchive it.
  const disk = prev && !prev.disk ? undefined : row.disk !== undefined ? row.disk : prev?.disk;
  if (disk !== undefined) {
    next.disk = disk;
  }
  const snoozedUntil = row.snoozedUntil ?? prev?.snoozedUntil;
  if (snoozedUntil !== undefined) {
    next.snoozedUntil = snoozedUntil;
  }
  const label = row.label ?? prev?.label;
  if (label !== undefined) {
    next.label = label;
  }
  return next;
}

export function offerArchiveUndo(rows: readonly ArchiveUndoRow[]) {
  if (!rows.length) {
    return;
  }
  const now = Date.now();
  const current = liveBatch(now) ?? { rows: new Map<string, ArchiveUndoRow>(), endsAt: now };
  for (const row of rows) {
    current.rows.set(row.id, mergeRow(current.rows.get(row.id), row));
  }
  current.endsAt = now + ARCHIVE_UNDO_MS;
  batch = current;
  arm();
  emit();
}

export function archiveUndoSnapshot(): ArchiveUndoSnapshot | null {
  const current = liveBatch(Date.now());
  if (!current) {
    return null;
  }
  const rows = [...current.rows.values()];
  const label = rows.length === 1 ? rows[0].label : undefined;
  return {
    rows,
    endsAt: current.endsAt,
    merged: rows.some((row) => row.merged === true),
    ...(label !== undefined ? { label } : {}),
  };
}

export function subscribeArchiveUndo(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function archiveUndoVersion(): number {
  return version;
}

export function onArchiveUndoExpire(
  listener: (rows: readonly ArchiveUndoRow[]) => void | Promise<void>,
): () => void {
  expireListeners.add(listener);
  return () => {
    expireListeners.delete(listener);
  };
}

/** True while an Undo is restoring chats. */
export function archiveUndoRunning(): boolean {
  return undoRun !== null;
}

/** How many times Undo was pressed. A batch still archiving stops when it moves. */
export function archiveUndoRuns(): number {
  return undoRuns;
}

/** A chat unarchived some other way has nothing left to undo. */
export function forgetArchiveUndo(ids: readonly string[]) {
  if (!batch) {
    return;
  }
  let changed = false;
  for (const id of ids) {
    changed = batch.rows.delete(id) || changed;
  }
  if (!changed) {
    return;
  }
  if (!batch.rows.size) {
    batch = null;
    if (timer && !undoRun) {
      clearTimeout(timer);
      timer = null;
    }
  }
  emit();
}

/**
 * Restores the rows offered when Undo was pressed, and answers with the ones
 * that failed. Failed rows stay offered, without folder removal. A chat
 * archived while this runs keeps its own Undo.
 */
export function undoArchive(restore?: Restore): Promise<ArchiveUndoRow[]> {
  if (undoRun) {
    return undoRun;
  }
  const current = liveBatch(Date.now());
  const rows = current ? [...current.rows.values()] : [];
  if (!rows.length) {
    return Promise.resolve([]);
  }
  undoRuns += 1;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const fn = restore ?? restorer;
  const run = (async () => {
    const failed: ArchiveUndoRow[] = [];
    for (const row of rows) {
      let ok = false;
      try {
        ok = fn ? (await fn(row)) !== false : false;
      } catch {
        ok = false;
      }
      if (!ok) {
        failed.push({ ...row, deferFolder: false });
      } else if (!row.disk && row.snoozedUntil !== undefined && row.snoozedUntil > Date.now()) {
        restoreSnooze(row.id, row.snoozedUntil);
      }
    }
    const left = new Map(batch?.rows ?? []);
    for (const row of rows) {
      // A chat archived again meanwhile has a new row, with its own Undo.
      // A folder-only row is never unarchived, so nothing else drops it.
      const now = left.get(row.id);
      if (now === row || now?.disk) {
        left.delete(row.id);
      }
    }
    for (const row of failed) {
      left.set(row.id, row);
    }
    undoRun = null;
    if (left.size) {
      batch = { rows: left, endsAt: Date.now() + ARCHIVE_UNDO_MS };
      arm();
    } else {
      batch = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
    emit();
    return failed;
  })();
  undoRun = run;
  return run;
}

export function paintArchive(ids: readonly string[], archived: boolean) {
  let changed = false;
  const at = Date.now();
  for (const id of ids) {
    if (painted(id) !== archived) {
      changed = true;
    }
    paint.set(id, { archived, at });
  }
  if (changed) {
    emit();
  }
}

export function shownArchived(id: string, archived: boolean | undefined): boolean {
  return painted(id) ?? !!archived;
}

export function withArchivePaint<T extends { id: string; archived?: boolean }>(
  sessions: readonly T[],
): readonly T[] {
  let changed = false;
  const next = sessions.map((session) => {
    const archived = painted(session.id);
    if (archived === undefined || !!session.archived === archived) {
      return session;
    }
    changed = true;
    return { ...session, archived };
  });
  return changed ? next : sessions;
}

/** List place, recorded without redrawing. Undo puts the chat back by unarchiving. */
export function noteArchivePlace(id: string, index: number) {
  places.set(id, index);
}

export function notedArchivePlace(id: string): number | undefined {
  return places.get(id);
}

/** The next successful archive of this chat merged first. Undo does not undo that. */
export function noteArchiveMerged(id: string) {
  pendingMerges.add(id);
}

export function setArchiveRestorer(fn: Restore): () => void {
  restorer = fn;
  return () => {
    if (restorer === fn) {
      restorer = null;
    }
  };
}

export function resetArchiveUndo() {
  if (timer) {
    clearTimeout(timer);
  }
  timer = null;
  batch = null;
  undoRun = null;
  restorer = null;
  paint.clear();
  places.clear();
  pendingMerges.clear();
  listeners.clear();
  expireListeners.clear();
  version += 1;
}

export function archiveUndoMessage(count: number, merged: boolean): string {
  const chats = count === 1 ? "1 chat" : `${count} chats`;
  const line = `Archived ${chats}.`;
  return merged ? `${line} The merge stays.` : line;
}
