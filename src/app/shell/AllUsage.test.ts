// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, loadRateLimits, cachedLimits } = vi.hoisted(() => ({
  invoke: vi.fn(),
  loadRateLimits: vi.fn(() => Promise.resolve()),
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
});
