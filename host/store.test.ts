import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostStore } from "./store";
import { HostEngine } from "./engine";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-cli-store-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "host.db");
  return { directory, path };
}

it("migrates legacy projects and omits nullable metadata in every read", () => {
  const { path } = setup();
  const legacy = new DatabaseSync(path);
  legacy.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, cwd TEXT NOT NULL UNIQUE, name TEXT NOT NULL)");
  legacy.prepare("INSERT INTO projects VALUES (?, ?, ?)").run("old", "/old", "old");
  legacy.close();
  const store = new HostStore(path);
  cleanups.push(() => store.close());
  const expected = { id: "old", cwd: "/old", name: "old" };
  expect(store.project("old")).toEqual(expected);
  expect(store.projects()).toEqual([expected]);
  expect(store.addProject("/old", "renamed", "cli")).toEqual(expected);
});

it("keeps the first origin and timestamp on reopening and after restart", () => {
  const { path } = setup();
  const first = new HostStore(path);
  let original;
  try {
    const before = Date.now();
    original = first.addProject("/demo", "demo", "cli");
    expect(original).toMatchObject({ origin: "cli", name: "demo" });
    expect(original.createdAt).toBeGreaterThanOrEqual(before);
    expect(first.addProject("/demo", "changed")).toEqual(original);
    expect(first.project(original.id)).toEqual(original);
    expect(first.projects()).toEqual([original]);
  } finally {
    first.close();
  }
  const second = new HostStore(path);
  cleanups.push(() => second.close());
  expect(second.projects()).toEqual([original]);
});

it("wakes a watch once for a new project, keeping known projects quiet", async () => {
  const { path, directory } = setup();
  const store = new HostStore(path);
  cleanups.push(() => store.close());
  const engine = new HostEngine(store, {});
  cleanups.push(() => engine.close());
  const signal = new AbortController().signal;
  const initial = await engine.watch({ known: {}, timeoutMs: 1 }, signal);
  const waiting = engine.watch({
    known: {}, bootId: initial.bootId, listRevision: initial.listRevision, timeoutMs: 1_000,
  }, signal);
  const project = await engine.openProject(directory, "cli");
  expect(project.origin).toBe("cli");
  const woke = await waiting;
  expect(woke.timedOut).toBe(false);
  expect(woke.listRevision).toBe(initial.listRevision + 1);
  await engine.openProject(directory);
  const quiet = await engine.watch({
    known: {}, bootId: woke.bootId, listRevision: woke.listRevision, timeoutMs: 1,
  }, signal);
  expect(quiet.timedOut).toBe(true);
  expect(quiet.listRevision).toBe(woke.listRevision);
});
