import { useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import type { HarnessId } from "../../sessions/model/session";
import type { ReadyItem, ReadyReason } from "./types";

const STORAGE_KEY = "monocode.readyList.v1";
const MAX_ITEMS = 200;

const listeners = new Set<() => void>();
let cache: ReadyItem[] | null = null;
// Replay only local edits a refused write left unsaved, including removals.
const unsaved = new Map<string, ReadyItem | null>();
let snapshotVersion = 0;
// One snapshot per filter: the chat card and project home read different
// filters in the same render, and a shared slot would hand each a new array
// every time (an endless re-render).
const filteredCache = new Map<string, { version: number; items: ReadyItem[] }>();

function notify(keepCache = false) {
  if (!keepCache) cache = null;
  snapshotVersion++;
  filteredCache.clear();
  for (const listener of listeners) {
    listener();
  }
}

function isReason(value: unknown): value is ReadyReason {
  return value === "suggested" || value === "over-limit";
}

function parseItem(raw: unknown): ReadyItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.project !== "string") {
    return null;
  }
  if (typeof o.title !== "string" || typeof o.addedAt !== "number") {
    return null;
  }
  if (!isReason(o.reason)) {
    return null;
  }
  const launch = o.launch;
  if (!launch || typeof launch !== "object" || Array.isArray(launch)) {
    return null;
  }
  const l = launch as Record<string, unknown>;
  if (
    typeof l.prompt !== "string" ||
    typeof l.cwd !== "string" ||
    typeof l.harness !== "string" ||
    typeof l.reveal !== "boolean"
  ) {
    return null;
  }
  const item: ReadyItem = {
    id: o.id,
    project: o.project,
    title: o.title,
    // Keep every launch field (worktree mode, runtime mode, model settings,
    // session patch): the item must start exactly as sessions.start would.
    launch: {
      ...(l as unknown as ReadyItem["launch"]),
      prompt: l.prompt,
      cwd: l.cwd,
      harness: l.harness as HarnessId,
      reveal: l.reveal,
      model: typeof l.model === "string" ? l.model : undefined,
      ...(l.draft === true ? { draft: true } : {}),
    },
    reason: o.reason,
    addedAt: o.addedAt,
  };
  if (typeof o.from === "string" && o.from) {
    item.from = o.from;
  }
  if (typeof o.fromMonoId === "string" && o.fromMonoId) {
    item.fromMonoId = o.fromMonoId;
  }
  if (typeof o.notifyMonoId === "string" && o.notifyMonoId) {
    item.notifyMonoId = o.notifyMonoId;
  }
  if (typeof o.startedAt === "number") {
    item.startedAt = o.startedAt;
  }
  if (typeof o.sessionId === "string") {
    item.sessionId = o.sessionId;
  }
  return item;
}

/**
 * For a change: read storage again, so a change another window just saved is
 * kept rather than overwritten from this window's older copy. Falls back to
 * memory when storage cannot be read (a refused write stays in memory).
 */
function readAll(fresh = false): ReadyItem[] {
  if (cache && !fresh) {
    return cache;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    cache = (Array.isArray(parsed) ? parsed : [])
      .map((row) => parseItem(row))
      .filter((row): row is ReadyItem => row != null);
  } catch {
    if (cache) return cache;
    cache = [];
  }
  if (unsaved.size) {
    cache = cache.filter((row) => !unsaved.has(row.id));
    for (const row of unsaved.values()) {
      if (row) cache.push(row);
    }
  }
  cache.sort((a, b) => a.addedAt - b.addedAt);
  return cache;
}

function writeAll(items: ReadyItem[]) {
  const sorted = [...items].sort((a, b) => a.addedAt - b.addedAt);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sorted));
    unsaved.clear();
  } catch {
    const before = new Map(cache?.map((row) => [row.id, row]));
    for (const row of sorted) {
      if (before.get(row.id) !== row) unsaved.set(row.id, row);
      before.delete(row.id);
    }
    for (const id of before.keys()) unsaved.set(id, null);
  }
  cache = sorted;
  notify(true);
}

function projectKey(project: string): string {
  return pathKey(project);
}

function matchesProject(item: ReadyItem, project?: string): boolean {
  if (project === undefined) {
    return true;
  }
  return projectKey(item.project) === projectKey(project);
}

function evictOne(items: ReadyItem[]): ReadyItem[] {
  const started = items
    .filter((row) => row.startedAt != null)
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  if (started.length > 0) {
    const drop = started[0].id;
    return items.filter((row) => row.id !== drop);
  }
  return items.slice(1);
}

export function readyItems(project?: string): ReadyItem[] {
  return readAll().filter((row) => matchesProject(row, project));
}

export function addReadyItem(item: ReadyItem): boolean {
  const items = readAll(true);
  if (items.some((row) => row.id === item.id)) {
    return false;
  }
  let next = [...items, item];
  while (next.length > MAX_ITEMS) {
    next = evictOne(next);
  }
  writeAll(next);
  return true;
}

export function markReadyStarted(id: string, sessionId: string, at: number): void {
  const items = readAll(true);
  const index = items.findIndex((row) => row.id === id);
  if (index < 0) {
    return;
  }
  const next = items.slice();
  next[index] = { ...next[index], startedAt: at, sessionId };
  writeAll(next);
}

export function removeReadyItem(id: string): void {
  writeAll(readAll(true).filter((row) => row.id !== id));
}

/** Removes the listed items that have started; unstarted ones stay. */
export function clearReadyItems(ids: readonly string[]): void {
  const drop = new Set(ids);
  writeAll(
    readAll(true).filter((row) => !drop.has(row.id) || row.startedAt == null),
  );
}

export function subscribeReady(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) {
      return;
    }
    cache = null;
    snapshotVersion++;
    filteredCache.clear();
    listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

/** The stable list `useReadyItems` returns for one filter. */
export function filteredSnapshot(project?: string, from?: string): ReadyItem[] {
  const key = `${project ?? ""}\0${from ?? ""}`;
  const hit = filteredCache.get(key);
  if (hit && hit.version === snapshotVersion) {
    return hit.items;
  }
  let items = readAll().filter((row) => matchesProject(row, project));
  if (from !== undefined) {
    items = items.filter((row) => row.from === from);
  }
  filteredCache.set(key, { version: snapshotVersion, items });
  return items;
}

export function useReadyItems(project?: string, from?: string): ReadyItem[] {
  return useSyncExternalStore(
    subscribeReady,
    () => filteredSnapshot(project, from),
    () => filteredSnapshot(project, from),
  );
}

/** Tests: clear in-memory cache so the next read hits localStorage again. */
export function __resetReadyCache(): void {
  cache = null;
  unsaved.clear();
  snapshotVersion++;
  filteredCache.clear();
}
