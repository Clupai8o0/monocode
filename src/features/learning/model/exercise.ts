// Phase 2 contract (stub). Laptop exercises run their tests in a scratch
// folder outside every project. See docs/plans/2026-12-17-learn-phase-2.md,
// "Exercises".

import type { ExerciseRun, LoadedPack, PackExercise, PackStep } from "./types";

/** True when the exercise has a folder and a test command, so it can run here. */
export function exerciseRunnable(exercise?: PackExercise): boolean
{
  throw new Error(`not built: exerciseRunnable ${exercise?.title}`);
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
  throw new Error(`not built: openExercise ${pack.pack.slug} ${step.id}`);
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
  throw new Error(`not built: runExercise ${pack.pack.slug} ${step.id} ${runId}`);
}

export async function cancelExercise(runId: string): Promise<void>
{
  throw new Error(`not built: cancelExercise ${runId}`);
}
