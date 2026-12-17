import type { Mono } from "../../monos/model/mono";
import type { ProjectGroup } from "../../projects/model/projectGroups";
import type { Preferences } from "./settings";

export type PortableMono = Pick<Mono,
  "name" | "color" | "mascot" | "projects" | "showStartedSessionsInSidebar" | "useSidebarFolders"
>;

export type ProjectEntry = {
  order?: number;
  pinned?: boolean;
  archivedAt?: number;
  groupId?: string;
  group?: ProjectGroup;
};

export type Sections = {
  monos: Record<string, PortableMono>;
  souls: Record<string, string>;
  projects: Record<string, ProjectEntry>;
  settings: Preferences;
};

export type Checkpoint = Record<keyof Sections, {
  local: string;
  hub: string;
  entries: Record<string, string>;
  unmapped?: Record<string, string[]>;
}>;

async function hash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

// The local projection can lack projects and links that are still on the hub.
// Keep separate hashes so opening this desktop doesn't count as deleting them.
export async function checkpoint(local: Sections, hub: Sections): Promise<Checkpoint> {
  const unmapped: Record<string, string[]> = {};
  for (const [id, mono] of Object.entries(hub.monos)) {
    const missing = mono.projects.filter(key => !local.monos[id]?.projects.includes(key));
    if (missing.length) unmapped[id] = missing;
  }
  const sections = Object.keys(local) as (keyof Sections)[];
  return Object.fromEntries(await Promise.all(sections.map(async (key) => {
    const entries = await Promise.all(Object.entries(local[key]).map(async ([id, value]) =>
      [id, await hash(value)]));
    return [key, {
      local: await hash(local[key]),
      hub: await hash(hub[key]),
      entries: Object.fromEntries(entries),
      ...(key === "monos" ? { unmapped } : {}),
    }];
  }))) as Checkpoint;
}

async function merge<T>(
  local: Record<string, T>,
  hub: Record<string, T>,
  base?: Checkpoint[keyof Sections],
): Promise<Record<string, T>> {
  if (base && await hash(local) === base.local) return { ...hub };
  if (base && await hash(hub) === base.hub) return { ...local };
  // First sync is a union. Thereafter use local edits (including removals)
  // on top of the hub, leaving unrelated edits from another device intact.
  const result = new Map(Object.entries(hub));
  for (const [id, value] of Object.entries(local)) {
    if (!base || await hash(value) !== base.entries[id]) result.set(id, value);
  }
  for (const id of Object.keys(base?.entries ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(local, id)) result.delete(id);
  }
  return Object.fromEntries(result);
}

export async function mergeSections(
  local: Sections,
  hub: Sections,
  base?: Checkpoint,
  matches?: Set<string>,
  localOnly = new Set<string>(),
): Promise<Sections> {
  const monos = await merge(local.monos, hub.monos, base?.monos);
  const projects = await merge(local.projects, hub.projects, base?.projects);
  const souls = await merge(local.souls, hub.souls, base?.souls);
  for (const id of localOnly) {
    if (hub.monos[id]) monos[id] = hub.monos[id];
    if (hub.souls[id] != null) souls[id] = hub.souls[id];
  }
  if (matches) {
    for (const [key, entry] of Object.entries(hub.projects)) {
      // A new checkout can have an automatic order slot before its first
      // pull. It hasn't explicitly removed a pin, archive or group.
      if (!key.startsWith("group:") && (!matches.has(key) || !base?.projects.entries[key])) {
        projects[key] = { ...entry, ...projects[key] };
        if (projects[key].archivedAt != null) {
          delete projects[key].order;
          delete projects[key].pinned;
        }
        const groupKey = "group:" + entry.groupId;
        if (entry.groupId && hub.projects[groupKey]) projects[groupKey] ??= hub.projects[groupKey];
      }
    }
    for (const [id, mono] of Object.entries(monos)) {
      const unmapped = hub.monos[id]?.projects.filter(key =>
        !matches.has(key) || base?.monos.unmapped?.[id]?.includes(key)) ?? [];
      if (unmapped.length && mono === local.monos[id]) {
        monos[id] = { ...mono, projects: [...new Set([...mono.projects, ...unmapped])] };
      }
    }
  }
  return {
    monos,
    souls,
    projects,
    settings: await merge(local.settings, hub.settings, base?.settings),
  };
}
