// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  powerClock,
  powerInterval,
  savePowerMode,
  setSystemLowPower,
} from "./powerMode";
import { powerTimer } from "./powerTimers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  localStorage.clear();
  savePowerMode("never");
  setSystemLowPower(false, "test:reset");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  savePowerMode("never");
  setSystemLowPower(false, "test:reset");
});

describe("powerTimer at full speed", () => {
  it("runs every ms and stops when disposed", () => {
    const run = vi.fn();
    const stop = powerTimer(run, 1_000, "poll");

    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_000);
    expect(run).toHaveBeenCalledTimes(2);

    stop();
    savePowerMode("always");
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("powerTimer while saving", () => {
  beforeEach(() => {
    savePowerMode("always");
  });

  it.each([
    { pace: "poll" as const, ms: 2_000, gap: 10_000 },
    { pace: "poll" as const, ms: 30_000, gap: 120_000 },
    { pace: "clock" as const, ms: 1_000, gap: 5_000 },
    { pace: "clock" as const, ms: 30_000, gap: 120_000 },
  ])("$pace every $ms ms uses a $gap ms gap while saving", ({ pace, ms, gap }) => {
    const expected =
      pace === "poll" ? powerInterval(ms) : powerClock(ms);
    expect(expected).toBe(gap);

    const run = vi.fn();
    powerTimer(run, ms, pace);

    vi.advanceTimersByTime(gap - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(gap);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("powerTimer on power mode changes", () => {
  it("re-arms at the short gap when leaving saving mid-wait without running immediately", () => {
    savePowerMode("always");
    const run = vi.fn();
    powerTimer(run, 2_000, "poll");

    vi.advanceTimersByTime(5_000);
    expect(run).not.toHaveBeenCalled();

    savePowerMode("never");
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_999);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not reset the pending wait when the interval gap is unchanged", () => {
    savePowerMode("follow");
    setSystemLowPower(false, "test");
    const run = vi.fn();
    powerTimer(run, 1_000, "poll");

    vi.advanceTimersByTime(500);
    expect(run).not.toHaveBeenCalled();

    savePowerMode("never");
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(run).toHaveBeenCalledTimes(1);
  });
});