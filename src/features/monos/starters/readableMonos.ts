import {
  loadSessionFolders,
  renameFolder,
  saveSessionFolders,
} from "../../sessions/model/sessionFolders";
import { listMonos, MONO_COLORS, ROSTER_KEY, saveRoster, type Mono } from "../model/mono";
import { rememberMonoWorkers } from "../model/monoContributions";
import { editMonoFile } from "../model/monoFiles";
import { AUDITOR_MONO } from "./auditorMono";
import { DOJO_MONO } from "./dojoMono";
import { GRAFT_MONO } from "./graftMono";
import { KICKOFF_MONO } from "./kickoffMono";
import { MONO_MAKER } from "./makerMono";
import { isOldSoul } from "./oldStarterSouls";
import { starterMonoId, withMonoConfigurationLock, type StarterMono } from "./starterMono";
import { SWEEP_MONO } from "./sweepMono";

export const READABLE_MONOS_KEY = "monocode.readableMonos.v1";
export const MERGED_MONOS_KEY = "monocode.mergedMonos.v1";
export const COMBINED_SOULS_KEY = "monocode.combinedSouls.v1";

type Rename = {
  names: string[];
  mascot: string;
  to: StarterMono | Pick<StarterMono, "name" | "job" | "mascot">;
};

const RENAMES: Rename[] = [
  { names: ["Kickoff"], mascot: "rocket", to: KICKOFF_MONO },
  { names: ["Maker", "Mono Maker"], mascot: "anvil", to: MONO_MAKER },
  { names: ["Sweep"], mascot: "broom", to: SWEEP_MONO },
  { names: ["Dojo"], mascot: "belt", to: DOJO_MONO },
  { names: ["Graft"], mascot: "crab", to: GRAFT_MONO },
  { names: ["Auditor"], mascot: "owl", to: AUDITOR_MONO },
  {
    names: ["Stylist"],
    mascot: "beret",
    to: { name: "Logo Maker", job: "Designs project logos", mascot: "palette" },
  },
  {
    names: ["Meter"],
    mascot: "invader",
    to: { name: "AI Usage", job: "Tracks your AI usage", mascot: "battery" },
  },
];

function identity(names: string[], multiline = false) {
  return new RegExp(`^You are (the )?(?:${names.join("|")})(?=[., ])`, multiline ? "m" : "");
}

/** Recognize old imports missing a starter key only by their original name and mascot. */
export function legacyStarter(mono: Record<string, unknown>): StarterMono | undefined {
  const name = typeof mono.name === "string" ? mono.name.trim() : "";
  const spec = RENAMES.find((entry) =>
    entry.mascot === mono.mascot && entry.names.includes(name),
  )?.to;
  if (spec && "key" in spec && !mono.legacyProject) return spec;
}

export function isOldStarterSeed(mono: Record<string, unknown>, spec: StarterMono): boolean {
  const old = RENAMES.find((entry) => "key" in entry.to && entry.to.key === spec.key);
  return (
    !!old &&
    Object.keys(mono).length === 6 &&
    typeof mono.name === "string" &&
    old.names.includes(mono.name) &&
    mono.mascot === old.mascot &&
    mono.color === (spec === DOJO_MONO ? MONO_COLORS[2] : spec.color) &&
    isOldSoul(spec.key, mono.instructions)
  );
}

export function readableSoul(
  text: string,
  from: string,
  to: string,
  pass: readonly Rename[] = RENAMES,
): string {
  // Maker's roster name was shorter than its introduction.
  const own = RENAMES.find((entry) => entry.names.includes(from));
  const introduction = `${to} (the user may still call you ${from})`;
  if (!text.includes(introduction)) {
    text = text.replace(identity(own?.names ?? [from], true), `You are $1${introduction}`);
  }
  for (const other of pass) {
    if (other === own) continue;
    const mention = new RegExp(`\\b([Tt]he) (?:${other.names.join("|")})\\b`, "g");
    text = text.replace(mention, `$1 ${other.to.name}`);
  }
  return text;
}

/** On first open, the app wraps the roster instructions in a Markdown heading. */
export function isStockSoul(spec: StarterMono, text: string): boolean {
  const body = text.replace(/^# Soul\n\n## Standing instructions\n/, "").trim();
  return body === spec.soul || isOldSoul(spec.key, body);
}

export function renameSidebarFolders(mono: Mono, from: string, to: string, into?: string) {
  if (!mono.useSidebarFolders || from === to) return;
  // Folders have no owner id. A name alone could belong to a user's folder.
  const workers = new Set(rememberMonoWorkers(mono.id, []));
  if (!workers.size) return;
  const merged = new Set(into ? rememberMonoWorkers(into, []) : []);
  for (const project of mono.projects) {
    const folders = loadSessionFolders(project);
    const own = folders.find(
      (folder) => folder.name === from && folder.sessionIds.every((id) => workers.has(id)),
    );
    if (!own) continue;
    const target = folders.find((folder) => folder.name === to);
    if (!target) {
      saveSessionFolders(project, renameFolder(folders, own.id, to));
    } else if (into && own.sessionIds.length && target.sessionIds.length &&
        target.sessionIds.every((id) => merged.has(id))) {
      const sessionIds = [...new Set([...target.sessionIds, ...own.sessionIds])];
      saveSessionFolders(project, folders.filter((folder) => folder !== own)
        .map((folder) => folder === target ? { ...target, sessionIds } : folder));
    }
  }
}

function stillMatches(roster: Mono[], mono: Mono, to: string): Mono | undefined {
  const current = roster.find((entry) => entry?.id === mono.id);
  if (!current || current.name !== mono.name || current.mascot !== mono.mascot) return;
  if (roster.some((entry) => typeof entry?.name === "string" && entry.name.trim() === to))
    return;
  return current;
}

async function renameMono(mono: Mono, change: Rename, pass: Rename[]): Promise<boolean> {
  const { to } = change;
  const from = mono.name?.trim();
  if (!from || !stillMatches(listMonos(), mono, to.name)) return true;
  const edit = (text: string) => readableSoul(text, from, to.name, pass);
  // editMonoFile reads with readAgentFile and skips an unchanged result.
  // A missing SOUL.md comes through as "" and stays missing.
  await editMonoFile(mono.id, "soul", (text) => {
    if (!text || !stillMatches(listMonos(), mono, to.name)) return text;
    // Recognize the old fingerprint before changing its introduction.
    if ("key" in to && starterMonoId(to) === mono.id && isStockSoul(to, text))
      return to.soul;
    return edit(text);
  });

  // Re-read after file I/O, retaining fields unknown to this version of Mono.
  const roster = JSON.parse(localStorage.getItem(ROSTER_KEY) ?? "[]") as Mono[];
  const current = stillMatches(roster, mono, to.name);
  if (!current) return true;
  current.name = to.name;
  current.mascot = to.mascot;
  if (!current.job?.trim()) current.job = to.job;
  if (to === DOJO_MONO && current.color === MONO_COLORS[2]) current.color = DOJO_MONO.color;
  if (current.instructions) {
    current.instructions =
      "soul" in to &&
      starterMonoId(to) === mono.id &&
      isOldSoul(to.key, current.instructions)
        ? to.soul
        : edit(current.instructions);
  }
  if (!saveRoster(roster)) return false;
  renameSidebarFolders(current, from, to.name);
  return true;
}

export function readMonoMarker(key: string): Set<string> {
  const raw = localStorage.getItem(key);
  try {
    const ids: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(ids)) return new Set(ids.filter((id) => typeof id === "string"));
  } catch {
    // A malformed marker can be rebuilt from the roster.
  }
  return new Set();
}

export function applyReadableMonos(): Promise<void> {
  return withMonoConfigurationLock(async () => {
    const handled = readMonoMarker(READABLE_MONOS_KEY);
    const roster = listMonos();
    const pending = roster.filter((mono) => !handled.has(mono.id));
    if (!pending.length) return;
    const taken = new Set(roster.map((mono) => mono.name?.trim()));
    const changes = new Map<string, Rename>();
    for (const mono of pending) {
      const change = RENAMES.find(
        (entry) =>
          entry.mascot === mono.mascot && entry.names.includes(mono.name?.trim() ?? ""),
      );
      if (!change || taken.has(change.to.name)) continue;
      changes.set(mono.id, change);
      taken.add(change.to.name);
    }
    const pass = [...changes.values()];
    for (const mono of pending) {
      const change = changes.get(mono.id);
      try {
        if (!change || (await renameMono(mono, change, pass))) handled.add(mono.id);
      } catch {
        // Leave just this id for the next launch.
      }
    }
    localStorage.setItem(READABLE_MONOS_KEY, JSON.stringify([...handled]));
  }).catch(() => undefined);
}
