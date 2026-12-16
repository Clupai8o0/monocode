import { useEffect, useState } from "react";
import { canonicalFolder } from "./cliProjects";
import {
  remoteRequest,
  useRemoteMachines,
  useRemoteProjectSessions,
  type RemoteProjectSessions,
} from "./connections";
import { LOCAL_ENGINE_MACHINE_ID } from "./localEngine";
import { engineProjectForFolder } from "./localEngineProjects";
import { holdMachineLink } from "./machineLink";
import type { HostProject } from "./protocol";
import { rememberRemoteProject } from "./remoteProjects";

/**
 * The sessions the local engine (the CLI's) owns for a folder on this
 * computer, so the folder's own session list can show them. `key` is the
 * engine's `remote://` address of the folder, for opening those sessions.
 */
export function useLocalEngineSessions(
  folder: string,
  enabled: boolean,
): RemoteProjectSessions & { key?: string; pending: boolean } {
  const { machines, loaded: machinesLoaded } = useRemoteMachines(enabled);
  const machine = enabled
    ? machines.find((entry) => entry.id === LOCAL_ENGINE_MACHINE_ID)
    : undefined;
  const [key, setKey] = useState<string>();
  const [looked, setLooked] = useState<string>();
  useEffect(() => {
    setKey(undefined);
    setLooked(undefined);
    if (!machine?.environmentId) return;
    const environmentId = machine.environmentId;
    let disposed = false;
    const { link, release } = holdMachineLink(machine.id);
    let generation = 0;
    const load = async () => {
      const mine = ++generation;
      try {
        const projects = await remoteRequest<HostProject[]>(machine.id, "projects.list", {});
        const project = await engineProjectForFolder(folder, projects, canonicalFolder);
        // A newer lookup started meanwhile: its answer wins.
        if (disposed || mine !== generation) return;
        setKey(project ? rememberRemoteProject(environmentId, project).key : undefined);
        setLooked(folder);
      } catch (reason) {
        console.debug("[monocode] local engine projects", reason);
      }
    };
    const unlist = link.onListChange(() => void load());
    // A read that failed while the engine was down is read again once it is back.
    let wasOnline = link.state().online;
    const unstate = link.onState((state) => {
      if (state.online && !wasOnline) void load();
      wasOnline = state.online;
    });
    void load();
    return () => {
      disposed = true;
      unlist();
      unstate();
      release();
    };
  }, [folder, machine?.id, machine?.environmentId]);
  const sessions = useRemoteProjectSessions(key ?? "", !!key);
  // Until the engine's list for this folder is known, callers must not treat
  // the folder's sessions as complete (say, to prune session folders).
  const pending =
    enabled && (!machinesLoaded || (!!machine && (looked !== folder || (!!key && !sessions.loaded))));
  return key ? { ...sessions, key, pending } : { sessions: [], loaded: !pending, pending };
}
