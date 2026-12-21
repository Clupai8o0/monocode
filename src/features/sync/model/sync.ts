import { remoteRequest } from "../../connections/model/connections";
import { normalizeGroup } from "../../projects/model/projectGroups";
import { applyLocal, checkClientNames, firstSync, readLocal, storageSnapshot } from "./local";
import { checkpoint, mergeSections, type Checkpoint, type Sections } from "./profile";
import { validProjectKey } from "./projectKeys";
import { dropRetiredSettings, validSettings } from "./settings";

const name = "profile";
type Doc = { rev: number; body: string | null };
type Result = { ok: true; rev: number } | ({ ok: false; conflict: true } & Doc);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function fields(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every(key => allowed.includes(key));
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]+$/.test(value)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, value);
}

// Reject unknown fields rather than letting them into the roster or echoing
// untrusted data back to a paired machine on the next write.
function validSections(value: unknown): value is Sections {
  if (!record(value) || !fields(value, ["monos", "souls", "projects", "settings"])) return false;
  const { monos, souls, projects, settings } = value;
  if (!record(monos) || !record(souls) || !record(projects) || !record(settings)) return false;
  if (!validSettings(settings)) return false;
  for (const [key, mono] of Object.entries(monos)) {
    if (!id(key) || !record(mono) || !fields(mono, [
      "name", "mascot", "color", "projects", "showStartedSessionsInSidebar", "useSidebarFolders",
    ]) || typeof mono.mascot !== "string" || typeof mono.color !== "string"
      || (mono.name !== undefined && typeof mono.name !== "string")
      || (mono.showStartedSessionsInSidebar !== undefined && typeof mono.showStartedSessionsInSidebar !== "boolean")
      || (mono.useSidebarFolders !== undefined && typeof mono.useSidebarFolders !== "boolean")
      || !Array.isArray(mono.projects)
      || !mono.projects.every(k => typeof k === "string" && validProjectKey(k))) return false;
  }
  for (const [key, text] of Object.entries(souls)) {
    if (!id(key) || typeof text !== "string") return false;
  }
  for (const [key, entry] of Object.entries(projects)) {
    if (!record(entry)) return false;
    if (key.startsWith("group:")) {
      const group = normalizeGroup(entry.group);
      if (!fields(entry, ["group"]) || !group || !id(group.id) || key !== "group:" + group.id
        || JSON.stringify(group) !== JSON.stringify(entry.group)) return false;
    } else if (!validProjectKey(key) || !fields(entry, ["order", "pinned", "archivedAt", "groupId"])
      || (entry.order !== undefined && !Number.isSafeInteger(entry.order))
      || (entry.pinned !== undefined && typeof entry.pinned !== "boolean")
      || (entry.archivedAt !== undefined && !Number.isSafeInteger(entry.archivedAt))
      || (entry.groupId !== undefined && !id(entry.groupId))) return false;
  }
  return true;
}

function parse(doc: Doc): { sections: Sections; droppedSettings: boolean } | null {
  if (doc.rev === 0 && doc.body === null) return null;
  if (typeof doc.body === "string" && Number.isSafeInteger(doc.rev) && doc.rev > 0) {
    const profile: unknown = JSON.parse(doc.body);
    if (record(profile) && record(profile.sections) && record(profile.sections.settings)) {
      const settings = profile.sections.settings;
      const count = Object.keys(settings).length;
      dropRetiredSettings(settings);
      if (profile.schema === 1 && typeof profile.device === "string"
        && Number.isFinite(profile.updatedAt) && validSections(profile.sections)) {
        return { sections: profile.sections, droppedSettings: Object.keys(settings).length < count };
      }
    }
  }
  throw new Error("Invalid sync profile");
}

/** Always read before writing. A compare-and-swap loser merges the newer body
 * against the same last-successful baseline, never against its rejected put. */
export async function syncOnce(
  machineId: string, base?: Checkpoint, active = () => true, onApplied?: () => void,
) {
  let doc = await remoteRequest<Doc>(machineId, "sync.get", { name });
  if (!active()) throw new Error("Sync stopped");
  const local = await readLocal();
  const check = () => {
    if (!active() || storageSnapshot() !== local.snapshot) throw new Error("Local settings changed");
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const profile = parse(doc);
    const hub = profile?.sections;
    const sections = hub
      ? await mergeSections(base ? local.sections : firstSync(local, hub), hub, base,
          new Set(local.index.paths.keys()), local.localOnly)
      : local.sections;
    check();
    if (!profile || profile.droppedSettings || JSON.stringify(hub) !== JSON.stringify(sections)) {
      checkClientNames(local, sections);
      const body = JSON.stringify({ schema: 1, updatedAt: Date.now(), device: local.device, sections });
      if (!validSections(sections) || /documents[\\/]+projects[\\/]+upwork(?:[\\/]|")/i.test(body)) {
        throw new Error("Unsafe sync profile");
      }
      const result = await remoteRequest<Result>(machineId, "sync.put", { name, body, baseRev: doc.rev });
      if (!result.ok && result.conflict) {
        doc = result;
        continue;
      }
      if (!result.ok || result.rev !== doc.rev + 1) throw new Error("Invalid sync response");
    }
    check();
    const applied = await applyLocal(sections, local, check);
    onApplied?.();
    return checkpoint(applied, sections, base);
  }
  throw new Error("Sync conflict");
}
