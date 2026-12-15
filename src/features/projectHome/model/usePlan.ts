import { useEffect, useState } from "react";
import { readTextFileVersioned, isMissingFileError } from "../../../platform/tauri/fs";
import { report } from "../../../platform/errors/report";
import { watchFile } from "../../files/model/fileWatch";
import { parsePlan, PLAN_FILES } from "./planModel";
import type { Plan } from "./types";

export type PlanState =
  | { status: "loading" }
  | { status: "none" }
  | { status: "ready"; path: string; plan: Plan | null };

function join(project: string, file: string): string {
  return `${project.replace(/\/+$/, "")}/${file}`;
}

/** The first plan file that exists, parsed; null plan when it has no roadmap table. */
export async function loadPlan(
  project: string,
): Promise<{ path: string; plan: Plan | null } | null> {
  for (const file of PLAN_FILES) {
    const path = join(project, file);
    try {
      const { content } = await readTextFileVersioned(path);
      return { path, plan: parsePlan(content) };
    } catch (error) {
      if (!isMissingFileError(error)) report(error, "projectHome.loadPlan");
    }
  }
  return null;
}

/**
 * Reads the plan when project home opens and again on each change the file
 * watcher reports while it stays open. No timers of its own.
 */
export function usePlan(project: string): PlanState {
  const [state, setState] = useState<PlanState>({ status: "loading" });
  useEffect(() => {
    let live = true;
    let generation = 0;
    const unwatchers = new Map<string, () => void>();
    // Watch the plan file, and every candidate that would outrank it (all of
    // them while no plan exists), so a new docs/plan.md is noticed.
    const watchFor = (foundPath?: string) => {
      const files = PLAN_FILES.map((file) => join(project, file));
      const index = foundPath ? files.indexOf(foundPath) : -1;
      const wanted = new Set(index >= 0 ? files.slice(0, index + 1) : files);
      for (const [path, unwatch] of unwatchers) {
        if (!wanted.has(path)) {
          unwatch();
          unwatchers.delete(path);
        }
      }
      for (const path of wanted) {
        if (!unwatchers.has(path)) unwatchers.set(path, watchFile(path, read));
      }
    };
    const read = () => {
      const mine = ++generation;
      void loadPlan(project).then((found) => {
        // A newer refresh was started: its result is the one that counts.
        if (!live || mine !== generation) return;
        setState(found ? { status: "ready", ...found } : { status: "none" });
        watchFor(found?.path);
      });
    };
    read();
    return () => {
      live = false;
      for (const unwatch of unwatchers.values()) unwatch();
      unwatchers.clear();
    };
  }, [project]);
  return state;
}
