import { useSyncExternalStore } from "react";
import type { RemoteControlState } from "./types";

const WANTED_KEY = "monocode.fork.remoteControl.sessions";
const REFUSED_KEY = "monocode.fork.remoteControl.offSessions";

const OFF: RemoteControlState = { status: "off" };
const WAITING: RemoteControlState = { status: "waiting" };

const choices = new Map<string, { raw: string | null; ids: Set<string> }>();
const states = new Map<string, RemoteControlState>();
const listeners = new Set<() => void>();

function readIds(key: string): Set<string> {
  // Another window can change either list before we receive a storage event.
  const cached = choices.get(key);
  try {
    const raw = localStorage.getItem(key);
    if (cached?.raw === raw) return cached.ids;
    const value = JSON.parse(raw ?? "[]");
    const ids = new Set(
      Array.isArray(value)
        ? value.filter((id): id is string => typeof id === "string" && !!id)
        : [],
    );
    choices.set(key, { raw, ids });
    return ids;
  } catch {
    if (cached) return cached.ids;
    const ids = new Set<string>();
    choices.set(key, { raw: null, ids });
    return ids;
  }
}

function updateId(key: string, sessionId: string, include: boolean): void {
  const ids = readIds(key);
  if (ids.has(sessionId) === include) return;
  if (include) {
    ids.add(sessionId);
  } else {
    ids.delete(sessionId);
  }
  try {
    const raw = JSON.stringify([...ids]);
    localStorage.setItem(key, raw);
    choices.set(key, { raw, ids });
  } catch {
    // Storage blocked: the choice lasts until the app quits.
  }
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function isWanted(sessionId: string): boolean {
  return readIds(WANTED_KEY).has(sessionId);
}

/**
 * The user's choice for this session: true on, false off, undefined when
 * they never chose, so Claude's startup setting decides.
 */
export function remoteControlWanted(
  sessionId: string,
): boolean | undefined {
  if (isWanted(sessionId)) {
    return true;
  }
  return readIds(REFUSED_KEY).has(sessionId) ? false : undefined;
}

/** Remember that this session should run with Remote Control on, or off. */
export function setRemoteControlWanted(sessionId: string, on: boolean): void {
  if (remoteControlWanted(sessionId) === on) {
    return;
  }
  updateId(WANTED_KEY, sessionId, on);
  updateId(REFUSED_KEY, sessionId, !on);
  notify();
}

export function remoteControlState(sessionId: string): RemoteControlState {
  return states.get(sessionId) ?? (isWanted(sessionId) ? WAITING : OFF);
}

export function setRemoteControlState(
  sessionId: string,
  state: RemoteControlState,
): void {
  if (state.status === "off") {
    states.delete(sessionId);
  } else {
    states.set(sessionId, state);
  }
  notify();
}

/** Its Claude stopped: Remote Control ended with it. */
export function remoteControlEnded(sessionId: string): void {
  if (!states.has(sessionId)) {
    return;
  }
  states.delete(sessionId);
  notify();
}

/** The phone link of a session with Remote Control on, if Claude gave one. */
export function remoteControlUrl(sessionId: string): string | undefined {
  const state = remoteControlState(sessionId);
  return state.status === "on" || state.status === "stopping"
    ? state.url
    : undefined;
}

/** Drop this session's wish and live state (for example when it is deleted). */
export function forgetRemoteControl(sessionId: string): void {
  updateId(WANTED_KEY, sessionId, false);
  updateId(REFUSED_KEY, sessionId, false);
  states.delete(sessionId);
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRemoteControl(sessionId: string): RemoteControlState {
  return useSyncExternalStore(subscribe, () => remoteControlState(sessionId));
}

/** Test seam. */
export function __resetRemoteControlStore(): void {
  choices.clear();
  states.clear();
  notify();
}
