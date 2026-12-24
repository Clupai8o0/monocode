import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";
import { peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { listWorktrees } from "../../source-control/model/worktrees";
import { resolveProjectLocation } from "../../../platform/tauri/fs";
import {
  removeWorktreeIfSafe,
  restoreWorktree,
  worktreeRemovalCheck,
} from "../../../platform/tauri/worktreeTidy";

export const UNDO_MS = 8_000;

/** The timer belongs to the batch, so closing the panel never shortens Undo. */
export function deferFolderCleanup(expire: () => void) {
  const timer = setTimeout(expire, UNDO_MS);
  return () => clearTimeout(timer);
}

export function hasFolder(row: SessionSummary): row is SessionSummary & { worktreeCwd: string } {
  return !!row.worktreeCwd && !row.worktreeRemoved &&
    pathKey(row.worktreeCwd) !== pathKey(row.cwd);
}

// The project list omits mergeTarget. Never substitute the main branch for a
// chat's actual target if the saved record is unavailable or has moved.
async function readFolder(row: SessionSummary) {
  const chat = await peekSession(row.id);
  if (!chat || !hasFolder(row) || chat.worktreeRemoved || !chat.worktreeCwd ||
      pathKey(chat.worktreeCwd) !== pathKey(row.worktreeCwd) ||
      pathKey(chat.cwd) !== pathKey(row.cwd)) {
    throw new Error("the chat’s folder changed");
  }
  return { cwd: chat.cwd, path: chat.worktreeCwd, mergeTarget: chat.mergeTarget ?? null };
}

export type CheckFolderUse = (path: string, exceptId?: string, ids?: string[]) => void;

export async function checkFolder(row: SessionSummary, checkUse: CheckFolderUse) {
  if (hasFolder(row)) checkUse(row.worktreeCwd, row.archived ? undefined : row.id);
  return worktreeRemovalCheck(await readFolder(row), row.archived ? [] : [row.id]);
}

// Detaching clears sessions.branch. Record the actual checked-out branch
// before removal, including for archived chats sharing this folder.
const restoreKey = (id: string) => "monocode.tidy.restore." + id;
const removing = new Map<string, Promise<unknown>>();
const removingPaths = new Set<string>();
const restoring = new Map<string, {
  id: string;
  marker: string;
  promise: ReturnType<typeof restoreWorktree>;
}>();

export function folderBeingRemoved(path: string) {
  for (const root of removingPaths) {
    if (isEqualOrInside(path, root)) return true;
  }
  return false;
}

async function removeFolder(row: SessionSummary, isOpen: (id: string) => boolean, checkUse?: CheckFolderUse) {
  const folder = await readFolder(row);
  // Already deleted outside the app: nothing is left to remove.
  if (!(await resolveProjectLocation(folder.path))) return;
  const { worktrees } = await listWorktrees(folder.cwd);
  const tree = worktrees.find((item) => pathKey(item.path) === pathKey(folder.path));
  if (!tree?.branch || tree.isMain || !tree.sessionIds.includes(row.id) ||
      (row.branch && row.branch !== tree.branch)) {
    throw new Error("the chat’s folder changed");
  }
  if (tree.sessionIds.some(isOpen)) throw new Error("another open chat uses it");
  if (folderBeingRemoved(folder.path)) throw new Error("This worktree is already being deleted.");
  checkUse?.(folder.path, undefined, tree.sessionIds);
  const marker = JSON.stringify({ path: tree.path, branch: tree.branch, sessionIds: tree.sessionIds });
  removingPaths.add(folder.path);
  try {
    for (const id of tree.sessionIds) localStorage.setItem(restoreKey(id), marker);
    const pending = removeWorktreeIfSafe(folder, tree.branch, tree.sessionIds);
    for (const id of tree.sessionIds) removing.set(id, pending);
    // Git can unregister the checkout and still leave files behind. Those
    // chats are detached and need their restore markers even on a warning.
    return (await pending).partialReason;
  } catch (error) {
    for (const id of tree.sessionIds) localStorage.removeItem(restoreKey(id));
    throw error;
  } finally {
    removingPaths.delete(folder.path);
    for (const id of tree.sessionIds) removing.delete(id);
  }
}

export async function removeFolders(
  rows: readonly SessionSummary[],
  isOpen: (id: string) => boolean = () => false,
  checkUse?: CheckFolderUse,
) {
  const reasons: Record<string, string> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    if (!hasFolder(row)) continue;
    const key = pathKey(row.worktreeCwd);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const reason = await removeFolder(row, isOpen, checkUse);
      if (reason) reasons[row.id] = reason;
    } catch (error) {
      reasons[row.id] = error instanceof Error ? error.message : String(error);
    }
  }
  return reasons;
}

/** Consult storage before taking a possibly pre-removal transcript from cache. */
export async function restoreTidyFolder(
  id: string,
  invalidate: (id: string) => void,
) {
  const pending = removing.get(id);
  if (pending) {
    try {
      await pending;
    } catch {
      return; // A refused removal leaves the original folder.
    }
  }
  const raw = localStorage.getItem(restoreKey(id));
  if (!raw) return;
  const chat = await peekSession(id);
  const { path, branch } = JSON.parse(raw);
  // A concurrent open may already have restored this chat during peekSession.
  const sameMarker = () => localStorage.getItem(restoreKey(id)) === raw;
  if (!sameMarker()) return;
  if (!chat) throw new Error("Could not read the saved chat.");
  if (!chat.worktreeRemoved || !chat.worktreeCwd || !isEqualOrInside(chat.worktreeCwd, path)) {
    localStorage.removeItem(restoreKey(id));
    invalidate(id);
    return;
  }
  // Git reserves the whole folder, but a sibling may still be detached in
  // another window. Serialize opens here and consume only this chat's marker.
  const key = pathKey(path);
  for (;;) {
    const active = restoring.get(key);
    if (!active) break;
    if (active.id === id && active.marker === raw) {
      await active.promise;
      return;
    }
    // A different chat can still succeed, for example on a newer branch.
    await active.promise.catch(() => {});
    if (!sameMarker()) return;
  }
  const restoringTree = restoreWorktree(chat.cwd, path, branch, [id]);
  restoring.set(key, { id, marker: raw, promise: restoringTree });
  try {
    const tree = await restoringTree;
    if (!tree.sessionIds.includes(id) || !sameMarker()) return;
    invalidate(id);
    localStorage.removeItem(restoreKey(id));
  } finally {
    restoring.delete(key);
  }
}
