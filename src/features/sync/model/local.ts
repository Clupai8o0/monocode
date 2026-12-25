import { invoke } from "@tauri-apps/api/core";
import { pathKey, projectName } from "../../../shared/lib/paths";
import { batchStorageWrites } from "../../../shared/lib/storageBatch";
import { listMonos, saveRoster, ROSTER_KEY, type Mono } from "../../monos/model/mono";
import { defaultSoul, readAgentFile, saveMonoFile } from "../../monos/model/monoFiles";
import { STARTER_MONOS } from "../../monos/starters/allStarterMonos";
import { starterMonoId } from "../../monos/starters/starterMono";
import {
  knownProjectPaths, loadArchivedProjects, loadPinnedProjects, loadProjectRailOrder,
  notifyProjectPathsChanged, replaceArchivedProjects, savePinnedProjects, saveProjectRailOrder,
} from "../../projects/model/recents";
import {
  loadProjectGroups, loadProjectGroupAssignments, saveProjectGroups, saveProjectGroupAssignments,
  type ProjectGroup,
} from "../../projects/model/projectGroups";
import { applySettings, changedSettings, readSettings, restoreSettings, settingKeys } from "./settings";
import { isClientPath, portablePath, projectIndex, type ProjectIndex } from "./projectKeys";
import type { Sections, PortableMono } from "./profile";

const projectKeys = [
  "monocode.projectRailOrder", "monocode.projectRailPinned", "monocode.archivedProjects",
  "monocode.projectGroups", "monocode.projectGroupAssignments",
];

export const watchedKeys = [ROSTER_KEY, ...projectKeys, ...settingKeys];

export function storageSnapshot() {
  return JSON.stringify(watchedKeys.map(key => localStorage.getItem(key)));
}

function projectPaths() {
  return [...new Set([
    ...knownProjectPaths(), ...listMonos().flatMap(mono =>
      mono.legacyProject ? [...mono.projects, mono.legacyProject] : mono.projects),
    ...Object.keys(loadProjectGroupAssignments()),
  ])];
}

function mapPaths(index: ProjectIndex, paths: string[]) {
  return [...new Set(paths.flatMap(path => index.keys.get(pathKey(path)) ?? []))];
}

// A mixed group or Mono can mention a private folder in its free text even
// after the corresponding path was removed. Never send such a profile.
export function checkClientNames(local: Local, sections: Sections) {
  const text = [
    local.device, ...Object.values(sections.souls),
    ...Object.entries(sections.monos).flatMap(([id, mono]) =>
      [id, mono.name, mono.color, mono.mascot, ...mono.projects]),
    ...Object.entries(sections.projects).flatMap(([key, entry]) =>
      [key, entry.groupId, entry.group?.name, entry.group?.mascot]),
  ].join("\n");
  for (const path of local.clients) {
    const name = projectName(path).replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    if (new RegExp("(?:^|[\\W_])" + name + "(?:$|[\\W_])", "i").test(text)) {
      throw new Error("Unsafe sync profile");
    }
  }
}

function visibleGroups(index: ProjectIndex) {
  const assignments = Object.entries(loadProjectGroupAssignments());
  const localOnly = new Set(assignments.filter(([path]) => !index.keys.has(pathKey(path))).map(([, id]) => id));
  for (const [path, id] of assignments) {
    if (index.keys.has(pathKey(path))) localOnly.delete(id);
  }
  return loadProjectGroups().filter(group => !localOnly.has(group.id));
}

function projects(index: ProjectIndex): Sections["projects"] {
  const result: Sections["projects"] = {};
  const entry = (key: string) => result[key] ??= {};
  mapPaths(index, loadProjectRailOrder()).forEach((key, i) => { entry(key).order = i; });
  for (const key of mapPaths(index, loadPinnedProjects())) entry(key).pinned = true;
  for (const { path, archivedAt } of loadArchivedProjects()) {
    const key = index.keys.get(pathKey(path));
    if (key) entry(key).archivedAt = archivedAt;
  }
  for (const [path, groupId] of Object.entries(loadProjectGroupAssignments())) {
    const key = index.keys.get(pathKey(path));
    if (key) entry(key).groupId = groupId;
  }
  for (const group of visibleGroups(index)) result["group:" + group.id] = { group };
  return result;
}

// Starter helpers are seeded once per installation with different UUIDs.
// Use a common profile ID but keep each desktop's folder and conversation.
function monoIds() {
  const toLocal = new Map<string, string>();
  const toProfile = new Map<string, string>();
  for (const spec of STARTER_MONOS) {
    const local = starterMonoId(spec);
    if (!local) continue;
    const id = spec.key.replace("monocode.starter.", "starter-");
    toLocal.set(id, local);
    toProfile.set(local, id);
  }
  return {
    local: (id: string) => toLocal.get(id) ?? id,
    profile: (id: string) => toProfile.get(id) ?? id,
  };
}

type Ids = ReturnType<typeof monoIds>;

function portableMonos(index: ProjectIndex, ids: Ids): Sections["monos"] {
  const entries: [string, PortableMono][] = [];
  for (const mono of listMonos()) {
    const projects = mapPaths(index, mono.projects);
    if (mono.projects.length && !projects.length) continue;
    if (mono.legacyProject && index.client(mono.legacyProject)) continue;
    const { name, mascot, color, showStartedSessionsInSidebar, useSidebarFolders } = mono;
    entries.push([ids.profile(mono.id), { name, mascot, color, projects, showStartedSessionsInSidebar, useSidebarFolders }]);
  }
  return Object.fromEntries(entries);
}

function projectSections(index: ProjectIndex, ids: Ids, souls: Sections["souls"]): Sections {
  return { monos: portableMonos(index, ids), souls, projects: projects(index), settings: readSettings() };
}

type SoulFile = Awaited<ReturnType<typeof readAgentFile>>;

export async function readLocal() {
  const allPaths = projectPaths();
  const paths = allPaths.filter(portablePath);
  const snapshot = storageSnapshot();
  const [device, origins, aliases] = await invoke<[string, Record<string, string | null>, Record<string, string>]>(
    "sync_project_origins", { paths },
  );
  // Rust serializes a HashMap. Preserve local ordering across repeated reads
  // when several checkouts share an origin.
  const index = projectIndex(Object.fromEntries(paths
    .filter(path => Object.prototype.hasOwnProperty.call(origins, path))
    .map(path => [path, origins[path]])), aliases);
  const clients = [...allPaths.filter(isClientPath), ...Object.keys(aliases), ...Object.values(aliases)];
  const ids = monoIds();
  const sections = projectSections(index, ids, {});
  const localOnly = new Map<string, "client" | "unavailable">();
  for (const mono of listMonos()) {
    const id = ids.profile(mono.id);
    if (sections.monos[id]) continue;
    const privateLinks = mono.projects.length && mono.projects.every(index.client);
    localOnly.set(id, privateLinks ? "client" : "unavailable");
  }
  const files = new Map<string, SoulFile>();
  for (const id of Object.keys(sections.monos)) {
    const file = await readAgentFile(ids.local(id), "SOUL.md");
    files.set(id, file);
    if (file.text != null) sections.souls[id] = file.text;
  }
  return { device, sections, index, files, snapshot, ids, localOnly, clients };
}

type Local = Awaited<ReturnType<typeof readLocal>>;

/** Defaults seeded before the first pull aren't user edits. */
export function firstSync(local: Local, hub: Sections): Sections {
  const monos = { ...local.sections.monos };
  const souls = { ...local.sections.souls };
  for (const spec of STARTER_MONOS) {
    const id = spec.key.replace("monocode.starter.", "starter-");
    const mono = monos[id];
    if (!mono || !hub.monos[id]) continue;
    if (mono.name === spec.name && mono.mascot === spec.mascot && mono.color === spec.color
      && !mono.projects.length && !mono.showStartedSessionsInSidebar && !mono.useSidebarFolders) {
      delete monos[id];
    }
    if (hub.souls[id] != null && souls[id] === defaultSoul(spec.soul)) delete souls[id];
  }
  return { ...local.sections, monos, souls };
}

function applyMonos(next: Sections["monos"], local: Local) {
  const current = new Map(listMonos().map(mono => [local.ids.profile(mono.id), mono]));
  const roster: Mono[] = [];
  for (const [id, mono] of Object.entries(next)) {
    const previous = current.get(id);
    if (previous && !local.sections.monos[id]) continue;
    const excluded = previous?.projects.filter(path => !local.index.keys.has(pathKey(path))) ?? [];
    roster.push({
      id: local.ids.local(id), sessionId: previous?.sessionId,
      // Not synced yet, so this Mac keeps its own.
      name: mono.name, job: previous?.job, asks: previous?.asks, mascot: mono.mascot, color: mono.color,
      projects: [...mono.projects.flatMap(key => local.index.paths.get(key) ?? []), ...excluded],
      showStartedSessionsInSidebar: mono.showStartedSessionsInSidebar,
      useSidebarFolders: mono.useSidebarFolders,
      instructions: previous?.instructions, legacyProject: previous?.legacyProject,
    });
    current.delete(id);
  }
  for (const [id, mono] of current) {
    if (local.localOnly.has(id)) roster.push(mono);
  }
  if (JSON.stringify(listMonos()) !== JSON.stringify(roster) && !saveRoster(roster)) {
    throw new Error("Could not save the Mono roster");
  }
}

function applyProjects(next: Sections["projects"], local: Local) {
  const { index } = local;
  const excluded = (path: string) => !index.keys.has(pathKey(path));
  const order: { path: string; rank: number }[] = [];
  const pinned = loadPinnedProjects().filter(excluded);
  const archived = loadArchivedProjects().filter(item => excluded(item.path));
  const assignments = Object.fromEntries(Object.entries(loadProjectGroupAssignments())
    .filter(([path]) => excluded(path)));
  const groups = new Map<string, ProjectGroup>();
  for (const [key, entry] of Object.entries(next)) {
    if (entry.group) groups.set(entry.group.id, entry.group);
    for (const path of index.paths.get(key) ?? []) {
      if (entry.order != null) order.push({ path, rank: entry.order });
      if (entry.pinned) pinned.push(path);
      if (entry.archivedAt != null) archived.push({ path, archivedAt: entry.archivedAt });
      if (entry.groupId) assignments[pathKey(path)] = entry.groupId;
    }
  }
  const keep = new Set(Object.values(assignments));
  for (const group of loadProjectGroups()) {
    if (!local.sections.projects["group:" + group.id] || (!groups.has(group.id) && keep.has(group.id))) {
      groups.set(group.id, group);
    }
  }
  const ordered = order.sort((a, b) => a.rank - b.rank).map(item => item.path);
  // Unshared folders stay in their existing slots.
  loadProjectRailOrder().forEach((path, i) => {
    if (excluded(path)) ordered.splice(i, 0, path);
  });
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  if (differs(ordered, loadProjectRailOrder())) {
    saveProjectRailOrder(ordered);
  }
  if (differs(pinned, loadPinnedProjects())) savePinnedProjects(pinned);
  if (differs([...groups.values()], loadProjectGroups()) && !saveProjectGroups([...groups.values()])) {
    throw new Error("Could not save project groups");
  }
  if (differs(assignments, loadProjectGroupAssignments()) && !saveProjectGroupAssignments(assignments)) {
    throw new Error("Could not save group assignments");
  }
  if (differs(archived, loadArchivedProjects())) replaceArchivedProjects(archived);
  if (differs(archived, loadArchivedProjects()) || differs(pinned, loadPinnedProjects())
    || differs(ordered, loadProjectRailOrder())) {
    throw new Error("Could not save project changes");
  }
}

export async function applyLocal(next: Sections, local: Local, check: () => void) {
  const souls: Sections["souls"] = {};
  const undo: (() => Promise<unknown>)[] = [];
  try {
    for (const key of Object.keys(next.monos)) {
      if (local.localOnly.has(key)) continue;
      const id = local.ids.local(key);
      const file = local.files.get(key) ?? await readAgentFile(id, "SOUL.md");
      // An omitted SOUL does not remove a retained Mono's file.
      const text = next.souls[key] ?? file.text;
      if (text == null) continue;
      if (file.text !== text) {
        check();
        const hash = await saveMonoFile(id, "soul", text, file.hash);
        if (file.text != null) undo.push(() => saveMonoFile(id, "soul", file.text!, hash));
      }
      souls[key] = text;
    }
    check();
    // Synchronous store writes can fail partway (for example, storage quota).
    // Restore just these keys, and never roll a SOUL over a newer edit.
    const keys = [
      ...watchedKeys, "monocode.recentProjects", "monocode.projectLastUsed",
      "monocode.soundsEnabledAt",
    ];
    const before = keys.map(key => [key, localStorage.getItem(key)] as const);
    const changed = changedSettings(local.sections.settings, next.settings);
    try {
      return batchStorageWrites(() => {
        applyProjects(next.projects, local);
        applySettings(next.settings, changed);
        applyMonos(next.monos, local);
        return projectSections(local.index, local.ids, souls);
      });
    } catch (error) {
      // Free space consumed by the pull before restoring larger old values.
      const writes = before.filter(([key, value]) => localStorage.getItem(key) !== value);
      for (const [key] of writes) localStorage.removeItem(key);
      for (const [key, value] of writes) {
        if (value != null) localStorage.setItem(key, value);
      }
      restoreSettings(changed);
      notifyProjectPathsChanged();
      throw error;
    }
  } catch (error) {
    for (const restore of undo.reverse()) await restore().catch(() => {});
    throw error;
  }
}
