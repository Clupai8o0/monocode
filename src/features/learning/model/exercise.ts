import { invoke } from "@tauri-apps/api/core";
import { joinPath } from "../../../shared/lib/paths";
import { exercisePath } from "./packParser";
import { recordExercise } from "./progress";
import type { ExerciseRun, LoadedPack, PackExercise, PackStep } from "./types";

const running = new Map<string, { cancelled: boolean }>();

/** True when the exercise has a folder and a test command, so it can run here. */
export function exerciseRunnable(exercise?: PackExercise): boolean
{
  return !!(exercise?.dir?.trim() && exercise.test?.trim());
}

function exerciseArgs(pack: LoadedPack, step: PackStep)
{
  if (!exerciseRunnable(step.exercise)) {
    throw new Error("This exercise has no local test command or starter folder.");
  }
  const file = step.exercise?.file === undefined ? undefined : exercisePath(step.exercise.file);
  return { packDir: pack.dir, pack: pack.pack.slug, step: step.id, dir: exercisePath(step.exercise?.dir), file };
}

/**
 * Make (first time) or reuse the step's scratch folder and return it with the
 * absolute path of the file to edit. Invokes `learn_exercise_open`.
 */
export async function openExercise(
  pack: LoadedPack,
  step: PackStep,
): Promise<{ scratch: string; file: string; created: boolean }>
{
  const args = exerciseArgs(pack, step);
  const result = await invoke<{ scratch: string; created: boolean }>("learn_exercise_open", args);
  return { ...result, file: args.file ? joinPath(result.scratch, args.file) : result.scratch };
}

/**
 * Run the tests (invokes `learn_exercise_run`), then record one `exercise`
 * event: "passed" when exit code 0 and not timed out, else "failed".
 * A cancelled run records nothing.
 */
export async function runExercise(
  pack: LoadedPack,
  step: PackStep,
  runId: string,
): Promise<ExerciseRun & { passed: boolean }>
{
  const args = exerciseArgs(pack, step);
  if (running.has(runId)) {
    throw new Error("This exercise is already running.");
  }
  const run = { cancelled: false };
  running.set(runId, run);
  try {
    const result = await invoke<ExerciseRun>("learn_exercise_run", {
      ...args, test: step.exercise?.test, tests: step.exercise?.tests ?? [], runId,
    });
    const passed = !run.cancelled && result.exitCode === 0 && !result.timedOut;
    if (!run.cancelled) {
      recordExercise(args.pack, args.step, passed ? "passed" : "failed");
    }
    return { ...result, passed };
  } finally {
    running.delete(runId);
  }
}

export async function cancelExercise(runId: string): Promise<void>
{
  const run = running.get(runId);
  if (run) {
    run.cancelled = true;
  }
  await invoke<void>("learn_exercise_cancel", { runId });
}
