// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { idleRateLimits } from "../../providers/model/rateLimits";
import { clearCachedRateLimits, getCachedRateLimits, loadRateLimits, setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { loadCursorUsage } from "../../providers/model/cursorUsage";
import { loadHarnessUsage } from "../../providers/model/harnessUsage";
import {
  accountSignIn, currentHealth, currentSignIns, loadHealthSettings, muteIssue, recheckHealth,
  saveHealthSettings, snoozeIssues, subscribeHealth,
} from "./healthStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../providers/model/rateLimitsCache", async (original) => ({
  ...await original<typeof import("../../providers/model/rateLimitsCache")>(), loadRateLimits: vi.fn(),
}));
vi.mock("../../providers/model/cursorUsage", async (original) => ({
  ...await original<typeof import("../../providers/model/cursorUsage")>(), loadCursorUsage: vi.fn(),
}));
vi.mock("../../providers/model/harnessUsage", async (original) => ({
  ...await original<typeof import("../../providers/model/harnessUsage")>(), loadHarnessUsage: vi.fn(),
}));

const key = "monocode.accountHealth.v1";
const id = "signedOut:claude:default";
function seed(signedOut: boolean) {
  localStorage.setItem("monocode.smoke.accounts", JSON.stringify({ "claude:default": { signedOut } }));
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  seed(false);
  await recheckHealth();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("health store", () => {
  it("defaults corrupt values and reads the known parts of older settings", () => {
    localStorage.setItem(key, "{");
    expect(loadHealthSettings()).toEqual({
      remind: true, everyMinutes: 30, warnHours: 72, seen: [], remindedAt: 0, muted: [], snoozedUntil: {},
    });
    localStorage.setItem(key, JSON.stringify({
      remind: false, everyMinutes: 0, warnHours: "1", muted: [id, true], seen: 1, snoozedUntil: { a: "bad" },
    }));
    expect(loadHealthSettings()).toMatchObject({
      remind: false, everyMinutes: 30, warnHours: 72, muted: [id], seen: [], snoozedUntil: {},
    });
    saveHealthSettings({ everyMinutes: 15 });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ remind: false, everyMinutes: 15 });
  });

  it("publishes mute and snooze changes, expires after an hour and removes fixed ids", async () => {
    seed(true);
    await recheckHealth();
    saveHealthSettings({ seen: [id] });
    muteIssue(id, true);
    expect(currentHealth()[0]).toMatchObject({ id, muted: true, snoozed: false });
    muteIssue(id, false);
    snoozeIssues([id], Date.now());
    await vi.advanceTimersByTimeAsync(3_599_999);
    expect(currentHealth()[0]).toMatchObject({ muted: false, snoozed: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(currentHealth()[0].snoozed).toBe(false);
    muteIssue(id, true);
    snoozeIssues([id], Date.now());
    seed(false);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(currentHealth()).toEqual([]);
    expect(loadHealthSettings()).toMatchObject({ seen: [], muted: [], snoozedUntil: {} });
    expect(loadRateLimits).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("uses new warning hours without a native read and reacts to storage changes", async () => {
    localStorage.setItem("monocode.smoke.accounts", JSON.stringify({
      "claude:default": { signInEndsAt: Date.now() + 48 * 3_600_000 },
    }));
    await recheckHealth();
    const change = vi.fn();
    const stop = subscribeHealth(change);
    saveHealthSettings({ warnHours: 24 });
    expect(currentHealth()).toHaveLength(0);
    localStorage.setItem(key, JSON.stringify({ warnHours: 72, muted: ["expiring:claude:default"] }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(currentHealth()[0]).toMatchObject({ muted: true });
    expect(change).toHaveBeenCalledTimes(2);
    expect(invoke).not.toHaveBeenCalled();
    stop();
  });

  it("shares a native check and keeps a sign-out through unknown evidence", async () => {
    seed(true);
    await recheckHealth();
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    const first = recheckHealth();
    expect(recheckHealth()).toBe(first);
    expect((await first).map((row) => row.id)).toEqual([id]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("preserves a different window's unknown sign-out, mute and snooze until a good read", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    const snoozedUntil = { [id]: Date.now() + 20_000 };
    localStorage.setItem(key, JSON.stringify({ seen: [id], muted: [id], snoozedUntil }));
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    await recheckHealth();
    expect(currentHealth()).toMatchObject([{ id, muted: true, snoozed: true }]);
    expect(loadHealthSettings()).toMatchObject({ seen: [id], muted: [id], snoozedUntil });
    seed(false);
    await recheckHealth();
    expect(loadHealthSettings()).toMatchObject({ seen: [], muted: [], snoozedUntil: {} });
  });

  it("notifies the snapshot writer when only an account's distant deadline changes", async () => {
    const change = vi.fn();
    const stop = subscribeHealth(change);
    localStorage.setItem("monocode.smoke.accounts", JSON.stringify({
      "claude:default": { signInEndsAt: Date.now() + 500 * 3_600_000 },
    }));
    await recheckHealth();
    expect(currentHealth()).toEqual([]);
    expect(change).toHaveBeenCalledTimes(1);
    stop();
  });

  it("keeps the engine and window sign-in state together between checks", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "present" });
    try {
      setCachedRateLimits("claude", "default", { ...idleRateLimits("claude"), status: "ok" });
      await recheckHealth();
      setCachedRateLimits("claude", "default", { ...idleRateLimits("claude"), status: "error", error: "signed out" });
      const current = accountSignIn("claude", "default", Date.now());
      expect(current.signIn).toBe("out");
      expect(currentSignIns(Date.now()).find((row) => row.harness === "claude")).toMatchObject(current);
    } finally {
      clearCachedRateLimits();
    }
  });

  it("does not lose a sign-in that overlaps an ordinary check and refreshes the identity", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    const check = recheckHealth();
    const forced = recheckHealth({ force: true, login: { harness: "claude" } });
    expect(check).toBe(forced);
    await check;
    expect(loadRateLimits).toHaveBeenCalledExactlyOnceWith("claude", "default", true);
    expect(invoke).toHaveBeenCalledWith("provider_account_identity", { provider: "claude", accountId: "default" });
  });

  it("reads a first sign-out once more before reporting it, and reports one that holds", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    try {
      // The Keychain read timed out once: the second read finds the account signed in.
      vi.mocked(invoke).mockResolvedValue({ state: "absent" });
      vi.mocked(loadRateLimits).mockImplementation(async (harness, accountId) => {
        setCachedRateLimits(harness, accountId, { ...idleRateLimits(harness), status: "ok" });
        return getCachedRateLimits(harness, accountId);
      });
      expect(await recheckHealth()).toEqual([]);
      expect(loadRateLimits).toHaveBeenCalledWith("claude", "default", true);
      clearCachedRateLimits();
      vi.mocked(loadRateLimits).mockReset();
      expect((await recheckHealth()).map((row) => row.id)).toContain(id);
      expect(loadRateLimits).toHaveBeenCalledWith("claude", "default", true);
      // A sign-out already reported is not read twice on every check.
      vi.mocked(loadRateLimits).mockClear();
      await recheckHealth();
      expect(loadRateLimits).not.toHaveBeenCalled();
    } finally {
      clearCachedRateLimits();
    }
  });

  it("only forces the requested login's usage", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "present" });
    await recheckHealth({ force: true, login: { harness: "codex", accountId: "work" } });
    expect(loadRateLimits).toHaveBeenCalledWith("codex", "work", true);
    await recheckHealth({ force: true, login: { harness: "cursor" } });
    expect(loadCursorUsage).toHaveBeenCalledWith(true);
    await recheckHealth({ force: true, login: { harness: "grok" } });
    expect(loadHarnessUsage).toHaveBeenCalledWith("grok", true);
  });
});
