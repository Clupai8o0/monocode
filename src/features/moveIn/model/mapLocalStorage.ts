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
    parked: number;
    skipped: number;
    existing: number;
  };
};

const CREDENTIAL_KEY =
  /token|secret|password|cookie|api[-_]?key|credential/i;

const MERGE_KEYS = new Set([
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
  "monocode:mono-roster",
  "monocode.providerAccounts.v1",
]);

const PATH_ARRAY_MERGE_KEYS = new Set([
  "monocode.projectRailOrder",
  "monocode.projectRailPinned",
  "monocode.archivedProjects",
]);

const OBJECT_MERGE_CURRENT_WINS = new Set([
  "monocode.sessionFolders",
  "monocode.projectLocations",
  "monocode.projectSidebarTabs.v1",
  "monocode.providerAccountSelections.v1",
  "monocode.projectGroupAssignments",
]);

export const PARKED_FEATURES: Record<string, string> = {
  "monocode.fork.games.": "Games",
  "monocode:fork-code-": "LeetCode",
  "monocode.fork.peer": "Peers",
  "monocode.fork.idleCompact.": "Idle compact",
  "monocode.fork.taskPicks": "Task picks",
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
  if (key === "monocode.moveIn.v1") return "ours";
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

function mergeObjectCurrentWins(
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
  const keys = new Set([...Object.keys(oldObj), ...Object.keys(curObj)]);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in curObj) out[key] = curObj[key];
    else out[key] = oldObj[key];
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
  if (PATH_ARRAY_MERGE_KEYS.has(key)) {
    return mergePathArrays(oldRaw, curRaw);
  }
  if (key === "monocode.recentProjects") {
    return mergeRecentProjects(oldRaw, curRaw);
  }
  if (OBJECT_MERGE_CURRENT_WINS.has(key)) {
    return mergeObjectCurrentWins(oldRaw, curRaw);
  }
  if (key === "monocode.projectGroups") {
    return mergeProjectGroups(oldRaw, curRaw);
  }
  if (key === "monocode:mono-roster") {
    return mergeMonoRoster(oldRaw, curRaw);
  }
  if (key === "monocode.providerAccounts.v1") {
    return mergeProviderAccounts(oldRaw, curRaw);
  }
  return curRaw ?? oldRaw;
}

function countOldProjects(oldRaw: string): number {
  const parsed = tryParse(oldRaw);
  if (!Array.isArray(parsed)) return 0;
  const paths = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const path = (item as { path?: unknown }).path;
    if (typeof path === "string") paths.add(path);
  }
  return paths.size;
}

function countRailOrder(oldRaw: string): number {
  const parsed = tryParse(oldRaw);
  if (!Array.isArray(parsed)) return 0;
  return parsed.filter((x) => typeof x === "string").length;
}

function countSessionFolderProjects(oldRaw: string): number {
  const parsed = tryParse(oldRaw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return 0;
  return Object.keys(parsed as Record<string, unknown>).length;
}

function countMonos(oldRaw: string): number {
  const parsed = tryParse(oldRaw);
  if (!Array.isArray(parsed)) return 0;
  return parsed.length;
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
  if (key === "monocode.recentProjects") {
    counts.projects += countOldProjects(oldRaw);
  }
  if (key === "monocode.projectRailOrder") {
    counts.railOrder += countRailOrder(oldRaw);
  }
  if (key === "monocode.sessionFolders") {
    counts.sessionFolders += countSessionFolderProjects(oldRaw);
  }
  if (key === "monocode:mono-roster") {
    counts.monos += countMonos(oldRaw);
  }
  if (key === "monocode.providerAccounts.v1") {
    counts.accounts += countAccounts(oldRaw);
  }

  const merged = mergeKeyValue(key, oldRaw, current[key]);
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
    parked: 0,
    skipped: 0,
    existing: 0,
  };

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

    if (MERGE_KEYS.has(key)) {
      applyMergeWrite(key, value, current, writes, counts);
      continue;
    }

    if (isRebuildStorageKey(key)) {
      if (key in current) {
        counts.existing += 1;
        counts.settings += 1;
      } else {
        writes[key] = value;
        counts.settings += 1;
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

  return { writes, parked, skipped, counts };
}