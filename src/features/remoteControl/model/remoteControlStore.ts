import { useSyncExternalStore } from "react";
import type { RemoteControlState } from "./types";

const WANTED_KEY = "monocode.fork.remoteControl.sessions";
const REFUSED_KEY = "monocode.fork.remoteControl.offSessions";

const OFF: RemoteControlState = { status: "off" };
const WAITING: RemoteControlState = { status: "waiting" };

let wanted: Set<string> | null = null;
let refused: Set<string> | null = null;
const states = new Map<string, RemoteControlState>();
const listeners = new Set<() => void>();

function readIds(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(
      Array.isArray(raw)
        ? raw.filter((id): id is string => typeof id === "string" && !!id)
        : [],
    );
  } catch {
    return new Set();
  }
}

function wantedSet(): Set<string> {
  wanted ??= readIds(WANTED_KEY);
  return wanted;
}

function refusedSet(): Set<string> {
  refused ??= readIds(REFUSED_KEY);
  return refused;
}

function writeIds(key: string, ids: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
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
  return wantedSet().has(sessionId);
}

/**
 * The user's choice for this session: true on, false off, undefined when
 * they never chose, so Claude's startup setting decides.
 */
export function remoteControlWanted(
  sessionId: string,
): boolean | undefined {
  if (wantedSet().has(sessionId)) {
    return true;
  }
  return refusedSet().has(sessionId) ? false : undefined;
}

/** Remember that this session should run with Remote Control on, or off. */
export function setRemoteControlWanted(sessionId: string, on: boolean): void {
  if (remoteControlWanted(sessionId) === on) {
    return;
  }
  const add = on ? wantedSet() : refusedSet();
  const drop = on ? refusedSet() : wantedSet();
  add.add(sessionId);
  drop.delete(sessionId);
  writeIds(WANTED_KEY, wantedSet());
  writeIds(REFUSED_KEY, refusedSet());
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
  wantedSet().delete(sessionId);
  refusedSet().delete(sessionId);
  states.delete(sessionId);
  writeIds(WANTED_KEY, wantedSet());
  writeIds(REFUSED_KEY, refusedSet());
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
  wanted = null;
  refused = null;
  states.clear();
  notify();
}