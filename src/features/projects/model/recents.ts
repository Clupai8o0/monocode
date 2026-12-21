import { setGitProjectFolders } from "../../../shared/lib/gitCheckouts";
import { pathKey, prettyCwd, slash } from "../../../shared/lib/paths";
import { dispatchStoreEvent } from "../../../shared/lib/storageBatch";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { loadProjectRailSort } from "../../settings/model/settings";
import {
  dropProjectUse,
  loadProjectUse,
  markProjectsUsed,
  moveProjectUse,
  type ProjectUse,
} from "./projectUse";

const KEY = "monocode.recentProjects";
const RAIL_ORDER_KEY = "monocode.projectRailOrder";
const RAIL_PINNED_KEY = "monocode.projectRailPinned";
const ARCHIVED_KEY = "monocode.archivedProjects";
const ARCHIVED_CHANGED = "monocode:archived-projects-changed";
const PROJECT_PATHS_CHANGED = "monocode:project-paths-changed";
const MAX = 20;

export type RecentProject = {
  path: string;
  openedAt: number;
};

export type ArchivedProject = {
  path: string;
  archivedAt: number;
};

export function normalizeProjectPath(path: string): string {
  return slash(path).replace(/\/+$/, "") || "/";
}

function normalize(path: string): string {
  return normalizeProjectPath(path);
}

export function sameProjectPath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

function readRecents(): RecentProject[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RecentProject[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { path?: unknown; openedAt?: unknown };
      if (typeof rec.path !== "string" || !rec.path) continue;
      const openedAt =
        typeof rec.openedAt === "number" && Number.isFinite(rec.openedAt)
          ? rec.openedAt
          : 0;
      out.push({ path: normalize(rec.path), openedAt });
    }
    return out;
  } catch {
    return [];
  }
}

export function loadRecents(): RecentProject[] {
  const recent = readRecents();
  setGitProjectFolders("recent", recent.map((item) => item.path));
  return recent;
}

function save(next: RecentProject[]) {
  setGitProjectFolders("recent", next.map((item) => item.path));
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // private mode / quota
  }
}

export function rememberProject(path: string): RecentProject[] {
  const normalized = normalize(path);
  if (normalized === "~") return loadRecents();
  dropArchived(normalized);
  const known = loadRecents();
  const prev = known.filter((p) => !sameProjectPath(p.path, normalized));
  // New or back from the archive: it counts as just added, whatever an old
  // run left behind.
  if (prev.length === known.length) dropProjectUse(normalized);
  const pinned = new Set(loadPinnedProjects().map(pathKey));
  const recent = [{ path: normalized, openedAt: Date.now() }, ...prev];
  const next = recent.filter(
    (item, index) => index < MAX || pinned.has(pathKey(item.path)),
  );
  save(next);
  if (next.length < recent.length) {
    const evicted = new Set(recent.slice(MAX).map((item) => pathKey(item.path)));
    for (const item of next) evicted.delete(pathKey(item.path));
    for (const key of evicted) dropProjectUse(key);
    saveProjectRailOrder(
      loadProjectRailOrder().filter((path) => !evicted.has(pathKey(path))),
    );
  }
  return next;
}

function replacePath(paths: string[], from: string, to: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const next = sameProjectPath(path, from) ? to : path;
    const key = pathKey(next);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out;
}

/** Replace a renamed project's path everywhere the project rail stores it. */
export function replaceProjectPath(from: string, to: string): RecentProject[] {
  const previous = normalize(from);
  const nextPath = normalize(to);
  if (sameProjectPath(previous, nextPath)) return loadRecents();

  const recents: RecentProject[] = [];
  const seen = new Set<string>();
  for (const item of loadRecents()) {
    const path = sameProjectPath(item.path, previous) ? nextPath : item.path;
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    recents.push({ ...item, path });
  }
  save(recents);
  moveProjectUse(previous, nextPath);
  saveProjectRailOrder(replacePath(loadProjectRailOrder(), previous, nextPath));
  savePinnedProjects(replacePath(loadPinnedProjects(), previous, nextPath));

  const archived = loadArchivedProjects();
  if (archived.some((item) => sameProjectPath(item.path, previous))) {
    const replaced: ArchivedProject[] = [];
    const archivedSeen = new Set<string>();
    for (const item of archived) {
      const path = sameProjectPath(item.path, previous) ? nextPath : item.path;
      const key = pathKey(path);
      if (archivedSeen.has(key)) continue;
      archivedSeen.add(key);
      replaced.push({ ...item, path });
    }
    saveArchived(replaced);
  }
  notifyProjectPathsChanged();
  return recents;
}

/** Rail projects, pins, groups, or their appearance changed in storage. */
export function notifyProjectPathsChanged(): void {
  if (typeof window !== "undefined") {
    dispatchStoreEvent(new Event(PROJECT_PATHS_CHANGED));
  }
}

export function subscribeProjectPathsChanged(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(PROJECT_PATHS_CHANGED, onChange);
  return () => window.removeEventListener(PROJECT_PATHS_CHANGED, onChange);
}

/** Drops a project's recent entry, last use, saved order slot, and pin. */
function dropFromRail(path: string): RecentProject[] {
  const normalized = normalize(path);
  const next = loadRecents().filter((item) => !sameProjectPath(item.path, normalized));
  save(next);
  dropProjectUse(normalized);
  saveProjectRailOrder(
    loadProjectRailOrder().filter((entry) => !sameProjectPath(entry, normalized)),
  );
  savePinnedProjects(
    loadPinnedProjects().filter((entry) => !sameProjectPath(entry, normalized)),
  );
  return next;
}

/** Removes a project from the rail and from the archive (Delete). */
export function forgetProject(path: string): RecentProject[] {
  dropArchived(path);
  return dropFromRail(path);
}

/** Removes a project from the rail and files it in the archive (Archive). */
export function archiveProject(path: string): RecentProject[] {
  const normalized = normalize(path);
  if (!looksLikeProject(normalized)) return loadRecents();
  const recents = dropFromRail(normalized);
  const rest = loadArchivedProjects().filter(
    (item) => !sameProjectPath(item.path, normalized),
  );
  saveArchived([{ path: normalized, archivedAt: Date.now() }, ...rest]);
  return recents;
}

export function loadArchivedProjects(): ArchivedProject[] {
  try {
    const raw = localStorage.getItem(ARCHIVED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ArchivedProject[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { path?: unknown; archivedAt?: unknown };
      if (typeof rec.path !== "string" || !rec.path) continue;
      const path = normalize(rec.path);
      const key = pathKey(path);
      if (seen.has(key) || !looksLikeProject(path)) continue;
      seen.add(key);
      const archivedAt =
        typeof rec.archivedAt === "number" && Number.isFinite(rec.archivedAt)
          ? rec.archivedAt
          : 0;
      out.push({ path, archivedAt });
    }
    return out;
  } catch {
    return [];
  }
}

export function subscribeArchivedProjects(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(ARCHIVED_CHANGED, onChange);
  return () => window.removeEventListener(ARCHIVED_CHANGED, onChange);
}

function saveArchived(next: ArchivedProject[]) {
  try {
    localStorage.setItem(ARCHIVED_KEY, JSON.stringify(next));
  } catch {
    // private mode / quota
  }
  if (typeof window !== "undefined") {
    dispatchStoreEvent(new Event(ARCHIVED_CHANGED));
  }
}

/** Keep the rail and archive consistent when another desktop archived or restored a project. */
export function replaceArchivedProjects(next: ArchivedProject[]) {
  const archived = new Set(next.map(item => pathKey(item.path)));
  const recents: RecentProject[] = [];
  const leaving: string[] = [];
  for (const item of loadRecents()) {
    if (archived.has(pathKey(item.path))) {
      leaving.push(item.path);
    } else {
      recents.push(item);
    }
  }
  const known = new Set(recents.map(item => pathKey(item.path)));
  const restored: string[] = [];
  for (const { path, archivedAt } of loadArchivedProjects()) {
    if (!archived.has(pathKey(path)) && !known.has(pathKey(path))) {
      recents.push({ path, openedAt: archivedAt });
      restored.push(path);
    }
  }
  save(recents);
  if (JSON.stringify(loadRecents()) !== JSON.stringify(recents)) {
    throw new Error("Could not save recent projects");
  }
  // Like Archive here: a project that comes back later counts as just added.
  for (const path of leaving) dropProjectUse(path);
  // Restored elsewhere: just added here too, not as old as its archive date.
  markProjectsUsed(restored);
  saveArchived(next);
  notifyProjectPathsChanged();
}

function dropArchived(path: string) {
  const normalized = normalize(path);
  const prev = loadArchivedProjects();
  const next = prev.filter((item) => !sameProjectPath(item.path, normalized));
  if (next.length === prev.length) return;
  saveArchived(next);
}

/** Most recently opened project, if any. Used to restore the folder on launch. */
export function lastProjectPath(): string | null {
  for (const item of loadRecents()) {
    if (looksLikeProject(item.path)) return item.path;
  }
  return null;
}

export type ProjectRailSections = {
  pinned: RecentProject[];
  projects: RecentProject[];
};

function readPathList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string" || !item) continue;
      const path = normalize(item);
      const normalized = pathKey(path);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(path);
    }
    return out;
  } catch {
    return [];
  }
}

function savePathList(key: string, paths: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(paths));
  } catch {
    // private mode / quota
  }
}

export function loadProjectRailOrder(): string[] {
  return readPathList(RAIL_ORDER_KEY);
}

/** Stable until a drag or a pin changes the rail's layout, even if recents stay put. */
export function projectRailOrderSnapshot(): string | null {
  try {
    const order = localStorage.getItem(RAIL_ORDER_KEY);
    const pinned = localStorage.getItem(RAIL_PINNED_KEY);
    return pinned ? `${order ?? ""}\n${pinned}` : order;
  } catch {
    return null;
  }
}

export function subscribeProjectRailOrder(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const unsubscribe = subscribeProjectPathsChanged(onChange);
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === RAIL_ORDER_KEY ||
      event.key === RAIL_PINNED_KEY ||
      event.key === null
    ) {
      onChange();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    unsubscribe();
    window.removeEventListener("storage", onStorage);
  };
}

export function saveProjectRailOrder(order: string[]) {
  savePathList(RAIL_ORDER_KEY, order.map(normalize));
  notifyProjectPathsChanged();
}

/** A mounted rail can still have pre-import recents. Only place new paths here.
 * Archive and Delete remove their own order entries and pins. */
export function placeNewRailProjects(paths: string[]): string[] {
  const stored = loadProjectRailOrder();
  const visible = new Map(paths.map((path) => [pathKey(path), path]));
  const next = stored.map((path) => {
    const key = pathKey(path);
    const current = visible.get(key);
    visible.delete(key);
    return current ?? path;
  });
  next.push(...visible.values());
  if (next.join("\0") !== stored.join("\0")) saveProjectRailOrder(next);
  return next;
}

export function loadPinnedProjects(): string[] {
  const paths = readPathList(RAIL_PINNED_KEY);
  setGitProjectFolders("pinned", paths);
  return paths;
}

export function savePinnedProjects(pinned: string[]) {
  setGitProjectFolders("pinned", pinned);
  savePathList(RAIL_PINNED_KEY, pinned.map(normalize));
  notifyProjectPathsChanged();
}

export function toggleProjectPin(path: string): void {
  const pinned = loadPinnedProjects();
  savePinnedProjects(
    pinned.some((item) => sameProjectPath(item, path))
      ? pinned.filter((item) => !sameProjectPath(item, path))
      : [...pinned, path],
  );
}

/** Every project path we still remember — rail, pins, saved order, archive. */
export function knownProjectPaths(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const paths = [
    ...loadRecents().map((item) => item.path),
    ...loadProjectRailOrder(),
    ...loadPinnedProjects(),
    ...loadArchivedProjects().map((item) => item.path),
  ];
  for (const path of paths) {
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalize(path));
  }
  return out;
}

/** All projects for the rail, keyed by normalized path. */
export function collectRailProjects(
  recents: RecentProject[],
  currentCwd: string,
  pinnedPaths: string[] = loadPinnedProjects(),
): Map<string, RecentProject> {
  const map = new Map<string, RecentProject>();
  for (const item of recents) {
    if (!looksLikeProject(item.path)) continue;
    const path = normalize(item.path);
    map.set(pathKey(path), { path, openedAt: item.openedAt });
  }
  if (currentCwd && looksLikeProject(currentCwd)) {
    const path = normalize(currentCwd);
    const key = pathKey(path);
    if (!map.has(key)) {
      map.set(key, { path, openedAt: Date.now() });
    }
  }
  // Older profiles may already have trimmed a pin out of recents.
  for (const path of pinnedPaths) {
    const key = pathKey(path);
    if (!map.has(key) && looksLikeProject(path)) {
      map.set(key, { path: normalize(path), openedAt: 0 });
    }
  }
  return map;
}

/** Append new projects to the saved order without moving existing entries. */
export function syncProjectRailOrder(
  order: string[],
  projects: Map<string, RecentProject>,
): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const path of order) {
    const key = pathKey(path);
    const project = projects.get(key);
    if (!project || seen.has(key)) continue;
    seen.add(key);
    next.push(project.path);
  }
  const newcomers = [...projects.entries()]
    .filter(([key]) => !seen.has(key))
    .sort(([, a], [, b]) => b.openedAt - a.openedAt)
    .map(([, project]) => project.path);
  return [...next, ...newcomers];
}

export function projectRailSections(
  recents: RecentProject[],
  currentCwd: string,
  order: string[],
  pinnedPaths: string[],
  use: ProjectUse | null = loadProjectRailSort() === "manual"
    ? null
    : loadProjectUse(),
): ProjectRailSections {
  const projects = collectRailProjects(recents, currentCwd, pinnedPaths);
  const syncedOrder = syncProjectRailOrder(order, projects);
  const pinnedSet = new Set(pinnedPaths.map(pathKey));
  const pinned: RecentProject[] = [];
  const unpinned: RecentProject[] = [];
  for (const path of syncedOrder) {
    const key = pathKey(path);
    const item = projects.get(key);
    if (!item) continue;
    if (pinnedSet.has(key)) pinned.push(item);
    else unpinned.push(item);
  }
  if (use !== null) {
    // Stable sort keeps the saved rail order for equal timestamps.
    const lastUsed = (item: RecentProject) =>
      use[pathKey(item.path)] ?? item.openedAt;
    unpinned.sort((a, b) => lastUsed(b) - lastUsed(a));
  }
  return { pinned, projects: unpinned };
}

/** Recents plus the current folder when it is a project not yet remembered. */
export function projectRailItems(
  recents: RecentProject[],
  currentCwd: string,
  use?: ProjectUse | null,
): RecentProject[] {
  const { pinned, projects: unpinned } = projectRailSections(
    recents,
    currentCwd,
    loadProjectRailOrder(),
    loadPinnedProjects(),
    use,
  );
  return [...pinned, ...unpinned];
}

/** True if this looks like a user project, not an app bundle or system root. */
/** Projects on another machine use `remote://<host id>/<host path>` keys. They
 * appear in the rail like any project, but are never folders on this computer. */
export const REMOTE_PROJECT_PREFIX = REMOTE_PATH_PREFIX;

export function isRemoteProjectPath(path: string): boolean {
  return slash(path).startsWith(REMOTE_PROJECT_PREFIX);
}

/** A project folder on this computer: safe to index, search, or run git and
 * terminals in. Use `looksLikeProject` where a remote project also counts. */
export function isLocalProject(path: string): boolean {
  return looksLikeProject(path) && !isRemoteProjectPath(path);
}

export function looksLikeProject(path: string): boolean {
  if (!path || path === "/" || path === "~") return false;
  const normalized = slash(path).replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(normalized) || normalized === "/") return false;
  // Home itself arrives expanded (`/Users/me`), so the `~` check above misses
  // it. Indexing it walks `~/Library`, which trips the OS consent prompt.
  if (prettyCwd(path) === "~") return false;
  if (path.includes(".app/") || path.includes(".app\\")) return false;
  return true;
}
