import {
  LEGACY_AGENTS_KEY,
  LEGACY_PROFILES_KEY,
  legacyMonoRoster,
  PROJECT_AGENTS_KEY,
  PROJECT_AGENT_PROFILES_KEY,
  ROSTER_KEY,
} from "../../monos/model/mono";
import { STARTER_MONOS } from "../../monos/starters/allStarterMonos";
import { AUDITOR_MONO } from "../../monos/starters/auditorMono";
import { DOJO_MONO } from "../../monos/starters/dojoMono";
import { GRAFT_MONO } from "../../monos/starters/graftMono";
import { MONO_MAKER } from "../../monos/starters/makerMono";
import {
  COMBINED_SOULS_KEY,
  isOldStarterSeed,
  legacyStarter,
  MERGED_MONOS_KEY,
  READABLE_MONOS_KEY,
} from "../../monos/starters/readableMonos";
import { isRebuildStorageKey } from "./rebuildKeys";

export type MoveInSkip = { item: string; reason: string };

export type LocalStorageMapResult = {
  writes: Record<string, string>;
  parked: Record<string, string>;
  skipped: MoveInSkip[];
  counts: {
    projects: number;
    railOrder: number;
    sessionFolders: number;
    monos: number;
    accounts: number;
    settings: number;
    /** Entries (not keys) that are new here, per kind. */
    projectsNew: number;
    railOrderNew: number;
    sessionFoldersNew: number;
    monosNew: number;
    settingsNew: number;
    parked: number;
    skipped: number;
    existing: number;
  };
};

const CREDENTIAL_KEY =
  /token|secret|password|cookie|api[-_]?key|credential/i;

// Collections have their own import counts. Other known keys count as settings.
const COLLECTION_KEYS = new Set([
  "monocode.projectRailOrder",
  "monocode.projectRailPinned",
  "monocode.archivedProjects",
  "monocode.recentProjects",
  "monocode.sessionFolders",
  "monocode.projectLocations",
  "monocode.projectSidebarTabs.v1",
  "monocode.providerAccountSelections.v1",
  "monocode.projectGroups",
  "monocode.projectGroupAssignments",
  ROSTER_KEY,
  "monocode.providerAccounts.v1",
]);

const PATH_ARRAY_MERGE_KEYS = new Set([
  "monocode.projectRailOrder",
  "monocode.projectRailPinned",
  "monocode.archivedProjects",
]);

/** Per-Mono lists: local and imported entries are joined, local first. */
const MONO_LIST_MERGE_KEYS = new Set([
  "monocode:mono-past-chats",
  "monocode.fork.monoPastConversations",
  "monocode:mono-worker-ids",
]);

function mergeMonoList(old: unknown, current: unknown): unknown {
  if (!Array.isArray(old)) return current ?? old;
  if (!Array.isArray(current)) return old;
  const keyOf = (item: unknown) =>
    isRecord(item) && typeof item.id === "string" ? item.id : JSON.stringify(item);
  const seen = new Set(current.map(keyOf));
  return [...current, ...old.filter((item) => !seen.has(keyOf(item)))];
}

const OBJECT_MERGE_CURRENT_WINS = new Set([
  "monocode.projectLocations",
  "monocode.projectSidebarTabs.v1",
  "monocode.projectGroupAssignments",
  "monocode.remote-projects.v2",
  "monocode.projectProviderSettings.v1",
]);

export const PARKED_FEATURES: Record<string, string> = {
  "monocode.fork.games.": "Games",
  "monocode:fork-code-": "LeetCode",
  "monocode.fork.peer": "Peers",
  "monocode.fork.idleCompact.": "Idle compact",
  "monocode.fork.sessionRefs": "Session refs",
  "monocode.notificationHistory.v1.": "Notification history",
  "monocode.fork.machine": "Machines",
  "monocode.fork.stylist": "Stylist",
  "monocode.fork.sidebar.": "Sidebar sizes",
  "monocode.fork.projectHome.": "Project home links",
};

const PARKED_PREFIXES = Object.entries(PARKED_FEATURES).sort(
  (a, b) => b[0].length - a[0].length,
);

function skipReasonNotImported(key: string): string | null {
  if (key.startsWith("monocode.usageSnapshot.v1:")) {
    return "usage cache, refreshes on its own";
  }
  if (key.startsWith("monocode.usageEpoch.v1:")) {
    return "usage cache, refreshes on its own";
  }
  if (key === "monocode.remote-tabs.v2") return "runtime state";
  if (key === "monocode.remote-pending-worktrees.v1") return "runtime state";
  if (key.startsWith("monocode.smoke")) return "test-only";
  if (key === "monocode.moveIn.v1" || key === READABLE_MONOS_KEY ||
      key === MERGED_MONOS_KEY || key === COMBINED_SOULS_KEY) return "ours";
  return null;
}

function tryParse(raw: string): unknown | undefined {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function mergePathArrays(oldRaw: string, curRaw: string | undefined): string {
  const oldParsed = tryParse(oldRaw);
  const curParsed = curRaw === undefined ? undefined : tryParse(curRaw);
  if (oldParsed === undefined || curParsed === undefined) {
    return curRaw ?? oldRaw;
  }
  if (!Array.isArray(oldParsed) || !Array.isArray(curParsed)) {
    return curRaw ?? oldRaw;
  }
  // Items are paths, or objects with a path (archived projects carry
  // {path, archivedAt}). The old order leads.
  const pathOf = (item: unknown): string | undefined => {
    if (typeof item === "string") return item;
    if (item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string") {
      return (item as { path: string }).path;
    }
    return undefined;
  };
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const item of [...oldParsed, ...curParsed]) {
    const path = pathOf(item);
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    out.push(item);
  }
  return JSON.stringify(out);
}

type RecentEntry = { path: string; openedAt: number };

function mergeRecentProjects(oldRaw: string, curRaw: string | undefined): string {
  const oldParsed = tryParse(oldRaw);
  const curParsed = curRaw === undefined ? undefined : tryParse(curRaw);
  if (oldParsed === undefined || curParsed === undefined) {
    return curRaw ?? oldRaw;
  }
  if (!Array.isArray(oldParsed) || !Array.isArray(curParsed)) {
    return curRaw ?? oldRaw;
  }
  const byPath = new Map<string, RecentEntry>();
  const ingest = (list: unknown[]) => {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const row = item as { path?: unknown; openedAt?: unknown };
      if (typeof row.path !== "string") continue;
      const openedAt =
        typeof row.openedAt === "number" && Number.isFinite(row.openedAt)
          ? row.openedAt
          : 0;
      const existing = byPath.get(row.path);
      if (!existing || openedAt > existing.openedAt) {
        byPath.set(row.path, { path: row.path, openedAt });
      }
    }
  };
  ingest(oldParsed);
  ingest(curParsed);
  const merged = [...byPath.values()].sort((a, b) => b.openedAt - a.openedAt);
  return JSON.stringify(merged);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function mergeSelections(old: unknown, current: unknown): unknown {
  if (current === undefined) return old;
  return isRecord(old) && isRecord(current) ? { ...old, ...current } : current;
}

function mergeObjectCurrentWins(
  oldRaw: string,
  curRaw: string | undefined,
  mergeEntry?: (old: unknown, current: unknown) => unknown,
): string {
  const oldParsed = tryParse(oldRaw);
  const curParsed = curRaw === undefined ? (mergeEntry ? {} : undefined) : tryParse(curRaw);
  if (!isRecord(oldParsed) || !isRecord(curParsed)) {
    return curRaw ?? oldRaw;
  }
  const out: Record<string, unknown> = Object.assign(
    Object.create(null),
    curParsed,
  );
  for (const [key, value] of Object.entries(oldParsed)) {
    if (mergeEntry) {
      out[key] = mergeEntry(value, out[key]);
    } else if (!(key in out)) {
      out[key] = value;
    }
  }
  return JSON.stringify(out);
}

function mergeProjectGroups(oldRaw: string, curRaw: string | undefined): string {
  const oldParsed = tryParse(oldRaw);
  const curParsed = curRaw === undefined ? undefined : tryParse(curRaw);
  if (oldParsed === undefined || curParsed === undefined) {
    return curRaw ?? oldRaw;
  }
  if (Array.isArray(oldParsed) && Array.isArray(curParsed)) {
    return mergeArrayById(oldParsed, curParsed);
  }
  if (
    oldParsed &&
    typeof oldParsed === "object" &&
    !Array.isArray(oldParsed) &&
    curParsed &&
    typeof curParsed === "object" &&
    !Array.isArray(curParsed)
  ) {
    return mergeObjectCurrentWins(oldRaw, curRaw);
  }
  return curRaw ?? oldRaw;
}

function mergeArrayById(oldArr: unknown[], curArr: unknown[]): string {
  const byId = new Map<string, unknown>();
  const order: string[] = [];
  const add = (list: unknown[], fromOld: boolean) => {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const id = (item as { id?: unknown }).id;
      if (typeof id !== "string" || !id) continue;
      if (!byId.has(id) && fromOld) order.push(id);
      byId.set(id, item);
    }
  };
  add(oldArr, true);
  add(curArr, false);
  for (const item of curArr) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id !== "string" || !id) continue;
    if (!order.includes(id)) order.push(id);
  }
  const merged = order.map((id) => byId.get(id)).filter(Boolean);
  return JSON.stringify(merged);
}

function mergeMonoRoster(oldRaw: string, curRaw: string | undefined): string {
  const oldParsed = tryParse(oldRaw);
  const curParsed = curRaw === undefined ? undefined : tryParse(curRaw);
  if (oldParsed === undefined || curParsed === undefined) {
    return curRaw ?? oldRaw;
  }
  if (!Array.isArray(oldParsed) || !Array.isArray(curParsed)) {
    return curRaw ?? oldRaw;
  }
  return mergeArrayById(oldParsed, curParsed);
}

// Launch seeds the roster before move-in. A legacy marker without a roster
// entry means the user deleted that starter, so retire its fresh copy too.
function reconcileStarterMonos(
  old: Record<string, string>,
  current: Record<string, string>,
  writes: Record<string, string>,
): void {
  const roster = tryParse(writes[ROSTER_KEY] ?? current[ROSTER_KEY] ?? "[]");
  const source = tryParse(old[ROSTER_KEY] ?? "[]");
  if (!Array.isArray(roster) || !roster.length || !Array.isArray(source)) return;
  const backgrounds = tryParse(current["monocode:project-chat-backgrounds"] ?? "{}");
  const past = tryParse(
    current["monocode:mono-past-chats"] ?? current["monocode.fork.monoPastConversations"] ?? "{}",
  );
  const before = roster.length;
  const retired = tryParse(current[MERGED_MONOS_KEY] ?? "[]");
  // The destination may still have untouched copies from the seven-starter release.
  for (const spec of [...STARTER_MONOS, AUDITOR_MONO, DOJO_MONO, GRAFT_MONO, MONO_MAKER]) {
    const legacy = spec.legacyKey && old[spec.legacyKey];
    const incoming = legacy || old[spec.key];
    if (!incoming) continue;
    const prior = spec.legacyKey && current[spec.legacyKey];
    const existing = tryParse(prior || current[spec.key] || "");
    if (isRecord(existing) && Array.isArray(retired) && retired.includes(existing.id)) {
      // A later import can bring a different copy of a starter we already merged.
      const next = tryParse(incoming);
      if (isRecord(next) && typeof next.id === "string" && source.some((m) => m?.id === next.id)) {
        writes[spec.key] = incoming;
        if (spec.legacyKey && prior) writes[spec.legacyKey] = incoming;
      }
      continue;
    }
    const marker = tryParse(prior || incoming);
    const seed = tryParse(current[spec.key] ?? "");
    if (!isRecord(marker) || typeof marker.id !== "string" || !marker.id) continue;
    if (!isRecord(seed) || typeof seed.id !== "string" || seed.id === marker.id) continue;
    const id = seed.id;
    if (source.some((m) => m?.id === id)) continue;
    if (isRecord(backgrounds) && `mono:${id}` in backgrounds) continue;
    if (isRecord(past) && id in past) continue;
    const index = roster.findIndex((m) => m?.id === id);
    const mono = roster[index];
    if (!mono || !Array.isArray(mono.projects) || mono.projects.length !== 0) continue;
    // Only the fields written by ensureStarterMono, before or after the rename.
    const fresh = Object.keys(mono).length === 7 && mono.job === spec.job &&
      mono.name === spec.name && mono.mascot === spec.mascot &&
      mono.color === spec.color && mono.instructions === spec.soul;
    if (!fresh && !isOldStarterSeed(mono, spec)) continue;
    roster.splice(index, 1);
    writes[spec.key] = JSON.stringify({ id: marker.id });
  }
  if (roster.length !== before) writes[ROSTER_KEY] = JSON.stringify(roster);
}

// A project had one Mono. Keep its ID stable across preview, import and retries,
// even after the app has adopted its folder and cleared legacyProject.
function legacyMonoId(project: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(project)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `legacy-${hash.toString(16)}`;
}

function convertLegacyMonos(
  old: Record<string, string>,
  current: Record<string, string>,
  parked: Record<string, string>,
): Record<string, string> {
  if (
    old[PROJECT_AGENTS_KEY] === undefined &&
    old[PROJECT_AGENT_PROFILES_KEY] === undefined &&
    old[LEGACY_AGENTS_KEY] === undefined &&
    old[LEGACY_PROFILES_KEY] === undefined
  ) {
    return old;
  }
  const next = { ...old };
  const source = tryParse(old[ROSTER_KEY] ?? "[]");
  const here = tryParse(current[ROSTER_KEY] ?? "[]");
  function legacyMap(
    key: string,
    valid: (value: unknown) => boolean,
  ): Record<string, unknown> {
    if (old[key] === undefined) return {};
    delete next[key];
    const parsed = tryParse(old[key]);
    if (!isRecord(parsed) || !Array.isArray(source) || !Array.isArray(here)) {
      parked[key] = old[key];
      return {};
    }
    const entries = Object.entries(parsed);
    const usable = entries.filter(
      ([project, value]) => project.trim() && valid(value),
    );
    if (usable.length !== entries.length) parked[key] = old[key];
    return Object.fromEntries(usable);
  }
  const validSession = (value: unknown) => typeof value === "string" && !!value.trim();
  const agents = {
    ...legacyMap(PROJECT_AGENTS_KEY, validSession),
    ...legacyMap(LEGACY_AGENTS_KEY, validSession),
  };
  const profiles = {
    ...legacyMap(PROJECT_AGENT_PROFILES_KEY, isRecord),
    ...legacyMap(LEGACY_PROFILES_KEY, isRecord),
  };
  if (!Array.isArray(source) || !Array.isArray(here)) return next;

  function appearance(key: string): Record<string, string> {
    const parsed = tryParse(old[`monocode:tab-group:${key}`] ?? "{}");
    if (!isRecord(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  }
  const colors = Object.fromEntries(
    Object.entries(appearance("colors")).map(([project, color]) => [
      project,
      Number.parseInt(color, 10),
    ]),
  );
  const known = [...here, ...source].filter(isRecord);
  const converted = legacyMonoRoster(
    agents,
    profiles,
    {
      mascots: appearance("mascots"),
      colors,
      customColors: appearance("custom-colors"),
    },
    (project, sessionId) => {
      const existing = known.find(
        (mono) =>
          mono.legacyProject === project ||
          (sessionId && mono.sessionId === sessionId),
      );
      return typeof existing?.id === "string"
        ? existing.id
        : legacyMonoId(project);
    },
  );
  if (converted.length) next[ROSTER_KEY] = mergeArrayById(converted, source);
  return next;
}

function mergeProviderAccounts(
  oldRaw: string,
  curRaw: string | undefined,
): string {
  const oldParsed = tryParse(oldRaw);
  const curParsed = curRaw === undefined ? undefined : tryParse(curRaw);
  if (oldParsed === undefined || curParsed === undefined) {
    return curRaw ?? oldRaw;
  }
  if (
    !oldParsed ||
    typeof oldParsed !== "object" ||
    Array.isArray(oldParsed) ||
    !curParsed ||
    typeof curParsed !== "object" ||
    Array.isArray(curParsed)
  ) {
    return curRaw ?? oldRaw;
  }
  const oldObj = oldParsed as Record<string, unknown>;
  const curObj = curParsed as Record<string, unknown>;
  const providers = new Set([
    ...Object.keys(oldObj),
    ...Object.keys(curObj),
  ]);
  const out: Record<string, unknown> = {};
  for (const provider of providers) {
    const oldList = oldObj[provider];
    const curList = curObj[provider];
    if (!Array.isArray(oldList) && !Array.isArray(curList)) {
      if (Array.isArray(curList)) out[provider] = curList;
      else if (Array.isArray(oldList)) out[provider] = oldList;
      continue;
    }
    const oldArr = Array.isArray(oldList) ? oldList : [];
    const curArr = Array.isArray(curList) ? curList : [];
    out[provider] = JSON.parse(mergeArrayById(oldArr, curArr));
  }
  return JSON.stringify(out);
}

function mergeKeyValue(key: string, oldRaw: string, curRaw?: string): string {
  if (key === "monocode:mono-past-chat-ids" || key === "monocode.starterHabits.v1") {
    const old = tryParse(oldRaw);
    const here = tryParse(curRaw ?? "[]");
    if (Array.isArray(old) && Array.isArray(here))
      return JSON.stringify([...new Set([...here, ...old])]);
  }
  if (PATH_ARRAY_MERGE_KEYS.has(key)) {
    return mergePathArrays(oldRaw, curRaw);
  }
  if (key === "monocode.recentProjects") {
    return mergeRecentProjects(oldRaw, curRaw);
  }
  if (
    key === "monocode.providerAccountSelections.v1" ||
    key === "monocode.taskPicks"
  ) {
    return mergeObjectCurrentWins(oldRaw, curRaw, mergeSelections);
  }
  if (key === "monocode.sessionFolders") {
    return mergeObjectCurrentWins(oldRaw, curRaw, mergeFolders);
  }
  if (MONO_LIST_MERGE_KEYS.has(key)) {
    return mergeObjectCurrentWins(oldRaw, curRaw, mergeMonoList);
  }
  if (OBJECT_MERGE_CURRENT_WINS.has(key)) {
    return mergeObjectCurrentWins(oldRaw, curRaw);
  }
  if (key === "monocode.projectGroups") {
    return mergeProjectGroups(oldRaw, curRaw);
  }
  if (key === ROSTER_KEY) {
    return mergeMonoRoster(oldRaw, curRaw);
  }
  if (key === "monocode.providerAccounts.v1") {
    return mergeProviderAccounts(oldRaw, curRaw);
  }
  return curRaw ?? oldRaw;
}

function oldProjectPaths(raw: string | undefined): string[] {
  const parsed = raw === undefined ? undefined : tryParse(raw);
  if (!Array.isArray(parsed)) return [];
  const paths = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const path = (item as { path?: unknown }).path;
    if (typeof path === "string") paths.add(path);
  }
  return [...paths];
}

function oldRailOrder(raw: string | undefined): string[] {
  const parsed = raw === undefined ? undefined : tryParse(raw);
  if (!Array.isArray(parsed)) return [];
  return [...new Set(parsed.filter((x): x is string => typeof x === "string"))];
}

function foldersById(folders: unknown): Map<string, Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>();
  if (!Array.isArray(folders)) return byId;
  for (const folder of folders) {
    if (isRecord(folder) && typeof folder.id === "string" && folder.id) {
      byId.set(folder.id, folder);
    }
  }
  return byId;
}

function mergeFolders(old: unknown, current: unknown): unknown[] {
  const merged = foldersById(current);
  for (const [id, folder] of foldersById(old)) {
    if (!merged.has(id)) merged.set(id, folder);
  }
  // Current folders come first, so reimport cannot move a session back.
  const seen = new Set<string>();
  return [...merged.values()].flatMap((folder) => {
    if (!Array.isArray(folder.sessionIds)) return [folder];
    const sessionIds = folder.sessionIds.filter((id) => {
      if (typeof id !== "string" || !id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    return sessionIds.length ? [{ ...folder, sessionIds }] : [];
  });
}

function sessionFolderKeys(raw: string | undefined): string[] {
  const parsed = raw === undefined ? undefined : tryParse(raw);
  if (!isRecord(parsed)) return [];
  return Object.entries(parsed).flatMap(([project, folders]) =>
    Array.from(foldersById(folders).keys(), (id) => JSON.stringify([project, id])),
  );
}

function monoIds(raw: string | undefined): string[] {
  const parsed = raw === undefined ? undefined : tryParse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item, index) => {
    const id = (item as { id?: unknown } | null)?.id;
    return typeof id === "string" ? id : `#${index}`;
  });
}

function countAccounts(oldRaw: string): number {
  const parsed = tryParse(oldRaw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return 0;
  let total = 0;
  for (const value of Object.values(parsed as Record<string, unknown>)) {
    if (Array.isArray(value)) total += value.length;
  }
  return total;
}

function applyMergeWrite(
  key: string,
  oldRaw: string,
  current: Record<string, string>,
  writes: Record<string, string>,
  counts: LocalStorageMapResult["counts"],
): void {
  const curRaw = current[key];
  const merged = mergeKeyValue(key, oldRaw, curRaw);
  if (key === "monocode.recentProjects") {
    const old = oldProjectPaths(oldRaw);
    const have = new Set(oldProjectPaths(curRaw));
    counts.projects += old.length;
    counts.projectsNew += old.filter((path) => !have.has(path)).length;
  }
  if (key === "monocode.projectRailOrder") {
    const old = oldRailOrder(oldRaw);
    const have = new Set(oldRailOrder(curRaw));
    counts.railOrder += old.length;
    counts.railOrderNew += old.filter((path) => !have.has(path)).length;
  }
  if (key === "monocode.sessionFolders") {
    const old = sessionFolderKeys(oldRaw);
    const have = new Set(sessionFolderKeys(curRaw));
    counts.sessionFolders += old.length;
    counts.sessionFoldersNew += sessionFolderKeys(merged).filter((k) => !have.has(k)).length;
  }
  if (key === ROSTER_KEY) {
    const old = monoIds(oldRaw);
    const have = new Set(monoIds(curRaw));
    counts.monos += old.length;
    counts.monosNew += old.filter((id) => !have.has(id)).length;
  }
  if (key === "monocode.providerAccounts.v1") {
    counts.accounts += countAccounts(oldRaw);
  }

  const currentVal = current[key];
  if (currentVal !== undefined && merged === currentVal) {
    counts.existing += 1;
    return;
  }
  if (merged !== currentVal) {
    writes[key] = merged;
  }
}

function parkedFeatureForKey(key: string): string {
  for (const [prefix, name] of PARKED_PREFIXES) {
    if (key.startsWith(prefix)) return name;
  }
  return "Other old settings";
}

export function parkedSummary(
  parked: Record<string, string>,
): { feature: string; keys: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const key of Object.keys(parked).sort()) {
    const feature = parkedFeatureForKey(key);
    const list = groups.get(feature) ?? [];
    list.push(key);
    groups.set(feature, list);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([feature, keys]) => ({ feature, keys }));
}

export function mapLocalStorage(
  old: Record<string, string>,
  current: Record<string, string>,
): LocalStorageMapResult {
  const writes: Record<string, string> = {};
  const parked: Record<string, string> = {};
  const skipped: MoveInSkip[] = [];
  const counts: LocalStorageMapResult["counts"] = {
    projects: 0,
    railOrder: 0,
    sessionFolders: 0,
    monos: 0,
    accounts: 0,
    settings: 0,
    projectsNew: 0,
    railOrderNew: 0,
    sessionFoldersNew: 0,
    monosNew: 0,
    settingsNew: 0,
    parked: 0,
    skipped: 0,
    existing: 0,
  };

  old = { ...convertLegacyMonos(old, current, parked) };
  // A second import must not put retired Monos (and their schedules) back on the rail.
  const retired = tryParse(current[MERGED_MONOS_KEY] ?? "[]");
  const source = tryParse(old[ROSTER_KEY] ?? "[]");
  if (Array.isArray(source) && source.length) {
    if (Array.isArray(retired) && retired.length)
      old[ROSTER_KEY] = JSON.stringify(source.filter((mono) => !retired.includes(mono?.id)));
    for (const mono of source) {
      if (!isRecord(mono) || typeof mono.id !== "string") continue;
      const spec = legacyStarter(mono);
      if (!spec || ![GRAFT_MONO, AUDITOR_MONO, DOJO_MONO, MONO_MAKER].includes(spec)) continue;
      if (old[spec.key] || (spec.legacyKey && old[spec.legacyKey])) continue;
      old[spec.key] = JSON.stringify({ id: mono.id });
    }
  }
  // After the first local chat the app reads only the current history key.
  const past = "monocode:mono-past-chats";
  const legacyPast = "monocode.fork.monoPastConversations";
  if (old[legacyPast] && !old[past] && current[past]) old[past] = old[legacyPast];
  if (old[past] && !current[past] && current[legacyPast])
    old[past] = mergeObjectCurrentWins(old[past], current[legacyPast]);
  counts.parked = Object.keys(parked).length;
  const legacyPicks = old["monocode.fork.taskPicks"];
  if (legacyPicks !== undefined) {
    old = {
      ...old,
      "monocode.taskPicks": mergeObjectCurrentWins(
        legacyPicks,
        old["monocode.taskPicks"],
        mergeSelections,
      ),
    };
    delete old["monocode.fork.taskPicks"];
  }

  for (const key of Object.keys(old).sort()) {
    const value = old[key];

    if (CREDENTIAL_KEY.test(key)) {
      skipped.push({ item: key, reason: "may hold a credential" });
      counts.skipped += 1;
      continue;
    }

    const notImported = skipReasonNotImported(key);
    if (notImported) {
      skipped.push({ item: key, reason: notImported });
      counts.skipped += 1;
      continue;
    }

    if (COLLECTION_KEYS.has(key)) {
      applyMergeWrite(key, value, current, writes, counts);
      continue;
    }

    if (isRebuildStorageKey(key)) {
      const merged = mergeKeyValue(key, value, current[key]);
      counts.settings += 1;
      if (merged === current[key]) {
        counts.existing += 1;
      } else {
        writes[key] = merged;
        counts.settingsNew += 1;
      }
      continue;
    }

    if (key.startsWith("monocode")) {
      parked[key] = value;
      counts.parked += 1;
      continue;
    }

    skipped.push({ item: key, reason: "not MonoCode's" });
    counts.skipped += 1;
  }

  reconcileStarterMonos(old, current, writes);
  return { writes, parked, skipped, counts };
}
