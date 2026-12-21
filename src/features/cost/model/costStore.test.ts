import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CostReport } from "../data/costReport";
import { zoneOffsets } from "./costModel";

const { invoke, powerTimer, cancelPoll } = vi.hoisted(() => {
  const cancelPoll = vi.fn();
  return {
    invoke: vi.fn(),
    powerTimer: vi.fn(
      (_run: () => void, _ms: number, _pace: string) => cancelPoll,
    ),
    cancelPoll,
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../power/model/powerTimers", () => ({ powerTimer }));

const report: CostReport = {
  rows: [],
  accounts: [],
  unpriced: [],
  unreadable: 0,
  scan: { ms: 10, filesTotal: 3, filesRead: 1, bytesRead: 12, cached: true },
};
let store: typeof import("./costStore");
let stop: () => void;
let visibility: EventTarget & { hidden: boolean };

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  visibility = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", visibility);
  invoke.mockReset().mockResolvedValue(report);
  store = await import("./costStore");
  stop = store.startCostScans();
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("cost scans", () => {
  it("delays even a panel refresh during startup and shares a power-aware poll", async () => {
    const stopSecond = store.startCostScans();
    await vi.advanceTimersByTimeAsync(3999);
    await store.refreshCostIfStale(60_000);
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("cost_report", {
      days: 28,
      offsets: zoneOffsets(Date.now(), 28),
    });
    expect(powerTimer).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      300_000,
      "poll",
    );
    stopSecond();
    expect(cancelPoll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300_000);
    powerTimer.mock.calls[0][0]();
    expect(invoke).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(cancelPoll).toHaveBeenCalledTimes(1);
    stop = store.startCostScans();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("cancels the startup scan when the last footer unmounts", async () => {
    stop();
    await vi.advanceTimersByTimeAsync(5_000);
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(invoke).not.toHaveBeenCalled();
    expect(powerTimer).not.toHaveBeenCalled();
    stop = store.startCostScans();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("skips hidden startup, polling and manual refresh, then catches up when visible", async () => {
    visibility.hidden = true;
    await vi.advanceTimersByTimeAsync(304_000);
    powerTimer.mock.calls[0][0]();
    await store.refreshCostIfStale(60_000);
    expect(invoke).not.toHaveBeenCalled();
    visibility.hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("coalesces scans and keeps a stable cached snapshot while refreshing stale data", async () => {
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    await vi.advanceTimersByTimeAsync(4_000);
    const cached = store.getSnapshot();
    expect(cached).toMatchObject({
      report,
      loading: false,
      error: null,
      loadedAt: Date.now(),
    });
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    await vi.advanceTimersByTimeAsync(59_999);
    await store.refreshCostIfStale(60_000);
    expect(store.getSnapshot()).toBe(cached);
    expect(invoke).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    let finish!: (value: CostReport) => void;
    invoke.mockReturnValueOnce(
      new Promise<CostReport>((resolve) => {
        finish = resolve;
      }),
    );
    const first = store.refreshCostIfStale(60_000);
    const second = store.refreshCostIfStale(60_000);
    powerTimer.mock.calls[0][0]();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toMatchObject({ report, loading: true });
    finish({ ...report, unreadable: 1 });
    await Promise.all([first, second]);
    expect(store.getSnapshot().report?.unreadable).toBe(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it("retains the previous report on error and allows a retry", async () => {
    await vi.advanceTimersByTimeAsync(4_000);
    const loadedAt = store.getSnapshot().loadedAt;
    await vi.advanceTimersByTimeAsync(61_000);
    invoke.mockRejectedValueOnce("read failed");
    await store.refreshCostIfStale(60_000);
    expect(store.getSnapshot()).toEqual({
      report,
      loadedAt,
      error: "read failed",
      loading: false,
    });
    await store.refreshCostIfStale(60_000);
    expect(store.getSnapshot().error).toBeNull();
    expect(store.getSnapshot().loadedAt).toBe(Date.now());
  });
});
