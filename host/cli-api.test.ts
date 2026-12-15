// Slot 10 contract: the engine methods the `monocode` CLI uses.
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { HostEngine } from "./engine";
import { HostStore } from "./store";
import { createHostServer } from "./server";
import { CLI_SETTING_KEYS, readCliSettings, writeCliSetting } from "./cli-settings";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-cli-api-test-"));
  const store = new HostStore(join(directory, "host.db"));
  const engine = new HostEngine(store, {
    codex: {
      send: async () => {},
      stop: async () => {},
      cancel: async () => {},
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const server = createHostServer(engine, ["codex"]);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  const device = store.issueDevice("CLI");
  const call = async (method: string, params: unknown = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${device.token}` },
      body: JSON.stringify({ version: 1, environmentId: store.environmentId, method, params }),
    });
    return { status: response.status, value: (await response.json()) as { result?: any; error?: string } };
  };
  cleanups.push(async () => {
    await engine.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const folder = (name: string) => {
    const path = join(directory, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  return { directory, store, engine, call, folder };
}

describe("projects for the CLI", () => {
  it("records who made a project and when, and lists it", async () => {
    const s = await setup();
    const before = Date.now();
    const made = await s.call("projects.open", { cwd: s.folder("made"), origin: "cli" });
    expect(made.status).toBe(200);
    expect(made.value.result).toMatchObject({ name: "made", origin: "cli" });
    expect(made.value.result.createdAt).toBeGreaterThanOrEqual(before);
    const plain = await s.call("projects.open", { cwd: s.folder("plain") });
    expect(plain.value.result.origin).toBeUndefined();
    const listed = (await s.call("projects.list")).value.result as Array<Record<string, unknown>>;
    expect(listed.find((p) => p.name === "made")).toMatchObject({ origin: "cli" });
    expect(listed.find((p) => p.name === "plain")?.origin).toBeUndefined();
  });

  it("keeps the first origin when the same folder is opened again", async () => {
    const s = await setup();
    const path = s.folder("again");
    const first = await s.call("projects.open", { cwd: path, origin: "cli" });
    const second = await s.call("projects.open", { cwd: path });
    expect(second.value.result).toMatchObject({ id: first.value.result.id, origin: "cli" });
  });

  it("refuses an unknown origin", async () => {
    const s = await setup();
    const refused = await s.call("projects.open", { cwd: s.folder("x"), origin: "robot" });
    expect(refused.status).toBe(400);
    expect(refused.value.error).toMatch(/origin/i);
  });

  it("wakes a waiting watch when a new project is added, but not for a known one", async () => {
    const s = await setup();
    const known = s.folder("known");
    await s.call("projects.open", { cwd: known });
    const start = (await s.call("sessions.watch", { known: {}, timeoutMs: 1 })).value.result;
    const waiting = s.call("sessions.watch", {
      known: {}, listRevision: start.listRevision, bootId: start.bootId, timeoutMs: 3_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await s.call("projects.open", { cwd: known });
    await s.call("projects.open", { cwd: s.folder("fresh"), origin: "cli" });
    const woke = (await waiting).value.result;
    expect(woke.timedOut).toBe(false);
    expect(woke.listRevision).toBe(start.listRevision + 1);
  });

  it("advertises the CLI capabilities", async () => {
    const s = await setup();
    const described = (await s.call("environment.describe")).value.result;
    expect(described.capabilities).toEqual(expect.arrayContaining(["projects.origin", "settings"]));
  });
});

describe("CLI settings in the engine", () => {
  it("starts with every key unset", async () => {
    const s = await setup();
    const got = (await s.call("settings.get")).value.result;
    expect(Object.keys(got).sort()).toEqual([...CLI_SETTING_KEYS].sort());
    expect(Object.values(got).every((value) => value === null)).toBe(true);
  });

  it("sets, reads one key and resets", async () => {
    const s = await setup();
    expect((await s.call("settings.set", { key: "sessions.harness", value: "codex" })).value.result)
      .toEqual({ key: "sessions.harness", value: "codex" });
    expect((await s.call("settings.set", { key: "sessions.mode", value: "full-access" })).status).toBe(200);
    expect((await s.call("settings.set", { key: "sessions.model", value: "codex:gpt-test" })).status).toBe(200);
    expect((await s.call("settings.set", { key: "projects.parent", value: s.directory })).status).toBe(200);
    expect((await s.call("settings.get", { key: "sessions.harness" })).value.result)
      .toEqual({ key: "sessions.harness", value: "codex" });
    await s.call("settings.set", { key: "sessions.harness", value: null });
    expect((await s.call("settings.get")).value.result).toMatchObject({
      "sessions.harness": null,
      "sessions.mode": "full-access",
      "sessions.model": "codex:gpt-test",
      "projects.parent": s.directory,
    });
  });

  it.each([
    [{ key: "theme", value: "dark" }, /unknown setting/i],
    [{ key: "sessions.harness", value: "notepad" }, /harness/i],
    [{ key: "sessions.mode", value: "yolo" }, /mode/i],
    [{ key: "projects.parent", value: "relative/dir" }, /absolute/i],
    [{ key: "sessions.model", value: "x".repeat(201) }, /model/i],
    [{ key: "sessions.model", value: 5 }, /model/i],
  ])("refuses %j", async (params, message) => {
    const s = await setup();
    const refused = await s.call("settings.set", params);
    expect(refused.status).toBe(400);
    expect(refused.value.error).toMatch(message);
  });

  it("refuses get on an unknown key", async () => {
    const s = await setup();
    const refused = await s.call("settings.get", { key: "nope" });
    expect(refused.status).toBe(400);
    expect(refused.value.error).toMatch(/unknown setting/i);
  });

  it("keeps settings across a restart of the store", async () => {
    const directory = mkdtempSync(join(tmpdir(), "monocode-cli-settings-"));
    cleanups.push(async () => rmSync(directory, { recursive: true, force: true }));
    const first = new HostStore(join(directory, "host.db"));
    writeCliSetting(first, "sessions.harness", "claude");
    first.close();
    const second = new HostStore(join(directory, "host.db"));
    expect(readCliSettings(second)["sessions.harness"]).toBe("claude");
    second.close();
  });
});
