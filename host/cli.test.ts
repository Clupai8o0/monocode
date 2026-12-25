import { expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type AddressInfo } from "node:net";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { version } from "../package.json";
import { askHost } from "./lifecycle";

const exec = promisify(execFile);

it("uses the Next data directory by default and advertises its port", async () => {
  const home = mkdtempSync(join(tmpdir(), "monocode-cli-defaults-"));
  const run = (...args: string[]) => exec(process.execPath,
    [resolve("build/host/monocode-host.mjs"), ...args],
    { env: { ...process.env, HOME: home, USERPROFILE: home }, timeout: 10_000 });
  try {
    const { stdout } = await run("--help");
    expect(stdout).toContain(".monocode-next-host");
    expect(stdout).toContain("3775");
    await run("accounts", "list");
    expect(existsSync(join(home, ".monocode-next-host"))).toBe(true);
    expect(existsSync(join(home, ".monocode-host"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("manages named accounts from the CLI", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-cli-accounts-"));
  const run = (...args: string[]) => exec(process.execPath,
    [resolve("build/host/monocode-host.mjs"), ...args, "--data-dir", directory], { timeout: 10_000 });
  try {
    expect((await run("--help")).stdout).toContain("accounts add");
    expect(JSON.parse((await run("accounts", "list")).stdout)).toEqual([]);
    await run("accounts", "add", "work", "--provider", "claude", "--home", directory, "--label", "Work Claude");
    expect(JSON.parse((await run("accounts", "list")).stdout)).toEqual([
      { id: "work", provider: "claude", home: directory, label: "Work Claude" },
    ]);
    await expect(run("accounts", "add", "work", "--provider", "claude", "--home", directory)).rejects.toThrow("already exists");
    await expect(run("accounts", "add", "bad", "--provider", "grok", "--home", directory)).rejects.toThrow(/provider/);
    await expect(run("accounts", "add", "bad", "--provider", "codex")).rejects.toThrow(/home/);
    await run("accounts", "remove", "work");
    expect(JSON.parse((await run("accounts", "list")).stdout)).toEqual([]);
    expect(existsSync(join(directory, "host.db"))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([undefined, `${version}-3f4d0ee9f873`])(
  "starts detached, describes build %s, authenticates a device, revokes it, and stops independently of the launcher",
  async (runtime) => {
    const directory = mkdtempSync(join(tmpdir(), "monocode-cli-test-"));
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", resolve);
    });
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    let cli = resolve("build/host/monocode-host.mjs");
    if (runtime) {
      const installed = join(directory, "runtime", runtime);
      mkdirSync(installed, { recursive: true });
      copyFileSync(cli, join(installed, "host.mjs"));
      copyFileSync(resolve("build/host/provider-guard.mjs"), join(installed, "provider-guard.mjs"));
      writeFileSync(join(directory, "runtime-path"), installed + "\n");
      cli = join(installed, "host.mjs");
    }
    const run = (...args: string[]) =>
      exec(
        process.execPath,
        [cli, ...args, "--data-dir", directory, "--port", String(port)],
        { timeout: process.platform === "win32" ? 25_000 : 10_000 },
      );
    try {
      // A stale legacy PID now belongs to this unrelated test process.
      writeFileSync(join(directory, "owner.lock"), String(process.pid));
      expect((await run("start")).stdout).toContain("Host started");
      expect((await run("status")).stdout).toContain("Host is running");
      expect(JSON.parse((await run("busy")).stdout)).toEqual({ busy: 0 });
      // An idle stop read after its asker stopped waiting is refused, and so is one that says no time at all.
      const running = JSON.parse(readFileSync(join(directory, "running.json"), "utf8"));
      for (const before of [Date.now() - 1, undefined]) {
        const late = await askHost(running, { action: "stop", reason: "update", ifIdle: true, before });
        expect(JSON.parse(late)).toEqual({ late: true });
      }
      expect((await run("status")).stdout).toContain("Host is running");
      await expect(run("serve")).rejects.toThrow("A host already owns");
      const before = JSON.parse((await run("connection-info")).stdout);
      expect(
        JSON.parse((await run("connection-info", "--require-current")).stdout),
      ).toEqual(before);
      // Connecting to an existing host must not install a service or restart it.
      expect(JSON.parse((await run("service", "install")).stdout)).toEqual(
        before,
      );
      const device = JSON.parse(
        (await run("pair", "--name", "Test laptop")).stdout,
      ) as { id: string; token: string; environmentId: string };
      const describe = () =>
        fetch(`http://127.0.0.1:${port}/rpc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${device.token}` },
          body: JSON.stringify({
            version: 1,
            method: "environment.describe",
            params: {},
          }),
        });
      const response = await describe();
      expect(response.status).toBe(200);
      const { result } = await response.json();
      expect(result.environmentId).toBe(device.environmentId);
      expect(result.build).toStrictEqual(runtime ? { version, id: runtime } : { version });
      if (process.platform !== "win32") {
        expect(statSync(directory).mode & 0o777).toBe(0o700);
        expect(statSync(join(directory, "running.json")).mode & 0o777).toBe(
          0o600,
        );
      }
      await run("revoke", device.id);
      await expect(run("revoke", device.id)).rejects.toThrow(
        "Device not found",
      );
      expect((await describe()).status).toBe(401);
      if (runtime) {
        // No turn is running, so an idle stop that is read in time is carried out.
        const idle = await askHost(running, { action: "stop", reason: "update", ifIdle: true, before: Date.now() + 3_000 });
        expect(JSON.parse(idle)).toEqual({ stopping: true });
      } else {
        expect((await run("stop")).stdout).toContain("Host is stopping");
      }
      // The idle stop answers before the engine is down, so this waits for it.
      await vi.waitFor(() =>
        expect(existsSync(join(directory, "running.json"))).toBe(false),
      { timeout: 20_000, interval: 50 });
      expect((await run("status")).stdout).toContain("Host is stopped");
      // Nothing can be cut off on a machine whose engine isn't running.
      expect(JSON.parse((await run("busy")).stdout)).toEqual({ busy: 0 });
    } finally {
      if (existsSync(join(directory, "running.json"))) {
        const state = JSON.parse(
          readFileSync(join(directory, "running.json"), "utf8"),
        ) as { pid: number };
        try {
          await run("stop");
        } catch {
          try {
            process.kill(state.pid, "SIGTERM");
          } catch {
            /* gone */
          }
        }
        await vi.waitFor(() =>
          expect(existsSync(join(directory, "running.json"))).toBe(false),
        );
      }
      rmSync(directory, { recursive: true, force: true });
    }
  },
  process.platform === "win32" ? 60_000 : 20_000,
);

it("refuses to pair from a build that is no longer the active one", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-cli-stale-"));
  try {
    const old = join(directory, "runtime", "old");
    mkdirSync(old, { recursive: true });
    mkdirSync(join(directory, "runtime", "new"));
    for (const file of ["monocode-host.mjs", "provider-guard.mjs"]) {
      copyFileSync(
        resolve("build/host", file),
        join(old, file === "monocode-host.mjs" ? "host.mjs" : file),
      );
    }
    const pair = () =>
      exec(
        process.execPath,
        [join(old, "host.mjs"), "pair", "--json", "--data-dir", directory],
        { timeout: 10_000 },
      );
    // An update was rolled back while this command waited for the lock.
    writeFileSync(
      join(directory, "runtime-path"),
      join(directory, "runtime", "new"),
    );
    await expect(pair()).rejects.toThrow(/stopped being the active one/);
    // An engine from that build does not open the database either.
    await expect(
      exec(
        process.execPath,
        [join(old, "host.mjs"), "serve", "--data-dir", directory, "--port", "39871"],
        { timeout: 10_000 },
      ),
    ).rejects.toThrow(/stopped being the active one/);
    expect(existsSync(join(directory, "host.db"))).toBe(false);
    rmSync(join(directory, "runtime-path"));
    await expect(pair()).rejects.toThrow(/stopped being the active one/);
    writeFileSync(join(directory, "runtime-path"), old + "\n");
    expect(JSON.parse((await pair()).stdout).token).toBeTruthy();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
