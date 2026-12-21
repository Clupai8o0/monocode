import { sameProjectPath } from "../../projects/model/recents";

export type SendScope = "project" | "all";
export type SendCandidate = {
  id: string;
  title: string;
  cwd: string;
  /** The checkout, when it is not the project folder. */
  checkout?: string;
  busy?: boolean;
  archived?: boolean;
  hidden?: boolean;
  mono?: boolean;
  orchestration?: boolean;
  needsInput?: boolean;
  draft?: boolean;
  started?: boolean;
};
export type SkipReason = "busy" | "needs input" | "unsent draft" | "Mono" | "orchestration" | "not started" | "archived";
export type SendPlan = {
  reach: SendCandidate[];
  skipped: { session: SendCandidate; reason: SkipReason }[];
};
export type SendResult = { id: string; ok: boolean; error?: string };

function skipReason(session: SendCandidate): SkipReason | undefined
{
  if (session.archived) {
    return "archived";
  }
  if (session.mono) {
    return "Mono";
  }
  if (session.orchestration) {
    return "orchestration";
  }
  if (session.needsInput) {
    return "needs input";
  }
  if (session.busy) {
    return "busy";
  }
  if (session.draft) {
    return "unsent draft";
  }
  if (session.started === false) {
    return "not started";
  }
}

export function planSendToAll(
  candidates: readonly SendCandidate[],
  scope: SendScope,
  project: string | undefined,
  isClient: (path: string) => boolean,
): SendPlan
{
  const plan: SendPlan = { reach: [], skipped: [] };
  const seen = new Set<string>();
  const onlyCurrentProject = scope === "project" || (project !== undefined && isClient(project));
  for (const session of candidates) {
    if (seen.has(session.id)) {
      continue;
    }
    seen.add(session.id);
    if (session.hidden) {
      continue;
    }
    const inScope = onlyCurrentProject
      ? project !== undefined && sameProjectPath(session.cwd, project)
      : !isClient(session.cwd);
    if (!inScope) {
      continue;
    }
    const reason = skipReason(session);
    if (reason) {
      plan.skipped.push({ session, reason });
    } else {
      plan.reach.push(session);
    }
  }
  return plan;
}

export async function sendToAll(
  plan: SendPlan,
  text: string,
  batchId: string,
  submit: (id: string, text: string, requestId: string) => Promise<boolean>,
): Promise<SendResult[]>
{
  const results: SendResult[] = [];
  for (const { id } of plan.reach) {
    try {
      const ok = await submit(id, text, `all-${batchId}-${id}`);
      results.push(ok ? { id, ok } : { id, ok, error: "It did not take the message" });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

export function skippedLine(plan: SendPlan): string
{
  const counts = new Map<SkipReason, number>();
  for (const { reason } of plan.skipped) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return counts.size ? "Skipped: " + Array.from(counts, ([reason, count]) => `${count} ${reason}`).join(", ") : "";
}
