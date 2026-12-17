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
  mapped?: Record<string, string[]>;
}>;

async function hash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

// The local projection can lack projects and links that are still on the hub.
// Keep separate hashes so opening this desktop doesn't count as deleting them.
export async function checkpoint(local: Sections, hub: Sections, previous?: Checkpoint): Promise<Checkpoint> {
  const unmapped: Record<string, string[]> = {};
  const mapped: Record<string, string[]> = {};
  for (const [id, mono] of Object.entries(hub.monos)) {
    // Keep the last known links through an unavailable checkout. A later
    // unlink must not remove a new link added on a different desktop.
    const current = local.monos[id]?.projects;
    const prior = previous?.monos.mapped?.[id];
    for (const key of mono.projects) {
      const links = current?.includes(key) || prior?.includes(key) ? mapped : unmapped;
      (links[id] ??= []).push(key);
    }
  }
  const sections = Object.keys(local) as (keyof Sections)[];
  return Object.fromEntries(await Promise.all(sections.map(async (key) => {
    const entries = await Promise.all(Object.entries(local[key]).map(async ([id, value]) =>
      [id, await hash(value)]));
    return [key, {
      local: await hash(local[key]),
      hub: await hash(hub[key]),
      entries: Object.fromEntries(entries),
      ...(key === "monos" ? { mapped, unmapped } : {}),
    }];
  }))) as Checkpoint;
}

async function merge<T>(
  local: Record<string, T>,
  hub: Record<string, T>,
  base?: Checkpoint[keyof Sections],
): Promise<Record<string, T>> {
  if (base && await hash(local) === base.local) return { ...hub };
  // If the last projections differed, copying the whole local section could
  // republish an unchanged SOUL when another Mono's file was edited.
  if (base && base.local === base.hub && await hash(hub) === base.hub) return { ...local };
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
  localOnly = new Map<string, "client" | "unavailable">(),
): Promise<Sections> {
  const monos = await merge(local.monos, hub.monos, base?.monos);
  const projects = await merge(local.projects, hub.projects, base?.projects);
  const souls = await merge(local.souls, hub.souls, base?.souls);
  for (const [id, reason] of localOnly) {
    const mono = hub.monos[id];
    if (!mono) continue;
    // Propagate the last unlink using only the previously shared metadata.
    // Don't publish private edits or unlink checkouts this desktop never had.
    if (reason === "client" && base) {
      const known = base.monos.mapped?.[id];
      const projects = mono.projects.filter(key => base.monos.mapped
        ? !known?.includes(key)
        : !base.monos.entries[id] || base.monos.unmapped?.[id]?.includes(key));
      monos[id] = { ...mono, projects };
    } else {
      monos[id] = mono;
    }
  }
  // A missing file alone isn't a deletion. Only deleting its Mono removes it.
  for (const [id, text] of Object.entries(hub.souls)) {
    if (monos[id]) souls[id] ??= text;
  }
  for (const id of Object.keys(souls)) {
    if (!monos[id]) delete souls[id];
  }
  if (matches) {
    for (const [key, entry] of Object.entries(hub.projects)) {
      // A new checkout can have an automatic order slot before its first
      // pull. It hasn't explicitly removed a pin, archive or group.
      if (!key.startsWith("group:") && (!matches.has(key) || !base?.projects.entries[key])) {
        const here = local.projects[key];
        if (here && (here.order == null || Object.keys(here).length !== 1)) continue;
        projects[key] = here && entry.archivedAt == null ? { ...entry, ...here } : entry;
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
