import { useEffect, useRef } from "react";
import { remoteRequest, useRemoteMachines } from "./connections";
import { LOCAL_ENGINE_MACHINE_ID } from "./localEngine";
import { holdMachineLink } from "./machineLink";
import type { HostProject } from "./protocol";
import { rememberRemoteProject, remoteProjectsOn, type RemoteProject } from "./remoteProjects";
import { invoke } from "@tauri-apps/api/core";
import { mergeLocalEngineProjects, setLocalEngineEnvironment } from "./localEngineProjects";

/** The folder's real path on this computer; the path itself if it can't be read. */
export const canonicalFolder = (path: string) =>
  invoke<string>("operator_path_canonical", { path }).catch(() => path);

const RECENTS_KEY = "monocode.recentProjects";
export const CLI_PROJECTS_SEEN_KEY = "monocode.cli-projects-seen.v1";

function seenKeys(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CLI_PROJECTS_SEEN_KEY) ?? "[]");
    if (Array.isArray(value) && value.every((key) => typeof key === "string")) {
      return value;
    }
  } catch (reason) {
    console.debug("[monocode] cli projects", reason);
  }
  return [];
}

export function seenCliProjects(environmentId: string, omitted: Set<string>): string[] {
  const prefix = environmentId + ":";
  const ids = seenKeys().filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
  if (!omitted.size) return ids;
  // A project left out by the look limit wasn't removed from the rail.
  const kept = new Set(remoteProjectsOn(environmentId).filter(p => omitted.has(p.cwd)).map(p => p.projectId));
  return ids.filter(id => !kept.has(id));
}

export function takeNewCliProjects(environmentId: string, projects: readonly HostProject[]): RemoteProject[] {
  const seen = new Set(seenKeys());
  const added: RemoteProject[] = [];
  for (const project of projects) {
    const key = `${environmentId}:${project.id}`;
    if (project.origin === "cli" && !seen.has(key)) {
      added.push(rememberRemoteProject(environmentId, project));
      seen.add(key);
    }
  }
  try {
    // Keep a mark for every project this engine still lists (so none comes
    // back), and drop marks for projects it no longer has.
    const listed = new Set(projects.map((project) => `${environmentId}:${project.id}`));
    const kept = [...seen].filter((key) => !key.startsWith(`${environmentId}:`) || listed.has(key));
    localStorage.setItem(CLI_PROJECTS_SEEN_KEY, JSON.stringify(kept));
  } catch (reason) {
    console.debug("[monocode] cli projects", reason);
  }
  return added;
}

/** Keeps the rail at one entry per folder for the local engine's projects;
 * `onChange` runs after each pass so the caller reloads its recents. */
export function useCliEngineProjects(onChange: () => void): void {
  const callback = useRef(onChange);
  callback.current = onChange;
  const { machines } = useRemoteMachines(true);
  const machine = machines.find((entry) => entry.id === LOCAL_ENGINE_MACHINE_ID);
  const machineId = machine?.id;
  const environmentId = machine?.environmentId;
  useEffect(() => {
    if (!machineId || !environmentId) {
      return;
    }
    setLocalEngineEnvironment(environmentId);
    let disposed = false;
    let loading = false;
    let again = false;
    const { link, release } = holdMachineLink(machineId);
    const load = async () => {
      if (disposed) {
        return;
      }
      if (loading) {
        again = true;
        return;
      }
      loading = true;
      try {
        do {
          again = false;
          try {
            const projects = await remoteRequest<HostProject[]>(machineId, "projects.list", {});
            if (disposed) {
              return;
            }
            const before = localStorage.getItem(RECENTS_KEY);
            await mergeLocalEngineProjects(environmentId, projects, canonicalFolder);
            if (disposed) {
              return;
            }
            if (localStorage.getItem(RECENTS_KEY) !== before) {
              callback.current();
            }
          } catch (reason) {
            console.debug("[monocode] cli projects", reason);
          }
        } while (again && !disposed);
      } finally {
        loading = false;
      }
    };
    let wasOnline = link.state().online;
    const unlist = link.onListChange(() => void load());
    const unstate = link.onState((state) => {
      if (state.online && !wasOnline) {
        void load();
      }
      wasOnline = state.online;
    });
    void load();
    return () => {
      disposed = true;
      unlist();
      unstate();
      release();
    };
  }, [machineId, environmentId]);
}
