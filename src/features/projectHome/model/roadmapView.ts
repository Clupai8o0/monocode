import type { PlanPhase } from "./types";

export function splitPhases(phases: readonly PlanPhase[]) {
  const active: PlanPhase[] = [];
  const next: PlanPhase[] = [];
  const done: PlanPhase[] = [];
  for (const phase of phases) {
    if (phase.status === "progress" || phase.status === "blocked") {
      active.push(phase);
    } else if (phase.status === "todo") {
      next.push(phase);
    } else {
      done.push(phase);
    }
  }
  return { active, next, done };
}
