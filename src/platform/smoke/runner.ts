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
  /** Unix ms when the app's UI was first on screen; null if it never was. */
  uiReadyAt?: () => Promise<number | null>;
  /** What the page shows, saved beside a failure snapshot. */
  pageText?: () => string;
  /** Persist the window the way a confirmed quit does; false if it failed. */
  saveForQuit?: () => Promise<boolean>;
};

async function recordFailure(
  deps: SmokeRunnerDeps,
  name: string,
): Promise<string | null> {
  if (deps.pageText) {
    // Diagnostics only: a failed write must not stop the result and exit.
    try {
      await deps.invoke("smoke_write", {
        name: `${name}.txt`,
        contents: deps.pageText().slice(0, 100_000),
      });
    } catch (error) {
      console.warn("smoke: could not save page text", error);
    }
  }
  return writeSnapshot(deps.invoke, name);
}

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

async function failBeforeSteps(
  invoke: StepInvoke,
  name: string,
  launchedAtMs: number,
  error: unknown,
): Promise<void> {
  const tracker = createSmokeResult(name, launchedAtMs);
  tracker.setOk(false);
  tracker.addStep({
    i: -1,
    do: "start",
    ok: false,
    ms: 0,
    error: error instanceof Error ? error.message : String(error),
  });
  await finishSmokeRun(invoke, 1, serializeSmokeResult(tracker.result));
}

export async function runSmokeScript(
  config: { script: unknown; launchedAtMs: number },
  deps: SmokeRunnerDeps,
): Promise<void> {
  let script: SmokeScript;
  try {
    script = parseSmokeScript(config.script);
  } catch (error) {
    await failBeforeSteps(deps.invoke, "invalid", config.launchedAtMs, error);
    return;
  }
  if (script.seed && !deps.hasSeeded()) {
    applySmokeSeed(script, deps);
    return;
  }

  const tracker = createSmokeResult(script.name, config.launchedAtMs);
  // Steps start once the boot splash is gone, so nothing matches UI that is
  // still covered; the wait also gives the start-time number.
  if (deps.uiReadyAt) {
    const ready = await deps.uiReadyAt();
    if (ready === null) {
      await failBeforeSteps(
        deps.invoke,
        script.name,
        config.launchedAtMs,
        new Error("the app never signalled monocode:ui-ready"),
      );
      return;
    }
    tracker.mark("ui-ready", ready - config.launchedAtMs);
  }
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
      const failShot = await recordFailure(deps, `fail-${i}`);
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

    if (outcome.timings) {
      tracker.addTimings(outcome.timings);
    }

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
      const failShot = await recordFailure(deps, `fail-${i}`);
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
      if (step.do === "quit" && step.save) {
        const saved = deps.saveForQuit ? await deps.saveForQuit() : false;
        if (!saved) {
          tracker.setOk(false);
          tracker.addStep({
            i,
            do: step.do,
            ok: false,
            ms: outcome.ms,
            error: "quit save failed",
          });
          await finishSmokeRun(
            deps.invoke,
            1,
            serializeSmokeResult(tracker.result),
          );
          return;
        }
      }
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
