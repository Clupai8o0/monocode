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
    let unwatch: (() => void) | undefined;
    let watched: string | undefined;
    const read = () =>
      void loadPlan(project).then((found) => {
        if (!live) return;
        setState(found ? { status: "ready", ...found } : { status: "none" });
        // Follow the file that is now the plan (a fallback after a delete).
        if (found && found.path !== watched) {
          unwatch?.();
          watched = found.path;
          unwatch = watchFile(found.path, read);
        }
      });
    read();
    return () => {
      live = false;
      unwatch?.();
    };
  }, [project]);
  return state;
}
