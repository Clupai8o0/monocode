import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listDir, readTextFile } from "../../../platform/tauri/fs";
import { joinPath, parentPath, pathKey } from "../../../shared/lib/paths";
import { loadLearnSettings, subscribeLearnSettings } from "./learnSettings";
import { checkedPack, relativeNote } from "./packParser";
import { isRecord, jsonStore } from "./storage";
import type { LoadedPack, Pack, PackProblem, PacksSnapshot } from "./types";

/** The file read in each course folder. */
export const PACK_FILE = "pack.json";

/** What loadPacks needs from the disk. Defaults to the Tauri fs wrappers. */
export type PackFs = {
  listDir(path: string): Promise<{ name: string; path: string; isDir: boolean }[]>;
  readText(path: string): Promise<string>;
};

const disk: PackFs = { listDir, readText: readTextFile };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Check a parsed pack.json. Rejects: schema !== 1, bad slug, empty title,
 * duplicate unit/step/card ids, unknown card kinds, a step with two cards of
 * one kind, xp not a whole number >= 0, note paths that are absolute or
 * climb out with "..", video or exercise urls that are not http(s).
 * Unknown extra fields are dropped, not errors.
 */
export function parsePack(raw: unknown): { pack: Pack } | { error: string } {
  try {
    return { pack: checkedPack(raw) };
  } catch (error) {
    return { error: message(error) };
  }
}

function isMissingFile(error: unknown): boolean
{
  return /ENOENT|os error [23]\b|no such file|not found/i.test(message(error));
}

export async function readPackText(file: string): Promise<string | null> {
  try {
    return await readTextFile(file);
  } catch (error) {
    if (isMissingFile(error)) {
      return null;
    }
    throw error;
  }
}

export function writePack(args: {
  folder: string; slug: string; expected: string | null; text: string;
}): Promise<{ backup: string | null }> {
  return invoke("learn_pack_write", args);
}

async function readFolder(folder: string, fs: PackFs) {
  const children = (await fs.listDir(folder))
    .filter(entry => entry.isDir)
    .sort((a, b) => a.name.localeCompare(b.name));
  const packs: LoadedPack[] = [];
  const problems: PackProblem[] = [];
  const slugs = new Set<string>();
  for (const { path: dir } of children) {
    const file = joinPath(dir, PACK_FILE);
    let text: string;
    try {
      text = await fs.readText(file);
    } catch (error) {
      // A course folder without a pack yet is normal, not a problem.
      if (!isMissingFile(error)) {
        problems.push({ file, message: message(error) });
      }
      continue;
    }
    try {
      const result = parsePack(JSON.parse(text));
      if ("error" in result) {
        problems.push({ file, message: result.error });
      } else if (slugs.has(result.pack.slug)) {
        problems.push({ file, message: `Duplicate pack slug "${result.pack.slug}".` });
      } else {
        slugs.add(result.pack.slug);
        packs.push({ dir, pack: result.pack });
      }
    } catch (error) {
      problems.push({ file, message: message(error) });
    }
  }
  packs.sort((a, b) => a.pack.title.localeCompare(b.pack.title));
  return { packs, problems };
}

/**
 * Read `<folder>/<child>/pack.json` for every child folder (one level, sorted
 * by pack title). A bad pack becomes a problem, never a thrown error.
 * Two packs with one slug: the first by folder name wins, the other is a problem.
 */
export async function loadPacks(
  folder: string,
  fs?: PackFs,
): Promise<{ packs: LoadedPack[]; problems: PackProblem[] }> {
  try {
    return await readFolder(folder, fs ?? disk);
  } catch (error) {
    return { packs: [], problems: [{ file: folder, message: message(error) }] };
  }
}

/** Absolute path of a step note. */
export function resolveNotePath(pack: LoadedPack, note: string): string {
  return joinPath(pack.dir, relativeNote(note));
}

const cache = jsonStore("monocode.learn.packsCache", value => isRecord(value) ? value : {});
const listeners = new Set<() => void>();
const pending = new Map<string, Promise<void>>();
let snapshot: PacksSnapshot | undefined;
let stopSettings: (() => void) | undefined;

function initialSnapshot(folder: string): PacksSnapshot {
  const empty: PacksSnapshot = {
    folder, packs: [], problems: [], status: folder ? "loading" : "empty", readAt: 0,
  };
  if (!folder) {
    return empty;
  }
  const stored = cache.read()[folder];
  if (!isRecord(stored) || !Array.isArray(stored.packs) ||
      typeof stored.readAt !== "number" || !Number.isFinite(stored.readAt)) {
    return empty;
  }
  const packs: LoadedPack[] = [];
  const slugs = new Set<string>();
  for (const item of stored.packs) {
    if (!isRecord(item) || typeof item.dir !== "string" ||
        /(^|[\\/])\.{1,2}([\\/]|$)/.test(item.dir) || pathKey(item.dir) === pathKey(folder) ||
        pathKey(parentPath(item.dir)) !== pathKey(folder)) {
      return empty;
    }
    const result = parsePack(item.pack);
    if ("error" in result || slugs.has(result.pack.slug)) {
      return empty;
    }
    slugs.add(result.pack.slug);
    packs.push({ dir: item.dir, pack: result.pack });
  }
  return { ...empty, status: "cached", readAt: stored.readAt, packs };
}

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * The packs store. Cache first: the last good read per folder is kept in
 * localStorage ("monocode.learn.packsCache"), so the snapshot is "cached" at
 * once and turns "ready" after the fresh read. Status "empty" when no folder
 * is set. Reads the folder from learnSettings and re-reads when it changes.
 */
export function packsSnapshot(): PacksSnapshot {
  const { folder } = loadLearnSettings();
  if (snapshot?.folder !== folder) {
    snapshot = initialSnapshot(folder);
  }
  return snapshot;
}

export function subscribePacks(onChange: () => void): () => void {
  listeners.add(onChange);
  if (!stopSettings) {
    let folder = packsSnapshot().folder;
    stopSettings = subscribeLearnSettings(() => {
      const next = packsSnapshot();
      if (next.folder !== folder) {
        folder = next.folder;
        notify();
        void refreshPacks();
      }
    });
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      stopSettings?.();
      stopSettings = undefined;
    }
  };
}

async function refresh(folder: string, fs: PackFs): Promise<void> {
  let next: PacksSnapshot;
  try {
    const result = await readFolder(folder, fs);
    const readAt = Date.now();
    next = { folder, ...result, status: "ready", readAt };
    cache.write({ ...cache.read(), [folder]: { packs: result.packs, readAt } });
  } catch (error) {
    const detail = message(error);
    next = {
      ...packsSnapshot(), folder, status: "error", error: detail, readAt: Date.now(),
      problems: [{ file: folder, message: detail }],
    };
  } finally {
    pending.delete(folder);
  }
  if (packsSnapshot().folder === folder) {
    snapshot = next;
    notify();
  }
}

/** Read the disk now. Concurrent calls share one read. */
export async function refreshPacks(fs?: PackFs, afterWrite = false): Promise<void> {
  const { folder } = packsSnapshot();
  if (!folder) {
    return;
  }
  const ongoing = pending.get(folder);
  if (ongoing) {
    if (afterWrite) {
      // An earlier scan may already have passed the newly saved pack.
      await ongoing;
      return refreshPacks(fs);
    }
    return ongoing;
  }
  const read = refresh(folder, fs ?? disk);
  pending.set(folder, read);
  return read;
}

/** React hook: the snapshot, and a refresh on mount when older than 60 s. */
export function usePacks(): PacksSnapshot {
  const current = useSyncExternalStore(subscribePacks, packsSnapshot, packsSnapshot);
  useEffect(() => {
    const { status, readAt } = packsSnapshot();
    if (status === "cached" || status === "loading" || Date.now() - readAt > 60_000) {
      void refreshPacks();
    }
  }, [current.folder]);
  return current;
}
