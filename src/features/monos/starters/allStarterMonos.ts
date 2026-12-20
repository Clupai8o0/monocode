import { AUDITOR_MONO } from "./auditorMono";
import { DOJO_MONO } from "./dojoMono";
import { GRAFT_MONO } from "./graftMono";
import { KICKOFF_MONO } from "./kickoffMono";
import { MONO_MAKER } from "./makerMono";
import { starterMonoId, type StarterMono } from "./starterMono";
import { SWEEP_MONO } from "./sweepMono";
import { WORKFLOW_COACH_MONO } from "./workflowCoachMono";

/** Every Mono the app makes once, in rail order. */
export const STARTER_MONOS: readonly StarterMono[] = [
  KICKOFF_MONO,
  MONO_MAKER,
  SWEEP_MONO,
  DOJO_MONO,
  GRAFT_MONO,
  AUDITOR_MONO,
  WORKFLOW_COACH_MONO,
];

/**
 * Whether this Mono is one of the app's starter Monos. They are helpers for
 * every project, so a project one of them makes (New Project's folder,
 * Coding Coach's) never hides it from the rest.
 */
export function isStarterMono(id: string): boolean {
  return STARTER_MONOS.some((spec) => starterMonoId(spec) === id);
}
