import type { ReadyItem } from "./types";

/**
 * Slot 13: the window that owns sessions registers how a Ready item is
 * launched (as a background tab), so project home and the chat's Ready card
 * can start picked items without reaching into App.
 */
type Starter = (item: ReadyItem) => Promise<string>;

let starter: Starter | null = null;

export function setReadyStarter(next: Starter | null): void {
  starter = next;
}

/** The session ID a Ready item opens as: the one `sessions.start` would have used. */
export function readySessionId(item: ReadyItem): string {
  return item.id.replace(/^ready-/, "app-");
}

/**
 * Starts each item in order; one that fails is skipped and reported. Returns
 * the IDs that started.
 */
export async function startReadyItems(
  items: readonly ReadyItem[],
): Promise<{ started: string[]; failed: { id: string; error: string }[] }> {
  const started: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const item of items) {
    if (item.startedAt) continue;
    if (!starter) {
      failed.push({ id: item.id, error: "Sessions can't start in this window" });
      continue;
    }
    try {
      started.push(await starter(item));
    } catch (error) {
      failed.push({
        id: item.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { started, failed };
}
