import {
  clickTarget,
  pressKey,
  resolveStepTarget,
  textPresent,
  typeInto,
} from "./dom";
import { pollUntil, pollUntilNot, type NowFn, type SleepFn } from "./poll";
import type { SmokeStep } from "./types";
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
  mark?: { name: string; ms: number };
  rss?: { name: string; bytes: number };
};

export async function runSmokeStep(
  step: SmokeStep,
  ctx: StepContext,
): Promise<StepOutcome> {
  const started = ctx.now();

  try {
    switch (step.do) {
      case "waitFor": {
        const wait = await pollUntil(() => textPresent(step.text), {
          intervalMs: POLL_INTERVAL_MS,
          timeoutMs: stepTimeout(step),
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!wait.ok) {
          return {
            ok: false,
            ms: wait.ms,
            error: `text not found: ${step.text}`,
          };
        }
        return { ok: true, ms: wait.ms };
      }
      case "expect": {
        const wait = await pollUntil(() => textPresent(step.text), {
          intervalMs: POLL_INTERVAL_MS,
          timeoutMs: stepTimeout(step),
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!wait.ok) {
          return {
            ok: false,
            ms: wait.ms,
            error: `text not found: ${step.text}`,
          };
        }
        return { ok: true, ms: wait.ms };
      }
      case "expectNot": {
        const wait = await pollUntilNot(() => textPresent(step.text), {
          intervalMs: POLL_INTERVAL_MS,
          timeoutMs: stepTimeout(step),
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!wait.ok) {
          return {
            ok: false,
            ms: wait.ms,
            error: `text still present: ${step.text}`,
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
      case "wait":
        await ctx.sleep(step.ms);
        return { ok: true, ms: step.ms };
      case "mark":
        return {
          ok: true,
          ms: ctx.now() - started,
          mark: { name: step.name, ms: ctx.now() - ctx.launchedAtMs },
        };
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
      case "quit":
        return { ok: true, ms: ctx.now() - started, quit: true };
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
