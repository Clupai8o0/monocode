import { useEffect, useEffectEvent } from "react";
import type { ModelRunOp } from "../../features/sessions/model/modelRuns";
import type { Session } from "../../features/sessions/model/session";

/** One deadline for the window, including runs whose chats are off screen. */
export function useModelRunExpiry(
  sessions: readonly Session[],
  reportRun: (id: string, op: ModelRunOp) => void,
) {
  let earliest = Infinity;
  for (const session of sessions) {
    if (!session.modelRuns) continue;
    for (const run of session.modelRuns) {
      earliest = Math.min(earliest, run.expiresAt);
    }
  }

  // More sessions may share the deadline by the time the timer fires.
  const prune = useEffectEvent((now: number) => {
    for (const session of sessions) {
      if (session.modelRuns?.some((run) => run.expiresAt <= now)) {
        reportRun(session.id, { action: "prune" });
      }
    }
  });

  useEffect(() => {
    if (!Number.isFinite(earliest)) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const delay = Math.max(0, Math.ceil(earliest - Date.now()));
      timer = setTimeout(() => {
        const now = Date.now();
        if (now < earliest) schedule();
        else prune(now);
      }, delay);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [earliest]);
}
