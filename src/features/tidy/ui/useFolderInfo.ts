import { useEffect, useRef, useState } from "react";
import { worktreeSizes } from "../../../platform/tauri/worktreeTidy";
import { pathKey } from "../../../shared/lib/paths";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { FolderInfo } from "../model/cleanupModel";
import { checkFolder, hasFolder, type CheckFolderUse } from "../model/folderCleanup";

/** Start after the panel renders. One size walk and one safety check at a
 * time, leaving background workers free for sessions and other projects. */
export function useFolderInfo(rows: readonly SessionSummary[], checkUse: CheckFolderUse) {
  const [folders, setFolders] = useState(new Map<string, FolderInfo>());
  const [loading, setLoading] = useState(false);
  const archived = new Set<string>();
  const targets = rows.filter((row) => {
    if (!hasFolder(row)) return false;
    if (!row.archived) return true;
    const key = pathKey(row.worktreeCwd);
    if (archived.has(key)) return false;
    archived.add(key);
    return true;
  });
  const key = JSON.stringify(targets.map((r) => [r.id, r.updatedAt, r.cwd, r.worktreeCwd, r.archived]));
  const current = useRef(targets);
  current.current = targets;

  useEffect(() => {
    let cancelled = false;
    const selected = current.current;
    const results = new Map<string, FolderInfo>();
    let render: ReturnType<typeof setTimeout> | undefined;
    const publish = (row: SessionSummary, patch: Partial<FolderInfo>) => {
      if (cancelled) return;
      results.set(row.id, {
        path: row.worktreeCwd!, bytes: null, ...results.get(row.id), ...patch,
      });
      // Several cached results may land in one frame.
      render ??= setTimeout(() => {
        setFolders(new Map(results));
        render = undefined;
      }, 32);
    };
    async function size() {
      for (const row of selected) {
        if (cancelled) return;
        try {
          const [result] = await worktreeSizes([row.worktreeCwd!]);
          publish(row, { bytes: result.bytes });
        } catch (error) {
          publish(row, { bytes: null, reason: String(error) });
        }
      }
    }
    async function check() {
      for (const row of selected) {
        if (cancelled) return;
        try {
          publish(row, await checkFolder(row, checkUse));
        } catch (error) {
          publish(row, { removable: false, reason: `could not check: ${String(error)}` });
        }
      }
    }
    setFolders((previous) => previous.size ? new Map() : previous);
    setLoading(selected.length > 0);
    if (!selected.length) return;
    const start = setTimeout(() => {
      void Promise.all([size(), check()]).then(() => {
        if (!cancelled) {
          clearTimeout(render);
          setFolders(results);
          setLoading(false);
        }
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(start);
      clearTimeout(render);
    };
  }, [key]);
  return { folders, loading };
}
