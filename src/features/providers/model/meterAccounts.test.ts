import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  isMeterAccount,
  loadMeterAccounts,
  meterAccountName,
} from "./meterAccounts";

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
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("meterAccounts", () => {
  it("accepts only meter- folders for codex", () => {
    expect(
      isMeterAccount({
        provider: "codex",
        id: "meter-codex-3",
        home: "~/.codex-3",
      }),
    ).toBe(true);
    expect(
      isMeterAccount({ provider: "codex", id: "account-abc", home: "~/x" }),
    ).toBe(false);
    expect(
      isMeterAccount({ provider: "codex", id: "meter-", home: "~/x" }),
    ).toBe(false);
    expect(
      isMeterAccount({ provider: "cursor", id: "meter-x", home: "~/x" }),
    ).toBe(false);
    expect(
      isMeterAccount({ provider: "claude", id: "meter-x", home: "~/x" }),
    ).toBe(false);
    expect(isMeterAccount(null)).toBe(false);
  });

  it("names a meter by its folder without the prefix", () => {
    expect(
      meterAccountName({
        provider: "codex",
        id: "meter-codex-3",
        home: "~/.codex-3",
      }),
    ).toBe("codex-3");
  });

  it("loads and filters meter accounts via invoke", async () => {
    invoke.mockResolvedValueOnce([
      { provider: "codex", id: "meter-codex-3", home: "~/.codex-3" },
      { provider: "claude", id: "meter-bad", home: "~/.claude" },
      { provider: "codex", id: "account-1", home: "~/.codex" },
    ]);

    const accounts = await loadMeterAccounts();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("meter_accounts");
    expect(accounts).toEqual([
      { provider: "codex", id: "meter-codex-3", home: "~/.codex-3" },
    ]);
  });

  it("returns an empty array when invoke fails", async () => {
    invoke.mockRejectedValueOnce(new Error("command unavailable"));
    expect(await loadMeterAccounts()).toEqual([]);
  });

  it("reads the smoke seed from localStorage without invoking Tauri", async () => {
    localStorage.setItem(
      "monocode.smoke.meterAccounts",
      JSON.stringify([
        { provider: "codex", id: "meter-codex-3", home: "~/.codex-3" },
        { provider: "codex", id: "not-a-meter", home: "~/.codex" },
      ]),
    );

    const accounts = await loadMeterAccounts();
    expect(invoke).not.toHaveBeenCalled();
    expect(accounts).toEqual([
      { provider: "codex", id: "meter-codex-3", home: "~/.codex-3" },
    ]);
  });

  it("returns empty on malformed smoke seed without invoking Tauri", async () => {
    localStorage.setItem("monocode.smoke.meterAccounts", "{bad json");
    expect(await loadMeterAccounts()).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });
});
