import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import type { HostBoot } from "../src/features/connections/model/protocol";

type SystemClock = {
  platform?: NodeJS.Platform;
  procStat?: () => string;
  kernBootTime?: () => string;
  now?: () => number;
  uptime?: () => number;
};

export function systemBootTime(clock: SystemClock = {}): number {
  const platform = clock.platform ?? process.platform;
  try {
    const seconds = platform === "linux"
      ? (clock.procStat ?? (() => readFileSync("/proc/stat", "utf8")))().match(/^btime\s+(\d+)\s*$/m)?.[1]
      : platform === "darwin"
        ? (clock.kernBootTime ?? (() => execFileSync("sysctl", ["-n", "kern.boottime"], { encoding: "utf8", timeout: 2_000 })))().match(/\bsec\s*=\s*(\d+)/)?.[1]
        : undefined;
    if (seconds !== undefined) {
      return Number(seconds) * 1_000;
    }
  } catch (error) {
    console.error("Could not read system boot time; using uptime:", error);
  }
  return (clock.now ?? Date.now)() - (clock.uptime ?? uptime)() * 1_000;
}

function writeRecord(path: string, value: unknown): void {
  // A crash during a write must not leave a partial boot or stop record.
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function recordHostBoot(
  directory: string,
  options: { now?: () => number; bootId?: () => string; systemBootTime?: () => number } = {},
): HostBoot {
  const boot: HostBoot = {
    bootId: (options.bootId ?? randomUUID)(),
    startedAt: (options.now ?? Date.now)(),
  };
  const markerPath = join(directory, "last-stop.json");
  const bootPath = join(directory, "boot.json");
  if (existsSync(markerPath)) {
    const stop = JSON.parse(readFileSync(markerPath, "utf8")) as NonNullable<HostBoot["lastStop"]>;
    // A shutdown stops the service with SIGTERM before the machine goes down,
    // so a plain stop followed by a system boot is a reboot.
    boot.lastStop = stop.reason === "stopped" && stop.at !== null &&
      (options.systemBootTime ?? systemBootTime)() > stop.at
      ? { ...stop, reason: "rebooted" }
      : stop;
  } else if (existsSync(bootPath)) {
    const previous = JSON.parse(readFileSync(bootPath, "utf8")) as HostBoot;
    boot.lastStop = {
      at: null,
      reason: (options.systemBootTime ?? systemBootTime)() > previous.startedAt ? "rebooted" : "crashed",
    };
  }
  writeRecord(bootPath, { bootId: boot.bootId, startedAt: boot.startedAt });
  // Only once the new boot is on disk: a crash before this keeps the marker.
  rmSync(markerPath, { force: true });
  return boot;
}

export function recordHostStop(
  directory: string,
  reason: "stopped" | "update",
  now: () => number = Date.now,
): void {
  writeRecord(join(directory, "last-stop.json"), { at: now(), reason });
}
