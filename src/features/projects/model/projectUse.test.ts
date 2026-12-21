// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  dropProjectUse,
  loadProjectUse,
  markProjectsUsed,
  moveProjectUse,
  seedProjectUse,
  subscribeProjectUse,
  useProjectUseTracking,
} from "./projectUse";

const KEY = "monocode.projectLastUsed";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("ignores bad data and keeps a stable snapshot until storage changes", () => {
  for (const raw of ["{", "null", "42", "[10]"]) {
    localStorage.setItem(KEY, raw);
    expect(loadProjectUse()).toEqual({});
  }
  localStorage.setItem(KEY, '{"/a":2,"/b":"1","/c":null,"/d":1e400}');
  const snapshot = loadProjectUse();
  expect(snapshot).toEqual({ "/a": 2 });
  expect(loadProjectUse()).toBe(snapshot);
  markProjectsUsed(["/a/"], 3);
  expect(loadProjectUse()).toEqual({ "/a": 3 });
  expect(snapshot).toEqual({ "/a": 2 });
});

it("keeps only the newest 200 stamps, even when seeded out of order", () => {
  const projects = Array.from({ length: 201 }, (_, i) => ({
    path: `/work/${i}`,
    openedAt: i + 1,
  }));
  seedProjectUse(projects);
  expect(loadProjectUse()["/work/0"]).toBeUndefined();
  markProjectsUsed(["/work/0"], 300);
  const use = loadProjectUse();
  expect(Object.keys(use)).toHaveLength(200);
  expect(use["/work/0"]).toBe(300);
  expect(use["/work/1"]).toBeUndefined();
  expect(use["/work/2"]).toBe(3);
  expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!))).toHaveLength(200);
  const write = vi.spyOn(localStorage, "setItem");
  seedProjectUse(projects);
  expect(write).not.toHaveBeenCalled();
});

it("bounds oversized saved data without writing it back on read", () => {
  const entries = Array.from({ length: 205 }, (_, i) => [`/work/${i}`, i]);
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  const write = vi.spyOn(localStorage, "setItem");
  expect(Object.keys(loadProjectUse())).toHaveLength(200);
  expect(loadProjectUse()["/work/4"]).toBeUndefined();
  expect(loadProjectUse()["/work/204"]).toBe(204);
  expect(write).not.toHaveBeenCalled();
});

it("seeds only missing projects with a positive opening time", () => {
  markProjectsUsed(["C:\\Work\\App"], 10);
  seedProjectUse([
    { path: "c:/work/app/", openedAt: 20 },
    { path: "/new/", openedAt: 30 },
    { path: "/zero", openedAt: 0 },
    { path: "/negative", openedAt: -1 },
  ]);
  expect(loadProjectUse()).toEqual({ "c:/work/app": 10, "/new": 30 });
});

it("moves the newer stamp on a rename and drops the normalized path", () => {
  markProjectsUsed(["/old", "/other"], 5);
  markProjectsUsed(["/new"], 9);
  moveProjectUse("/old/", "/new");
  expect(loadProjectUse()).toEqual({ "/other": 5, "/new": 9 });
  moveProjectUse("/new", "/other/");
  expect(loadProjectUse()).toEqual({ "/other": 9 });
  dropProjectUse("/other/");
  expect(loadProjectUse()).toEqual({});
});

it("writes and notifies once per actual change and hears other windows", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeProjectUse(listener);
  const write = vi.spyOn(localStorage, "setItem");
  try {
    markProjectsUsed(["/a", "/b"], 5);
    markProjectsUsed(["/a/"], 5);
    markProjectsUsed([]);
    seedProjectUse([{ path: "/a", openedAt: 8 }]);
    moveProjectUse("/a", "/a/");
    moveProjectUse("/missing", "/b");
    dropProjectUse("/missing");
    expect(write).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);

    seedProjectUse([{ path: "/c", openedAt: 7 }]);
    moveProjectUse("/a", "/d");
    dropProjectUse("/b");
    expect(listener).toHaveBeenCalledTimes(4);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(listener).toHaveBeenCalledTimes(5);
  } finally {
    unsubscribe();
  }
  markProjectsUsed(["/a"], 10);
  window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
  expect(listener).toHaveBeenCalledTimes(5);
});

it("tolerates unavailable storage without notifying about a failed write", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeProjectUse(listener);
  try {
    vi.stubGlobal("localStorage", {
      getItem() { throw new Error("private mode"); },
      setItem() { throw new Error("quota"); },
    });
    expect(loadProjectUse()).toEqual({});
    markProjectsUsed(["/a"], 2);
    expect(listener).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

it("seeds recents, skips the first busy snapshot and stamps both transitions", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const now = vi.spyOn(Date, "now").mockReturnValue(10);
  function Tracker({ busy, openedAt }: { busy: string[]; openedAt: number }) {
    useProjectUseTracking(busy, [{ path: "/a", openedAt }]);
    return null;
  }
  const render = (busy: string[], openedAt: number) =>
    act(() => root.render(createElement(Tracker, { busy, openedAt })));
  try {
    render(["/running"], 0);
    expect(loadProjectUse()).toEqual({});
    render(["/running/"], 2);
    expect(loadProjectUse()).toEqual({ "/a": 2 });
    render(["/running", "/a"], 3);
    expect(loadProjectUse()).toEqual({ "/a": 10 });
    now.mockReturnValue(20);
    render(["/a/"], 4);
    expect(loadProjectUse()).toEqual({ "/a": 10, "/running": 20 });
    now.mockReturnValue(30);
    render([], 5);
    expect(loadProjectUse()).toEqual({ "/a": 30, "/running": 20 });
  } finally {
    act(() => root.unmount());
  }
});

it("counts a second run starting or ending in a busy project as use", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const now = vi.spyOn(Date, "now");
  const root = createRoot(document.createElement("div"));
  const recents = [{ path: "/a", openedAt: 1 }];
  function Tracker({ busy }: { busy: string[] }) {
    useProjectUseTracking(busy, recents);
    return null;
  }
  const render = (busy: string[], at: number) => {
    now.mockReturnValue(at);
    act(() => root.render(createElement(Tracker, { busy })));
  };
  try {
    render([], 5);
    render(["/a"], 10);
    expect(loadProjectUse()).toEqual({ "/a": 10 });
    render(["/a", "/a/"], 20);
    expect(loadProjectUse()).toEqual({ "/a": 20 });
    render(["/a/", "/a"], 25);
    expect(loadProjectUse()).toEqual({ "/a": 20 });
    render(["/a"], 30);
    expect(loadProjectUse()).toEqual({ "/a": 30 });
    render([], 40);
    expect(loadProjectUse()).toEqual({ "/a": 40 });
  } finally {
    act(() => root.unmount());
  }
});

it("keeps a busy project's stamp when it is renamed", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const now = vi.spyOn(Date, "now").mockReturnValue(10);
  const root = createRoot(document.createElement("div"));
  function Tracker({ busy, path }: { busy: string[]; path: string }) {
    useProjectUseTracking(busy, [{ path, openedAt: 1 }]);
    return null;
  }
  const render = (busy: string[], path: string) =>
    act(() => root.render(createElement(Tracker, { busy, path })));
  try {
    render([], "/old");
    render(["/old"], "/old");
    expect(loadProjectUse()).toEqual({ "/old": 10 });
    now.mockReturnValue(20);
    moveProjectUse("/old", "/new");
    render(["/new"], "/new");
    expect(loadProjectUse()).toEqual({ "/new": 10 });
    now.mockReturnValue(30);
    render([], "/new");
    expect(loadProjectUse()).toEqual({ "/new": 30 });
  } finally {
    act(() => root.unmount());
  }
});

it("does not recreate a removed project's stamp when a background run ends", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  function Tracker({ busy, listed }: { busy: string[]; listed: boolean }) {
    useProjectUseTracking(busy, listed ? [{ path: "/a", openedAt: 1 }] : []);
    return null;
  }
  const render = (busy: string[], listed: boolean) =>
    act(() => root.render(createElement(Tracker, { busy, listed })));
  try {
    render([], true);
    render(["/a"], true);
    dropProjectUse("/a");
    render(["/a"], false);
    render([], false);
    expect(loadProjectUse()).toEqual({});
    // Two runs, archived, then one of them ends: still no stamp.
    render(["/a", "/a"], true);
    dropProjectUse("/a");
    render(["/a", "/a"], false);
    render(["/a"], false);
    render([], false);
    expect(loadProjectUse()).toEqual({});
    seedProjectUse([{ path: "/a", openedAt: 50 }]);
    expect(loadProjectUse()).toEqual({ "/a": 50 });
  } finally {
    act(() => root.unmount());
  }
});
