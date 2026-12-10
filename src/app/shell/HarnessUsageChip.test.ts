// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { loadHarnessUsage, harnessState, loadRateLimits, cachedRateLimits } =
  vi.hoisted(() => ({
    loadHarnessUsage: vi.fn((_h: string, _force?: boolean) => Promise.resolve()),
    harnessState: {
      byHarness: {} as Record<
        string,
        {
          harness: "antigravity" | "grok" | "opencode";
          status: "idle" | "fetching" | "ok" | "none" | "error";
          pools: {
            id: string;
            group: string;
            label: string;
            usedPercent: number;
            resetsAt: number | null;
          }[];
          note: string | null;
          lastLimitAt: number | null;
          updatedAt: number;
        }
      >,
    },
    loadRateLimits: vi.fn(() => Promise.resolve()),
    cachedRateLimits: {
      opencode: {
        provider: "opencode" as const,
        status: "unavailable" as "unavailable" | "ok",
        session: null as {
          usedPercent: number;
          windowMinutes: number;
          resetsAt: number | null;
        } | null,
        weekly: null,
        monthly: null,
        resetCredits: null,
        updatedAt: 0,
        error: null as string | null,
      },
    },
  }));

vi.mock("../../features/providers/model/harnessUsage", () => ({
  loadHarnessUsage,
  useHarnessUsage: (h: "antigravity" | "grok" | "opencode") =>
    harnessState.byHarness[h] ?? {
      harness: h,
      status: "idle" as const,
      pools: [],
      note: null,
      lastLimitAt: null,
      updatedAt: 0,
    },
}));

const allRateLimits = {};
vi.mock("../../features/providers/model/rateLimitsCache", () => ({
  getCachedRateLimits: () => cachedRateLimits.opencode,
  loadRateLimits,
  setCachedRateLimits: vi.fn(),
  useCachedRateLimits: () => cachedRateLimits.opencode,
  subscribeRateLimits: () => () => undefined,
  getAllRateLimits: () => allRateLimits,
}));

import { RATE_LIMIT_POLL_MS } from "../../features/providers/model/rateLimits";
import { saveShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import { HarnessUsageChip } from "./HarnessUsageChip";
import { UsageFooter } from "./UsageFooter";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  saveShowRemainingUsage(false);
  loadHarnessUsage.mockClear();
  loadRateLimits.mockClear();
  harnessState.byHarness = {};
  cachedRateLimits.opencode = {
    provider: "opencode",
    status: "unavailable",
    session: null,
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: 0,
    error: null,
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("HarnessUsageChip", () => {
  it("renders Antigravity two groups with data-pool bars, short labels, and reset tooltips", async () => {
    vi.useFakeTimers();
    const now = 1_800_000_000_000;
    vi.setSystemTime(now);

    harnessState.byHarness.antigravity = {
      harness: "antigravity",
      status: "ok",
      pools: [
        {
          id: "gemini-5h",
          group: "Gemini",
          label: "5h",
          usedPercent: 12.4,
          resetsAt: now + 2 * 3_600_000 + 15 * 60_000,
        },
        {
          id: "gemini-weekly",
          group: "Gemini",
          label: "Weekly",
          usedPercent: 77.1,
          resetsAt: now + 3 * 86_400_000,
        },
        {
          id: "3p-5h",
          group: "Claude and GPT",
          label: "5h",
          usedPercent: 40,
          resetsAt: now + 45 * 60_000,
        },
        {
          id: "3p-weekly",
          group: "Claude and GPT",
          label: "Weekly",
          usedPercent: 100,
          resetsAt: now + 86_400_000,
        },
      ],
      note: null,
      lastLimitAt: null,
      updatedAt: now,
    };

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: { id: "agy-1", harness: "antigravity" },
        }),
      );
    });

    expect(loadHarnessUsage).toHaveBeenCalledWith("antigravity");

    const chip = container.querySelector<HTMLElement>(
      '[data-harness-usage="antigravity"]',
    );
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("Gemini");
    expect(chip?.textContent).toContain("Claude");
    expect(chip?.textContent).not.toContain("Claude and GPT");

    const gemini5h = chip?.querySelector<HTMLElement>('[data-pool="gemini-5h"]');
    const geminiWk = chip?.querySelector<HTMLElement>(
      '[data-pool="gemini-weekly"]',
    );
    const claude5h = chip?.querySelector<HTMLElement>('[data-pool="3p-5h"]');
    const claudeWk = chip?.querySelector<HTMLElement>(
      '[data-pool="3p-weekly"]',
    );

    expect(gemini5h?.getAttribute("title")).toBe(
      "Gemini 5h: 12% used, resets in 2h 15m",
    );
    expect(geminiWk?.getAttribute("title")).toBe(
      "Gemini Weekly: 77% used, resets in 3d",
    );
    expect(claude5h?.getAttribute("title")).toBe(
      "Claude and GPT 5h: 40% used, resets in 45m",
    );
    expect(claudeWk?.getAttribute("title")).toBe(
      "Claude and GPT Weekly: 100% used, resets in 1d",
    );

    // Refreshes on the poll timer.
    await act(async () => {
      vi.advanceTimersByTime(RATE_LIMIT_POLL_MS);
    });
    expect(loadHarnessUsage).toHaveBeenCalledWith("antigravity", true);
  });

  it("respects show-remaining preference in bar tooltips", async () => {
    saveShowRemainingUsage(true);
    harnessState.byHarness.antigravity = {
      harness: "antigravity",
      status: "ok",
      pools: [
        {
          id: "gemini-5h",
          group: "Gemini",
          label: "5h",
          usedPercent: 30,
          resetsAt: null,
        },
      ],
      note: null,
      lastLimitAt: null,
      updatedAt: Date.now(),
    };

    await act(async () => {
      root.render(
        createElement(HarnessUsageChip, { harness: "antigravity" }),
      );
    });

    const bar = container.querySelector<HTMLElement>('[data-pool="gemini-5h"]');
    expect(bar?.getAttribute("title")).toBe("Gemini 5h: 70% left");
    expect(bar?.textContent).toContain("70% left");
  });

  it("renders OpenRouter credits bar and note, and keeps OpenCode Go chip beside it", async () => {
    cachedRateLimits.opencode = {
      provider: "opencode",
      status: "ok",
      session: {
        usedPercent: 20,
        windowMinutes: 300,
        resetsAt: null,
      },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: null,
    };
    harnessState.byHarness.opencode = {
      harness: "opencode",
      status: "ok",
      pools: [
        {
          id: "openrouter-credits",
          group: "OpenRouter",
          label: "Credits",
          usedPercent: 38,
          resetsAt: null,
        },
      ],
      note: "$12.40 left",
      lastLimitAt: null,
      updatedAt: Date.now(),
    };

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: ["opencode"],
          session: { id: "oc-1", harness: "opencode" },
        }),
      );
    });

    const goChip = container.querySelector(
      'button[aria-label="OpenCode usage details"]',
    );
    const harnessChip = container.querySelector<HTMLElement>(
      '[data-harness-usage="opencode"]',
    );
    expect(goChip).not.toBeNull();
    expect(harnessChip).not.toBeNull();
    expect(harnessChip?.textContent).toContain("$12.40 left");
    const credits = harnessChip?.querySelector<HTMLElement>(
      '[data-pool="openrouter-credits"]',
    );
    expect(credits?.getAttribute("title")).toBe("OpenRouter Credits: 38% used");
  });

  it("renders OpenRouter unlimited note when no pools are returned", async () => {
    harnessState.byHarness.opencode = {
      harness: "opencode",
      status: "ok",
      pools: [],
      note: "$7.60 spent, no limit",
      lastLimitAt: null,
      updatedAt: Date.now(),
    };

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: ["opencode"],
          session: { id: "oc-2", harness: "opencode" },
        }),
      );
    });

    const chip = container.querySelector<HTMLElement>(
      '[data-harness-usage="opencode"]',
    );
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("$7.60 spent, no limit");
    expect(chip?.querySelector("[data-pool]")).toBeNull();
  });

  it("renders Grok status none as No usage data with no fake numbers and appends last limit time", async () => {
    vi.useFakeTimers();
    const now = 1_800_000_000_000;
    vi.setSystemTime(now);

    harnessState.byHarness.grok = {
      harness: "grok",
      status: "none",
      pools: [],
      note: "No usage data",
      lastLimitAt: null,
      updatedAt: now,
    };

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: { id: "grok-1", harness: "grok" },
        }),
      );
    });

    const chip = container.querySelector<HTMLElement>(
      '[data-harness-usage="grok"]',
    );
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("No usage data");
    expect(chip?.textContent).not.toMatch(/\d/);
    expect(chip?.querySelector("[data-pool]")).toBeNull();

    harnessState.byHarness.grok = {
      ...harnessState.byHarness.grok,
      lastLimitAt: now - 5 * 60_000,
    };

    await act(async () => {
      root.render(
        createElement(HarnessUsageChip, { harness: "grok", variant: "inset" }),
      );
    });

    const updated = container.querySelector<HTMLElement>(
      '[data-harness-usage="grok"]',
    );
    expect(updated?.textContent).toContain("No usage data · last limit 5m ago");
    expect(updated?.getAttribute("title")).toBe(
      "No usage data · last limit 5m ago",
    );
  });

  it("renders Usage… with no numbers while status is idle or fetching with no pools", async () => {
    harnessState.byHarness.antigravity = {
      harness: "antigravity",
      status: "idle",
      pools: [],
      note: null,
      lastLimitAt: null,
      updatedAt: 0,
    };

    await act(async () => {
      root.render(createElement(HarnessUsageChip, { harness: "antigravity" }));
    });

    let chip = container.querySelector<HTMLElement>(
      '[data-harness-usage="antigravity"]',
    );
    expect(chip?.textContent).toContain("Usage…");
    expect(chip?.textContent).not.toMatch(/\d/);

    harnessState.byHarness.antigravity = {
      ...harnessState.byHarness.antigravity,
      status: "fetching",
    };

    await act(async () => {
      root.render(createElement(HarnessUsageChip, { harness: "antigravity" }));
    });

    chip = container.querySelector<HTMLElement>(
      '[data-harness-usage="antigravity"]',
    );
    expect(chip?.textContent).toContain("Usage…");
    expect(chip?.textContent).not.toMatch(/\d/);
  });
});
