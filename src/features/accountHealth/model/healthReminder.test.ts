// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bannerCountsForSmoke, notifyApp, setWindowFocused } from "../../notifications/model/notifications";
import type { HealthIssue } from "./accountHealth";
import { dueReminder, isHealthNotification, runHealthReminder, startHealthLoop } from "./healthReminder";
import { loadHealthSettings, recheckHealth, saveHealthSettings, snoozeIssues } from "./healthStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const otherWindows = vi.hoisted(() => ({ focused: [] as boolean[], fail: false }));
vi.mock("@tauri-apps/api/window", () => ({
  getAllWindows: async () => {
    if (otherWindows.fail) throw new Error("no window list");
    return otherWindows.focused.map((focused) => ({ isFocused: async () => focused }));
  },
}));

const now = 10_000_000;
const halfHour = 30 * 60_000;
const a: HealthIssue = {
  id: "a", kind: "signedOut", severity: 2, title: "Claude is signed out", detail: "Sign in.", fix: { type: "none" },
};
const b = { ...a, id: "b", title: "Codex is signed out" };
const defaults = {
  remind: true, everyMinutes: 30, warnHours: 72, remindedAt: 0, seen: [], muted: [], snoozedUntil: {}, knownOut: [], goneAt: {},
};
beforeEach(() => {
  localStorage.clear();
  vi.mocked(invoke).mockReset();
  setWindowFocused(true);
});
afterEach(() => vi.useRealTimers());

describe("reminder decisions", () => {
  it("sends on first sight, then only when due or when another issue appears", () => {
    const first = dueReminder(defaults, [a], now);
    expect(first).toEqual({ send: "first", title: "Fix: Claude is signed out", body: a.detail, seen: ["a"], remindedAt: now });
    const next = { ...defaults, seen: first.seen, remindedAt: first.remindedAt };
    expect(dueReminder(next, [a], now + halfHour - 1).send).toBeNull();
    expect(dueReminder(next, [a], now + halfHour)).toMatchObject({ send: "again", title: a.title, body: a.detail });
    expect(dueReminder(next, [a, b], now + 1)).toMatchObject({ send: "first", title: "Fix: Codex is signed out", seen: ["a", "b"] });
    expect(dueReminder(defaults, [a, b], now)).toMatchObject({
      send: "first", title: "2 things need fixing", body: a.title + "\n" + b.title, seen: ["a", "b"],
    });
    expect(dueReminder({ ...next, seen: ["a", "b"] }, [a, b], now + halfHour)).toMatchObject({
      send: "again", title: "2 things need fixing", body: a.title + "\n" + b.title,
    });
  });

  it("ignores inactive issues and preserves the clock while reminders are off", () => {
    const inactive = { ...defaults, muted: [a.id], snoozedUntil: { b: now + 1 } };
    expect(dueReminder(defaults, [], now).send).toBeNull();
    expect(dueReminder(inactive, [a, b], now).send).toBeNull();
    expect(dueReminder(inactive, [a, b], now + 1).seen).toEqual(["b"]);
    expect(dueReminder({ ...defaults, remind: false }, [a], now)).toMatchObject({ send: null, seen: [], remindedAt: 0 });
  });

  it("claims the decision once across two simultaneous calls even while focused", async () => {
    localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{"signedOut":true}}');
    await recheckHealth();
    const before = bannerCountsForSmoke().get("health") ?? 0;
    await Promise.all([runHealthReminder(now), runHealthReminder(now)]);
    expect(loadHealthSettings().remindedAt).toBe(now);
    expect(bannerCountsForSmoke().get("health")).toBe(before + 1);
    expect(invoke).not.toHaveBeenCalled();
    expect(isHealthNotification("account-health")).toBe(true);
    expect(isHealthNotification("session")).toBe(false);
  });

  it("sends no banner from a background window while another window is in front", async () => {
    localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{"signedOut":true}}');
    await recheckHealth();
    setWindowFocused(false);
    vi.mocked(invoke).mockResolvedValue("granted");
    otherWindows.focused = [false, true];
    try {
      await runHealthReminder(now);
      expect(invoke).not.toHaveBeenCalled();
      otherWindows.focused = [false, false];
      saveHealthSettings({ remindedAt: 0, seen: [] });
      await runHealthReminder(now);
      expect(invoke).toHaveBeenCalledWith("show_notification", expect.objectContaining({ sessionId: "account-health" }));
    } finally {
      otherWindows.focused = [];
    }
  });

  it("goes by its own focus when the window list cannot be read", async () => {
    localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{"signedOut":true}}');
    await recheckHealth();
    setWindowFocused(false);
    vi.mocked(invoke).mockResolvedValue("granted");
    otherWindows.fail = true;
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      await runHealthReminder(now);
      expect(invoke).not.toHaveBeenCalled();
      focus.mockReturnValue(false);
      saveHealthSettings({ remindedAt: 0, seen: [] });
      await runHealthReminder(now);
      expect(invoke).toHaveBeenCalledWith("show_notification", expect.objectContaining({ sessionId: "account-health" }));
    } finally {
      otherWindows.fail = false;
      focus.mockRestore();
    }
  });

  it("sends in the background only with permission, independent of session settings", async () => {
    const banner = { id: "account-health", title: "Fix", subtitle: "", body: "Sign in" };
    localStorage.setItem("monocode.notifications", "0");
    localStorage.setItem("monocode.sounds", "0");
    setWindowFocused(false);
    vi.mocked(invoke).mockResolvedValueOnce("prompt").mockResolvedValueOnce("denied")
      .mockResolvedValueOnce("granted").mockResolvedValueOnce(undefined);
    expect(await notifyApp(banner)).toBe(false);
    expect(await notifyApp(banner)).toBe(false);
    expect(await notifyApp(banner)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("show_notification", {
      sessionId: "account-health", title: "Fix", subtitle: "", body: "Sign in", sound: false,
    });
  });

  it("skips delivery if the shared decision could not be saved", async () => {
    localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{"signedOut":true}}');
    await recheckHealth();
    setWindowFocused(false);
    const storage = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => { throw new Error("full"); },
    });
    try {
      await runHealthReminder(now);
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("repeats a smoke issue first seen between timer ticks without waiting a second interval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{}}');
    localStorage.setItem("monocode.smoke.health", '{"everySeconds":4}');
    const stop = startHealthLoop();
    try {
      await vi.advanceTimersByTimeAsync(300);
      localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{"signedOut":true}}');
      await recheckHealth();
      const again = () => bannerCountsForSmoke().get("health-again") ?? 0;
      const before = again();
      await vi.advanceTimersByTimeAsync(3999);
      expect(again()).toBe(before);
      await vi.advanceTimersByTimeAsync(250);
      expect(again()).toBe(before + 1);
    } finally {
      stop();
    }
  });

  it("only evaluates reminders on timer ticks, checks on stale focus and stops cleanly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    localStorage.setItem("monocode.smoke.accounts", '{"claude:default":{"signedOut":true}}');
    localStorage.setItem("monocode.smoke.health", '{"everySeconds":2}');
    const again = bannerCountsForSmoke().get("health-again") ?? 0;
    const onCheck = vi.fn();
    const stop = startHealthLoop({ onCheck });
    await vi.advanceTimersByTimeAsync(0);
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(loadHealthSettings().remindedAt).toBe(now);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(bannerCountsForSmoke().get("health-again")).toBe(again + 1);
    snoozeIssues(["signedOut:claude:default"], Date.now());
    await vi.advanceTimersByTimeAsync(58_000);
    window.dispatchEvent(new Event("focus"));
    expect(onCheck).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onCheck).toHaveBeenCalledTimes(2);
    expect(bannerCountsForSmoke().get("health-again")).toBe(again + 1);
    stop();
    saveHealthSettings({ snoozedUntil: {} });
    await vi.advanceTimersByTimeAsync(90_000);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onCheck).toHaveBeenCalledTimes(2);
    expect(bannerCountsForSmoke().get("health-again")).toBe(again + 1);
  });
});
