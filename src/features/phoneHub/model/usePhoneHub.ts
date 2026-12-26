import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { IS_MAC } from "../../../platform/tauri/platform";
import { seenCliProjects } from "../../connections/model/cliProjects";
import { remoteRequest, useRemoteMachines } from "../../connections/model/connections";
import { LOCAL_ENGINE_MACHINE_ID } from "../../connections/model/localEngine";
import type { HostSessionSummary } from "../../connections/model/protocol";
import { powerSaving, subscribePower } from "../../power/model/powerMode";
import { loadPinnedProjects, subscribeProjectPathsChanged, type RecentProject } from "../../projects/model/recents";
import { listSessionsByProject, peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { sessionNeedsInput, type Session } from "../../sessions/model/session";
import type { SessionStateStore } from "../../sessions/model/sessionStateStore";
import {
  listRuntimes, runtimeFor, subscribeRuntimeRegistry, usesSessionRuntime,
} from "../../sessions/runtime/appRuntimes";
import { subscribeTabGroupLabels, TAB_GROUP_LOGOS_CHANGED } from "../../workspace/model/tabGroups";
import { pickSessions, shareable, shareablePath, type HubChat } from "./phoneHub";
import { startPublisher, type PublishedChat } from "./publisher";
import { readPhoneHubConfig, updateHubStatus, usePhoneHubConfig } from "./settings";

type Workspace = {
  history: SessionSummary[];
  recents: RecentProject[];
  loadedProjects: ReadonlySet<string>;
};

function lastMessageAt(session: Session) {
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (block.sentAt || block.startedAt) return block.sentAt ?? block.startedAt;
  }
}

// Deduplicate within one publication only. A symlink can be repointed while
// the app stays open. Check the current destination again before dispatch.
function pathCheck(clients: boolean, folders?: Map<string, string>) {
  const checks = new Map<string, Promise<boolean>>();
  let home: Promise<string> | undefined;
  async function canonical(path: string) {
    const original = path;
    // operator_path_canonical expects an OS path and doesn't expand a tilde.
    if (path.startsWith("~/")) {
      home ??= invoke<string>("home_dir");
      path = (await home) + path.slice(1);
    }
    // The native command echoes the input on failure. A successful macOS
    // canonicalize always removes the trailing /. even for an unaliased path.
    const directory = path + "/.";
    const resolved = await invoke<string>("operator_path_canonical", { path: directory });
    folders?.set(original, resolved);
    return resolved !== directory && shareablePath(resolved, clients);
  }
  function allowed(path: string) {
    if (!shareablePath(path, clients)) return false;
    let check = checks.get(path);
    if (!check) {
      check = canonical(path).catch(error => {
        console.warn("[phoneHub] Could not verify a project directory, skipping its chats", error);
        return false;
      });
      checks.set(path, check);
    }
    return check;
  }
  return async ({ cwd, worktreeCwd }: Pick<Session, "cwd" | "worktreeCwd">) =>
    await allowed(cwd) && (!worktreeCwd || await allowed(worktreeCwd));
}

/** An unchanged heartbeat must not restamp a transcript, even if the chat is open. */
function workspaceSource(store: SessionStateStore, workspace: () => Workspace, localEnvironment?: string) {
  const saved = new Map<string, SessionSummary[]>();
  // A chat can move to a new worktree and unload before the hub accepts
  // that change. Recheck both the last observed and the published paths.
  const savedPaths = new Map<string, Pick<Session, "cwd" | "worktreeCwd">>();
  let published: ReadonlyMap<string, PublishedChat> = new Map();
  const live = new Map<string, { session: Session; updatedAt: number }>();
  let allowed = pathCheck(false);
  // With no paths this returns the native device name without running Git.
  const device = invoke<[string, unknown, unknown]>("sync_project_origins", { paths: [] })
    .then(([computer]) => computer ? "Mac · " + computer : "Mac")
    .catch(error => {
      console.warn("[phoneHub] Could not read the computer name", error);
      return "Mac";
    });

  function onPublished(chats: ReadonlyMap<string, PublishedChat>) {
    published = chats;
    for (const id of savedPaths.keys()) {
      if (!published.has(id)) savedPaths.delete(id);
    }
  }

  async function read(clients: boolean) {
    const { history, recents, loadedProjects } = workspace();
    const rail = [...recents.map(project => project.path), ...loadPinnedProjects()].filter(path => shareablePath(path, clients));
    const paths = new Set([...rail, ...store.snapshot().map(s => s.cwd).filter(path => shareablePath(path, clients))]);
    // The sidebar owns visited projects. Only read the missing lists, once.
    for (const [id, previous] of live) {
      if (!store.session(id)) {
        const { cwd, worktreeCwd } = previous.session;
        savedPaths.set(id, { cwd, worktreeCwd });
        saved.delete(cwd);
        live.delete(id);
      }
    }
    for (const path of saved.keys()) {
      if (loadedProjects.has(path) || !paths.has(path)) saved.delete(path);
    }
    await Promise.all([...paths].map(async path => {
      if (!loadedProjects.has(path) && !saved.has(path)) {
        saved.set(path, await listSessionsByProject(path));
      }
    }));
    const chats = new Map<string, HubChat>();
    for (const row of [...saved.values()].flat().concat(history)) {
      chats.set(row.id, { row });
    }
    const now = Date.now();
    for (const session of store.snapshot()) {
      const { id, cwd, harness, model, runtimeMode, title } = session;
      const stored = chats.get(id)?.row;
      if (!stored && !session.busy && !sessionNeedsInput(session) &&
        !session.blocks.some(block => block.role === "user")) continue;
      const previous = live.get(id);
      const timestamp = stored?.updatedAt ?? lastMessageAt(session) ?? now;
      // Text-only batches bypass the React shell and can precede disk writes.
      const updatedAt = previous?.session === session
        ? Math.max(previous.updatedAt, stored?.updatedAt ?? 0)
        : previous || session.busy || sessionNeedsInput(session)
          ? Math.max(now, (previous?.updatedAt ?? 0) + 1)
          : timestamp;
      live.set(id, { session, updatedAt });
      const row = stored ?? { id, cwd, harness, model, runtimeMode, title, createdAt: timestamp, updatedAt };
      chats.set(id, {
        row: { ...row, updatedAt }, session,
        runtime: usesSessionRuntime(session, false) ? runtimeFor(id)?.snapshot() : undefined,
      });
    }
    const eligible = pickSessions([...chats.values()], now, clients);
    const folders = new Map<string, string>();
    allowed = pathCheck(clients, folders);
    const verified = await Promise.all(rail.map(cwd => allowed({ cwd })));
    const safe = await Promise.all(eligible.map(async ({ row, session }) => {
      const source = session ?? savedPaths.get(row.id);
      const previous = published.get(row.id)?.paths;
      return await allowed(row) && (!source || await allowed(source)) && (!previous || await allowed(previous));
    }));
    return {
      name: await device,
      chats: eligible.filter((_, index) => safe[index]),
      rail: rail.filter((_, index) => verified[index]),
      seen: localEnvironment ? (omitted: string[]) =>
        seenCliProjects(localEnvironment, new Set(omitted.flatMap(path => [path, folders.get(path) ?? path]))) : undefined,
    };
  }

  async function load(id: string, clients: boolean) {
    const session = await peekSession(id);
    if (!session || session.id !== id) return null;
    savedPaths.set(id, { cwd: session.cwd, worktreeCwd: session.worktreeCwd });
    return shareable(session, clients) && await allowed(session) ? session : null;
  }

  async function runtime(id: string, published: HostSessionSummary, clients: boolean) {
    const current = store.session(id);
    if (!current || !await pathCheck(clients)(current)) return undefined;
    const session = store.session(id);
    if (!session || !usesSessionRuntime(session, false) || session.ephemeral || session.inboxAsk ||
      session.cwd !== current.cwd || session.worktreeCwd !== current.worktreeCwd ||
      session.cwd !== published.cwd || session.worktreeCwd !== published.worktreeCwd ||
      workspace().history.some(row => row.id === id && row.archived)) return undefined;
    return runtimeFor(id);
  }
  return { read, load, runtime, onPublished };
}

export function usePhoneHub(
  store: SessionStateStore,
  history: SessionSummary[],
  recents: RecentProject[],
  loadedProjects: ReadonlySet<string>,
  mainWindow: boolean,
) {
  const config = usePhoneHubConfig();
  const enabled = mainWindow && IS_MAC && config.enabled;
  const { machines, loaded } = useRemoteMachines(enabled);
  const machine = machines.find(machine => machine.id === config.machineId);
  const paired = loaded && !!machine;
  const localEnvironment = machine?.id === LOCAL_ENGINE_MACHINE_ID ? machine.environmentId : undefined;
  const workspace = useRef({ history, recents, loadedProjects });
  const publisher = useRef<ReturnType<typeof startPublisher> | undefined>(undefined);
  useEffect(() => {
    workspace.current = { history, recents, loadedProjects };
    publisher.current?.changed();
  }, [history, recents, loadedProjects]);

  useEffect(() => {
    if (!enabled || !paired) return;
    const hub = startPublisher({
      machineId: config.machineId, nodeId: config.nodeId, request: remoteRequest,
      ...workspaceSource(store, () => workspace.current, localEnvironment),
      saving: powerSaving, status: updateHubStatus,
    });
    publisher.current = hub;
    const stopSessions = store.observe(hub.changed);
    const stopPower = subscribePower(hub.changed);
    const stopPaths = subscribeProjectPathsChanged(hub.changed);
    const stopLabels = subscribeTabGroupLabels(hub.changed);
    window.addEventListener(TAB_GROUP_LOGOS_CHANGED, hub.changed);
    const watchRuntimes = () => [...listRuntimes().values()].map(runtime => runtime.subscribe(hub.changed));
    let watches = watchRuntimes();
    const stopRegistry = subscribeRuntimeRegistry(() => {
      for (const stop of watches) stop();
      watches = watchRuntimes();
      hub.changed();
    });
    return () => {
      publisher.current = undefined;
      // Turned off or moved: the old hub must forget these chats. A window
      // that only closes leaves them, to show as offline.
      const saved = readPhoneHubConfig();
      if (!saved.enabled || saved.machineId !== config.machineId) hub.retire();
      else hub.stop();
      stopSessions();
      stopPower();
      stopPaths();
      stopLabels();
      window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, hub.changed);
      stopRegistry();
      for (const stop of watches) stop();
    };
  }, [store, enabled, paired, config.machineId, config.nodeId, localEnvironment]);
}
