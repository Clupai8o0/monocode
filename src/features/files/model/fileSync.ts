import { MISSING_VERSION } from "../../../platform/tauri/fs";

export type DiskRead = { kind: "present"; content: string; version: string } | { kind: "missing" };
export type Conflict = { kind: "changed"; diskText: string; diskVersion: string } | { kind: "deleted" };
export type SyncState = { baseVersion: string | null; conflict: Conflict | null };
export type SyncAction =
  | { type: "none" }
  | { type: "reload"; content: string }
  | { type: "markSaved" }
  | { type: "conflict" };

export function initialSync(version: string): SyncState {
  return { baseVersion: version, conflict: null };
}

export function onDiskRead(
  state: SyncState,
  read: DiskRead,
  buffer: { dirty: boolean; text: string },
): { state: SyncState; action: SyncAction } {
  if (read.kind === "missing") {
    return { state: { ...state, conflict: { kind: "deleted" } }, action: { type: "conflict" } };
  }
  if (read.version === state.baseVersion) {
    return { state: { ...state, conflict: null }, action: { type: "none" } };
  }
  if (buffer.text === read.content) {
    return {
      state: { baseVersion: read.version, conflict: null },
      action: { type: buffer.dirty ? "markSaved" : "none" },
    };
  }
  if (!buffer.dirty) {
    return {
      state: { baseVersion: read.version, conflict: null },
      action: { type: "reload", content: read.content },
    };
  }
  return {
    state: {
      ...state,
      conflict: { kind: "changed", diskText: read.content, diskVersion: read.version },
    },
    action: { type: "conflict" },
  };
}

export function onSaved(_state: SyncState, version: string): SyncState {
  return { baseVersion: version, conflict: null };
}

export function onSaveRefused(state: SyncState, read: DiskRead): SyncState {
  const conflict: Conflict =
    read.kind === "missing"
      ? { kind: "deleted" }
      : { kind: "changed", diskText: read.content, diskVersion: read.version };
  return { ...state, conflict };
}

/**
 * The version "Keep mine" saves against: the disk copy it replaces, or
 * "missing" for a deleted file, so a file recreated meanwhile is refused.
 */
export function keepMineExpected(state: SyncState): string | null {
  if (state.conflict?.kind === "changed") return state.conflict.diskVersion;
  if (state.conflict?.kind === "deleted") return MISSING_VERSION;
  return state.baseVersion;
}

export function canAutosave(state: SyncState): boolean {
  return state.conflict === null;
}
