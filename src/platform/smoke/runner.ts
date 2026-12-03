import { createSmokeResult, serializeSmokeResult } from "./result";
import { runSmokeStep, type StepContext, type StepInvoke } from "./steps";
import type { SmokeScript } from "./types";
import { parseSmokeScript } from "./validate";

export const SMOKE_SEEDED_KEY = "monocode.smoke.seeded";

export type SmokeRunnerDeps = {
  invoke: StepInvoke;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  reload: () => void;
  sessionStorage: Storage;
  localStorage: Storage;
  hasSeeded: () => boolean;
  markSeeded: () => void;
};

export function applySmokeSeed(
  script: SmokeScript,
  deps: Pick<
    SmokeRunnerDeps,
    "localStorage" | "sessionStorage" | "markSeeded" | "reload"
  >,
): boolean {
  const seed = script.seed?.localStorage;
  if (seed) {
    for (const [key, value] of Object.entries(seed)) {
      deps.localStorage.setItem(key, value);
    }
  }
  deps.markSeeded();
  deps.reload();
  return true;
}

async function writeSnapshot(
  invoke: StepInvoke,
  name: string,
): Promise<string | null> {
  try {
    const path = await invoke("smoke_snapshot", { name });
    if (typeof path !== "string" || !path) return null;
    return path.split(/[/\\]/).pop() ?? `${name}.png`;
  } catch {
    return null;
  }
}

async function finishSmokeRun(
  invoke: StepInvoke,
  exitCode: number,
  body: string,
): Promise<void> {
  await invoke("smoke_write", { name: "result.json", contents: body });
  await invoke("smoke_exit", { code: exitCode });
}

export async function runSmokeScript(
  config: { script: unknown; launchedAtMs: number },
  deps: SmokeRunnerDeps,
): Promise<void> {
  const script = parseSmokeScript(config.script);
  if (script.seed && !deps.hasSeeded()) {
    applySmokeSeed(script, deps);
    return;
  }

  const tracker = createSmokeResult(script.name, config.launchedAtMs);
  const ctx: StepContext = {
    launchedAtMs: config.launchedAtMs,
    now: deps.now,
    sleep: deps.sleep,
    invoke: deps.invoke,
  };

  // Checked between steps; every waiting step has its own timeout, and
  // scripts/smoke.mjs kills the app if a step never returns.
  const deadline = deps.now() + script.timeoutMs;
  for (let i = 0; i < script.steps.length; i += 1) {
    if (deps.now() >= deadline) {
      tracker.setOk(false);
      tracker.addStep({
        i,
        do: script.steps[i].do,
        ok: false,
        ms: 0,
        error: "script timeout",
      });
      const failShot = await writeSnapshot(deps.invoke, `fail-${i}`);
      if (failShot) tracker.addSnapshot(failShot);
      await finishSmokeRun(
        deps.invoke,
        1,
        serializeSmokeResult(tracker.result),
      );
      return;
    }

    const step = script.steps[i];
    const outcome = await runSmokeStep(step, ctx);

    if (outcome.mark) {
      tracker.mark(outcome.mark.name, outcome.mark.ms);
      tracker.addStep({ i, do: step.do, ok: true, ms: outcome.ms });
    } else if (outcome.rss) {
      tracker.rss(outcome.rss.name, outcome.rss.bytes);
      tracker.addStep({ i, do: step.do, ok: true, ms: outcome.ms });
    } else if (outcome.snapshotPath) {
      tracker.addSnapshot(outcome.snapshotPath);
      tracker.addStep({ i, do: step.do, ok: true, ms: outcome.ms });
    } else if (!outcome.ok) {
      tracker.setOk(false);
      tracker.addStep({
        i,
        do: step.do,
        ok: false,
        ms: outcome.ms,
        error: outcome.error,
      });
      const failShot = await writeSnapshot(deps.invoke, `fail-${i}`);
      if (failShot) tracker.addSnapshot(failShot);
      await finishSmokeRun(
        deps.invoke,
        1,
        serializeSmokeResult(tracker.result),
      );
      return;
    } else {
      tracker.addStep({ i, do: step.do, ok: true, ms: outcome.ms });
    }

    if (outcome.quit) {
      await finishSmokeRun(
        deps.invoke,
        0,
        serializeSmokeResult(tracker.result),
      );
      return;
    }
  }

  await finishSmokeRun(
    deps.invoke,
    tracker.result.ok ? 0 : 1,
    serializeSmokeResult(tracker.result),
  );
}
