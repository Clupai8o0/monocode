import { createSmokeResult, serializeSmokeResult } from "./result";
import {
  resetSmokeMessageLog,
  runSmokeStep,
  type StepContext,
  type StepInvoke,
} from "./steps";
import type { SmokeResult, SmokeScript } from "./types";
import { parseSmokeScript } from "./validate";

export const SMOKE_SEEDED_KEY = "monocode.smoke.seeded";
/** Where a `reload` step leaves the run, for the reloaded page to resume. */
export const SMOKE_RESUME_KEY = "monocode.smoke.resume";

type SmokeResume = {
  next: number;
  deadline: number;
  reloadedAt: number;
  result: SmokeResult;
};

/** Reads and clears the saved place; null when this load is not a resume. */
function takeResume(storage: Storage): SmokeResume | null {
  const raw = storage.getItem(SMOKE_RESUME_KEY);
  if (raw === null) return null;
  storage.removeItem(SMOKE_RESUME_KEY);
  try {
    const parsed = JSON.parse(raw) as SmokeResume;
    return Number.isInteger(parsed.next) && parsed.result ? parsed : null;
  } catch {
    return null;
  }
}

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
        // A hidden window (locked screen, display asleep) pauses animation
        // frames, so anything drawn on a frame never shows; say so.
        contents:
          deps.pageText().slice(0, 100_000) +
          `\n[document.visibilityState=${globalThis.document?.visibilityState ?? "unknown"}]\n`,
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
  /** Set after a `reload`: the steps before it stay in the result. */
  resume?: SmokeResume,
): Promise<void> {
  const tracker = createSmokeResult(name, launchedAtMs, resume?.result);
  tracker.setOk(false);
  tracker.addStep({
    i: resume ? resume.next - 1 : -1,
    do: resume ? "reload" : "start",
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

  resetSmokeMessageLog();
  const resume = takeResume(deps.sessionStorage);
  const tracker = createSmokeResult(
    script.name,
    config.launchedAtMs,
    resume?.result,
  );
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
        resume ?? undefined,
      );
      return;
    }
    if (resume) {
      tracker.mark(`reload-${resume.next - 1}-ui-ready`, ready - resume.reloadedAt);
    } else {
      tracker.mark("ui-ready", ready - config.launchedAtMs);
    }
  }
  const ctx: StepContext = {
    launchedAtMs: config.launchedAtMs,
    now: deps.now,
    sleep: deps.sleep,
    invoke: deps.invoke,
  };

  // Checked between steps; every waiting step has its own timeout, and
  // scripts/smoke.mjs kills the app if a step never returns.
  const deadline = resume?.deadline ?? deps.now() + script.timeoutMs;
  for (let i = resume?.next ?? 0; i < script.steps.length; i += 1) {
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

    if (outcome.reload) {
      const saved: SmokeResume = {
        next: i + 1,
        deadline,
        reloadedAt: deps.now(),
        result: tracker.result,
      };
      deps.sessionStorage.setItem(SMOKE_RESUME_KEY, JSON.stringify(saved));
      deps.reload();
      return;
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
