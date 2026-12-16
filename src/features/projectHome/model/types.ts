/**
 * Slot 13 contract: project home's plan phases and the Ready to start list.
 */
import type { QuickLaunch } from "../../quick-composer/model/quickComposer";

export type PhaseStatus = "todo" | "progress" | "built" | "blocked" | "done";

export type PlanCheck = { text: string; met: boolean };

export type PlanPhase = {
  id: string;
  name: string;
  what: string;
  checks: PlanCheck[];
  status: PhaseStatus;
  /** Text in parentheses after the status, e.g. "Phase 1 chat, 8 Nov". */
  statusNote: string;
};

export type Plan = {
  title: string;
  phases: PlanPhase[];
  hasStatusColumn: boolean;
};

/** Why an item is on the Ready list. */
export type ReadyReason = "suggested" | "over-limit";

export type ReadyItem = {
  /** Stable id: `ready-<source session id>-<request id>`. */
  id: string;
  /** Project folder (the launch's cwd). */
  project: string;
  title: string;
  /** The launch resolved when it was suggested; Start picked launches it. */
  launch: QuickLaunch;
  /** Session that suggested it. */
  from?: string;
  /** Stable owner for checking project access after New chat or a habit run. */
  fromMonoId?: string;
  /** Mono to tell when this finishes, when its start was parked from a Mono. */
  notifyMonoId?: string;
  reason: ReadyReason;
  addedAt: number;
  /** Set once started; the item stays, ticked off. */
  startedAt?: number;
  sessionId?: string;
};
