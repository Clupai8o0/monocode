import type { ControlOutcome, OrchestrationHost } from "./orchestration";
import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";
import { pickReviewer, reviewPrompt, type Reviewer } from "./orchestrationReview";
import { modelFamily, pickForRole, skippedText } from "./modelRoles";
import type { HarnessId } from "../../sessions/model/session";
import { redactSecrets } from "../../../shared/lib/redactSecrets";

/** Reviewers must not change files: Claude and Codex take the plan intent; the others refuse every tool permission. */
const READ_ONLY_REVIEWERS: ReadonlySet<HarnessId> = new Set<HarnessId>(["claude", "codex", "cursor", "grok", "devin"]);

export type VerifyOutcome = { exitCode: number | null; output: string; timedOut: boolean; ms: number };
type Results = Pick<OrchestrationTask, "verify" | "review" | "secondReview">;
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
      const rawCommand = ((await host.verifyCommand?.(run)) ?? "").trim();
      command = redactSecrets(rawCommand);
      if (rawCommand) {
        await progress("verifying", results);
        signal.throwIfAborted();
        if (!host.runVerify) throw new Error("Verify runner is unavailable");
        const verified = await host.runVerify(run, task, rawCommand, signal);
        signal.throwIfAborted();
        const passed = verified.exitCode === 0 && !verified.timedOut;
        results.verify = { command, passed, exitCode: verified.exitCode, output: redactSecrets(verified.output).slice(-8000), ms: verified.ms, at: Date.now() };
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
      const output = redactSecrets(messageOf(error)).slice(-8000);
      results.verify = { command, passed: false, exitCode: null, output, ms: 0, at: Date.now() };
      return { outcome: { ...outcome, status: "failed", error: `Verify failed: ${command || "policy"}: ${output}` }, results };
    }
  }
  async function runReviews() {
    // Slot 8b: Settings → Models and roles picks the reviewers when the host has a table.
    // Read first: it may load catalogs the choices below should include.
    const roles = await host.modelRoles?.(run);
    await host.loadChoices?.();
    const choices = host.choices().filter((choice) => READ_ONLY_REVIEWERS.has(choice.harness) && run.allowedHarnesses.includes(choice.harness)).map((choice) => ({
      ...choice,
      models: choice.models.filter((model) => !run.allowedModels || run.allowedModels.some((allowed) => allowed.harness === choice.harness && allowed.model === model.id)),
    }));
    const workerFamily = modelFamily(task.harness, task.model);
    const fromTable = (role: "reviewer" | "secondReviewer", also?: Reviewer) => {
      const { pick, skipped } = pickForRole(
        roles!.list(role).filter((entry) => !also || entry.harness !== also.harness || entry.model !== also.model),
        { ...roles!.availability, installed: choices },
        { excludeFamily: workerFamily },
      );
      const note = skipped.map(skippedText).join("; ") || undefined;
      return { reviewer: pick && { harness: pick.harness, model: pick.model }, note };
    };
    const first = roles
      ? fromTable("reviewer")
      : { reviewer: pickReviewer(task.harness, task.model, choices), note: undefined };
    let changes: { diff: string; files: string[] } | undefined;
    const review = async (reviewer: Reviewer | undefined, note: string | undefined): Promise<NonNullable<Results["review"]>> => {
      if (!reviewer) return { skipped: `no different model available${note ? ` (${note})` : ""}` };
      await progress("reviewing", results);
      signal.throwIfAborted();
      try {
        if (!host.taskDiff) throw new Error("Task diff is unavailable");
        if (!host.runReview) throw new Error("Review runner is unavailable");
        changes ??= await host.taskDiff(run, task);
        signal.throwIfAborted();
        if (!changes.files.length && !changes.diff.trim()) {
          // Reviewing nothing would read as a clean bill of health.
          return {
            skipped: task.workspacePolicy === "shared"
              ? "no recorded file changes (shell edits in a shared checkout are not tracked)"
              : "no file changes",
          };
        }
        const text = await host.runReview(run, task, reviewer, reviewPrompt(task, changes), signal);
        signal.throwIfAborted();
        return { ...reviewer, text: text.slice(0, 12_000), at: Date.now(), ...(note ? { note } : {}) };
      } catch (error) {
        signal.throwIfAborted();
        return { failed: redactSecrets(messageOf(error)).slice(0, 12_000) };
      }
    };
    results.review = await review(first.reviewer, first.note);
    // The second reviewer runs even when the first failed or had no model;
    // only an empty diff (the first review skipped after reading it) stops it.
    const emptyDiff = changes !== undefined && "skipped" in results.review;
    if (roles?.explicit("secondReviewer") && !emptyDiff) {
      const second = fromTable("secondReviewer", first.reviewer);
      results.secondReview = await review(second.reviewer, second.note);
    }
  }
  if (host.runReview || host.taskDiff) {
    try {
      await runReviews();
    } catch (error) {
      signal.throwIfAborted();
      // Setup can fail before a reviewer is selected. Reviews are advisory.
      const key = results.review ? "secondReview" : "review";
      results[key] = { failed: redactSecrets(messageOf(error)).slice(0, 12_000) };
    }
  }
  return { outcome, results };
}

export function taskCheckSummary(task: OrchestrationTask): string {
  const verify = task.verify
    ? "skipped" in task.verify ? `Verify skipped: ${task.verify.skipped}`
      : `Verify ${task.verify.passed ? "passed" : "failed"}: ${task.verify.command}\n${task.verify.output}`
    : "";
  const reviewLine = (label: string, value: OrchestrationTask["review"]) => value
    ? "text" in value ? `${label} (${value.harness}/${value.model}):\n${value.text}`
      : "failed" in value ? `${label} failed: ${value.failed}` : `${label} skipped: ${value.skipped}`
    : "";
  return [
    task.pickNote ? `Picked ${task.harness}/${task.model} for ${task.role ?? "this task"}: ${task.pickNote}` : "",
    verify,
    reviewLine("Review", task.review),
    reviewLine("Second review", task.secondReview),
  ].filter(Boolean).join("\n");
}
