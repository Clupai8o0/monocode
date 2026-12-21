// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { idleRateLimits } from "../../providers/model/rateLimits";
import { clearCachedRateLimits, getCachedRateLimits, loadRateLimits, setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { loadCursorUsage } from "../../providers/model/cursorUsage";
import { loadHarnessUsage } from "../../providers/model/harnessUsage";
import {
  accountSignIn, currentHealth, currentSignIns, loadHealthSettings, muteIssue, recheckHealth, refreshedByTimer,
  saveHealthSettings, snoozeIssues, subscribeHealth,
} from "./healthStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../providers/model/rateLimitsCache", async (original) => ({
  ...await original<typeof import("../../providers/model/rateLimitsCache")>(), loadRateLimits: vi.fn(),
}));
// Every check re-reads the policy file. These tests answer `invoke` with sign-in states, not with a policy.
vi.mock("../../agent-app/data/operatorPolicyStore", async (original) => ({
  ...await original<typeof import("../../agent-app/data/operatorPolicyStore")>(), loadOperatorPolicy: vi.fn(async () => ({})),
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
      remind: true, everyMinutes: 30, warnHours: 72, seen: [], remindedAt: 0, muted: [], snoozedUntil: {}, knownOut: [], goneAt: {},
    });
    localStorage.setItem(key, JSON.stringify({
      remind: false, everyMinutes: 0, warnHours: "1", muted: [id, true], seen: 1, snoozedUntil: { a: "bad" }, goneAt: "x",
    }));
    expect(loadHealthSettings()).toMatchObject({
      remind: false, everyMinutes: 30, warnHours: 72, muted: [id], seen: [], snoozedUntil: {}, knownOut: [], goneAt: {},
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
    // One good read is not proof: the mute and the "seen" mark stay for a quarter of an hour.
    expect(loadHealthSettings()).toMatchObject({ seen: [id], muted: [id] });
    expect(loadRateLimits).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(loadHealthSettings()).toMatchObject({ seen: [id], muted: [id] });
    await vi.advanceTimersByTimeAsync(60_000);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(loadHealthSettings()).toMatchObject({ seen: [], muted: [] });
  });

  it("does not bring back a fixed sign-out on a later read that cannot tell", async () => {
    seed(true);
    await recheckHealth();
    saveHealthSettings({ seen: [id] });
    muteIssue(id, true);
    seed(false);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(currentHealth()).toEqual([]);
    // The mute and the "seen" mark are still kept, but they no longer count as "known signed out".
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await recheckHealth()).toEqual([]);
    expect(loadHealthSettings()).toMatchObject({ seen: [id], muted: [id] });
  });

  it("keeps a mute when the issue goes away for a moment and comes back", async () => {
    seed(true);
    await recheckHealth();
    muteIssue(id, true);
    seed(false);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    seed(true);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(currentHealth()[0]).toMatchObject({ id, muted: true });
    // Back and gone again: the quarter of an hour starts over.
    seed(false);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(loadHealthSettings().muted).toEqual([id]);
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

  it("remembers a sign-out with reminders off, so a restart and a read that cannot tell still show it", async () => {
    saveHealthSettings({ remind: false });
    seed(true);
    await recheckHealth();
    expect(loadHealthSettings()).toMatchObject({ seen: [], knownOut: [id] });
    seed(false);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    expect(currentHealth()).toEqual([]);
    // What a newly opened window starts from: the saved settings and nothing in memory.
    localStorage.setItem(key, JSON.stringify({ remind: false, knownOut: [id] }));
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await recheckHealth()).map((row) => row.id)).toEqual([id]);
    // Found fixed: no longer "known signed out" at once, and forgotten a quarter of an hour on.
    seed(false);
    await recheckHealth({ force: true, login: { harness: "claude" } });
    localStorage.removeItem("monocode.smoke.accounts");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await recheckHealth()).toEqual([]);
    expect(loadHealthSettings().knownOut).toEqual([id]);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await recheckHealth();
    expect(loadHealthSettings().knownOut).toEqual([]);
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
    expect(loadHealthSettings()).toMatchObject({ seen: [id], muted: [id], snoozedUntil });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await recheckHealth({ force: true, login: { harness: "claude" } });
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
      // Unknown evidence never clears a sign-out, so leave both logins read as signed in.
      for (const harness of ["claude", "codex"] as const) {
        setCachedRateLimits(harness, "default", { ...idleRateLimits(harness), status: "ok" });
      }
      await recheckHealth();
      clearCachedRateLimits();
    }
  });

  it("re-reads a signed-out meter seat every five minutes, since nothing else does", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    try {
      setCachedRateLimits("codex", "meter-seat", { ...idleRateLimits("codex"), status: "error", error: "not signed in" });
      await vi.advanceTimersByTimeAsync(300_000);
      expect((await recheckHealth()).map((row) => row.id)).toContain("signedOut:codex:meter-seat");
      vi.mocked(loadRateLimits).mockClear();
      await recheckHealth();
      expect(loadRateLimits).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300_000);
      // Signed in from a terminal: the next read finds it and the issue clears.
      vi.mocked(loadRateLimits).mockImplementation(async (harness, accountId) => {
        setCachedRateLimits(harness, accountId, { ...idleRateLimits(harness), status: "ok" });
        return getCachedRateLimits(harness, accountId);
      });
      expect((await recheckHealth()).map((row) => row.id)).not.toContain("signedOut:codex:meter-seat");
      expect(loadRateLimits).toHaveBeenCalledExactlyOnceWith("codex", "meter-seat", true);
    } finally {
      vi.mocked(loadRateLimits).mockReset();
      clearCachedRateLimits();
    }
  });

  it("reads a login nothing else reads once an hour, without holding up the check", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    try {
      setCachedRateLimits("codex", "meter-cold", idleRateLimits("codex"));
      // Past any read an earlier test left behind.
      await vi.advanceTimersByTimeAsync(2 * 3_600_000);
      vi.mocked(loadRateLimits).mockClear();
      let release = () => {};
      vi.mocked(loadRateLimits).mockImplementation(() => new Promise((resolve) => {
        release = () => {
          setCachedRateLimits("codex", "meter-cold", { ...idleRateLimits("codex"), status: "error", error: "not signed in" });
          resolve(getCachedRateLimits("codex", "meter-cold"));
        };
      }));
      // The check answers before the slow read does.
      expect((await recheckHealth()).map((row) => row.id)).not.toContain("signedOut:codex:meter-cold");
      expect(loadRateLimits).toHaveBeenCalledExactlyOnceWith("codex", "meter-cold", true);
      await recheckHealth();
      expect(loadRateLimits).toHaveBeenCalledTimes(1);
      // When the read lands, a new check picks its answer up.
      vi.mocked(loadRateLimits).mockReset();
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(currentHealth().map((row) => row.id)).toContain("signedOut:codex:meter-cold");
    } finally {
      vi.mocked(loadRateLimits).mockReset();
      clearCachedRateLimits();
    }
  });

  it("counts only Claude and Codex accounts as covered by the five-minute usage refresh", () => {
    expect(refreshedByTimer({ harness: "claude", accountId: "default" })).toBe(true);
    expect(refreshedByTimer({ harness: "codex", accountId: "work" })).toBe(true);
    // These are read again by the health check itself while they say "signed out".
    expect(refreshedByTimer({ harness: "codex", accountId: "meter-seat" })).toBe(false);
    expect(refreshedByTimer({ harness: "devin", accountId: "default" })).toBe(false);
    expect(refreshedByTimer({ harness: "grok", accountId: "default" })).toBe(false);
  });

  it("reads usage again when the sign-in is gone but an old reading still says fine", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "absent" });
    try {
      setCachedRateLimits("codex", "meter-seat", { ...idleRateLimits("codex"), status: "ok" });
      await vi.advanceTimersByTimeAsync(300_000);
      vi.mocked(loadRateLimits).mockClear();
      vi.mocked(loadRateLimits).mockImplementation(async (harness, accountId) => {
        setCachedRateLimits(harness, accountId, { ...idleRateLimits(harness), status: "error", error: "not signed in" });
        return getCachedRateLimits(harness, accountId);
      });
      expect((await recheckHealth()).map((row) => row.id)).toContain("signedOut:codex:meter-seat");
      expect(loadRateLimits).toHaveBeenCalledWith("codex", "meter-seat", true);
      // A read that keeps saying fine is asked for once, not on every check.
      setCachedRateLimits("codex", "meter-seat", { ...idleRateLimits("codex"), status: "ok" });
      vi.mocked(loadRateLimits).mockReset();
      await vi.advanceTimersByTimeAsync(300_000);
      await recheckHealth();
      expect(loadRateLimits).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300_000);
      await recheckHealth();
      expect(loadRateLimits).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(loadRateLimits).mockReset();
      clearCachedRateLimits();
    }
  });

  it("keeps a sign-in asked for while the same login is still being read", async () => {
    localStorage.removeItem("monocode.smoke.accounts");
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    let release = () => {};
    vi.mocked(loadRateLimits).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(getCachedRateLimits("claude", "default"));
    }));
    try {
      const first = recheckHealth({ force: true, login: { harness: "claude" } });
      await vi.advanceTimersByTimeAsync(0);
      void recheckHealth({ force: true, login: { harness: "claude" } });
      release();
      await first;
      expect(loadRateLimits).toHaveBeenCalledTimes(2);
    } finally {
      vi.mocked(loadRateLimits).mockReset();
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
