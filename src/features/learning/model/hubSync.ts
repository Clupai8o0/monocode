// Phase 2 contract (stub). Progress and cards shared with the phone through the
// hub's generic `sync.get` / `sync.put` documents. See
// docs/plans/2026-12-17-learn-phase-2.md, "Hub documents".

import type { HubDeck, HubSyncStatus, LearnEvent, LoadedPack } from "./types";

/** Calls one hub method. In the app: remoteRequest(machineId, method, params). Tests pass a fake hub. */
export type HubRequest = <T>(method: "sync.get" | "sync.put", params: Record<string, unknown>) => Promise<T>;

/** `sync.get` answer. rev 0 and body null when the document does not exist yet. */
export type HubDoc = { rev: number; body: string | null };

/** `sync.put` answer. */
export type HubPutResult = { ok: true; rev: number } | ({ ok: false; conflict: true } & HubDoc);

/** Valid events of a `learn-log` body. Throws on a body that is not a schema 1 HubLog. */
export function parseHubLog(body: string | null): LearnEvent[]
{
  throw new Error(`not built: parseHubLog ${body?.length}`);
}

/** JSON text of `{schema: 1, events}`, events merged and sorted (mergeEvents). */
export function encodeHubLog(events: readonly LearnEvent[]): string
{
  throw new Error(`not built: encodeHubLog ${events.length}`);
}

/**
 * Read the hub log, union it with `local` by id, write it back with the read
 * rev (compare-and-swap, at most 3 tries on conflict). Writes nothing when the
 * hub already holds every local event. Returns the merged log.
 */
export async function syncLog(
  request: HubRequest,
  local: readonly LearnEvent[],
): Promise<{ events: LearnEvent[]; pushed: number }>
{
  throw new Error(`not built: syncLog ${typeof request} ${local.length}`);
}

/** The phone's deck: packs without notes, videos, tutor text or exercise files. */
export function buildDeck(packs: readonly LoadedPack[], newPerDay: number, now: number): HubDeck
{
  throw new Error(`not built: buildDeck ${packs.length} ${newPerDay} ${now}`);
}

/** Write the deck when its packs or newPerDay differ from the hub copy (updatedAt is ignored when comparing). */
export async function pushDeck(request: HubRequest, deck: HubDeck): Promise<"unchanged" | "pushed">
{
  throw new Error(`not built: pushDeck ${typeof request} ${deck.packs.length}`);
}

export function hubSyncStatus(): HubSyncStatus
{
  throw new Error("not built: hubSyncStatus");
}

export function subscribeHubSync(onChange: () => void): () => void
{
  throw new Error(`not built: subscribeHubSync ${typeof onChange}`);
}

export function useHubSync(): HubSyncStatus
{
  throw new Error("not built: useHubSync");
}

/** One full sync with LearnSettings.hub: log both ways, then the deck. No-op when hub is "". */
export async function syncLearnHubNow(): Promise<void>
{
  throw new Error("not built: syncLearnHubNow");
}

/** Sync at start, 3 s after a local event, and every 60 s while the window has focus. Returns stop. */
export function startLearnHubSync(): () => void
{
  throw new Error("not built: startLearnHubSync");
}
