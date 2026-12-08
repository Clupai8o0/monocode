import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mock = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...await original<typeof import("node:child_process")>(), spawn: mock.spawn,
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

it("forwards the app executable and Operator policy to detached serve", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-start-options-"));
  const argv = process.argv;
  const path = process.env.PATH;
  const mask = process.umask();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  mock.spawn.mockImplementation(() => {
    writeFileSync(join(directory, "running.json"), JSON.stringify({ pid: 123, port: 1234, secret: "test" }));
    return { pid: 123, unref: vi.fn() };
  });
  try {
    process.argv = [process.execPath, "monocode-host", "start", "--data-dir", directory, "--port", "1234", "--cli-path", "/Applications/MonoCode App", "--operator-policy", join(directory, "operator.json")];
    await import("./cli");
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining("Host started")));
    expect(mock.spawn.mock.calls[0][1]).toEqual(expect.arrayContaining([
      "serve", "--cli-path", "/Applications/MonoCode App", "--operator-policy", join(directory, "operator.json"),
    ]));
  } finally {
    process.argv = argv;
    process.env.PATH = path;
    process.umask(mask);
    rmSync(directory, { recursive: true, force: true });
  }
});
