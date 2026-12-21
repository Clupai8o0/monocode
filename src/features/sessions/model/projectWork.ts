import { useCallback, useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import { sameProjectPath } from "../../projects/model/recents";
import { formatLiveElapsed, type LiveAgent } from "./liveAgents";

export type ProjectWork = {
  /** Chats working right now (not done, not waiting on the user). */
  working: number;
  /** Chats waiting on an approval or a question. */
  needs: number;
  /** Chats that finished and have not been opened. */
  done: number;
  /** In publication order: needs first, then working, then done. */
  chats: readonly LiveAgent[];
};

export const NO_PROJECT_WORK: ProjectWork = Object.freeze({
  working: 0,
  needs: 0,
  done: 0,
  chats: Object.freeze([]),
});

export function projectWork(agents: readonly LiveAgent[], path: string): ProjectWork {
  const chats = agents.filter((agent) => sameProjectPath(path, agent.cwd));
  if (!chats.length) return NO_PROJECT_WORK;
  let needs = 0;
  let done = 0;
  for (const chat of chats) {
    if (chat.done) done++;
    else if (chat.needsApproval) needs++;
  }
  return { working: chats.length - needs - done, needs, done, chats };
}

let agents: readonly LiveAgent[] = [];
const snapshots = new Map<string, ProjectWork>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function sameChat(a: LiveAgent, b: LiveAgent) {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.activity === b.activity &&
    a.startedAt === b.startedAt &&
    a.durationMs === b.durationMs &&
    a.needsApproval === b.needsApproval &&
    a.done === b.done
  );
}

function refreshProject(key: string): ProjectWork {
  const next = projectWork(agents, key);
  if (next === NO_PROJECT_WORK) {
    snapshots.delete(key);
    return next;
  }
  const previous = snapshots.get(key);
  if (
    previous?.chats.length === next.chats.length &&
    next.chats.every((chat, index) => sameChat(chat, previous.chats[index]))
  ) {
    return previous;
  }
  snapshots.set(key, next);
  return next;
}

export function publishProjectWork(next: readonly LiveAgent[]): void {
  // A streamed batch can rebuild the entire list without changing any row.
  if (
    next === agents ||
    (next.length === agents.length &&
      next.every((chat, index) => {
        const prev = agents[index];
        return chat.cwd === prev.cwd && chat.harness === prev.harness && sameChat(chat, prev);
      }))
  ) return;
  agents = next;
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
  return lines;
}

export function projectWorkLabel({ working, needs, done }: ProjectWork): string {
  const parts = [];
  if (working) parts.push(`${working} working`);
  if (needs) parts.push(`${needs} ${needs === 1 ? "needs" : "need"} you`);
  if (done) parts.push(`${done} done`);
  return parts.join(", ");
}
