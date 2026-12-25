import { expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  connectionInfo,
  enableLinger,
  launchAgent,
  startDetached,
  systemdBooted,
  systemdUnit,
  uninstallService,
} from "./service";

it("checks the running build as well as the CLI during an upgrade", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-health-"));
  const current = { entry: "/runtime/new/host.mjs", version: "1.0.0" };
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetch);
  try {
    const write = (build: Partial<typeof current>) =>
      writeFileSync(
        join(directory, "running.json"),
        JSON.stringify({
          port: 3775,
          pid: 123,
          secret: "x".repeat(43),
          ...build,
        }),
      );
    for (const build of [
      {},
      { ...current, version: "0.9.0" },
      { ...current, entry: "/runtime/old/host.mjs" },
    ]) {
      write(build);
      await expect(connectionInfo(directory, current)).rejects.toThrow(
        "different build",
      );
    }
    expect(fetch).not.toHaveBeenCalled();
    await expect(connectionInfo(directory)).resolves.toEqual({
      port: 3775,
      pid: 123,
    });
    write(current);
    await expect(connectionInfo(directory, current)).resolves.toEqual({
      port: 3775,
      pid: 123,
    });
  } finally {
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("keeps paths and environment content from injecting service configuration", () => {
  const options = {
    directory: "/Users/a & b/%folder",
    port: 3775,
    executable: '/runtime/a"b/node',
    entry: "/runtime/$name/host.mjs",
  };
  const plist = launchAgent(options, "/bin:<test>&other");
  expect(plist).toContain("<string>com.monocode.next.host</string>");
  expect(plist).toContain("a&quot;b/node");
  expect(plist).toContain("/bin:&lt;test&gt;&amp;other");
  expect(plist).not.toContain("<test>");
  const unit = systemdUnit(options, "/bin:/a\n[Service]\nExecStart=/bad");
  expect(unit.match(/^ExecStart=/gm)).toHaveLength(1);
  expect(unit).toContain("%%folder");
  expect(unit).toContain("$$name");
  expect(unit).toContain("KillMode=control-group");
});

it.skipIf(process.platform === "win32").each(["darwin", "linux"] as const)(
  "removes the %s service registration but keeps host data",
  async (platform) => {
    const home = mkdtempSync(join(tmpdir(), "monocode-service-test-"));
    try {
      const service =
        platform === "darwin"
          ? join(home, "Library/LaunchAgents/com.monocode.next.host.plist")
          : join(home, ".config/systemd/user/monocode-next-host.service");
      const legacy = service.replace(".next.", ".").replace("-next-", "-");
      const data = join(home, ".monocode-next-host/host.db");
      for (const file of [service, legacy, data]) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "existing");
      }
      const calls: string[][] = [];
      const notes = await uninstallService({
        platform,
        home,
        systemd: true,
        run: async (command, args) => {
          calls.push([command, ...args]);
          // A service that is not loaded must not block cleanup.
          if (args.includes("bootout") || args.includes("disable"))
            throw new Error("not loaded");
        },
      });
      expect(existsSync(service)).toBe(false);
      expect(readFileSync(legacy, "utf8")).toBe("existing");
      expect(readFileSync(data, "utf8")).toBe("existing");
      if (platform === "darwin")
        expect(calls[0]).toEqual([
          "launchctl",
          "bootout",
          `gui/${process.getuid!()}/com.monocode.next.host`,
        ]);
      else {
        expect(calls).toContainEqual([
          "systemctl",
          "--user",
          "disable",
          "--now",
          "monocode-next-host.service",
        ]);
        expect(notes.join("\n")).toContain("loginctl disable-linger");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it.each([
  { name: "is already on", works: [] as string[], on: true, expected: true },
  { name: "systemd allows it", works: ["loginctl"], on: false, expected: true },
  { name: "needs sudo", works: ["sudo"], on: false, expected: true },
  { name: "nobody allows it", works: [], on: false, expected: false },
])("turns on lingering when it $name", async ({ works, on, expected }) => {
  let lingering = on;
  const calls: string[][] = [];
  const result = await enableLinger("sam", async (command, args) => {
    if (args.includes("show-user"))
      return { stdout: lingering ? "yes\n" : "no\n" };
    calls.push([command, ...args]);
    if (!works.includes(command)) throw new Error("Interactive authentication required.");
    lingering = true;
    return { stdout: "" };
  });
  expect(result).toBe(expected);
  // Nothing is asked of an administrator when a plain call was enough.
  expect(calls.map(([command]) => command)).toEqual(
    on ? [] : works[0] === "loginctl" ? ["loginctl"] : ["loginctl", "sudo"],
  );
  if (calls[1])
    expect(calls[1]).toEqual(["sudo", "-n", "loginctl", "enable-linger", "sam"]);
});

it("detects whether systemd is the init system", () => {
  const root = mkdtempSync(join(tmpdir(), "monocode-systemd-test-"));
  try {
    expect(systemdBooted(root)).toBe(false);
    mkdirSync(join(root, "run/systemd/system"), { recursive: true });
    expect(systemdBooted(root)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("leaves systemd alone when uninstalling from a Linux host without it", async () => {
  const calls: string[][] = [];
  const notes = await uninstallService({
    platform: "linux",
    systemd: false,
    run: async (command, args) => {
      calls.push([command, ...args]);
    },
  });
  expect(calls).toEqual([]);
  expect(notes).toEqual([]);
});

it.runIf(process.platform === "linux")(
  "starts the host in its own session so it outlives the SSH connection",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "monocode-detached-test-"));
    try {
      const entry = join(directory, "entry.mjs");
      const report = join(directory, "report.json");
      writeFileSync(
        entry,
        `import { readFileSync, writeFileSync } from "node:fs";
const session = readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[3];
writeFileSync(${JSON.stringify(report)}, JSON.stringify({
  args: process.argv.slice(2), pid: process.pid, session: Number(session), path: process.env.PATH,
}));
console.log("started");
`,
      );
      startDetached(
        { directory, port: 4321, executable: process.execPath, entry },
        "/test/bin:/usr/bin",
      );
      for (let i = 0; i < 100 && !existsSync(report); i++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const child = JSON.parse(readFileSync(report, "utf8"));
      expect(child.args).toEqual([
        "serve",
        "--data-dir",
        directory,
        "--port",
        "4321",
      ]);
      // A session leader: hanging up the SSH session does not reach it.
      expect(child.session).toBe(child.pid);
      expect(child.path).toBe("/test/bin:/usr/bin");
      for (let i = 0; i < 100; i++) {
        if (
          readFileSync(join(directory, "host.log"), "utf8").includes("started")
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(readFileSync(join(directory, "host.log"), "utf8")).toContain(
        "started",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "records why the host could not be started",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "monocode-detached-test-"));
    try {
      startDetached(
        {
          directory,
          port: 4321,
          executable: join(directory, "missing-node"),
          entry: join(directory, "entry.mjs"),
        },
        "/usr/bin",
      );
      const log = join(directory, "host.log");
      for (let i = 0; i < 100; i++) {
        if (readFileSync(log, "utf8").includes("Failed to start host")) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(readFileSync(log, "utf8")).toMatch(
        /Failed to start host: .*ENOENT/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("unregisters only this user's Windows task", async () => {
  const scripts: string[] = [];
  await uninstallService({
    platform: "win32",
    powershell: async (script) => scripts.push(script),
  });
  expect(scripts[0]).toContain('"MonoCode Host Next-$sid"');
  expect(scripts[0]).toContain("Unregister-ScheduledTask");
  expect(scripts[0]).not.toMatch(/Remove-Item|\.monocode-host/);
});
