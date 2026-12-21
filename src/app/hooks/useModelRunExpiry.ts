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
    let next = Infinity;
    for (const session of sessions) {
      let due = false;
      for (const run of session.modelRuns ?? []) {
        if (run.expiresAt <= now) due = true;
        else next = Math.min(next, run.expiresAt);
      }
      if (due) reportRun(session.id, { action: "prune" });
    }
    return next;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (deadline: number) => {
      if (!Number.isFinite(deadline)) return;
      const delay = Math.max(0, Math.ceil(deadline - Date.now()));
      timer = setTimeout(() => {
        const now = Date.now();
        // A detached chat may disappear without the prune causing a render.
        schedule(now < deadline ? deadline : prune(now));
      }, delay);
    };
    schedule(earliest);
    return () => clearTimeout(timer);
  }, [earliest]);
}
