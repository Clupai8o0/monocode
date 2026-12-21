import { useSyncExternalStore } from "react";
import { textVersion } from "../../../platform/tauri/fs";
import { remoteRequest } from "../../connections/model/connections";
import { loadLearnSettings, subscribeLearnSettings } from "./learnSettings";
import { packsSnapshot } from "./packs";
import { addEvents, loadEvents, mergeEvents, subscribeProgress, validEvent } from "./progress";
import { isRecord, jsonStore } from "./storage";
import { HUB_DECK_DOC, HUB_LOG_DOC } from "./types";
import type { HubDeck, HubSyncStatus, LearnEvent, LoadedPack, PackLink } from "./types";

/** Calls one hub method. In the app: remoteRequest(machineId, method, params). Tests pass a fake hub. */
export type HubRequest = <T>(method: "sync.get" | "sync.put", params: Record<string, unknown>) => Promise<T>;

/** `sync.get` answer. rev 0 and body null when the document does not exist yet. */
export type HubDoc = { rev: number; body: string | null };

/** `sync.put` answer. */
export type HubPutResult = { ok: true; rev: number } | ({ ok: false; conflict: true } & HubDoc);

/** Valid events of a `learn-log` body. Throws on a body that is not a schema 1 HubLog. */
export function parseHubLog(body: string | null): LearnEvent[]
{
  if (body === null) {
    return [];
  }
  const log: unknown = JSON.parse(body);
  if (!isRecord(log) || log.schema !== 1 || !Array.isArray(log.events)) {
    throw new Error("Invalid Learn log");
  }
  return log.events.filter(validEvent);
}

/** JSON text of `{schema: 1, events}`, events merged and sorted (mergeEvents). */
export function encodeHubLog(events: readonly LearnEvent[]): string
{
  return JSON.stringify({ schema: 1, events: mergeEvents(events, []) });
}

/** Recompute against a fresh revision on every attempt, including deck comparisons. */
async function updateDoc<T>(
  request: HubRequest,
  name: string,
  change: (current: string | null) => { body?: string; result: T } | Promise<{ body?: string; result: T }>,
): Promise<T>
{
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rev, body } = await request<HubDoc>("sync.get", { name });
    if (!Number.isSafeInteger(rev) || rev < 0 || (rev === 0 ? body !== null : typeof body !== "string")) {
      throw new Error("Invalid Learn document");
    }
    const next = await change(body);
    if (next.body === undefined) {
      return next.result;
    }
    const put = await request<HubPutResult>("sync.put", { name, body: next.body, baseRev: rev });
    if (put.ok && put.rev === rev + 1) {
      return next.result;
    }
    if (put.ok || !put.conflict) {
      throw new Error("Invalid sync response");
    }
  }
  throw new Error("Sync conflict");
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
  return updateDoc(request, HUB_LOG_DOC, body => {
    const remote = parseHubLog(body);
    const events = mergeEvents(remote, local);
    const pushed = events.length - new Set(remote.map(event => event.id)).size;
    return {
      result: { events, pushed },
      body: pushed ? encodeHubLog(events) : undefined,
    };
  });
}

function deckLinks(links: PackLink[] = [], limit: number, video?: PackLink)
{
  const unique = new Map<string, PackLink>();
  if (video) {
    unique.set(video.url, { url: video.url, label: video.label || "Video" });
  }
  for (const { url, label } of links) {
    if (!unique.has(url)) {
      unique.set(url, label === undefined ? { url } : { url, label });
    }
    if (unique.size === limit) {
      break;
    }
  }
  return unique.size ? { links: [...unique.values()] } : {};
}

/** Publish recall cards, exercise titles and course and step links. Notes, tutor text and files stay local. */
export function buildDeck(packs: readonly LoadedPack[], newPerDay: number, now: number): HubDeck
{
  return {
    schema: 1, updatedAt: now, newPerDay,
    packs: packs.map(({ pack }) => ({
      slug: pack.slug, title: pack.title,
      ...deckLinks(pack.links, 12),
      units: pack.units.map(unit => ({
        id: unit.id, title: unit.title,
        steps: unit.steps.map(step => ({
          id: step.id, title: step.title,
          ...deckLinks(step.links, 13, step.video),
          cards: step.cards.map(({ id, kind, prompt, answer, example, why }) => ({
            id, kind, prompt, answer,
            ...(example !== undefined && { example }),
            ...(why !== undefined && { why }),
          })),
          ...(step.exercise && { exercise: { title: step.exercise.title } }),
        })),
      })),
    })),
  };
}

// Object field order is irrelevant, but the order of steps and cards matters.
function sameDeckValue(a: unknown, b: unknown): boolean
{
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, i) => sameDeckValue(value, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => sameDeckValue(a[key], b[key]));
  }
  return a === b;
}

const published = jsonStore("monocode.learn.publishedDecks", value => isRecord(value) ? value : {});

/** What changed here since this laptop last published to the hub. A removed pack maps to its published hash. */
type DeckChanges = { changed: Set<string>; removed: Map<string, string>; newPerDayChanged: boolean };

// Sorted keys, so a client that writes fields in another order hashes the same.
function canonical(value: unknown): unknown
{
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function packHash(pack: unknown): Promise<string>
{
  return textVersion(JSON.stringify(canonical(pack)));
}

function deckChanges(machineId: string, deck: HubDeck, hashes: Map<string, string>): DeckChanges
{
  const last = published.read()[machineId];
  const slugs = [...hashes.keys()];
  if (!isRecord(last)) {
    return { changed: new Set(slugs), removed: new Map(), newPerDayChanged: true };
  }
  if (last.v !== 2 || !isRecord(last.packs)) {
    // Development builds kept other hashes (one for the whole deck, or unsorted
    // keys), which can't tell whose copy the hub holds. Keep the hub's packs and
    // setting; only fill in gaps.
    return { changed: new Set(), removed: new Map(), newPerDayChanged: false };
  }
  const before = new Map(Object.entries(last.packs).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  return {
    changed: new Set(slugs.filter(slug => before.get(slug) !== hashes.get(slug))),
    removed: new Map([...before].filter(([slug]) => !hashes.has(slug))),
    newPerDayChanged: last.newPerDay !== deck.newPerDay,
  };
}

/**
 * Merge this laptop's packs into the hub's combined deck. Each laptop replaces
 * a pack only when its own copy changed since it last published, deletes a
 * pack it removed only while the hub still holds its copy, and puts back any
 * of its packs the hub lacks. newPerDay changes only when it changed here.
 */
export async function pushDeck(
  request: HubRequest,
  deck: HubDeck,
  machineId = loadLearnSettings().hub,
): Promise<"unchanged" | "pushed">
{
  const hashes = new Map<string, string>();
  for (const pack of deck.packs) {
    hashes.set(pack.slug, await packHash(pack));
  }
  const { changed, removed, newPerDayChanged } = deckChanges(machineId, deck, hashes);
  const result = await updateDoc<"unchanged" | "pushed">(request, HUB_DECK_DOC, async body => {
    if (body === null) {
      return { result: "pushed", body: JSON.stringify(deck) };
    }
    const current: unknown = JSON.parse(body);
    if (!isRecord(current) || current.schema !== 1 || !Array.isArray(current.packs)) {
      throw new Error("Invalid Learn deck");
    }
    // Rebuild from the latest revision on conflict so concurrent additions survive.
    const combined = new Map<string, unknown>();
    for (const pack of current.packs) {
      if (!isRecord(pack) || typeof pack.slug !== "string") {
        throw new Error("Invalid Learn deck");
      }
      combined.set(pack.slug, pack);
    }
    for (const [slug, hash] of removed) {
      // Another laptop may have published its own copy since; that one stays.
      const pack = combined.get(slug);
      if (pack !== undefined && await packHash(pack) === hash) {
        combined.delete(slug);
      }
    }
    for (const pack of deck.packs) {
      if (changed.has(pack.slug) || !combined.has(pack.slug)) {
        combined.set(pack.slug, pack);
      }
    }
    const packs = [...combined.values()];
    const newPerDay = newPerDayChanged || typeof current.newPerDay !== "number" ? deck.newPerDay : current.newPerDay;
    if (current.newPerDay === newPerDay && sameDeckValue(current.packs, packs)) {
      return { result: "unchanged" };
    }
    return { result: "pushed", body: JSON.stringify({ ...deck, newPerDay, packs }) };
  });
  published.write({ ...published.read(), [machineId]: { v: 2, packs: Object.fromEntries(hashes), newPerDay: deck.newPerDay } });
  return result;
}

export const HUB_SYNC_CHANGE_EVENT = "monocode:learn-hub-change";
const status = jsonStore<HubSyncStatus>("monocode.learn.hubStatus", value => ({
  machineId: isRecord(value) && typeof value.machineId === "string" ? value.machineId : "",
  lastSynced: isRecord(value) && typeof value.lastSynced === "number" ? value.lastSynced : 0,
  error: isRecord(value) && typeof value.error === "string" ? value.error : undefined,
  unsent: isRecord(value) && typeof value.unsent === "number" ? value.unsent : 0,
}));
const seen = jsonStore("monocode.learn.hubSeen", value => ({
  machineId: isRecord(value) && typeof value.machineId === "string" ? value.machineId : "",
  ids: isRecord(value) && Array.isArray(value.ids) ? value.ids.filter((id): id is string => typeof id === "string") : [],
}));

let counted: {
  machineId: string;
  local: LearnEvent[];
  last: ReturnType<typeof seen.read>;
  unsent: number;
} | undefined;

function countUnsent(machineId: string): number
{
  if (!machineId) {
    return 0;
  }
  const last = seen.read();
  const local = loadEvents();
  if (counted?.machineId === machineId && counted.local === local && counted.last === last) {
    return counted.unsent;
  }
  const ids = new Set(local.map(event => event.id));
  if (last.machineId === machineId) {
    for (const id of last.ids) {
      ids.delete(id);
    }
  }
  counted = { machineId, local, last, unsent: ids.size };
  return counted.unsent;
}

let snapshot: HubSyncStatus | undefined;

export function hubSyncStatus(): HubSyncStatus
{
  const machineId = loadLearnSettings().hub;
  const current = status.read();
  const lastSynced = current.machineId === machineId ? current.lastSynced : 0;
  const error = current.machineId === machineId ? current.error : undefined;
  const unsent = countUnsent(machineId);
  if (!snapshot || snapshot.machineId !== machineId || snapshot.lastSynced !== lastSynced ||
      snapshot.error !== error || snapshot.unsent !== unsent) {
    snapshot = { machineId, lastSynced, error, unsent };
  }
  return snapshot;
}

export function subscribeHubSync(onChange: () => void): () => void
{
  const stops = [
    status.subscribe(onChange), seen.subscribe(onChange),
    subscribeProgress(onChange), subscribeLearnSettings(onChange),
  ];
  return () => stops.forEach(stop => stop());
}

export function useHubSync(): HubSyncStatus
{
  return useSyncExternalStore(subscribeHubSync, hubSyncStatus, hubSyncStatus);
}

function syncError(error: unknown): string
{
  const message = String(error);
  if (/unsupported host method/i.test(message)) {
    return "Update MonoCode on the hub to sync Learn.";
  }
  if (/2 MB/i.test(message)) {
    return "Learn has more data than the hub can store. Your answers are saved here.";
  }
  if (/conflict/i.test(message)) {
    return "Another device is syncing. Answers will sync later.";
  }
  if (error instanceof SyntaxError || /Invalid Learn|Invalid sync/i.test(message)) {
    return "Couldn’t read Learn data from the hub. Your answers are saved here.";
  }
  return "Hub offline. Answers will sync later.";
}

function saveStatus(next: HubSyncStatus)
{
  status.write(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(HUB_SYNC_CHANGE_EVENT, { detail: next }));
  }
}

async function syncHub(machineId: string)
{
  const active = () => loadLearnSettings().hub === machineId;
  const request: HubRequest = (method, params) => {
    if (!active()) {
      throw new Error("Hub changed");
    }
    return remoteRequest(machineId, method, params);
  };
  try {
    const { events } = await syncLog(request, loadEvents());
    if (!active()) {
      return;
    }
    seen.write({ machineId, ids: events.map(event => event.id) });
    addEvents(events);
    // A loading or unavailable folder must not erase the phone's deck.
    const source = packsSnapshot();
    if (source.status === "ready" && !source.problems.length) {
      await pushDeck(request, buildDeck(source.packs, loadLearnSettings().newPerDay, Date.now()), machineId);
    }
    if (active()) {
      saveStatus({ machineId, lastSynced: Date.now(), unsent: countUnsent(machineId) });
    }
  } catch (error) {
    if (active()) {
      saveStatus({ ...hubSyncStatus(), error: syncError(error) });
    }
  }
}

let pending: { machineId: string; task: Promise<void> } | undefined;

/** One full sync with LearnSettings.hub: log both ways, then the deck. No-op when hub is "". */
export async function syncLearnHubNow(): Promise<void>
{
  const machineId = loadLearnSettings().hub;
  if (!machineId) {
    return;
  }
  if (pending && pending.machineId !== machineId) {
    await pending.task;
    if (loadLearnSettings().hub === machineId) {
      return syncLearnHubNow();
    }
    return;
  }
  pending ??= { machineId, task: syncHub(machineId).finally(() => { pending = undefined; }) };
  return pending.task;
}

/** Sync at start, 3 s after a local event, and every 60 s while the window has focus. Returns stop. */
export function startLearnHubSync(): () => void
{
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const stop = subscribeProgress(() => {
    const current = hubSyncStatus();
    if (current.machineId && current.unsent !== status.read().unsent) {
      saveStatus(current);
    }
    clearTimeout(timer);
    timer = setTimeout(async () => {
      // An answer can arrive after the running sync took its local snapshot.
      await pending?.task;
      if (!stopped) {
        void syncLearnHubNow();
      }
    }, 3000);
  });
  const poll = setInterval(() => {
    if (document.hasFocus()) {
      void syncLearnHubNow();
    }
  }, 60_000);
  void syncLearnHubNow();
  return () => {
    stopped = true;
    stop();
    clearTimeout(timer);
    clearInterval(poll);
  };
}
