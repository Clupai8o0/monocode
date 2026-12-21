import type { NeedsKind } from "../../features/needsYou/model/needsYou";
import { sessionWorking } from "../../features/sessions/model/modelRuns";
import type { HarnessId, Session } from "../../features/sessions/model/session";

/** A worker also lights up its lead. Reply counts still follow individual turns. */
export function sessionActivity(sessions: readonly Session[], now: number) {
  const workingIds = new Set<string>();
  const turnIds = new Set<string>();
  const projectPaths: string[] = [];
  for (const session of sessions) {
    if (!sessionWorking(session, now)) continue;
    workingIds.add(session.id);
    if (session.orchestrationLeadId) workingIds.add(session.orchestrationLeadId);
    if (session.busy) {
      turnIds.add(session.id);
      if (session.orchestrationLeadId) turnIds.add(session.orchestrationLeadId);
    }
    if (!session.ephemeral && session.cwd) projectPaths.push(session.cwd);
  }
  return { workingIds, turnIds, projectPaths };
}

/** Preserve focused-pane order and let needs-you marks take priority. */
export function workingHarnesses(
  ordered: readonly Session[],
  needs: ReadonlyMap<string, NeedsKind>,
  now: number,
): HarnessId[] {
  const harnesses = new Set<HarnessId>();
  for (const session of ordered) {
    if (!needs.has(session.id) && sessionWorking(session, now)) {
      harnesses.add(session.harness);
    }
  }
  return [...harnesses];
}
