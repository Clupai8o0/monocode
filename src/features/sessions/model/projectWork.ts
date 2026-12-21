import { useCallback, useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import { sameProjectPath } from "../../projects/model/recents";
import { formatLiveElapsed, type LiveAgent } from "./liveAgents";
import { sessionWorking } from "./modelRuns";
import type { Session } from "./session";

export type ProjectWork = {
  /** Chats working right now (not done, not waiting on the user). */
  working: number;
  /** Chats waiting on an approval or a question. */
  needs: number;
  /** Chats that finished and have not been opened. */
  done: number;
  /** Work with no chat row of its own, such as orchestration workers. */
  hidden: number;
  /** In publication order: needs first, then working, then done. */
  chats: readonly LiveAgent[];
};

export const NO_PROJECT_WORK: ProjectWork = Object.freeze({
  working: 0,
  needs: 0,
  done: 0,
  hidden: 0,
  chats: Object.freeze([]),
});

/** Folders of sessions that are working but are not in the chat list. */
export function hiddenWorkPaths(
  sessions: readonly Session[],
  agents: readonly LiveAgent[],
  now: number,
): string[] {
  const listed = new Set(agents.map((agent) => agent.id));
  const paths: string[] = [];
  for (const session of sessions) {
    if (session.ephemeral || !session.cwd || listed.has(session.id)) continue;
    if (sessionWorking(session, now)) paths.push(session.cwd);
  }
  return paths;
}

export function projectWork(
  agents: readonly LiveAgent[],
  path: string,
  hiddenPaths: readonly string[] = [],
): ProjectWork {
  const chats = agents.filter((agent) => sameProjectPath(path, agent.cwd));
  let hidden = 0;
  for (const other of hiddenPaths) {
    if (sameProjectPath(path, other)) hidden++;
  }
  if (!chats.length && !hidden) return NO_PROJECT_WORK;
  let needs = 0;
  let done = 0;
  for (const chat of chats) {
    if (chat.done) done++;
    else if (chat.needsApproval) needs++;
  }
  return { working: chats.length - needs - done, needs, done, hidden, chats };
}

let agents: readonly LiveAgent[] = [];
let hiddenPaths: readonly string[] = [];
const snapshots = new Map<string, ProjectWork>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function sameChat(a: LiveAgent, b: LiveAgent) {
  return (
    a.id === b.id &&
    a.cwd === b.cwd &&
    a.harness === b.harness &&
    a.title === b.title &&
    a.activity === b.activity &&
    a.startedAt === b.startedAt &&
    a.durationMs === b.durationMs &&
    a.needsApproval === b.needsApproval &&
    a.done === b.done
  );
}

function refreshProject(key: string): ProjectWork {
  const next = projectWork(agents, key, hiddenPaths);
  if (next === NO_PROJECT_WORK) {
    snapshots.delete(key);
    return next;
  }
  const previous = snapshots.get(key);
  if (
    previous?.hidden === next.hidden &&
    previous.chats.length === next.chats.length &&
    next.chats.every((chat, index) => sameChat(chat, previous.chats[index]))
  ) {
    return previous;
  }
  snapshots.set(key, next);
  return next;
}

export function publishProjectWork(
  next: readonly LiveAgent[],
  nextHidden: readonly string[] = [],
): void {
  // A streamed batch can rebuild both lists without changing any row.
  if (
    next.length === agents.length &&
    nextHidden.length === hiddenPaths.length &&
    next.every((chat, index) => sameChat(chat, agents[index])) &&
    nextHidden.every((path, index) => path === hiddenPaths[index])
  ) {
    return;
  }
  agents = next;
  hiddenPaths = nextHidden;
  for (const key of snapshots.keys()) refreshProject(key);
  for (const listener of [...listeners]) listener();
}

export function useProjectWork(path: string): ProjectWork {
  const key = pathKey(path);
  const read = useCallback(
    () => snapshots.get(key) ?? refreshProject(key),
    [key],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** One line per chat, with a final count for any that did not fit. */
export function projectWorkLines(work: ProjectWork, now: number, limit = 6): string[] {
  const lines = work.chats.slice(0, Math.max(0, limit)).map((chat) => {
    if (chat.done) {
      const duration = chat.durationMs === undefined
        ? ""
        : ` · ${formatLiveElapsed(0, chat.durationMs)}`;
      return `Done: ${chat.title}${duration}`;
    }
    if (chat.needsApproval) return `Needs you: ${chat.title} · ${chat.activity}`;
    const parts = [`Working: ${chat.title}`];
    if (chat.activity !== "Working") parts.push(chat.activity);
    if (chat.startedAt !== undefined) parts.push(formatLiveElapsed(chat.startedAt, now));
    return parts.join(" · ");
  });
  const more = work.chats.length - lines.length;
  if (more) lines.push(`${more} more`);
  if (work.hidden && !work.working) lines.push("Working");
  return lines;
}

export function projectWorkLabel({ working, needs, done, hidden }: ProjectWork): string {
  const parts = [];
  if (working) parts.push(`${working} working`);
  else if (hidden) parts.push("working");
  if (needs) parts.push(`${needs} ${needs === 1 ? "needs" : "need"} you`);
  if (done) parts.push(`${done} done`);
  return parts.join(", ");
}
