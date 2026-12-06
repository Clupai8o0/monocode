import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { subscribeReviewChanged } from "../model/checkpoint";
import { listSessionTurns, type TurnSummary } from "../model/turnHistory";

/**
 * Slot 3: one chat's recorded turns, shared by every chip and rewind action
 * in that chat. Loaded when the chat opens, when a turn ends and when the
 * chat's review changes; never on a timer.
 */
export type SessionTurnsState = {
  /** Turns by id; null until the first load lands. */
  turns: ReadonlyMap<string, TurnSummary> | null;
  error: string | null;
};

const EMPTY: SessionTurnsState = { turns: null, error: null };

type Entry = {
  state: SessionTurnsState;
  listeners: Set<() => void>;
  scheduled: boolean;
  inFlight: boolean;
  /** A load was asked for while one was running; run once more after it. */
  dirty: boolean;
  unsubscribeReview: (() => void) | null;
};

const entries = new Map<string, Entry>();

function entryFor(sessionId: string): Entry {
  let entry = entries.get(sessionId);
  if (!entry) {
    entry = {
      state: EMPTY,
      listeners: new Set(),
      scheduled: false,
      inFlight: false,
      dirty: false,
      unsubscribeReview: null,
    };
    entries.set(sessionId, entry);
  }
  return entry;
}

function publish(entry: Entry, state: SessionTurnsState) {
  entry.state = state;
  for (const listener of [...entry.listeners]) listener();
}

function run(sessionId: string, entry: Entry) {
  entry.inFlight = true;
  void listSessionTurns(sessionId)
    .then(
      (turns) => {
        publish(entry, {
          turns: new Map(turns.map((turn) => [turn.turnId, turn])),
          error: null,
        });
      },
      (caught: unknown) => {
        publish(entry, {
          turns: entry.state.turns,
          error: caught instanceof Error ? caught.message : String(caught),
        });
      },
    )
    .finally(() => {
      entry.inFlight = false;
      if (entry.dirty) {
        entry.dirty = false;
        run(sessionId, entry);
      }
    });
}

/**
 * Ask for a fresh load. Requests in the same tick share one load, and a
 * request during a load runs one more after it, so the last state wins.
 */
export function refreshSessionTurns(sessionId: string) {
  if (!sessionId) return;
  const entry = entryFor(sessionId);
  if (entry.scheduled) return;
  entry.scheduled = true;
  queueMicrotask(() => {
    entry.scheduled = false;
    if (entry.inFlight) {
      entry.dirty = true;
      return;
    }
    run(sessionId, entry);
  });
}

function subscribe(sessionId: string, listener: () => void): () => void {
  const entry = entryFor(sessionId);
  const first = entry.listeners.size === 0;
  entry.listeners.add(listener);
  if (first) {
    entry.unsubscribeReview = subscribeReviewChanged((changed) => {
      if (!changed || changed === sessionId) refreshSessionTurns(sessionId);
    });
    // The chat just opened: read its turns once.
    refreshSessionTurns(sessionId);
  }
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      entry.unsubscribeReview?.();
      entry.unsubscribeReview = null;
    }
  };
}

/** Test hook: forget every cached chat. */
export function resetSessionTurnsForTest() {
  for (const entry of entries.values()) entry.unsubscribeReview?.();
  entries.clear();
}

/**
 * The chat's turns. Pass an empty id to opt out (remote chats, Monos).
 * A turn ending (busy → idle) reloads them.
 */
export function useSessionTurns(
  sessionId: string,
  busy: boolean,
): SessionTurnsState {
  const subscribeEntry = useCallback(
    (listener: () => void) =>
      sessionId ? subscribe(sessionId, listener) : () => undefined,
    [sessionId],
  );
  const snapshot = useCallback(
    () => (sessionId ? entryFor(sessionId).state : EMPTY),
    [sessionId],
  );
  const state = useSyncExternalStore(subscribeEntry, snapshot, snapshot);

  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) refreshSessionTurns(sessionId);
    wasBusy.current = busy;
  }, [busy, sessionId]);

  return state;
}

/** What the transcript's chips and rewind actions need from their chat. */
export type TurnTools = {
  sessionId: string;
  busy: boolean;
  turns: ReadonlyMap<string, TurnSummary> | null;
  /** Rewind the code to before this user message. Rejects with a reason. */
  onRewindCode?: (blockId: string) => Promise<void>;
};

export const TurnToolsContext = createContext<TurnTools | null>(null);

export function useTurnTools(): TurnTools | null {
  return useContext(TurnToolsContext);
}
