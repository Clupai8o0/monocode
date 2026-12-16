import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadyItem } from "./types";
import type { QuickLaunch } from "../../quick-composer/model/quickComposer";

const STORAGE_KEY = "monocode.readyList.v1";

function launch(overrides: Partial<QuickLaunch> = {}): QuickLaunch {
  return {
    prompt: "go",
    cwd: "/repo",
    harness: "claude",
    reveal: true,
    ...overrides,
  };
}

function item(
  partial: Partial<ReadyItem> & Pick<ReadyItem, "id" | "addedAt">,
): ReadyItem {
  return {
    project: "/repo",
    title: "Task",
    launch: launch(),
    reason: "suggested",
    ...partial,
  };
}

describe("readyList", () => {
  const storage = new Map<string, string>();
  const storageHandlers = new Set<(event: StorageEvent) => void>();

  beforeEach(() => {
    storage.clear();
    storageHandlers.clear();
    vi.stubGlobal("window", {
      addEventListener: (type: string, handler: (event: StorageEvent) => void) => {
        if (type === "storage") {
          storageHandlers.add(handler);
        }
      },
      removeEventListener: (type: string, handler: (event: StorageEvent) => void) => {
        if (type === "storage") {
          storageHandlers.delete(handler);
        }
      },
      dispatchEvent: (event: StorageEvent) => {
        for (const handler of storageHandlers) {
          handler(event);
        }
        return true;
      },
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    });
  });

  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  async function mod() {
    return import("./readyList");
  }

  it("adds items and dedupes by id", async () => {
    const { addReadyItem, readyItems } = await mod();
    const one = item({ id: "ready-a-1", addedAt: 10 });
    expect(addReadyItem(one)).toBe(true);
    expect(addReadyItem({ ...one, title: "Changed" })).toBe(false);
    expect(readyItems()).toHaveLength(1);
    expect(readyItems()[0].title).toBe("Task");
  });

  it("filters by project with trailing-slash normalization", async () => {
    const { addReadyItem, readyItems } = await mod();
    addReadyItem(item({ id: "a", project: "/foo", addedAt: 1 }));
    addReadyItem(item({ id: "b", project: "/bar/", addedAt: 2 }));
    expect(readyItems("/foo/").map((row) => row.id)).toEqual(["a"]);
    expect(readyItems("/bar").map((row) => row.id)).toEqual(["b"]);
  });

  it("filters by from in the hook snapshot", async () => {
    const { addReadyItem, readyItems } = await mod();
    addReadyItem(item({ id: "a", addedAt: 1, from: "sess-1" }));
    addReadyItem(item({ id: "b", addedAt: 2, from: "sess-2" }));
    expect(readyItems().filter((row) => row.from === "sess-1").map((row) => row.id)).toEqual([
      "a",
    ]);
  });

  it("marks started and clears only started items by id", async () => {
    const { addReadyItem, markReadyStarted, clearReadyItems, readyItems } = await mod();
    addReadyItem(item({ id: "a", addedAt: 1 }));
    addReadyItem(item({ id: "b", project: "/other", addedAt: 2 }));
    markReadyStarted("a", "session-9", 100);
    expect(readyItems()[0]).toMatchObject({
      startedAt: 100,
      sessionId: "session-9",
    });
    clearReadyItems(["a", "b"]);
    expect(readyItems().map((row) => row.id)).toEqual(["b"]);
  });

  it("keeps the Mono owner and completion recipient across a reload", async () => {
    const first = await mod();
    first.addReadyItem(item({
      id: "n", addedAt: 1, fromMonoId: "owner", notifyMonoId: "mono-1",
    }));
    vi.resetModules();
    const second = await mod();
    expect(second.readyItems()[0].fromMonoId).toBe("owner");
    expect(second.readyItems()[0].notifyMonoId).toBe("mono-1");
  });

  it("survives a fresh module read", async () => {
    const first = await mod();
    first.addReadyItem(item({ id: "persist", addedAt: 5 }));
    vi.resetModules();
    const second = await mod();
    expect(second.readyItems().map((row) => row.id)).toEqual(["persist"]);
  });

  it("returns empty on corrupt JSON and drops invalid rows", async () => {
    storage.set(STORAGE_KEY, "{nope");
    const { readyItems } = await mod();
    expect(readyItems()).toEqual([]);

    storage.set(
      STORAGE_KEY,
      JSON.stringify([
        item({ id: "good", addedAt: 1 }),
        { id: 3, title: "bad" },
        null,
      ]),
    );
    vi.resetModules();
    const { readyItems: again } = await mod();
    expect(again().map((row) => row.id)).toEqual(["good"]);
  });

  it("drops an invalid saved model without losing other launch settings", async () => {
    const saved = item({ id: "a", addedAt: 1 });
    storage.set(STORAGE_KEY, JSON.stringify([
      { ...saved, launch: { ...saved.launch, model: 9, workspaceMode: "worktree" } },
      item({ id: "b", addedAt: 2, launch: launch({ model: "valid" }) }),
    ]));
    const [a, b] = (await mod()).readyItems();
    expect(a.launch.model).toBeUndefined();
    expect(a.launch.workspaceMode).toBe("worktree");
    expect(b.launch.model).toBe("valid");
  });

  it("caps at 200 items, dropping oldest started first", async () => {
    const { addReadyItem, readyItems, markReadyStarted, __resetReadyCache } = await mod();
    __resetReadyCache();
    for (let i = 0; i < 200; i++) {
      addReadyItem(item({ id: `id-${i}`, addedAt: i }));
    }
    markReadyStarted("id-0", "s", 1);
    markReadyStarted("id-5", "s", 2);
    addReadyItem(item({ id: "id-new", addedAt: 999 }));
    const ids = new Set(readyItems().map((row) => row.id));
    expect(ids.has("id-new")).toBe(true);
    expect(ids.has("id-0")).toBe(false);
    expect(readyItems()).toHaveLength(200);
  });

  it("notifies subscribers on change and on storage events", async () => {
    const { addReadyItem, subscribeReady } = await mod();
    let calls = 0;
    const stop = subscribeReady(() => {
      calls++;
    });
    addReadyItem(item({ id: "x", addedAt: 1 }));
    expect(calls).toBe(1);
    globalThis.window.dispatchEvent({
      key: STORAGE_KEY,
      newValue: "[]",
    } as StorageEvent);
    expect(calls).toBe(2);
    stop();
  });

  it("keeps a stable snapshot per filter when two filters read in turn", async () => {
    const { addReadyItem, filteredSnapshot } = await import("./readyList");
    addReadyItem(item({ id: "ready-a-1", addedAt: 1, from: "a" }));
    const all = filteredSnapshot("/repo");
    const mine = filteredSnapshot("/repo", "a");
    expect(filteredSnapshot("/repo")).toBe(all);
    expect(filteredSnapshot("/repo", "a")).toBe(mine);
  });

  it("keeps worktree and runtime launch fields across a reload", async () => {
    const mod = await import("./readyList");
    mod.addReadyItem(item({ id: "ready-w-1", addedAt: 1, launch: launch({ workspaceMode: "worktree", runtimeMode: "plan" } as Partial<QuickLaunch>) }));
    mod.__resetReadyCache();
    const [row] = mod.readyItems("/repo");
    expect(row.launch).toMatchObject({ workspaceMode: "worktree", runtimeMode: "plan" });
  });

  it("keeps a new item in memory when storage refuses the write", async () => {
    const mod = await import("./readyList");
    vi.mocked(localStorage).setItem = () => { throw new Error("quota"); };
    expect(mod.addReadyItem(item({ id: "ready-q-1", addedAt: 1 }))).toBe(true);
    expect(mod.readyItems("/repo").map((row) => row.id)).toContain("ready-q-1");
  });

  it("keeps failed writes through later edits and merges another window's additions on recovery", async () => {
    const m = await mod();
    const a = item({ id: "a", addedAt: 1 });
    m.addReadyItem(a);
    const save = localStorage.setItem;
    localStorage.setItem = () => { throw new Error("quota"); };
    m.addReadyItem(item({ id: "b", addedAt: 2 }));
    m.addReadyItem(item({ id: "c", addedAt: 3 }));
    expect(m.readyItems().map((row) => row.id)).toEqual(["a", "b", "c"]);
    m.removeReadyItem("a");
    storage.set(STORAGE_KEY, JSON.stringify([a, item({ id: "d", addedAt: 4 })]));
    localStorage.setItem = save;
    m.markReadyStarted("b", "session", 5);
    m.__resetReadyCache();
    expect(m.readyItems().map((row) => row.id)).toEqual(["b", "c", "d"]);
    expect(m.readyItems()[0].startedAt).toBe(5);
  });
});
