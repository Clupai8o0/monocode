import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { execFileSync, spawn } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { runPhoneHubSmoke } from "../../scripts/phone-hub-smoke.mjs";

// Exercise the wrapper without binding a socket, launching Tauri or building the host.
vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), spawn: vi.fn() }));
vi.mock("node:net", () => ({
  createServer() {
    const probe = new EventEmitter();
    probe.listen = () => queueMicrotask(() => probe.emit("listening"));
    probe.address = () => ({ port: 4567 });
    probe.close = () => queueMicrotask(() => probe.emit("close"));
    return probe;
  },
}));

function fakeHost() {
  const host = Object.assign(new EventEmitter(), {
    pid: 1234, stdout: new PassThrough(), exitCode: null, signalCode: null,
    kill: vi.fn((signal) => {
      host.signalCode = signal;
      queueMicrotask(() => host.emit("exit", null, signal));
    }),
  });
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => {
      host.stdout.write("MonoCode Host test listening on ");
      host.stdout.write("127.0.0.1:4567\n");
    });
    return host;
  });
  execFileSync.mockImplementation((bin, args) => {
    if (bin === "npm") {
      expect(args).toEqual(["run", "host:build"]);
      return;
    }
    expect(args[1]).toBe("pair");
    return `host log\n{"token":"${args[3]}-token"}\n`;
  });
  return host;
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("pairs against an isolated hub, opens a hub project, forwards flags and preserves the smoke exit code", async () => {
  const host = fakeHost();
  const calls = [];
  vi.stubGlobal("fetch", async (url, { body }) => {
    expect(url).toBe("http://127.0.0.1:4567/rpc");
    const request = JSON.parse(body);
    calls.push(request.method);
    if (request.method === "environment.describe") return Response.json({ result: { environmentId: "hub" } });
    expect(request.environmentId).toBe("hub");
    expect(existsSync(request.params.cwd)).toBe(true);
    return Response.json({ result: { id: "local" } });
  });
  spawn.mockImplementationOnce(() => {
    const runner = new EventEmitter();
    queueMicrotask(() => runner.emit("exit", 7));
    return runner;
  });
  const flags = ["proof.json", "--no-build", "--out", "/tmp/out"];
  expect(await runPhoneHubSmoke(flags)).toBe(7);
  expect(calls).toEqual(["environment.describe", "projects.open"]);
  const [, serve, { env }] = spawn.mock.calls[0];
  expect(serve.slice(1)).toEqual(["serve", "--data-dir", expect.any(String), "--port", "4567"]);
  expect(env.PATH.split(delimiter)[0]).toBe(join(process.cwd(), "tests/fake-agent/bin"));
  expect(env.MONOCODE_SMOKE).toBeTruthy();
  expect(env.MONOCODE_FAKE_AGENTS).toBe(env.PATH.split(delimiter)[0]);
  const [, args, smoke] = spawn.mock.calls[1];
  expect(args.slice(1)).toEqual(flags);
  expect(JSON.parse(smoke.env.SMOKE_HUB_JSON)).toEqual({
    url: "http://127.0.0.1:4567", macToken: "mac-token", phoneToken: "phone-token", environmentId: "hub",
  });
  expect(host.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  expect(existsSync(dirname(serve[3]))).toBe(false);
});

it("stops its own host on a setup error without launching the app", async () => {
  const host = fakeHost();
  vi.stubGlobal("fetch", async () => Response.json({ error: "not paired" }, { status: 401 }));
  await expect(runPhoneHubSmoke(["proof.json"])).rejects.toThrow(/not paired/);
  expect(spawn).toHaveBeenCalledOnce();
  expect(host.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  expect(existsSync(dirname(spawn.mock.calls[0][1][3]))).toBe(false);
});

it("does not signal a PID after its host has exited during startup", async () => {
  const host = fakeHost();
  spawn.mockReset().mockImplementationOnce(() => {
    queueMicrotask(() => {
      host.exitCode = 1;
      host.emit("exit", 1, null);
    });
    return host;
  });
  await expect(runPhoneHubSmoke(["proof.json"])).rejects.toThrow(/exited during startup/);
  expect(host.kill).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledOnce();
  expect(existsSync(dirname(spawn.mock.calls[0][1][3]))).toBe(false);
});
