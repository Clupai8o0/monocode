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
};

export function prWatchCards(): Promise<PrCard[]> {
  return invoke<PrCard[]>("pr_watch_cards");
}

export function prWatchSet(sessionId: string): Promise<PrCard> {
  return invoke<PrCard>("pr_watch_set", { sessionId, by: "person" });
}

export function prWatchClear(sessionId: string): Promise<void> {
  return invoke<void>("pr_watch_clear", { sessionId });
}
