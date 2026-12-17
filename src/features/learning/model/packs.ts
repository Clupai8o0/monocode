// CONTRACT STUB, piece A fills the bodies. Keep every export and signature.
import type { LoadedPack, Pack, PackProblem, PacksSnapshot } from "./types";

/** The file read in each course folder. */
export const PACK_FILE = "pack.json";

/** What loadPacks needs from the disk. Defaults to the Tauri fs wrappers. */
export type PackFs = {
  listDir(path: string): Promise<{ name: string; path: string; isDir: boolean }[]>;
  readText(path: string): Promise<string>;
};

/**
 * Check a parsed pack.json. Rejects: schema !== 1, bad slug, empty title,
 * duplicate unit/step/card ids, unknown card kinds, a step with two cards of
 * one kind, xp not a whole number >= 0, note paths that are absolute or
 * climb out with "..", video or exercise urls that are not http(s).
 * Unknown extra fields are dropped, not errors.
 */
export function parsePack(_raw: unknown): { pack: Pack } | { error: string } {
  return { error: "contract stub" };
}

/**
 * Read `<folder>/<child>/pack.json` for every child folder (one level, sorted
 * by pack title). A bad pack becomes a problem, never a thrown error.
 * Two packs with one slug: the first by folder name wins, the other is a problem.
 */
export async function loadPacks(
  _folder: string,
  _fs?: PackFs,
): Promise<{ packs: LoadedPack[]; problems: PackProblem[] }> {
  return { packs: [], problems: [] };
}

/** Absolute path of a step note. */
export function resolveNotePath(_pack: LoadedPack, _note: string): string {
  return "";
}

/**
 * The packs store. Cache first: the last good read per folder is kept in
 * localStorage ("monocode.learn.packsCache"), so the snapshot is "cached" at
 * once and turns "ready" after the fresh read. Status "empty" when no folder
 * is set. Reads the folder from learnSettings and re-reads when it changes.
 */
export function packsSnapshot(): PacksSnapshot {
  return { folder: "", packs: [], problems: [], status: "empty", readAt: 0 };
}

export function subscribePacks(_onChange: () => void): () => void {
  return () => {};
}

/** Read the disk now. Concurrent calls share one read. */
export async function refreshPacks(_fs?: PackFs): Promise<void> {}

/** React hook: the snapshot, and a refresh on mount when older than 60 s. */
export function usePacks(): PacksSnapshot {
  return packsSnapshot();
}
