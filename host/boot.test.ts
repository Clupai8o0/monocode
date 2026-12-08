import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordHostBoot, recordHostStop, systemBootTime } from "./boot";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-boot-test-"));
  directories.push(directory);
  const options = { now: () => 20_000, bootId: () => "new-boot", systemBootTime: () => 1_000 };
  return { directory, options };
}

describe("host boot record", () => {
  it("records a first run and writes a private boot.json", () => {
    const { directory, options } = setup();
    expect(recordHostBoot(directory, options)).toEqual({ bootId: "new-boot", startedAt: 20_000 });
    const path = join(directory, "boot.json");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ bootId: "new-boot", startedAt: 20_000 });
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  });

  it.each(["stopped", "update"] as const)("consumes a %s marker before considering the old boot", (reason) => {
    const { directory, options } = setup();
    writeFileSync(join(directory, "boot.json"), JSON.stringify({ bootId: "old", startedAt: 500 }));
    recordHostStop(directory, reason, () => 15_000);
    expect(JSON.parse(readFileSync(join(directory, "last-stop.json"), "utf8"))).toEqual({ at: 15_000, reason });
    expect(recordHostBoot(directory, options)).toEqual({
      bootId: "new-boot", startedAt: 20_000, lastStop: { at: 15_000, reason },
    });
    expect(existsSync(join(directory, "last-stop.json"))).toBe(false);
    // A consumed marker cannot hide a later crash.
    expect(recordHostBoot(directory, options).lastStop).toEqual({ at: null, reason: "crashed" });
  });

  it("reads a plain stop followed by a system boot as a reboot", () => {
    const { directory, options } = setup();
    recordHostStop(directory, "stopped", () => 15_000);
    expect(recordHostBoot(directory, { ...options, systemBootTime: () => 16_000 }).lastStop)
      .toEqual({ at: 15_000, reason: "rebooted" });
    recordHostStop(directory, "update", () => 17_000);
    expect(recordHostBoot(directory, { ...options, systemBootTime: () => 18_000 }).lastStop)
      .toEqual({ at: 17_000, reason: "update" });
  });

  it.each([
    [15_000, "rebooted"],
    [1_000, "crashed"],
    [10_000, "crashed"],
  ] as const)("classifies an unclean stop with system boot %s as %s", (bootTime, reason) => {
    const { directory, options } = setup();
    writeFileSync(join(directory, "boot.json"), JSON.stringify({ bootId: "old", startedAt: 10_000 }));
    expect(recordHostBoot(directory, { ...options, systemBootTime: () => bootTime }).lastStop)
      .toEqual({ at: null, reason });
    expect(JSON.parse(readFileSync(join(directory, "boot.json"), "utf8")))
      .toEqual({ bootId: "new-boot", startedAt: 20_000 });
  });

  it("reads Linux btime in seconds", () => {
    expect(systemBootTime({ platform: "linux", procStat: () => "cpu 1 2 3\nbtime 1234\nprocesses 5\n" }))
      .toBe(1_234_000);
  });

  it("reads macOS kern.boottime", () => {
    expect(systemBootTime({ platform: "darwin", kernBootTime: () => "{ sec = 1234, usec = 567 } Thu Jan 1" }))
      .toBe(1_234_000);
  });

  it("falls back to uptime on other platforms", () => {
    expect(systemBootTime({ platform: "win32", now: () => 50_000, uptime: () => 12 }))
      .toBe(38_000);
  });
});
