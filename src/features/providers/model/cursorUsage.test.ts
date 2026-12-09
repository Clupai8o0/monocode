import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  clearCursorUsageCache,
  CURSOR_USAGE_MAX_AGE_MS,
  getCursorUsage,
  loadCursorUsage,
  parseCursorUsage,
} from "./cursorUsage";

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
    removeItem: (key: string) => {
      memory.delete(key);
    },
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
      return memory.size;
    },
  });
  invoke.mockReset();
  clearCursorUsageCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("parseCursorUsage", () => {
  it("reads Auto and API pools with an epoch-ms string reset", () => {
    const usage = parseCursorUsage(
      JSON.stringify({
        billingCycleStart: "1793610982490",
        billingCycleEnd: "1794215782490",
        planUsage: {
          autoPercentUsed: 22.6,
          apiPercentUsed: 0,
          totalPercentUsed: 22.6,
        },
        displayMessage: "You've used 23% of your included usage",
      }),
    );
    expect(usage).toMatchObject({
      status: "ok",
      detail: "You've used 23% of your included usage",
      bars: [
        { label: "Auto", usedPercent: 22.6, resetsAt: 1794215782490 },
        { label: "API", usedPercent: 0, resetsAt: 1794215782490 },
      ],
    });
  });

  it("falls back to totalPercentUsed when Auto and API are absent", () => {
    const usage = parseCursorUsage(
      JSON.stringify({
        billingCycleEnd: "2026-11-10T12:00:00.000Z",
        planUsage: { totalPercentUsed: 41 },
      }),
    );
    expect(usage).toMatchObject({
      status: "ok",
      bars: [
        {
          label: "plan",
          usedPercent: 41,
          resetsAt: Date.parse("2026-11-10T12:00:00.000Z"),
        },
      ],
    });
  });

  it("returns an error when Cursor reports no plan meters or invalid JSON", () => {
    expect(parseCursorUsage(JSON.stringify({ planUsage: {} }))).toMatchObject({
      status: "error",
      message: "Cursor did not report usage",
    });
    expect(parseCursorUsage("not-json")).toMatchObject({
      status: "error",
    });
  });
});

describe("loadCursorUsage", () => {
  it("returns a stable idle snapshot before the first load", () => {
    expect(getCursorUsage()).toBe(getCursorUsage());
    expect(getCursorUsage().status).toBe("idle");
  });

  it("reads the smoke seed from localStorage without invoking Tauri", async () => {
    localStorage.setItem(
      "monocode.smoke.cursorUsage",
      JSON.stringify({
        billingCycleEnd: "1794215782490",
        planUsage: { autoPercentUsed: 18, apiPercentUsed: 64 },
        displayMessage: "Seeded Cursor plan",
      }),
    );

    await loadCursorUsage();

    expect(invoke).not.toHaveBeenCalled();
    expect(getCursorUsage()).toMatchObject({
      status: "ok",
      detail: "Seeded Cursor plan",
      bars: [
        { label: "Auto", usedPercent: 18, resetsAt: 1794215782490 },
        { label: "API", usedPercent: 64, resetsAt: 1794215782490 },
      ],
    });
  });

  it("caches results for 5 minutes unless force is true", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    invoke
      .mockResolvedValueOnce({
        status: "ok",
        body: JSON.stringify({ planUsage: { autoPercentUsed: 12, apiPercentUsed: 4 } }),
      })
      .mockResolvedValueOnce({
        status: "ok",
        body: JSON.stringify({ planUsage: { autoPercentUsed: 35, apiPercentUsed: 9 } }),
      })
      .mockResolvedValueOnce({
        status: "ok",
        body: JSON.stringify({ planUsage: { autoPercentUsed: 50, apiPercentUsed: 15 } }),
      });

    await loadCursorUsage();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("cursor_usage");
    expect(getCursorUsage()).toMatchObject({
      status: "ok",
      bars: [
        { label: "Auto", usedPercent: 12 },
        { label: "API", usedPercent: 4 },
      ],
    });

    // Second load within 5 minutes reuses cache without calling invoke.
    vi.advanceTimersByTime(CURSOR_USAGE_MAX_AGE_MS - 1_000);
    await loadCursorUsage();
    expect(invoke).toHaveBeenCalledTimes(1);

    // Forced reload bypasses cache immediately.
    await loadCursorUsage(true);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(getCursorUsage()).toMatchObject({
      status: "ok",
      bars: [
        { label: "Auto", usedPercent: 35 },
        { label: "API", usedPercent: 9 },
      ],
    });

    // After 5 minutes, a non-forced load fetches again.
    vi.advanceTimersByTime(CURSOR_USAGE_MAX_AGE_MS + 1_000);
    await loadCursorUsage();
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("deduplicates concurrent in-flight requests", async () => {
    let finish: ((value: unknown) => void) | undefined;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );

    const first = loadCursorUsage();
    const second = loadCursorUsage();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(getCursorUsage().status).toBe("fetching");

    finish?.({
      status: "ok",
      body: JSON.stringify({ planUsage: { totalPercentUsed: 55 } }),
    });
    await Promise.all([first, second]);
    expect(getCursorUsage()).toMatchObject({
      status: "ok",
      bars: [{ label: "plan", usedPercent: 55 }],
    });
  });
});
