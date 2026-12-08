import { expect, it } from "vitest";
import {
  emptyPressure,
  formatIdleDuration,
  formatMemoryBytes,
  isIdleNoticeActive,
  samplePressure,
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
    isIdleNoticeActive({ count: 2, bytes: 100 * 1024 ** 2, swapUsedPercent: 50 }),
  ).toBe(false);
  expect(
    isIdleNoticeActive({ count: 3, bytes: 100 * 1024 ** 2, swapUsedPercent: 20 }),
  ).toBe(true);
  expect(
    isIdleNoticeActive({ count: 1, bytes: 600 * 1024 ** 2, swapUsedPercent: 20 }),
  ).toBe(true);
  expect(
    isIdleNoticeActive({ count: 1, bytes: 50 * 1024 ** 2, swapUsedPercent: 80 }),
  ).toBe(true);
  expect(formatIdleDuration(30 * 60_000)).toBe("30m");
  expect(formatIdleDuration(6 * 3_600_000)).toBe("6h");
  expect(formatIdleDuration(50 * 3_600_000)).toBe("2d");
  expect(formatMemoryBytes(1.5 * 1024 ** 3)).toBe("1.5 GB");
  expect(formatMemoryBytes(240 * 1024 ** 2)).toBe("240 MB");
});
