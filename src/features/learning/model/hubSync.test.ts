// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { remoteRequest } from "../../connections/model/connections";
import demo from "./__fixtures__/demo-pack.json";
import {
  buildDeck, encodeHubLog, HUB_SYNC_CHANGE_EVENT, hubSyncStatus, parseHubLog, pushDeck, startLearnHubSync,
  subscribeHubSync, syncLearnHubNow, syncLog, type HubDoc, type HubRequest,
} from "./hubSync";
import { saveLearnSettings } from "./learnSettings";
import { packsSnapshot } from "./packs";
import { addEvents, loadEvents } from "./progress";
import { HUB_DECK_DOC, HUB_LOG_DOC, type HubDeck, type LearnEvent, type LoadedPack, type Pack } from "./types";

vi.mock("../../connections/model/connections", () => ({ remoteRequest: vi.fn() }));
vi.mock("./packs", () => ({
  packsSnapshot: vi.fn(() => ({ packs, status: "ready", problems: [] })),
}));

const remote = vi.mocked(remoteRequest);
const packs: LoadedPack[] = [{ dir: "/private", pack: demo as Pack }];
const first: LearnEvent = { id: "a", at: 1, type: "step-done", pack: "demo", step: "pairs" };
const second: LearnEvent = { ...first, id: "b", at: 2, type: "step-undone" };
const third: LearnEvent = { ...first, id: "c", at: 3, type: "exercise", result: "failed" };

function fakeHub()
{
  const docs = new Map<string, HubDoc>();
  const puts: string[] = [];
  const request: HubRequest = async <T>(method: string, params: Record<string, unknown>) => {
    const { name, body, baseRev } = params;
    if (typeof name !== "string") {
      throw new Error("Missing name");
    }
    const doc = docs.get(name) ?? { rev: 0, body: null };
    if (method === "sync.get") {
      return doc as T;
    }
    if (typeof body !== "string" || Buffer.byteLength(body) > 2 * 1024 * 1024) {
      throw new Error("Sync document must be JSON text up to 2 MB");
    }
    JSON.parse(body);
    puts.push(name);
    if (doc.rev !== baseRev) {
      return { ok: false, conflict: true, ...doc } as T;
    }
    const rev = doc.rev + 1;
    docs.set(name, { rev, body });
    return { ok: true, rev } as T;
  };
  function connect()
  {
    remote.mockImplementation((_, method, params) => {
      if (method !== "sync.get" && method !== "sync.put") {
        throw new Error(`Unexpected method ${method}`);
      }
      return request(method, params as Record<string, unknown>);
    });
  }
  return { docs, puts, request, connect };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  remote.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("checks the log envelope, filters invalid events and encodes a sorted union", () => {
  expect(parseHubLog(null)).toEqual([]);
  for (const body of ["{", "null", '{"schema":2,"events":[]}', '{"schema":1,"events":{}}']) {
    expect(() => parseHubLog(body)).toThrow();
  }
  expect(parseHubLog(JSON.stringify({ schema: 1, events: [null, second, third, {}] }))).toEqual([second, third]);
  expect(JSON.parse(encodeHubLog([third, first, third]))).toEqual({ schema: 1, events: [first, third] });
});

it("converges after two offline devices sync overlapping logs without duplicate writes", async () => {
  const hub = fakeHub();
  const laptop = await syncLog(hub.request, [second, first, first]);
  expect(laptop.pushed).toBe(2);
  const phone = await syncLog(hub.request, [third, second]);
  expect(phone).toEqual({ events: [first, second, third], pushed: 1 });
  expect(await syncLog(hub.request, laptop.events)).toEqual({ events: phone.events, pushed: 0 });
  expect(hub.puts).toEqual([HUB_LOG_DOC, HUB_LOG_DOC]);
});

it("merges a racing writer and retries against the newer revision", async () => {
  const hub = fakeHub();
  const racing: HubRequest = async (method, params) => {
    if (method === "sync.put" && !hub.docs.size) {
      await syncLog(hub.request, [first, second]);
    }
    return hub.request(method, params);
  };
  expect(await syncLog(racing, [second, third])).toEqual({ events: [first, second, third], pushed: 1 });
  expect(hub.docs.get(HUB_LOG_DOC)).toEqual({ rev: 2, body: encodeHubLog([first, second, third]) });
});

it("stops after three conflicting puts and leaves a too-large log intact", async () => {
  const hub = fakeHub();
  const racing: HubRequest = (method, params) => {
    if (method === "sync.put") {
      hub.docs.set(HUB_LOG_DOC, { rev: hub.puts.length + 1, body: encodeHubLog([first]) });
    }
    return hub.request(method, params);
  };
  await expect(syncLog(racing, [third])).rejects.toThrow();
  expect(hub.puts).toHaveLength(3);
  const large = [{ ...first, id: "π".repeat(1024 * 1024) }];
  await expect(syncLog(hub.request, large)).rejects.toThrow(/2 MB/);
  expect(large).toHaveLength(1);
  expect(hub.docs.get(HUB_LOG_DOC)?.body).toBe(encodeHubLog([first]));
});

it("projects only recall fields and rewrites the deck only for substantive changes", async () => {
  const hub = fakeHub();
  const source = structuredClone(packs);
  source[0].pack.tutor = "private";
  const guide = { url: "https://example.org/guide", file: "private.md" };
  source[0].pack.links = [guide];
  const step = source[0].pack.units[0].steps[0];
  step.links = [guide, { url: step.video!.url, label: "Duplicate" }];
  Object.assign(step.exercise!, { dir: "src", file: "x", test: "cmd", tests: ["a"], xp: 4 });
  const deck = buildDeck(source, 5, 1);
  expect(deck.packs[0].links).toStrictEqual([{ url: guide.url }]);
  expect(deck.packs[0].units[0].steps[0]).toStrictEqual({
    id: step.id, title: step.title, cards: step.cards, exercise: { title: step.exercise!.title },
    links: [{ url: step.video!.url, label: "Pairs" }, { url: guide.url }],
  });
  expect(JSON.stringify(deck)).not.toMatch(/"(dir|file|test|tests|xp|note|video|tutor|minutes)":/);
  expect(await pushDeck(hub.request, deck)).toBe("pushed");
  delete source[0].pack.tutor;
  expect(await pushDeck(hub.request, buildDeck(source, 5, 2))).toBe("unchanged");
  expect(await pushDeck(hub.request, buildDeck(packs, 5, 3))).toBe("pushed");
  expect(await pushDeck(hub.request, buildDeck(packs, 6, 4))).toBe("pushed");
  expect(await pushDeck(hub.request, buildDeck([], 6, 5))).toBe("pushed");
  expect(hub.puts).toHaveLength(4);
});

it("keeps the first URL occurrence, labels an untitled video and caps both lists", () => {
  const source = structuredClone(packs);
  const pack = source[0].pack;
  const links = Array.from({ length: 15 }, (_, i) => ({ url: `https://example.org/${i}`, label: `Link ${i}` }));
  pack.links = links;
  const step = pack.units[0].steps[0];
  step.video = { url: "https://example.org/video" };
  step.links = [links[0], { url: links[0].url, label: "Duplicate" }, ...links.slice(1)];
  const deck = buildDeck(source, 5, 1);
  expect(deck.packs[0].links).toStrictEqual(links.slice(0, 12));
  expect(deck.packs[0].units[0].steps[0].links).toStrictEqual([
    { url: step.video.url, label: "Video" }, ...links.slice(0, 12),
  ]);
});

it("keeps the original deck bytes and skips the write when there are no links or videos", async () => {
  const hub = fakeHub();
  const step = { id: "rows", title: "Rows", cards: [{ id: "n", kind: "cost" as const, prompt: "Time?", answer: "O(n)" }] };
  const unit = { id: "tiles", title: "Tiles" };
  const previous = JSON.stringify({
    schema: 1, updatedAt: 1, newPerDay: 5,
    packs: [{ slug: "demo", title: "Demo", units: [{ ...unit, steps: [step] }] }],
  });
  hub.docs.set(HUB_DECK_DOC, { rev: 1, body: previous });
  const pack = { ...packs[0].pack, links: [], units: [{ ...unit, steps: [{ ...step, xp: 5, links: [] }] }] };
  const deck = buildDeck([{ ...packs[0], pack }], 5, 1);
  expect(JSON.stringify(deck)).toBe(previous);
  expect(JSON.stringify(deck)).not.toContain('"links":');
  expect(await pushDeck(hub.request, deck)).toBe("unchanged");
  expect(hub.puts).toHaveLength(0);
});

it("merges two laptops' decks, publishing only local changes and removing only previously published slugs", async () => {
  const hub = fakeHub();
  hub.connect();
  const laptop = localStorage;
  const desktop = sessionStorage;
  const readDeck = () => JSON.parse(hub.docs.get(HUB_DECK_DOC)!.body!) as HubDeck;
  const other = { ...packs[0], pack: { ...packs[0].pack, slug: "other" } };
  async function sync(device: Storage, source: LoadedPack[], newPerDay: number)
  {
    vi.stubGlobal("localStorage", device);
    saveLearnSettings({ hub: "shared", newPerDay });
    vi.mocked(packsSnapshot).mockReturnValueOnce({
      folder: "/packs", packs: source, status: "ready", problems: [], readAt: 1,
    });
    await syncLearnHubNow();
    expect(hubSyncStatus().error).toBeUndefined();
  }
  await sync(laptop, packs, 5);
  await sync(desktop, [other], 9);
  expect(readDeck().packs.map(pack => pack.slug).sort()).toEqual(["demo", "other"]);
  expect(readDeck().newPerDay).toBe(9);
  await sync(laptop, packs, 5);
  await sync(desktop, [other], 9);
  expect(hub.puts).toEqual([HUB_DECK_DOC, HUB_DECK_DOC]);

  const revised = { ...packs[0], pack: { ...packs[0].pack, title: "Revised" } };
  await sync(laptop, [revised], 5);
  expect(readDeck().packs).toHaveLength(2);
  expect(readDeck().packs.find(pack => pack.slug === "demo")?.title).toBe("Revised");
  // The laptop's newPerDay did not change, so the desktop's later setting stays.
  expect(readDeck().newPerDay).toBe(9);
  await sync(laptop, [revised], 6);
  expect(readDeck().newPerDay).toBe(6);
  await sync(laptop, [], 6);
  expect(readDeck().packs.map(pack => pack.slug)).toEqual(["other"]);
  await sync(desktop, [other], 9);
  expect(hub.puts).toHaveLength(5);
});

it("tracks each hub separately and retries a failed deck write", async () => {
  const a = fakeHub();
  const b = fakeHub();
  saveLearnSettings({ hub: "a" });
  a.connect();
  await syncLearnHubNow();
  saveLearnSettings({ hub: "b" });
  b.connect();
  remote.mockResolvedValueOnce({ rev: 0, body: null }).mockResolvedValueOnce({ rev: 0, body: null })
    .mockRejectedValueOnce("Offline");
  await syncLearnHubNow();
  expect(hubSyncStatus().error).toMatch(/offline/i);
  await syncLearnHubNow();
  expect(b.puts).toEqual([HUB_DECK_DOC]);
  saveLearnSettings({ hub: "a" });
  a.connect();
  remote.mockClear();
  await syncLearnHubNow();
  expect(remote.mock.calls.map(([, , params]) => params)).toEqual([{ name: HUB_LOG_DOC }, { name: HUB_DECK_DOC }]);
  expect(a.puts).toEqual([HUB_DECK_DOC]);
});

it("keeps a pack added by another laptop during a conflicting deck write", async () => {
  const hub = fakeHub();
  const local = buildDeck(packs, 5, 1);
  const concurrent = buildDeck(packs, 7, 2);
  concurrent.packs[0].slug = "concurrent";
  const racing: HubRequest = (method, params) => {
    if (method === "sync.put" && !hub.docs.size) {
      hub.docs.set(HUB_DECK_DOC, { rev: 1, body: JSON.stringify(concurrent) });
    }
    return hub.request(method, params);
  };
  expect(await pushDeck(racing, local)).toBe("pushed");
  const doc = hub.docs.get(HUB_DECK_DOC)!;
  expect(doc.rev).toBe(2);
  expect(JSON.parse(doc.body!)).toEqual({ ...local, packs: [...concurrent.packs, ...local.packs] });
});

it("re-reads after a deck conflict and sees the same deck already written", async () => {
  const hub = fakeHub();
  const deck = buildDeck(packs, 5, 1);
  let reads = 0;
  const racing: HubRequest = async (method, params) => {
    if (method === "sync.get") {
      reads++;
    } else if (!hub.docs.size) {
      await pushDeck(hub.request, deck);
    }
    return hub.request(method, params);
  };
  expect(await pushDeck(racing, deck)).toBe("unchanged");
  expect(reads).toBe(2);
  expect(hub.docs.get(HUB_DECK_DOC)?.rev).toBe(1);
});

it("puts back a pack the hub lost even when this laptop's copy did not change", async () => {
  const hub = fakeHub();
  const deck = buildDeck(packs, 5, 1);
  expect(await pushDeck(hub.request, deck, "hub")).toBe("pushed");
  hub.docs.set(HUB_DECK_DOC, { rev: 2, body: JSON.stringify({ ...deck, packs: [] }) });
  expect(await pushDeck(hub.request, buildDeck(packs, 5, 2), "hub")).toBe("pushed");
  expect((JSON.parse(hub.docs.get(HUB_DECK_DOC)!.body!) as HubDeck).packs.map(pack => pack.slug)).toEqual(["demo"]);
});

it("keeps another laptop's newer copy of a shared pack until this laptop's copy changes", async () => {
  const hub = fakeHub();
  const readDeck = () => JSON.parse(hub.docs.get(HUB_DECK_DOC)!.body!) as HubDeck;
  const revised = [{ ...packs[0], pack: { ...packs[0].pack, title: "Revised" } }];
  expect(await pushDeck(hub.request, buildDeck(packs, 5, 1), "hub")).toBe("pushed");
  vi.stubGlobal("localStorage", sessionStorage);
  expect(await pushDeck(hub.request, buildDeck(revised, 5, 2), "hub")).toBe("pushed");
  vi.unstubAllGlobals();
  expect(await pushDeck(hub.request, buildDeck(packs, 5, 3), "hub")).toBe("unchanged");
  expect(readDeck().packs[0].title).toBe("Revised");
  const edited = [{ ...packs[0], pack: { ...packs[0].pack, title: "Edited here" } }];
  expect(await pushDeck(hub.request, buildDeck(edited, 5, 4), "hub")).toBe("pushed");
  expect(readDeck().packs[0].title).toBe("Edited here");
  expect(hub.puts).toHaveLength(3);
});

it("removes a pack only while the hub still holds this laptop's copy", async () => {
  const hub = fakeHub();
  const readDeck = () => JSON.parse(hub.docs.get(HUB_DECK_DOC)!.body!) as HubDeck;
  const special = { ...packs[0], pack: { ...packs[0].pack, slug: "constructor" } };
  expect(await pushDeck(hub.request, buildDeck([...packs, special], 5, 1), "hub")).toBe("pushed");
  vi.stubGlobal("localStorage", sessionStorage);
  const revised = [{ ...packs[0], pack: { ...packs[0].pack, title: "Revised" } }];
  expect(await pushDeck(hub.request, buildDeck(revised, 5, 2), "hub")).toBe("pushed");
  vi.unstubAllGlobals();
  // This laptop drops both packs: its own constructor copy goes, the other laptop's revision stays.
  expect(await pushDeck(hub.request, buildDeck([], 5, 3), "hub")).toBe("pushed");
  expect(readDeck().packs.map(pack => [pack.slug, pack.title])).toEqual([["demo", "Revised"]]);
});

it("carries on from a deck published by an earlier build without touching other laptops' packs", async () => {
  const hub = fakeHub();
  const readDeck = () => JSON.parse(hub.docs.get(HUB_DECK_DOC)!.body!) as HubDeck;
  const deck = buildDeck(packs, 6, 1);
  const kept = { ...deck.packs[0], slug: "kept" };
  const revised = { ...deck.packs[0], title: "Revised" };
  hub.docs.set(HUB_DECK_DOC, { rev: 1, body: JSON.stringify({ ...deck, newPerDay: 9, packs: [kept] }) });
  localStorage.setItem("monocode.learn.publishedDecks", JSON.stringify({
    hub: { hash: "old", slugs: ["demo", "kept"] }, other: { packs: { demo: "unsorted" }, newPerDay: 6 },
  }));
  // The hub lost demo, so it goes back; kept was removed here but its owner is unknown, so it stays.
  expect(await pushDeck(hub.request, deck, "hub")).toBe("pushed");
  expect(readDeck().packs.map(pack => pack.slug)).toEqual(["kept", "demo"]);
  expect(readDeck().newPerDay).toBe(9);
  hub.docs.set(HUB_DECK_DOC, { rev: 3, body: JSON.stringify({ ...deck, newPerDay: 9, packs: [revised] }) });
  expect(await pushDeck(hub.request, deck, "hub")).toBe("unchanged");
  expect(readDeck().packs[0].title).toBe("Revised");
  // A per-pack record without the version can't be trusted either: its old hash must not read as a local change.
  expect(await pushDeck(hub.request, deck, "other")).toBe("unchanged");
  expect(readDeck().packs[0].title).toBe("Revised");
});

it("removes this laptop's pack even when the hub wrote its fields in another order", async () => {
  const hub = fakeHub();
  const deck = buildDeck(packs, 5, 1);
  expect(await pushDeck(hub.request, deck, "hub")).toBe("pushed");
  const { units, title, slug } = deck.packs[0];
  hub.docs.set(HUB_DECK_DOC, { rev: 2, body: JSON.stringify({ ...deck, packs: [{ units, title, slug }] }) });
  expect(await pushDeck(hub.request, buildDeck([], 5, 2), "hub")).toBe("pushed");
  expect((JSON.parse(hub.docs.get(HUB_DECK_DOC)!.body!) as HubDeck).packs).toEqual([]);
});

it("ignores object key order when comparing a deck from another client", async () => {
  const hub = fakeHub();
  const deck = buildDeck(packs, 5, 1);
  const { title, slug, units } = deck.packs[0];
  const body = JSON.stringify({ ...deck, packs: [{ title, slug, units }] });
  hub.docs.set(HUB_DECK_DOC, { body, rev: 1 });
  expect(await pushDeck(hub.request, deck)).toBe("unchanged");
  expect(hub.puts).toHaveLength(0);
});

it("waits for the old request when switching hubs and ignores its late response", async () => {
  const hub = fakeHub();
  let finish!: (doc: HubDoc) => void;
  remote.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  hub.connect();
  saveLearnSettings({ hub: "old" });
  const old = syncLearnHubNow();
  saveLearnSettings({ hub: "new" });
  addEvents([second]);
  const next = syncLearnHubNow();
  expect(remote).toHaveBeenCalledOnce();
  finish({ rev: 1, body: encodeHubLog([first]) });
  await Promise.all([old, next]);
  expect(loadEvents()).toEqual([second]);
  expect(hub.docs.get(HUB_LOG_DOC)?.body).toBe(encodeHubLog([second]));
  expect(hubSyncStatus()).toMatchObject({ machineId: "new", unsent: 0 });
});

it("merges with edits made during a push and counts those edits as unsent", async () => {
  const hub = fakeHub();
  await syncLog(hub.request, [first]);
  hub.connect();
  remote.mockResolvedValueOnce(hub.docs.get(HUB_LOG_DOC)).mockImplementationOnce((_, method, params) => {
    expect(method).toBe("sync.put");
    addEvents([third]);
    return hub.request("sync.put", params as Record<string, unknown>);
  });
  saveLearnSettings({ hub: "desk" });
  addEvents([second]);
  await syncLearnHubNow();
  expect(loadEvents()).toEqual([first, second, third]);
  expect(hubSyncStatus().unsent).toBe(1);
  await syncLearnHubNow();
  expect(hubSyncStatus().unsent).toBe(0);
});

it("keeps local answers after a failed put and reports only unsent ids until retry", async () => {
  const hub = fakeHub();
  await syncLog(hub.request, [first]);
  hub.connect();
  await syncLearnHubNow();
  expect(remote).not.toHaveBeenCalled();
  saveLearnSettings({ hub: "desk" });
  const changed = vi.fn();
  const stop = subscribeHubSync(changed);
  try {
    await syncLearnHubNow();
    expect(loadEvents()).toEqual([first]);
    expect(hubSyncStatus()).toBe(hubSyncStatus());
    expect(hubSyncStatus()).toMatchObject({ machineId: "desk", unsent: 0 });
    const lastSynced = hubSyncStatus().lastSynced;
    expect(lastSynced).toBeGreaterThan(0);
    addEvents([second]);
    expect(hubSyncStatus().unsent).toBe(1);
    remote.mockResolvedValueOnce(hub.docs.get(HUB_LOG_DOC)).mockRejectedValueOnce("Offline");
    await syncLearnHubNow();
    expect(loadEvents()).toEqual([first, second]);
    expect(hubSyncStatus()).toMatchObject({ lastSynced, unsent: 1, error: "Hub offline. Answers will sync later." });
    remote.mockRejectedValueOnce(new Error("Unsupported host method"));
    await syncLearnHubNow();
    expect(hubSyncStatus().error).toBe("Update MonoCode on the hub to sync Learn.");
    await syncLearnHubNow();
    expect(hubSyncStatus().error).toBeUndefined();
    expect(hubSyncStatus().unsent).toBe(0);
    expect(changed).toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("monocode.learn.hubStatus")!)).toEqual(hubSyncStatus());
    saveLearnSettings({ hub: "other" });
    expect(hubSyncStatus()).toMatchObject({ machineId: "other", unsent: 2, lastSynced: 0 });
  } finally {
    stop();
  }
});

it("debounces edits, shares in-flight syncs, polls only in focus and stops cleanly", async () => {
  vi.useFakeTimers();
  const hub = fakeHub();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  hub.connect();
  saveLearnSettings({ hub: "desk" });
  const reads = () => remote.mock.calls.filter(([, method, params]) =>
    method === "sync.get" && (params as { name: string }).name === HUB_LOG_DOC).length;
  const stop = startLearnHubSync();
  try {
    await Promise.all([syncLearnHubNow(), syncLearnHubNow()]);
    expect(reads()).toBe(1);
    const changed = vi.fn();
    window.addEventListener(HUB_SYNC_CHANGE_EVENT, changed, { once: true });
    addEvents([first]);
    expect(changed).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem("monocode.learn.hubStatus")!).unsent).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    addEvents([second]);
    await vi.advanceTimersByTimeAsync(2999);
    expect(reads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(55_000);
    expect(reads()).toBe(2);
    focus.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(3);
  } finally {
    stop();
  }
  addEvents([third]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reads()).toBe(3);
});
