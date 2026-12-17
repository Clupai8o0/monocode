import type { StepContext, StepOutcome } from "./steps";
import type { SmokeStep } from "./types";

const POLL_MS = 50;
// The Node runner polls for the step's own timeout; this is the slack for it.
const REPLY_SLACK_MS = 10_000;

type HostStep = Extract<SmokeStep, { do: "file" | "git" | "write" }>;

/**
 * File and git checks need the machine, not the page. The runner in
 * scripts/smoke.mjs answers: we leave `host-<id>.req.json` in the proof
 * folder and wait for `host-<id>.res.json`.
 */
export async function runHostStep(
  step: HostStep,
  ctx: StepContext,
  timeoutMs: number,
): Promise<StepOutcome> {
  const started = ctx.now();
  // The runner matches digits and hyphens only. Keep sub-ms precision for timings.
  const id = `${Math.floor(started)}-${Math.floor(Math.random() * 1e6)}`;
  const base = `host-${id}`;
  try {
    await ctx.invoke("smoke_write", {
      name: `${base}.req.json`,
      contents: JSON.stringify(step),
    });
    const deadline = started + timeoutMs + REPLY_SLACK_MS;
    while (ctx.now() < deadline) {
      const reply = await ctx.invoke("smoke_read", { name: `${base}.res.json` });
      if (typeof reply === "string") {
        const result = JSON.parse(reply) as { ok: boolean; error?: string };
        return result.ok
          ? { ok: true, ms: ctx.now() - started }
          : { ok: false, ms: ctx.now() - started, error: result.error ?? `${step.do} step failed` };
      }
      await ctx.sleep(POLL_MS);
    }
    return {
      ok: false,
      ms: ctx.now() - started,
      error: `no answer from the smoke runner for the ${step.do} step (is this script run through scripts/smoke.mjs with a "project"?)`,
    };
  } catch (error) {
    return {
      ok: false,
      ms: ctx.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
