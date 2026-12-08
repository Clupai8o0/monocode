import type { ControlOutcome, OrchestrationHost } from "./orchestration";
import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";
import { pickReviewer, reviewPrompt } from "./orchestrationReview";
import type { HarnessId } from "../../sessions/model/session";

/** Reviewers must not change files: Claude and Codex take the plan intent; the others refuse every tool permission. */
const READ_ONLY_REVIEWERS: ReadonlySet<HarnessId> = new Set<HarnessId>(["claude", "codex", "cursor", "grok", "devin"]);

export type VerifyOutcome = { exitCode: number | null; output: string; timedOut: boolean; ms: number };
type Results = Pick<OrchestrationTask, "verify" | "review">;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Verify is the gate; a review failure is advisory and never fails the task. */
export async function checkCompletedTask(
  host: OrchestrationHost,
  run: OrchestrationRun,
  task: OrchestrationTask,
  outcome: ControlOutcome,
  signal: AbortSignal,
  progress: (stage: "verifying" | "reviewing", results: Results) => Promise<void>,
): Promise<{ outcome: ControlOutcome; results: Results }> {
  const results: Results = {};
  if (host.verifyCommand || host.runVerify) {
    let command = "";
    try {
      command = ((await host.verifyCommand?.(run)) ?? "").trim();
      if (command) {
        await progress("verifying", results);
        signal.throwIfAborted();
        if (!host.runVerify) throw new Error("Verify runner is unavailable");
        const verified = await host.runVerify(run, task, command, signal);
        signal.throwIfAborted();
        const passed = verified.exitCode === 0 && !verified.timedOut;
        results.verify = { command, passed, exitCode: verified.exitCode, output: verified.output.slice(-8000), ms: verified.ms, at: Date.now() };
        if (!passed) {
          const reason = verified.timedOut
            ? "timed out after 10 min"
            : verified.exitCode === null
              ? "terminated by signal"
              : `exited ${verified.exitCode}`;
          return {
            outcome: { ...outcome, status: "failed", error: `Verify failed: ${command} ${reason}` },
            results,
          };
        }
      } else {
        results.verify = { skipped: "no verify command" };
      }
    } catch (error) {
      signal.throwIfAborted();
      const output = messageOf(error).slice(-8000);
      results.verify = { command, passed: false, exitCode: null, output, ms: 0, at: Date.now() };
      return { outcome: { ...outcome, status: "failed", error: `Verify failed: ${command || "policy"}: ${output}` }, results };
    }
  }
  if (host.runReview || host.taskDiff) {
    await host.loadChoices?.();
    const choices = host.choices().filter((choice) => READ_ONLY_REVIEWERS.has(choice.harness) && run.allowedHarnesses.includes(choice.harness)).map((choice) => ({
      ...choice,
      models: choice.models.filter((model) => !run.allowedModels || run.allowedModels.some((allowed) => allowed.harness === choice.harness && allowed.model === model.id)),
    }));
    const reviewer = pickReviewer(task.harness, task.model, choices);
    if (!reviewer) {
      results.review = { skipped: "no different model available" };
    } else {
      await progress("reviewing", results);
      signal.throwIfAborted();
      try {
        if (!host.taskDiff) throw new Error("Task diff is unavailable");
        if (!host.runReview) throw new Error("Review runner is unavailable");
        const changes = await host.taskDiff(run, task);
        signal.throwIfAborted();
        if (!changes.files.length && !changes.diff.trim()) {
          // Reviewing nothing would read as a clean bill of health.
          results.review = {
            skipped: task.workspacePolicy === "shared"
              ? "no recorded file changes (shell edits in a shared checkout are not tracked)"
              : "no file changes",
          };
        } else {
          const text = await host.runReview(run, task, reviewer, reviewPrompt(task, changes), signal);
          signal.throwIfAborted();
          results.review = { ...reviewer, text: text.slice(0, 12_000), at: Date.now() };
        }
      } catch (error) {
        signal.throwIfAborted();
        results.review = { failed: messageOf(error).slice(0, 12_000) };
      }
    }
  }
  return { outcome, results };
}

export function taskCheckSummary(task: OrchestrationTask): string {
  const verify = task.verify
    ? "skipped" in task.verify ? `Verify skipped: ${task.verify.skipped}`
      : `Verify ${task.verify.passed ? "passed" : "failed"}: ${task.verify.command}\n${task.verify.output}`
    : "";
  const review = task.review
    ? "text" in task.review ? `Review (${task.review.harness}/${task.review.model}):\n${task.review.text}`
      : "failed" in task.review ? `Review failed: ${task.review.failed}` : `Review skipped: ${task.review.skipped}`
    : "";
  return [verify, review].filter(Boolean).join("\n");
}
