import { invoke } from "@tauri-apps/api/core";

export type PrCard = {
  sessionId: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "merged" | "closed";
  passed: number;
  failed: number;
  pending: number;
  watching: boolean;
  wakes: number;
  polledAt: number | null;
  /**
   * Only on the answer to an agent's `prWatchSet`: what this pull request
   * already has that the agent was never told. It is not sent again.
   */
  news?: string;
};

/** Something that happened to a linked pull request, handed to one window once. */
export type PrEvent = {
  sessionId: string;
  kind: "wake" | "merged" | "closed";
  repo: string;
  number: number;
  title: string;
  url: string;
  head: string;
  /** The message for the agent, for a wake. */
  text: string;
};

/** Looks at every pull request that is due. `events` holds all that are still waiting, old and new. */
export function prWatchPoll(intervalMs: number): Promise<{ cards: PrCard[]; events: PrEvent[] }> {
  return invoke<{ cards: PrCard[]; events: PrEvent[] }>("pr_watch_poll", { intervalMs });
}

/** Takes a waiting event. Only one caller gets it; everyone else gets null. */
export function prWatchTake(sessionId: string, kind: PrEvent["kind"]): Promise<PrEvent | null> {
  return invoke<PrEvent | null>("pr_watch_take", { sessionId, kind });
}

/** Undoes a take of a wake. False: it could not (re-linked, or a newer event waits). */
export function prWatchPutBack(event: PrEvent): Promise<boolean> {
  return invoke<boolean>("pr_watch_put_back", { event });
}

export function prWatchCards(): Promise<PrCard[]> {
  return invoke<PrCard[]>("pr_watch_cards");
}

export function prWatchSet(sessionId: string, by: "person" | "agent" = "person"): Promise<PrCard> {
  return invoke<PrCard>("pr_watch_set", { sessionId, by });
}

export function prWatchClear(sessionId: string): Promise<void> {
  return invoke<void>("pr_watch_clear", { sessionId });
}
