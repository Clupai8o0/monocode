import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  clickTarget,
  findBySelector,
  pressKey,
  resolveStepTarget,
  textShown,
  typeInto,
} from "./dom";
import {
  pollUntil,
  pollUntilNot,
  waitUntilDom,
  type NowFn,
  type SleepFn,
} from "./poll";
import { sampleActivity } from "./activity";
import { runHostStep } from "./hostStep";
import type { ScreenTarget, SmokeStep } from "./types";
import { stepTimeout } from "./validate";

const POLL_INTERVAL_MS = 50;

export type StepInvoke = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

export type StepContext = {
  launchedAtMs: number;
  now: NowFn;
  sleep: SleepFn;
  invoke: StepInvoke;
};

export type StepOutcome = {
  ok: boolean;
  ms: number;
  error?: string;
  snapshotPath?: string;
  quit?: boolean;
  reload?: boolean;
  mark?: { name: string; ms: number };
  rss?: { name: string; bytes: number };
  timings?: Record<string, number>;
};

const LAG_TICK_MS = 16;
const MESSAGE_LOG_CAP = 500;

type LoggedMessage = {
  at: number;
  seq: number;
  text: string;
};

type MessageFloor = {
  at: number;
  seq: number;
};

const messageLog: LoggedMessage[] = [];
const messageWaiters = new Set<() => void>();
let messageSeq = 0;
let listeningWindow: Window | null = null;

function formatMessageData(data: unknown): string {
  if (typeof data === "string") return data;
  try {
    return JSON.stringify(data) ?? "";
  } catch {
    return "";
  }
}

export function ensureSmokeMessageListener(): void {
  if (typeof window === "undefined" || listeningWindow === window) return;
  listeningWindow = window;
  window.addEventListener("message", (event: MessageEvent) => {
    messageLog.push({
      at: performance.now(),
      seq: ++messageSeq,
      text: formatMessageData(event.data),
    });
    if (messageLog.length > MESSAGE_LOG_CAP) {
      messageLog.shift();
    }
    for (const waiter of [...messageWaiters]) {
      waiter();
    }
  });
}

export function resetSmokeMessageLog(): void {
  messageLog.length = 0;
  ensureSmokeMessageListener();
}

function subscribeSmokeMessages(onMessage: () => void): () => void {
  ensureSmokeMessageListener();
  messageWaiters.add(onMessage);
  return () => {
    messageWaiters.delete(onMessage);
  };
}

function messageShown(needle: string, after?: MessageFloor): boolean {
  ensureSmokeMessageListener();
  return messageLog.some(
    (entry) =>
      (after === undefined ||
        (entry.at >= after.at && entry.seq > after.seq)) &&
      entry.text.includes(needle),
  );
}

function shown(target: ScreenTarget, after?: MessageFloor): boolean {
  if (target.message !== undefined) {
    return messageShown(target.message, after);
  }
  if (target.selector !== undefined) {
    const found = findBySelector(target.selector);
    if (!found || target.value === undefined) return found !== null;
    const value = (found as Partial<HTMLInputElement>).value;
    return typeof value === "string" && value.includes(target.value);
  }
  return textShown(target.text, target.in);
}

function describeTarget(target: ScreenTarget): string {
  if (target.message !== undefined) return `message ${target.message}`;
  if (target.selector !== undefined) {
    return target.value === undefined
      ? `selector ${target.selector}`
      : `selector ${target.selector} with value ${JSON.stringify(target.value)}`;
  }
  return target.in ? `${target.text} (in ${target.in})` : target.text;
}

function roundTimingMs(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentile95(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.ceil(0.95 * sorted.length) - 1;
  return sorted[Math.max(0, index)]!;
}

async function runLagStep(
  ms: number,
  now: NowFn,
): Promise<{ p95: number; max: number }> {
  const stalls: number[] = [];
  const endAt = now() + ms;

  await new Promise<void>((resolve) => {
    const schedule = () => {
      if (now() >= endAt) {
        resolve();
        return;
      }
      const scheduledAt = now();
      setTimeout(() => {
        stalls.push(Math.max(0, now() - scheduledAt - LAG_TICK_MS));
        schedule();
      }, LAG_TICK_MS);
    };
    schedule();
  });

  const max = stalls.length === 0 ? 0 : Math.max(...stalls);
  return { p95: percentile95(stalls), max };
}

export async function runSmokeStep(
  step: SmokeStep,
  ctx: StepContext,
): Promise<StepOutcome> {
  const started = ctx.now();

  try {
    switch (step.do) {
      case "waitFor": {
        const wait = await pollUntil(() => shown(step), {
          intervalMs: POLL_INTERVAL_MS,
          timeoutMs: stepTimeout(step),
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!wait.ok) {
          return {
            ok: false,
            ms: wait.ms,
            error: `not found: ${describeTarget(step)}`,
          };
        }
        return { ok: true, ms: wait.ms };
      }
      case "expect": {
        const wait = await pollUntil(() => shown(step), {
          intervalMs: POLL_INTERVAL_MS,
          timeoutMs: stepTimeout(step),
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!wait.ok) {
          return {
            ok: false,
            ms: wait.ms,
            error: `not found: ${describeTarget(step)}`,
          };
        }
        return { ok: true, ms: wait.ms };
      }
      case "expectNot": {
        const wait = await pollUntilNot(() => shown(step), {
          intervalMs: POLL_INTERVAL_MS,
          timeoutMs: stepTimeout(step),
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!wait.ok) {
          return {
            ok: false,
            ms: wait.ms,
            error: `still shown: ${describeTarget(step)}`,
          };
        }
        return { ok: true, ms: wait.ms };
      }
      case "click": {
        const target = resolveStepTarget(step);
        if (!target) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: step.text
              ? `click target not found for text: ${step.text}`
              : `click target not found for selector: ${step.selector}`,
          };
        }
        clickTarget(target);
        return { ok: true, ms: ctx.now() - started };
      }
      case "type": {
        const target = step.selector
          ? resolveStepTarget({ selector: step.selector })
          : (document.querySelector("textarea") ??
            document.querySelector("input"));
        if (!target) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: "type target not found",
          };
        }
        typeInto(target, step.text);
        return { ok: true, ms: ctx.now() - started };
      }
      case "paste": {
        const target = step.selector
          ? resolveStepTarget({ selector: step.selector })
          : document.querySelector("textarea");
        if (!target) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: "paste target not found",
          };
        }
        const value = step.text.repeat(step.repeat ?? 1);
        if (target instanceof HTMLElement) {
          target.focus();
        }
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", value);
        const paste = new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        });
        if (target.dispatchEvent(paste)) {
          const existing =
            target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
              ? target.value
              : "";
          typeInto(target, existing + value);
        }
        return { ok: true, ms: ctx.now() - started };
      }
      case "press": {
        const target = step.selector
          ? resolveStepTarget({ selector: step.selector })
          : null;
        if (step.selector && !target) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: `press target not found for selector: ${step.selector}`,
          };
        }
        pressKey(target, step.key);
        return { ok: true, ms: ctx.now() - started };
      }
      case "healthCheck": {
        const { smokeAccounts, SMOKE_ACCOUNTS_KEY } = await import("../../features/providers/model/autoAccount");
        const { loadHealthSettings, recheckHealth } = await import("../../features/accountHealth/model/healthStore");
        const { harness, accountId, signedOut, signInEndsAt } = step;
        const accounts = smokeAccounts();
        const key = `${harness}:${accountId}`;
        if (!accounts?.[key]) throw new Error("healthCheck needs a seeded account");
        accounts[key] = { ...accounts[key], signedOut, signInEndsAt };
        localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify(accounts));
        // Seed both changes before publishing. Waking the old rows via saveHealthSettings
        // would send a repeat for the stale sign-out before the check finishes.
        const settings = loadHealthSettings();
        const snoozedUntil = { ...settings.snoozedUntil };
        delete snoozedUntil[`signedOut:${key}`];
        localStorage.setItem("monocode.accountHealth.v1", JSON.stringify({ ...settings, snoozedUntil }));
        await recheckHealth({ force: true, login: { harness, accountId } });
        return { ok: true, ms: ctx.now() - started };
      }
      case "lowPower": {
        await ctx.invoke("smoke_set_low_power_mode", { on: step.on });
        return { ok: true, ms: ctx.now() - started };
      }
      case "windowHide":
        await getCurrentWindow().hide();
        return { ok: true, ms: ctx.now() - started };
      case "windowShow":
        await getCurrentWindow().show();
        return { ok: true, ms: ctx.now() - started };
      case "snapshot": {
        const path = await ctx.invoke("smoke_snapshot", { name: step.name });
        if (typeof path !== "string" || path.length === 0) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: "smoke_snapshot returned no path",
          };
        }
        const file = path.split(/[/\\]/).pop() ?? `${step.name}.png`;
        return { ok: true, ms: ctx.now() - started, snapshotPath: file };
      }
      case "file":
      case "git":
      case "write": {
        const outcome = await runHostStep(step, ctx, stepTimeout(step));
        return { ...outcome, ms: ctx.now() - started };
      }
      case "scroll": {
        let target = document.querySelector<HTMLElement>(step.selector);
        if (!target) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: `scroll target not found for selector: ${step.selector}`,
          };
        }
        while (
          target.parentElement &&
          !/(auto|scroll)/.test(getComputedStyle(target).overflowY)
        ) {
          target = target.parentElement;
        }
        // A reader's wheel comes first: apps keep a transcript pinned to
        // the end until an upward wheel, key or touch lets it go.
        const distance = Math.max(1, target.scrollHeight);
        const deltaY = step.to === "top" ? -distance : distance;
        target.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
        target.scrollTop = step.to === "top" ? 0 : target.scrollHeight;
        target.dispatchEvent(new Event("scroll"));
        return { ok: true, ms: ctx.now() - started };
      }
      case "wait":
        await ctx.sleep(step.ms);
        return { ok: true, ms: step.ms };
      case "mark":
        return {
          ok: true,
          ms: ctx.now() - started,
          mark: { name: step.name, ms: ctx.now() - ctx.launchedAtMs },
        };
      case "activity": {
        const sample = await sampleActivity(step.ms);
        return {
          ok: true,
          ms: ctx.now() - started,
          timings: {
            [`${step.name}-frames`]: sample.frames,
            [`${step.name}-timers`]: sample.timers,
            [`${step.name}-animations`]: sample.animations,
            ...Object.fromEntries(
              Object.entries(sample.timersByDelay).map(([delay, count]) => [
                `${step.name}-timers-${delay}ms`,
                count,
              ]),
            ),
          },
        };
      }
      case "rss": {
        const bytes = await ctx.invoke("smoke_rss");
        if (typeof bytes !== "number" || !Number.isFinite(bytes)) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: "smoke_rss returned invalid value",
          };
        }
        return {
          ok: true,
          ms: ctx.now() - started,
          rss: { name: step.name, bytes },
        };
      }
      case "measure": {
        if (step.message !== undefined) {
          ensureSmokeMessageListener();
        }
        const messageFloor: MessageFloor = {
          at: performance.now(),
          seq: messageSeq,
        };
        const t0 = ctx.now();
        const actionOutcome = await runSmokeStep(step.action, ctx);
        if (!actionOutcome.ok) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: actionOutcome.error,
          };
        }
        // A forced account read is part of the notice's speed budget.
        const budget = stepTimeout(step);
        const checkLogin = step.action.do === "healthCheck";
        const wait = await waitUntilDom(
          () => shown(step, messageFloor) !== !!step.gone,
          {
            timeoutMs: checkLogin ? budget - (ctx.now() - t0) : budget,
            intervalMs: POLL_INTERVAL_MS,
            sleep: ctx.sleep,
            now: ctx.now,
            subscribe:
              step.message !== undefined ? subscribeSmokeMessages : undefined,
          },
        );
        const elapsed = ctx.now() - t0;
        if (checkLogin && elapsed >= budget) {
          return { ok: false, ms: elapsed, error: `${step.name} took ${elapsed} ms (budget ${budget} ms)` };
        }
        if (!wait.ok) {
          return {
            ok: false,
            ms: ctx.now() - started,
            error: `${step.gone ? "still shown" : "not found"}: ${describeTarget(step)}`,
          };
        }
        return {
          ok: true,
          ms: ctx.now() - started,
          timings: { [step.name]: elapsed },
        };
      }
      case "lag": {
        const { p95, max } = await runLagStep(step.ms, ctx.now);
        return {
          ok: true,
          ms: ctx.now() - started,
          timings: {
            [`${step.name}.p95`]: roundTimingMs(p95),
            [`${step.name}.max`]: roundTimingMs(max),
          },
        };
      }
      case "quit":
        return { ok: true, ms: ctx.now() - started, quit: true };
      case "reload":
        return { ok: true, ms: ctx.now() - started, reload: true };
      default:
        return {
          ok: false,
          ms: ctx.now() - started,
          error: "unsupported step",
        };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, ms: ctx.now() - started, error: message };
  }
}
