// @vitest-environment happy-dom
import { act, createElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listDir, readTextFile } from "../../../platform/tauri/fs";
import demo from "./__fixtures__/demo-pack.json";
import { appLearnDeps, handleLearnAction } from "./learnAgent";
import { saveLearnSettings } from "./learnSettings";
import {
  loadPacks, packsSnapshot, parsePack, readPackText, refreshPacks, resolveNotePath, subscribePacks, usePacks,
} from "./packs";
import type { Pack, PacksSnapshot } from "./types";

vi.mock("../../../platform/tauri/fs", () => ({
  listDir: vi.fn(), readTextFile: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const loaded = { dir: "/packs/demo", pack: demo as Pack };
const unit = demo.units[0];
const [first, second] = unit.steps;
const [card] = first.cards;

function withStep(patch: object)
{
  return { ...demo, units: [{ ...unit, steps: [{ ...first, ...patch }, second] }] };
}

it("retains runnable exercise fields, drops unknown fields and accepts the limits", () => {
  const exercise = {
    title: "Try", dir: "x".repeat(200), file: "src/a.js", test: "x".repeat(500),
    tests: ["test/a.js", "./b.js"], xp: 0,
  };
  const input = withStep({ exercise: { ...exercise, private: true } });
  expect(parsePack(input)).toEqual({ pack: withStep({ exercise }) });
});

it.each([
  ["src/a.js", "src/a.js"], ["./src/a.js", "SRC//./A.js"], ["Src/x/../a.js", "src/a.js"],
  ["src/a.js", "./src/b/c/../../A.js"],
  ["café.js", "CAFE\u0301.js"],
])("rejects an editable file %s refreshed as a test %s", (file, test) => {
  const exercise = { title: "Try", dir: "start", file, test: "check", tests: ["other.js", test] };
  expect(parsePack(withStep({ exercise }))).toEqual({ error: "Exercise tests overlap the editable file." });
});

it("uses runner ids for runnable steps only; pack slugs keep the stricter rule", () => {
  const exercise = { title: "Try", dir: "start", test: "check" };
  const valid = "9_Z-" + "x".repeat(124);
  const input = withStep({ id: valid, exercise });
  expect(parsePack(input)).toEqual({ pack: input });
  expect(parsePack({ ...input, slug: valid })).toEqual({ error: "Invalid pack slug." });
  expect(parsePack(withStep({ id: "link.only" }))).toHaveProperty("pack");
});

it.each(["_step", "-pack", "a/b", "x.y", "é", "a\n", "x".repeat(129)])(
  "reports a pack problem for invalid runner id %j", async id => {
    const exercise = { title: "Try", dir: "start", test: "check" };
    const data = [withStep({ id, exercise }), { ...withStep({ exercise }), slug: id }];
    const result = await loadPacks("/packs", {
      listDir: async () => [entry("a"), entry("b")],
      readText: async file => JSON.stringify(data[file === "/packs/a/pack.json" ? 0 : 1]),
    });
    expect(result.packs).toEqual([]);
    expect(result.problems.map(problem => problem.message)).toEqual([expect.stringMatching(/step id/i), "Invalid pack slug."]);
  },
);

it.each(["", "/abs", "../x", "x/../y", "a\\b", "C:/abs", ".git/config", "a".repeat(201), null])(
  "rejects invalid exercise paths %s", path => {
    for (const patch of [{ dir: path }, { file: path }, { tests: ["ok", path] }]) {
      expect(parsePack(withStep({ exercise: { title: "Try", ...patch } }))).toHaveProperty("error");
    }
  },
);

it.each([
  { test: " " }, { test: 3 }, { test: "a".repeat(501) }, { tests: "test.js" },
  { xp: -1 }, { xp: 1.5 }, { xp: "2" }, { xp: Number.MAX_SAFE_INTEGER + 1 },
])("rejects invalid exercise options %j", patch => {
  expect(parsePack(withStep({ exercise: { title: "Try", ...patch } }))).toHaveProperty("error");
});

it("keeps the demo schema, discarding unknown fields at every depth", () => {
  const input = structuredClone(demo);
  for (const item of [input, input.units[0], input.units[0].steps[0], input.units[0].steps[0].cards[0]]) {
    Object.assign(item, { junk: true });
  }
  expect(parsePack(input)).toStrictEqual({ pack: demo });
  expect(resolveNotePath(loaded, "./notes/pairs.md")).toBe("/packs/demo/notes/pairs.md");
});

it.each([
  ["non-object", null], ["schema", { ...demo, schema: 2 }],
  ["slug", { ...demo, slug: "A_" }], ["long slug", { ...demo, slug: "x".repeat(65) }],
  ["empty title", { ...demo, title: " " }], ["units", { ...demo, units: [null] }],
  ["duplicate unit", { ...demo, units: [unit, { ...unit, steps: [] }] }],
  ["duplicate step", withStep({ id: second.id })],
  ["duplicate card", withStep({ cards: [{ ...card, id: second.cards[0].id }] })],
  ["duplicate kind", withStep({ cards: [card, { ...card, id: "again" }] })],
  ["unknown kind", withStep({ cards: [{ ...card, kind: "constructor" }] })],
  ["missing prompt", withStep({ cards: [{ ...card, prompt: null }] })],
  ["bad cards", withStep({ cards: {} })], ["negative XP", withStep({ xp: -2 })],
  ["fractional XP", withStep({ xp: 0.5 })], ["bad minutes", withStep({ minutes: "5" })],
  ["video scheme", withStep({ video: { url: "javascript:void(0)" } })],
  ["broken URL", withStep({ video: { url: "https://" } })],
  ["exercise scheme", withStep({ exercise: { title: "Try", url: "file:///a" } })],
])("rejects %s", (_, input) => {
  expect(parsePack(input)).toEqual({ error: expect.stringMatching(/\S/) });
});

it.each(["/private", "../private", "a/../../private", "C:\\a", "\\\\host\\file", "a\\..\\..\\file", "file:///a"])(
  "rejects unsafe note paths like %s", note => {
    expect(parsePack(withStep({ note }))).toHaveProperty("error");
    expect(() => resolveNotePath(loaded, note)).toThrow();
  },
);

function entry(name: string, folder = "/packs")
{
  return { name, path: `${folder}/${name}`, isDir: true, ignored: false };
}

it("loads direct child folders in name order, reports problems and sorts winners by title", async () => {
  const readText = vi.fn(async (file: string) => {
    switch (file) {
      case "/packs/b/pack.json": return JSON.stringify({ ...demo, slug: "other", title: "Another" });
      case "/packs/c/pack.json": return "{";
      case "/packs/d/pack.json": throw new Error("Unreadable");
      case "/packs/e/pack.json": return "{}";
      default: return JSON.stringify(demo);
    }
  });
  const result = await loadPacks("/packs", {
    listDir: async () => [
      ...["z", "c", "b", "d", "a", "e"].map(name => entry(name)),
      { ...entry("file"), isDir: false },
    ],
    readText,
  });
  expect(readText).toHaveBeenCalledTimes(6);
  expect(result.packs.map(p => p.dir)).toEqual(["/packs/b", "/packs/a"]);
  expect(result.problems.map(p => p.file)).toEqual(["c", "d", "e", "z"].map(name => `/packs/${name}/pack.json`));
  expect(result.problems[1].message).toContain("Unreadable");
  expect(result.problems[3].message).toContain("demo");
});

it("skips course folders that have no pack.json yet", async () => {
  const result = await loadPacks("/packs", {
    listDir: async () => [entry("a"), entry("notes")],
    readText: async (file: string) => {
      if (file === "/packs/notes/pack.json") {
        throw new Error("/packs/notes/pack.json: No such file or directory (os error 2)");
      }
      return JSON.stringify(demo);
    },
  });
  expect(result.packs.map(p => p.dir)).toEqual(["/packs/a"]);
  expect(result.problems).toEqual([]);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(listDir).mockReset().mockResolvedValue([entry("demo")]);
  vi.mocked(readTextFile).mockReset().mockResolvedValue(JSON.stringify(demo));
  saveLearnSettings({ folder: "" });
  packsSnapshot();
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["parent directory", [{ ...loaded, dir: "/packs/.." }]],
  ["current directory", [{ ...loaded, dir: "/packs/." }]],
  ["duplicate slug", [loaded, { ...loaded, dir: "/packs/other" }]],
  ["invalid schema", [{ ...loaded, pack: { ...demo, schema: 2 } }]],
])("ignores a malformed cache containing a %s", (_, packs) => {
  localStorage.setItem("monocode.learn.packsCache", JSON.stringify({
    "/packs": { readAt: Date.now(), packs },
  }));
  saveLearnSettings({ folder: "/packs" });
  expect(packsSnapshot()).toMatchObject({ status: "loading", packs: [] });
});

it("treats a missing Windows pack folder as new, but propagates read failures", async () => {
  vi.mocked(readTextFile).mockRejectedValueOnce("The system cannot find the path specified. (os error 3)");
  expect(await readPackText("C:/packs/demo/pack.json")).toBeNull();
  vi.mocked(readTextFile).mockRejectedValueOnce("A directory is not a file (os error 21)");
  await expect(readPackText("/packs/demo/pack.json")).rejects.toMatch(/directory/);
});

it("starts empty, shares concurrent reads and restores cached packs synchronously before refreshing", async () => {
  expect(packsSnapshot().status).toBe("empty");
  saveLearnSettings({ folder: "/packs" });
  expect(packsSnapshot().status).toBe("loading");
  await Promise.all([refreshPacks(), refreshPacks()]);
  expect(listDir).toHaveBeenCalledOnce();
  expect(packsSnapshot()).toMatchObject({ packs: [loaded], status: "ready" });
  expect(packsSnapshot()).toBe(packsSnapshot());
  saveLearnSettings({ folder: "/other" });
  expect(packsSnapshot().packs).toEqual([]);
  saveLearnSettings({ folder: "/packs" });
  vi.mocked(readTextFile).mockResolvedValue(JSON.stringify({ ...demo, title: "Changed" }));
  const renders: PacksSnapshot[] = [];
  function Probe()
  {
    renders.push(usePacks());
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(renders[0]).toMatchObject({ packs: [loaded], status: "cached" });
    expect(renders.at(-1)).toMatchObject({ status: "ready", packs: [{ pack: { title: "Changed" } }] });
    expect(listDir).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("publishes a saved pack to a mounted Learn view even with an older folder read in flight", async () => {
  saveLearnSettings({ folder: "/packs" });
  await refreshPacks({ listDir: async () => [], readText: readTextFile });
  let finish!: (entries: ReturnType<typeof entry>[]) => void;
  const pending = refreshPacks({ listDir: () => new Promise(resolve => { finish = resolve; }), readText: readTextFile });
  vi.mocked(readTextFile).mockRejectedValueOnce("No such file (os error 2)");
  vi.mocked(invoke).mockImplementationOnce(async (command, args) => {
    expect(command).toBe("learn_pack_write");
    expect(args).toMatchObject({ folder: "/packs", slug: "demo", expected: null });
    vi.mocked(readTextFile).mockResolvedValue((args as { text: string }).text);
    setTimeout(() => finish([]), 0);
    return { backup: null };
  });
  function Courses()
  {
    return usePacks().packs.map(item => item.pack.title).join();
  }
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () => root.render(createElement(Courses)));
    expect(node.textContent).toBe("");
    await act(async () => {
      await handleLearnAction("learn.roadmap.save", {
        pack: { slug: "demo", title: "New tiles", units: [] },
      }, appLearnDeps);
      await pending;
    });
    expect(node.textContent).toBe("New tiles");
  } finally {
    await act(async () => root.unmount());
  }
});

it("refreshes on a folder change and ignores the previous folder's late response", async () => {
  saveLearnSettings({ folder: "/slow" });
  let finish!: (files: ReturnType<typeof entry>[]) => void;
  const pending = refreshPacks({ listDir: () => new Promise(resolve => { finish = resolve; }), readText: readTextFile });
  const stop = subscribePacks(vi.fn());
  try {
    saveLearnSettings({ folder: "/packs" });
    expect(listDir).toHaveBeenCalledWith("/packs");
    await refreshPacks();
    finish([]);
    await pending;
    expect(packsSnapshot()).toMatchObject({ folder: "/packs", status: "ready", packs: [loaded] });
    saveLearnSettings({ folder: "" });
    expect(packsSnapshot().status).toBe("empty");
  } finally {
    stop();
  }
});

it("reports a folder failure without losing the last good read", async () => {
  localStorage.setItem("monocode.learn.packsCache", "{");
  saveLearnSettings({ folder: "/packs" });
  expect(packsSnapshot().status).toBe("loading");
  await refreshPacks();
  vi.mocked(listDir).mockRejectedValue(new Error("Offline"));
  await refreshPacks();
  expect(packsSnapshot()).toMatchObject({ packs: [loaded], status: "error", error: "Offline" });
  expect((await loadPacks("/packs")).problems).toEqual([{ file: "/packs", message: "Offline" }]);
});
