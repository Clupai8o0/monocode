import { useEffect, useRef } from "react";
import { remoteRequest, useRemoteMachines } from "./connections";
import { LOCAL_ENGINE_MACHINE_ID } from "./localEngine";
import { holdMachineLink } from "./machineLink";
import type { HostProject } from "./protocol";
import { rememberRemoteProject, type RemoteProject } from "./remoteProjects";

export const CLI_PROJECTS_SEEN_KEY = "monocode.cli-projects-seen.v1";

export function takeNewCliProjects(environmentId: string, projects: HostProject[]): RemoteProject[] {
  let saved: string[] = [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CLI_PROJECTS_SEEN_KEY) ?? "[]");
    if (Array.isArray(value) && value.every((key) => typeof key === "string")) {
      saved = value;
    }
  } catch (reason) {
    console.debug("[monocode] cli projects", reason);
  }
  const seen = new Set(saved);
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

export function useCliEngineProjects(onAdd: (key: string) => void): void {
  const callback = useRef(onAdd);
  callback.current = onAdd;
  const { machines } = useRemoteMachines(true);
  const machine = machines.find((entry) => entry.id === LOCAL_ENGINE_MACHINE_ID);
  const machineId = machine?.id;
  const environmentId = machine?.environmentId;
  useEffect(() => {
    if (!machineId || !environmentId) {
      return;
    }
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
            for (const remote of takeNewCliProjects(environmentId, projects)) {
              callback.current(remote.key);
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
