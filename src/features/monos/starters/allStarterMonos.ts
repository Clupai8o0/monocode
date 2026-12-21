import { COACH_MONO } from "./coachMono";
import { FIXER_MONO } from "./fixerMono";
import { KICKOFF_MONO } from "./kickoffMono";
import { starterMonoId, type StarterMono } from "./starterMono";
import { SWEEP_MONO } from "./sweepMono";

/** Every Mono the app makes once, in rail order. */
export const STARTER_MONOS: readonly StarterMono[] = [
  KICKOFF_MONO,
  COACH_MONO,
  SWEEP_MONO,
  FIXER_MONO,
];

/**
 * Whether this Mono is one of the app's starter Monos. They are helpers for
 * every project, so a project one of them makes (New Project's folder,
 * Coach's) never hides it from the rest.
 */
export function isStarterMono(id: string): boolean {
  return STARTER_MONOS.some((spec) => starterMonoId(spec) === id);
}
