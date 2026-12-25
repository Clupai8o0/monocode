import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(), close: vi.fn(async () => {}), release: vi.fn(), server: vi.fn(),
}));
vi.mock("./child-backend", () => ({ HostChildBackend: class {
  resolve = mocks.resolve;
  close = mocks.close;
} }));
vi.mock("./owner", () => ({ acquireHostOwner: async () => mocks.release }));
vi.mock("./providers", () => ({ hostProviders: {} }));
vi.mock("./server", () => ({ createHostServer: mocks.server, createHostRpc: () => async () => ({ status: 200, body: "{}" }) }));
vi.mock("../src/integrations/harness/core/child", () => ({
  configureChildBackend: () => {}, acquireHarnessBridge: async () => () => {},
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

describe("host startup stop", () => {
  it.each(["SIGTERM", "SIGINT"] as const)("records %s during provider discovery as stopped", async (signal) => {
    const directory = mkdtempSync(join(tmpdir(), "monocode-cli-startup-"));
    const argv = process.argv;
    const path = process.env.PATH;
    const mask = process.umask();
    const handlers = new Map<string, () => void>();
    const once = process.once.bind(process);
    vi.spyOn(process, "once").mockImplementation((event, listener) => {
      if (event === "SIGTERM" || event === "SIGINT") {
        handlers.set(event, listener);
        return process;
      }
      return once(event, listener);
    });
    let finishResolve!: (path: string) => void;
    mocks.resolve.mockImplementationOnce(() => new Promise<string>((resolve) => { finishResolve = resolve; }));
    try {
      process.argv = [process.execPath, "monocode-host", "serve", "--data-dir", directory];
      await import("./cli");
      await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(1));
      expect(existsSync(join(directory, "boot.json"))).toBe(true);
      expect(handlers.has(signal)).toBe(true);
      handlers.get(signal)!();
      finishResolve("/fake/provider");
      await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledTimes(1));
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(mocks.server).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(join(directory, "last-stop.json"), "utf8")))
        .toEqual({ reason: "stopped", at: expect.any(Number) });
    } finally {
      finishResolve?.("/fake/provider");
      process.argv = argv;
      process.env.PATH = path;
      process.umask(mask);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
