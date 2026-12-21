import { noteBannerForSmoke, notifyApp } from "../../notifications/model/notifications";
import { powerTimer } from "../../power/model/powerTimers";
import type { HealthIssue } from "./accountHealth";
import { smokeHealth } from "./healthInputs";
import {
  currentHealth, lastHealthCheck, loadHealthSettings, recheckHealth, saveHealthSettings, subscribeHealth,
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
  const first = active.find(({ id }) => !seen.includes(id));
  if (first) {
    return {
      send: "first", title: `Fix: ${first.title}`, body: first.detail, remindedAt: now,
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

export async function runHealthReminder(now = Date.now()): Promise<void> {
  // Hold the cross-window lock only for the synchronous read and write, never for OS delivery.
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  const result = locks ? await locks.request(ID, () => claimReminder(now)) : claimReminder(now);
  if (!result?.send) return;
  noteBannerForSmoke("health", result.send === "again");
  await notifyApp({ id: ID, title: result.title, subtitle: "", body: result.body });
}

export function startHealthLoop({ onCheck }: { onCheck?: (issues: HealthIssue[]) => void } = {}): () => void {
  let stopped = false;
  const remind = () => { void runHealthReminder(); };
  const check = async () => {
    const issues = await recheckHealth();
    if (stopped) return;
    onCheck?.(issues);
    remind();
  };
  const focus = () => {
    if (Date.now() - lastHealthCheck() > 60_000) void check();
  };
  const unsubscribe = subscribeHealth(remind);
  // A smoke issue can appear between ticks. Poll more often than its repeat
  // interval, just as the normal minute poll does for a 30-minute reminder.
  const stopTimer = powerTimer(remind, smokeInterval() ? 250 : 60_000, "poll");
  window.addEventListener("focus", focus);
  void check();
  return () => {
    stopped = true;
    unsubscribe();
    stopTimer();
    window.removeEventListener("focus", focus);
  };
}
