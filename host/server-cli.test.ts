import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { HostEngine } from "./engine";
import { HostStore } from "./store";
import { createHostServer } from "./server";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-cli-rpc-"));
  const store = new HostStore(join(directory, "host.db"));
  const engine = new HostEngine(store, {});
  const server = createHostServer(engine, ["codex"]);
  const device = store.issueDevice("test");
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  // Drive the real HTTP handler without opening a network socket.
  const call = (method: string, params: unknown = {}) => new Promise<{
    status: number;
    value: { result?: any; error?: string };
  }>((resolve) => {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify({
      version: 1, environmentId: store.environmentId, method, params,
    }))]), {
      method: "POST", url: "/rpc", headers: { authorization: `Bearer ${device.token}` },
    });
    let status = 200;
    const response = {
      destroyed: false,
      once() {},
      setHeader() {},
      writeHead(code: number) { status = code; return response; },
      end(text: string) { resolve({ status, value: JSON.parse(text) }); },
    };
    server.emit("request", request, response);
  });
  return { call, directory };
}

it("opens and lists CLI projects through the authenticated handler", async () => {
  const { call, directory } = setup();
  const before = Date.now();
  const made = await call("projects.open", { cwd: directory, origin: "cli" });
  expect(made.status).toBe(200);
  expect(made.value.result).toMatchObject({ cwd: realpathSync(directory), origin: "cli" });
  expect(made.value.result.createdAt).toBeGreaterThanOrEqual(before);
  const reopened = (await call("projects.open", { cwd: directory })).value.result;
  expect(reopened).toEqual({ ...made.value.result, createdAt: expect.any(Number) });
  expect(reopened.createdAt).toBeGreaterThanOrEqual(made.value.result.createdAt);
  expect((await call("projects.list")).value.result).toEqual([
    { ...reopened, machine: expect.objectContaining({ online: true }) },
  ]);
});

it.each(["robot", null, 1])("rejects project origin %j", async (origin) => {
  const { call, directory } = setup();
  expect(await call("projects.open", { cwd: directory, origin })).toEqual({
    status: 400, value: { error: "Invalid project origin" },
  });
});

it("advertises capabilities and reads, writes and resets CLI settings", async () => {
  const { call } = setup();
  expect((await call("environment.describe")).value.result.capabilities)
    .toEqual(expect.arrayContaining(["projects.origin", "settings"]));
  expect((await call("settings.get")).value.result).toEqual({
    "sessions.harness": null, "sessions.model": null, "sessions.mode": null, "projects.parent": null,
  });
  expect((await call("settings.set", { key: "sessions.harness", value: "codex" })).value.result)
    .toEqual({ key: "sessions.harness", value: "codex" });
  expect((await call("settings.get", { key: "sessions.harness" })).value.result)
    .toEqual({ key: "sessions.harness", value: "codex" });
  expect((await call("settings.set", { key: "sessions.harness", value: null })).value.result)
    .toEqual({ key: "sessions.harness", value: null });
});

it.each(["settings.get", "settings.set"])("rejects unknown keys for %s", async (method) => {
  const { call } = setup();
  const reply = await call(method, { key: "theme", value: "dark" });
  expect(reply.status).toBe(400);
  expect(reply.value.error).toMatch(/Unknown setting theme; use one of/);
});

it("returns validation errors without writing an invalid setting", async () => {
  const { call } = setup();
  const reply = await call("settings.set", { key: "sessions.mode", value: "yolo" });
  expect(reply.status).toBe(400);
  expect(reply.value.error).toBe("Unknown permission mode yolo");
  expect((await call("settings.get", { key: "sessions.mode" })).value.result)
    .toEqual({ key: "sessions.mode", value: null });
});
