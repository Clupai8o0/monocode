// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  invoke,
  loadRateLimits,
  cachedLimits,
  loadHarnessUsage,
  harnessUsageState,
  availableHarnesses,
} = vi.hoisted(() => ({
  invoke: vi.fn(),
  loadRateLimits: vi.fn(() => Promise.resolve()),
  loadHarnessUsage: vi.fn((_h: string, _force?: boolean) => Promise.resolve()),
  availableHarnesses: new Set<string>(),
  harnessUsageState: {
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
  cachedLimits: {
    forAccount: (_provider: string, _accountId: string) => ({
      provider: "claude" as const,
      status: "ok" as const,
      session: {
        usedPercent: 10,
        windowMinutes: 300,
        resetsAt: null as number | null,
      },
      weekly: null as {
        usedPercent: number;
        windowMinutes: number;
        resetsAt: number | null;
      } | null,
      monthly: null,
      resetCredits: null,
      updatedAt: 0,
      error: null as string | null,
    }),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../features/providers/model/rateLimitsCache", () => ({
  loadRateLimits,
  useCachedRateLimits: (provider: string, accountId: string) =>
    cachedLimits.forAccount(provider, accountId),
}));
vi.mock("../../features/providers/model/harnessUsage", () => ({
  loadHarnessUsage,
  useHarnessUsage: (harness: "antigravity" | "grok" | "opencode") =>
    harnessUsageState.byHarness[harness] ?? {
      harness,
      status: "idle" as const,
      pools: [],
      note: null,
      lastLimitAt: null,
      updatedAt: 0,
    },
}));
vi.mock("../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => availableHarnesses.size,
  isHarnessAvailable: (id: string) => availableHarnesses.has(id),
  subscribeHarnessAvailability: () => () => {},
}));

import { clearCursorUsageCache } from "../../features/providers/model/cursorUsage";
import {
  providerAccounts,
  saveProviderAccount,
} from "../../features/providers/model/providerAccounts";
import { AllUsageChip, AllUsagePanel } from "./AllUsage";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  invoke.mockReset();
  loadRateLimits.mockClear();
  loadHarnessUsage.mockClear();
  availableHarnesses.clear();
  harnessUsageState.byHarness = {};
  clearCursorUsageCache();
  cachedLimits.forAccount = (provider, accountId) => ({
    provider: provider as "claude",
    status: "ok",
    session: {
      usedPercent: accountId === "meter-codex-3" ? 42 : 15,
      windowMinutes: 300,
      resetsAt: Date.now() + 90 * 60_000,
    },
    weekly: {
      usedPercent: 60,
      windowMinutes: 10_080,
      resetsAt: Date.now() + 2 * 86_400_000,
    },
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: null,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  clearCursorUsageCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("AllUsagePanel and AllUsageChip", () => {
  it("lists Claude, two Codex accounts, a meter-only row, and Cursor without duplicating ids", async () => {
    saveProviderAccount({
      id: "account-plus",
      provider: "codex",
      label: "Plus",
    });
    // Also configure an account sharing an id with a second meter entry to verify deduplication.
    saveProviderAccount({
      id: "meter-dup",
      provider: "codex",
      label: "Configured Dup",
    });

    invoke.mockImplementation((command: string) => {
      if (command === "meter_accounts") {
        return Promise.resolve([
          { provider: "codex", id: "meter-codex-3", home: "~/.codex-3" },
          { provider: "codex", id: "meter-dup", home: "~/.codex-dup" },
        ]);
      }
      if (command === "cursor_usage") {
        return Promise.resolve({
          status: "ok",
          body: JSON.stringify({
            billingCycleEnd: String(Date.now() + 3 * 86_400_000),
            planUsage: { autoPercentUsed: 25, apiPercentUsed: 12 },
            displayMessage: "You've used 25% of your included usage",
          }),
        });
      }
      return Promise.resolve(null);
    });

    await act(async () => {
      root.render(createElement(AllUsagePanel));
    });
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-usage-row="codex:meter-codex-3"]'),
      ).not.toBeNull();
      expect(container.textContent).toContain("25% used");
    });

    const codexSection = container.querySelector('[aria-label="Codex"]')!;
    expect(
      codexSection.querySelector('[data-usage-row="codex:default"]'),
    ).not.toBeNull();
    expect(
      codexSection.querySelector('[data-usage-row="codex:account-plus"]')
        ?.textContent,
    ).toContain("Plus");

    // Meter row shows meterAccountName + "usage only" and is tagged with data-meter-account.
    const meterRow = codexSection.querySelector(
      '[data-usage-row="codex:meter-codex-3"]',
    );
    expect(meterRow).not.toBeNull();
    expect(meterRow?.hasAttribute("data-meter-account")).toBe(true);
    expect(meterRow?.textContent).toContain("codex-3");
    expect(meterRow?.textContent).toContain("usage only");
    expect(meterRow?.textContent).toContain("42% used");

    // Configured account with the same id as a meter is never duplicated.
    const dupRows = codexSection.querySelectorAll(
      '[data-usage-row="codex:meter-dup"]',
    );
    expect(dupRows).toHaveLength(1);
    expect(dupRows[0]?.hasAttribute("data-meter-account")).toBe(false);

    // Meter accounts are never added to providerAccounts (used by account pickers).
    expect(
      providerAccounts("codex").some((account) => account.id === "meter-codex-3"),
    ).toBe(false);

    // Cursor section renders Auto & API bars and detail text.
    const cursorSection = container.querySelector('[aria-label="Cursor"]')!;
    expect(cursorSection.textContent).toContain("Auto");
    expect(cursorSection.textContent).toContain("25% used");
    expect(cursorSection.textContent).toContain("API");
    expect(cursorSection.textContent).toContain("12% used");
    expect(cursorSection.textContent).toContain(
      "You've used 25% of your included usage",
    );

    // Initial load fetches every configured account and the visible meter account.
    expect(loadRateLimits).toHaveBeenCalledWith("claude", "default", false);
    expect(loadRateLimits).toHaveBeenCalledWith("codex", "default", false);
    expect(loadRateLimits).toHaveBeenCalledWith("codex", "account-plus", false);
    expect(loadRateLimits).toHaveBeenCalledWith(
      "codex",
      "meter-codex-3",
      false,
    );
  });

  it("forces reloads for all accounts and Cursor when Refresh is clicked", async () => {
    saveProviderAccount({
      id: "account-second",
      provider: "claude",
      label: "Second",
    });
    localStorage.setItem(
      "monocode.smoke.meterAccounts",
      JSON.stringify([
        { provider: "codex", id: "meter-codex-3", home: "~/.codex-3" },
      ]),
    );
    invoke.mockResolvedValue({
      status: "ok",
      body: JSON.stringify({ planUsage: { autoPercentUsed: 10, apiPercentUsed: 5 } }),
    });

    await act(async () => {
      root.render(createElement(AllUsagePanel));
    });
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-usage-row="codex:meter-codex-3"]'),
      ).not.toBeNull();
    });

    expect(invoke).toHaveBeenCalledWith("cursor_usage");
    expect(invoke).not.toHaveBeenCalledWith("meter_accounts");

    loadRateLimits.mockClear();
    loadHarnessUsage.mockClear();
    invoke.mockClear();

    const refresh = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh all usage"]',
    );
    expect(refresh).not.toBeNull();

    await act(async () => {
      refresh!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(loadRateLimits).toHaveBeenCalledWith("claude", "default", true);
    expect(loadRateLimits).toHaveBeenCalledWith("claude", "account-second", true);
    expect(loadRateLimits).toHaveBeenCalledWith("codex", "default", true);
    expect(loadRateLimits).toHaveBeenCalledWith("codex", "meter-codex-3", true);
    expect(loadHarnessUsage).toHaveBeenCalledWith("antigravity", true);
    expect(loadHarnessUsage).toHaveBeenCalledWith("grok", true);
    expect(loadHarnessUsage).toHaveBeenCalledWith("opencode", true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("cursor_usage");
  });

  it("opens the Popover dialog from AllUsageChip and displays unavailable status text", async () => {
    cachedLimits.forAccount = (provider) => ({
      provider: provider as "claude",
      status: "unavailable",
      session: null,
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: `${provider} not signed in`,
    });
    invoke.mockImplementation((command: string) => {
      if (command === "meter_accounts") return Promise.resolve([]);
      return Promise.resolve({
        status: "unavailable",
        message: "Cursor not connected",
      });
    });

    await act(async () => {
      root.render(createElement(AllUsageChip));
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[data-all-usage][aria-label="Usage on every account"]',
    );
    expect(trigger).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      trigger!.click();
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Cursor not connected");
    });

    const dialog = document.querySelector(
      '[role="dialog"][aria-label="Usage on every account"]',
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Usage on every account");
    expect(dialog?.textContent).toContain("claude not signed in");
    expect(dialog?.textContent).toContain("codex not signed in");
    expect(dialog?.textContent).toContain("Cursor not connected");
  });

  it("renders Antigravity two groups, OpenRouter note, and Grok status with last limit", async () => {
    vi.useFakeTimers();
    const now = 1_800_000_000_000;
    vi.setSystemTime(now);

    availableHarnesses.add("antigravity");
    availableHarnesses.add("grok");
    availableHarnesses.add("opencode");

    harnessUsageState.byHarness.antigravity = {
      harness: "antigravity",
      status: "ok",
      pools: [
        {
          id: "gemini-5h",
          group: "Gemini",
          label: "5h",
          usedPercent: 15,
          resetsAt: now + 2 * 3_600_000,
        },
        {
          id: "gemini-weekly",
          group: "Gemini",
          label: "Weekly",
          usedPercent: 77,
          resetsAt: now + 3 * 86_400_000,
        },
        {
          id: "3p-5h",
          group: "Claude and GPT",
          label: "5h",
          usedPercent: 50,
          resetsAt: now + 30 * 60_000,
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
    harnessUsageState.byHarness.grok = {
      harness: "grok",
      status: "none",
      pools: [],
      note: "No usage data",
      lastLimitAt: now - 5 * 60_000,
      updatedAt: now,
    };
    harnessUsageState.byHarness.opencode = {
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
      updatedAt: now,
    };

    invoke.mockImplementation((command: string) =>
      command === "meter_accounts"
        ? Promise.resolve([])
        : Promise.resolve({ status: "unavailable", message: "Not connected" }),
    );

    await act(async () => {
      root.render(createElement(AllUsagePanel));
    });

    const agySection = container.querySelector('[aria-label="Antigravity"]')!;
    expect(agySection).not.toBeNull();
    const geminiRow = agySection.querySelector(
      '[data-usage-row="antigravity:Gemini"]',
    );
    const claudeRow = agySection.querySelector(
      '[data-usage-row="antigravity:Claude and GPT"]',
    );
    expect(geminiRow?.querySelector('[data-pool="gemini-5h"]')).not.toBeNull();
    expect(
      geminiRow?.querySelector('[data-pool="gemini-weekly"]'),
    ).not.toBeNull();
    expect(geminiRow?.textContent).toContain("15% used");
    expect(geminiRow?.textContent).toContain("77% used");
    expect(claudeRow?.querySelector('[data-pool="3p-5h"]')).not.toBeNull();
    expect(claudeRow?.querySelector('[data-pool="3p-weekly"]')).not.toBeNull();
    expect(claudeRow?.textContent).toContain("100% used");

    const grokSection = container.querySelector('[aria-label="Grok Build"]')!;
    expect(grokSection).not.toBeNull();
    const grokRow = grokSection.querySelector('[data-usage-row="grok:default"]');
    expect(grokRow?.textContent).toContain("Plan");
    expect(grokRow?.textContent).toContain("No usage data · last limit 5m ago");

    const opencodeSection = container.querySelector('[aria-label="OpenCode"]')!;
    expect(opencodeSection).not.toBeNull();
    expect(opencodeSection.textContent).toContain("$12.40 left");
    const openrouterRow = opencodeSection.querySelector(
      '[data-usage-row="opencode:OpenRouter"]',
    );
    expect(
      openrouterRow?.querySelector('[data-pool="openrouter-credits"]'),
    ).not.toBeNull();
    expect(openrouterRow?.textContent).toContain("38% used");
  });

  it("hides uninstalled harnesses unless status is ok, and renders no fake numbers on none", async () => {
    availableHarnesses.add("grok");
    harnessUsageState.byHarness.antigravity = {
      harness: "antigravity",
      status: "none",
      pools: [],
      note: "No usage data",
      lastLimitAt: null,
      updatedAt: Date.now(),
    };
    harnessUsageState.byHarness.grok = {
      harness: "grok",
      status: "none",
      pools: [],
      note: "No usage data",
      lastLimitAt: null,
      updatedAt: Date.now(),
    };
    // OpenCode is not in availableHarnesses, but status is "ok" so it must still show.
    harnessUsageState.byHarness.opencode = {
      harness: "opencode",
      status: "ok",
      pools: [],
      note: "$7.60 spent, no limit",
      lastLimitAt: null,
      updatedAt: Date.now(),
    };
    invoke.mockImplementation((command: string) =>
      command === "meter_accounts"
        ? Promise.resolve([])
        : Promise.resolve({ status: "unavailable", message: "Not connected" }),
    );

    await act(async () => {
      root.render(createElement(AllUsagePanel));
    });

    expect(container.querySelector('[aria-label="Antigravity"]')).toBeNull();

    const grokRow = container.querySelector('[data-usage-row="grok:default"]');
    expect(grokRow).not.toBeNull();
    expect(grokRow?.textContent).toContain("No usage data");
    expect(grokRow?.textContent).not.toMatch(/\d/);

    const opencodeRow = container.querySelector(
      '[data-usage-row="opencode:default"]',
    );
    expect(opencodeRow).not.toBeNull();
    expect(opencodeRow?.textContent).toContain("$7.60 spent, no limit");
  });
});
