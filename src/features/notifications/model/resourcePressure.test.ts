import { expect, it } from "vitest";
import {
  emptyPressure,
  formatIdleDuration,
  formatMemoryBytes,
  isIdleNoticeActive,
  samplePressure,
  suggestStops,
  type StopCandidateProcess,
} from "./resourcePressure";
const hot = { cpuPercent: 92, memoryPressure: 1, stallShare: 0 };
const cool = { cpuPercent: 30, memoryPressure: 1, stallShare: 0 };
it("ignores transient spikes and uses recovery hysteresis and a cooldown", () => {
  let state = samplePressure(emptyPressure(), hot, 0);
  expect(state.active).toBe(false);
  state = samplePressure(state, cool, 3_000);
  for (let i = 0; i < 3; i++)
    state = samplePressure(state, hot, 6_000 + i * 3_000);
  expect(state.active).toBe(true);
  for (let i = 0; i < 5; i++)
    state = samplePressure(state, cool, 15_000 + i * 3_000);
  expect(state.active).toBe(true);
  state = samplePressure(state, cool, 30_000);
  expect(state.active).toBe(false);
  for (let i = 0; i < 4; i++)
    state = samplePressure(state, hot, 33_000 + i * 3_000);
  expect(state.active).toBe(false);
  expect(samplePressure(state, hot, 75_000).active).toBe(true);
});
it("detects sustained memory pressure and stalls without CPU saturation", () => {
  for (const sample of [
    { ...cool, memoryPressure: 2 },
    { ...cool, stallShare: 0.2 },
  ]) {
    let state = emptyPressure();
    for (let i = 0; i < 3; i++)
      state = samplePressure(state, sample, i * 3_000);
    expect(state.active).toBe(true);
  }
});
it("triggers the idle notice on count, memory, or high swap with idle sessions", () => {
  expect(
    isIdleNoticeActive({ count: 0, bytes: 2 * 1024 ** 3, swapUsedPercent: 95 }),
  ).toBe(false);
  expect(
    isIdleNoticeActive({
      count: 2,
      bytes: 100 * 1024 ** 2,
      swapUsedPercent: 50,
    }),
  ).toBe(false);
  expect(
    isIdleNoticeActive({
      count: 3,
      bytes: 100 * 1024 ** 2,
      swapUsedPercent: 20,
    }),
  ).toBe(true);
  expect(
    isIdleNoticeActive({
      count: 1,
      bytes: 600 * 1024 ** 2,
      swapUsedPercent: 20,
    }),
  ).toBe(true);
  expect(
    isIdleNoticeActive({
      count: 1,
      bytes: 50 * 1024 ** 2,
      swapUsedPercent: 80,
    }),
  ).toBe(true);
  expect(formatIdleDuration(30 * 60_000)).toBe("30m");
  expect(formatIdleDuration(6 * 3_600_000)).toBe("6h");
  expect(formatIdleDuration(50 * 3_600_000)).toBe("2d");
  expect(formatMemoryBytes(1.5 * 1024 ** 3)).toBe("1.5 GB");
  expect(formatMemoryBytes(240 * 1024 ** 2)).toBe("240 MB");
});

const candidate = (
  sessionId: string,
  cpuPercent: number,
  overrides: Partial<StopCandidateProcess> = {},
): StopCandidateProcess => ({
  pid: 1,
  identity: "agent",
  sessionId,
  command: "agent",
  cpuPercent,
  memoryBytes: 0,
  agent: true,
  ...overrides,
});

it("suggests the two busiest sessions by total CPU without changing the input", () => {
  const processes = [
    candidate("small", 40),
    candidate("large", 80, { memoryBytes: 100 }),
    candidate("medium", 110),
    candidate("large", 60, { pid: 2, agent: false, memoryBytes: 50 }),
  ];
  const original = structuredClone(processes);
  expect(suggestStops(processes, ["CPU saturation"], () => true)).toEqual([
    { sessionId: "large", kind: "session", cpuPercent: 140, memoryBytes: 150 },
    { sessionId: "medium", kind: "session", cpuPercent: 110, memoryBytes: 0 },
  ]);
  expect(processes).toEqual(original);
});

it("excludes sessions below 25% CPU and includes the threshold", () => {
  const processes = [candidate("low", 24.9), candidate("limit", 25)];
  expect(suggestStops(processes, ["UI stalls"], () => true)).toEqual([
    { sessionId: "limit", kind: "session", cpuPercent: 25, memoryBytes: 0 },
  ]);
});

it("suggests just the build at 60% of CPU even if the agent cannot stop", () => {
  const processes = [
    candidate("busy", 40, { memoryBytes: 500 }),
    candidate("busy", 60, {
      pid: 42,
      identity: "build-42",
      command: "cargo build",
      agent: false,
      memoryBytes: 100,
    }),
  ];
  expect(suggestStops(processes, ["CPU saturation"], () => false)).toEqual([
    {
      sessionId: "busy",
      kind: "tool",
      pid: 42,
      identity: "build-42",
      command: "cargo build",
      cpuPercent: 60,
      memoryBytes: 100,
    },
  ]);
});

it("suggests the session when a dominant tool falls below the CPU threshold", () => {
  const processes = [
    candidate("busy", 10),
    candidate("busy", 20, { pid: 2, agent: false }),
  ];
  expect(suggestStops(processes, [], () => true)).toEqual([
    { sessionId: "busy", kind: "session", cpuPercent: 30, memoryBytes: 0 },
  ]);
});

it("ranks by memory with a 1 GB minimum under memory pressure alone", () => {
  const gb = 1024 ** 3;
  const processes = [
    candidate("small", 100, { memoryBytes: gb - 1 }),
    candidate("limit", 50, { memoryBytes: gb }),
    candidate("large", 1, { memoryBytes: 2 * gb }),
  ];
  const reasons = ["Memory pressure"];
  expect(suggestStops(processes, reasons, () => true)).toEqual([
    { sessionId: "large", kind: "session", cpuPercent: 1, memoryBytes: 2 * gb },
    { sessionId: "limit", kind: "session", cpuPercent: 50, memoryBytes: gb },
  ]);
  expect(suggestStops(processes.slice(0, 1), reasons, () => true)).toEqual([]);
});

it("prefers CPU under both pressures and breaks ties by memory then session ID", () => {
  const processes = [
    candidate("a", 50, { memoryBytes: 100 }),
    candidate("c", 50, { memoryBytes: 200 }),
    candidate("b", 50, { memoryBytes: 200 }),
  ];
  const reasons = ["Memory pressure", "CPU saturation"];
  const suggestions = suggestStops(processes, reasons, () => true);
  expect(suggestions.map(({ sessionId }) => sessionId)).toEqual(["b", "c"]);
});

it("skips a session that cannot stop and has no dominant tool", () => {
  const processes = [candidate("locked", 90), candidate("open", 40)];
  expect(suggestStops(processes, [], (id) => id !== "locked")).toEqual([
    { sessionId: "open", kind: "session", cpuPercent: 40, memoryBytes: 0 },
  ]);
});

it("suggests nothing for empty input", () => {
  expect(suggestStops([], [], () => true)).toEqual([]);
});
