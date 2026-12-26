import { takeNewCliProjects } from "./cliProjects";
import type { HostProject } from "./protocol";
import { parseRemotePath, rememberRemoteProject, remoteProjectKey } from "./remoteProjects";
import {
  loadSessionFolders,
  saveSessionFolders,
  uniqueFolderName,
  type SessionFolder,
} from "../../sessions/model/sessionFolders";
import {
  isRemoteProjectPath,
  loadRecents,
  rememberProject,
  replaceProjectPath,
  sameProjectPath,
  type RecentProject,
} from "../../projects/model/recents";
import { pathKey } from "../../../shared/lib/paths";

/** Resolves a folder to its real path (symlinks, trailing slashes). */
export type Canonical = (path: string) => Promise<string>;

/** The local engine's project for a folder on this computer, matched by realpath. */
export async function engineProjectForFolder(
  folder: string,
  projects: readonly HostProject[],
  canonical: Canonical,
): Promise<HostProject | undefined> {
  const target = await canonical(folder);
  for (const project of projects) {
    if (sameProjectPath(await canonical(project.cwd), target)) return project;
  }
  return undefined;
}

/**
 * The local engine runs on this computer, so its projects are local folders:
 * the rail keeps one entry per real folder. New CLI projects join as their
 * folder (unless the rail has it already, maybe through a symlink), and old
 * `remote://<local engine>/...` entries fold into the folder. Returns the
 * folders added to the rail.
 */
export async function mergeLocalEngineProjects(
  environmentId: string,
  projects: readonly HostProject[],
  canonical: Canonical,
): Promise<string[]> {
  const fresh = new Set(takeNewCliProjects(environmentId, projects).map((remote) => remote.projectId));
  const local = loadRecents().filter((recent) => !isRemoteProjectPath(recent.path));
  const realOf = new Map<string, string>();
  for (const recent of local) realOf.set(recent.path, await canonical(recent.path));
  const added: string[] = [];
  const listed = new Set(projects.map((project) => remoteProjectKey(environmentId, project.cwd)));
  for (const key of railFolders.keys()) if (!listed.has(key)) railFolders.delete(key);
  for (const project of projects) {
    rememberRemoteProject(environmentId, project);
    const real = await canonical(project.cwd);
    const same = local.filter((recent) => sameProjectPath(realOf.get(recent.path)!, real));
    const existing = (
      (guessed.has(pathKey(project.cwd)) && same.find((recent) => !sameProjectPath(recent.path, project.cwd))) ||
      same[0]
    )?.path;
    const key = remoteProjectKey(environmentId, project.cwd);
    if (existing) railFolders.set(key, existing);
    else railFolders.delete(key);
    // Opened before this folder's rail entry was known: fold it in now.
    if (guessed.delete(pathKey(project.cwd)) && existing && !sameProjectPath(existing, project.cwd) &&
      // Not if it left the rail while the folders were being read.
      loadRecents().some((recent) => sameProjectPath(recent.path, existing))) {
      mergeSessionFolders(project.cwd, existing);
      replaceProjectPath(project.cwd, existing);
    }
    if (loadRecents().some((recent) => sameProjectPath(recent.path, key))) {
      const target = existing ?? project.cwd;
      mergeSessionFolders(key, target);
      replaceProjectPath(key, target);
    } else if (fresh.has(project.id) && !existing) {
      rememberProject(project.cwd);
      added.push(project.cwd);
    }
  }
  return added;
}

const ENVIRONMENT_KEY = "monocode.local-engine-environment.v1";

function savedEnvironment(): string | undefined {
  try {
    return localStorage.getItem(ENVIRONMENT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Saved, so a chat restored at launch is matched before the engine answers. */
let localEnvironment = savedEnvironment();

/** The rail's own path for an engine folder, by `remote://` key. It differs
 * from the engine's path when the folder was opened through a symlink. */
const railFolders = new Map<string, string>();
/** Engine folders put on the rail by an opened chat, not yet matched to an
 * entry the rail may have under another path. */
const guessed = new Set<string>();

/** Records which environment is this computer's own engine. */
export function setLocalEngineEnvironment(environmentId: string | undefined): void {
  if (localEnvironment === environmentId) return;
  localEnvironment = environmentId;
  try {
    if (environmentId) localStorage.setItem(ENVIRONMENT_KEY, environmentId);
    else localStorage.removeItem(ENVIRONMENT_KEY);
  } catch {
    // Without storage, the engine's answer sets it again at each launch.
  }
}

/** A `remote://<local engine>/<folder>` path is the folder on this computer:
 * views keyed by project (the sidebar) show the local folder for it. */
export function localFolderFor(path: string): string {
  const parsed = localEnvironment ? parseRemotePath(path) : undefined;
  if (!parsed || parsed.environmentId !== localEnvironment) return path;
  const known = railFolders.get(remoteProjectKey(parsed.environmentId, parsed.hostPath));
  // A folder taken off the rail since the last merge no longer counts.
  return known && loadRecents().some((recent) => sameProjectPath(recent.path, known))
    ? known
    : parsed.hostPath;
}

/** Remembers an opened project on the rail. A chat the local engine runs (one
 * started on a phone or in the CLI) counts as its folder on this computer, so
 * opening it never adds a second entry. */
export function rememberRailProject(path: string): RecentProject[] {
  const folder = localFolderFor(path);
  if (folder !== path && !loadRecents().some((recent) => sameProjectPath(recent.path, folder)))
    guessed.add(pathKey(folder));
  return rememberProject(folder);
}

/** Moves the old entry's session folders under the local folder, merging
 * with what is there: a folder with the same id gains the missing sessions,
 * a new one is added (renamed when the name is taken). */
function mergeSessionFolders(fromKey: string, toPath: string): void {
  const old = loadSessionFolders(fromKey);
  if (old.length === 0) return;
  const merged: SessionFolder[] = loadSessionFolders(toPath).map((f) => ({ ...f, sessionIds: [...f.sessionIds] }));
  // A session sits in one folder: where the local folder already has it wins,
  // and the first old folder that lists it wins among the old ones.
  const placed = new Set(merged.flatMap((f) => f.sessionIds));
  const take = (ids: readonly string[]) => {
    const fresh = ids.filter((id) => !placed.has(id));
    for (const id of fresh) placed.add(id);
    return fresh;
  };
  for (const folder of old) {
    const same = merged.find((f) => f.id === folder.id);
    if (same) {
      same.sessionIds.push(...take(folder.sessionIds));
    } else {
      merged.push({ ...folder, name: uniqueFolderName(merged, folder.name), sessionIds: take(folder.sessionIds) });
    }
  }
  saveSessionFolders(toPath, merged);
  // A save that failed (storage quota) must not lose the source.
  if (JSON.stringify(loadSessionFolders(toPath)) !== JSON.stringify(merged)) return;
  saveSessionFolders(fromKey, []);
}
