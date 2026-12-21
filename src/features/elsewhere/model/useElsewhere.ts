import { useEffect, useEffectEvent, useRef, useState } from "react";
import { powerTimer } from "../../power/model/powerTimers";
import { isRemoteProjectPath, knownProjectPaths } from "../../projects/model/recents";
import { listElsewhere } from "../data/elsewhereApi";
import { sortRows } from "./elsewhere";
import type { ElsewhereList, ElsewhereSession, ProjectRef } from "./types";

function local(path: string) {
  return !!path && path !== "~" && !isRemoteProjectPath(path);
}

/** List and read must give Rust the same set of candidates for nested projects.
 * Keep a stable order: Rust gives an unregistered worktree to the first project
 * of its repository, so it shows under one project, not whichever is open. */
export function elsewhereProjects(cwd: string): ProjectRef[] {
  return [...new Set([...knownProjectPaths(), cwd])]
    .filter(local)
    // Recents reorder on every switch; sort so the owner does not move with them.
    .sort()
    .map((path) => ({ projectId: path, cwd: path }));
}

type Result = { rows: ElsewhereSession[]; tookMs: number };
const empty: Result = { rows: [], tookMs: 0 };

export function useElsewhere(cwd: string, ownIds: readonly string[], enabled: boolean): Result {
  const active = enabled && local(cwd);
  const [last, setLast] = useState<{ cwd: string; result: Result }>();
  const pending = useRef<Promise<ElsewhereList> | null>(null);
  // The sidebar can rebuild the array on every render.
  const getOwnIds = useEffectEvent(() => ownIds);
  const idsKey = ownIds.join("\0");

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    async function run() {
      if (disposed || document.hidden || pending.current) return;
      try {
        pending.current = listElsewhere(elsewhereProjects(cwd), [cwd], getOwnIds());
        const { sessions, tookMs } = await pending.current;
        if (!disposed) {
          setLast({ cwd, result: { rows: sortRows(sessions), tookMs } });
        }
      } catch {
        // Keep this project's last good list until the next poll.
      } finally {
        pending.current = null;
      }
    }

    // Let an old project's call settle before starting this one. Deferring the
    // first tick also skips the discarded mount under React Strict Mode.
    void Promise.resolve(pending.current).then(run, run);
    const stop = powerTimer(run, 4000, "poll");
    document.addEventListener("visibilitychange", run);
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", run);
    };
  }, [active, cwd, idsKey]);

  if (!active || last?.cwd !== cwd) return empty;
  // An id can become known while a refresh is pending or failing.
  if (!ownIds.length) return last.result;
  const own = new Set(ownIds);
  return { ...last.result, rows: last.result.rows.filter((row) => !own.has(row.id)) };
}
