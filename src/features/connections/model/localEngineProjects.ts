import { takeNewCliProjects } from "./cliProjects";
import type { HostProject } from "./protocol";
import { parseRemotePath, rememberRemoteProject, remoteProjectKey } from "./remoteProjects";
import {
  isRemoteProjectPath,
  loadRecents,
  rememberProject,
  replaceProjectPath,
  sameProjectPath,
} from "../../projects/model/recents";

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
  for (const project of projects) {
    rememberRemoteProject(environmentId, project);
    const real = await canonical(project.cwd);
    const existing = local.find((recent) => sameProjectPath(realOf.get(recent.path)!, real))?.path;
    const key = remoteProjectKey(environmentId, project.cwd);
    if (loadRecents().some((recent) => sameProjectPath(recent.path, key))) {
      replaceProjectPath(key, existing ?? project.cwd);
    } else if (fresh.has(project.id) && !existing) {
      rememberProject(project.cwd);
      added.push(project.cwd);
    }
  }
  return added;
}

let localEnvironment: string | undefined;

/** Records which environment is this computer's own engine. */
export function setLocalEngineEnvironment(environmentId: string | undefined): void {
  localEnvironment = environmentId;
}

/** A `remote://<local engine>/<folder>` path is the folder on this computer:
 * views keyed by project (the sidebar) show the local folder for it. */
export function localFolderFor(path: string): string {
  const parsed = localEnvironment ? parseRemotePath(path) : undefined;
  return parsed && parsed.environmentId === localEnvironment ? parsed.hostPath : path;
}
