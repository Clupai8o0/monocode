import { getAllWindows } from "@tauri-apps/api/window";
import { noteBannerForSmoke, notifyApp } from "../../notifications/model/notifications";
import {
  hasProbedHarnessAvailability, isHarnessAvailable, subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availabilityState";
import { HARNESSES } from "../../sessions/model/session";
import { powerTimer } from "../../power/model/powerTimers";
import type { HealthIssue } from "./accountHealth";
import { smokeHealth } from "./healthInputs";
import {
  currentHealth, HEALTH_LOCK, lastHealthCheck, loadHealthSettings, recheckHealth, saveHealthSettings, stopHealthTimers,
  subscribeHealth,
  type HealthSettings,
} from "./healthStore";

const ID = "account-health";

export function isHealthNotification(id: string): boolean {
  return id === ID;
}

type Reminder = {
  send: "first" | "again" | null;
  title: string;
  body: string;
  seen: string[];
  remindedAt: number;
};

export function dueReminder(settings: HealthSettings, issues: readonly HealthIssue[], now: number): Reminder {
  const { seen, remindedAt, muted, snoozedUntil } = settings;
  const skipped: Reminder = { send: null, title: "", body: "", seen, remindedAt };
  if (!settings.remind) return skipped;
  const active = issues.filter(({ id }) => !muted.includes(id) && !(snoozedUntil[id] > now));
  if (!active.length) return skipped;
  const unseen = active.filter(({ id }) => !seen.includes(id));
  if (unseen.length) {
    // Every new issue is named in its first banner, since all of them are marked seen here.
    const [first] = unseen;
    return {
      send: "first", remindedAt: now,
      title: unseen.length === 1 ? `Fix: ${first.title}` : `${unseen.length} things need fixing`,
      body: unseen.length === 1 ? first.detail : unseen.map(({ title }) => title).join("\n"),
      seen: [...new Set([...seen, ...active.map(({ id }) => id)])],
    };
  }
  if (now - remindedAt < settings.everyMinutes * 60_000) return skipped;
  return {
    send: "again", seen, remindedAt: now,
    title: active.length === 1 ? active[0].title : `${active.length} things need fixing`,
    body: active.length === 1 ? active[0].detail : active.map(({ title }) => title).join("\n"),
  };
}

function smokeInterval() {
  const seconds = smokeHealth()?.everySeconds;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

function claimReminder(now: number) {
  const settings = loadHealthSettings();
  const ms = smokeInterval();
  const result = dueReminder(ms ? { ...settings, everyMinutes: ms / 60_000 } : settings, currentHealth(), now);
  if (result.send && !saveHealthSettings({ seen: result.seen, remindedAt: result.remindedAt })) return;
  return result;
}

/**
 * Every window runs this loop, and each knows only its own focus. The focused one already shows the notice,
 * so a window in the background must not put a banner over it.
 */
async function anyWindowFocused(): Promise<boolean> {
  try {
    const focused = await Promise.all((await getAllWindows()).map((win) => win.isFocused().catch(() => false)));
    return focused.some(Boolean);
  } catch {
    // The window list could not be read: go by this window alone.
    return typeof document !== "undefined" && document.hasFocus();
  }
}

export async function runHealthReminder(now = Date.now()): Promise<void> {
  // Hold the cross-window lock only for the synchronous read and write, never for OS delivery.
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  const result = locks ? await locks.request(HEALTH_LOCK, () => claimReminder(now)) : claimReminder(now);
  if (!result?.send) return;
  noteBannerForSmoke("health", result.send === "again");
  if (await anyWindowFocused()) return;
  await notifyApp({ id: ID, title: result.title, subtitle: "", body: result.body });
}

export function startHealthLoop({ onCheck }: { onCheck?: (issues: HealthIssue[]) => void } = {}): () => void {
  let stopped = false;
  const remind = () => { void runHealthReminder(); };
  const check = () => {
    void recheckHealth().then((issues) => {
      if (stopped) return;
      onCheck?.(issues);
      remind();
    }, () => {});
  };
  const focus = () => {
    if (Date.now() - lastHealthCheck() > 60_000) check();
  };
  const unsubscribe = subscribeHealth(remind);
  // "Not installed" can only be judged once the install check has run, and again when its answer changes.
  // The install check runs often, so an unchanged answer starts nothing.
  const installed = () => HARNESSES.map((id) => (isHarnessAvailable(id) ? 1 : 0)).join("") + hasProbedHarnessAvailability();
  let known = installed();
  const stopAvailability = subscribeHarnessAvailability(() => {
    const next = installed();
    if (next === known) return;
    known = next;
    check();
  });
  // A smoke issue can appear between ticks. Poll more often than its repeat
  // interval, just as the normal minute poll does for a 30-minute reminder.
  const stopTimer = powerTimer(remind, smokeInterval() ? 250 : 60_000, "poll");
  window.addEventListener("focus", focus);
  check();
  return () => {
    stopped = true;
    unsubscribe();
    stopAvailability();
    stopTimer();
    stopHealthTimers();
    window.removeEventListener("focus", focus);
  };
}
