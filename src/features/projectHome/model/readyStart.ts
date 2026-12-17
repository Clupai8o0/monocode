import { isHarnessAvailable, probeHarnessAvailability } from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { pathKey } from "../../../shared/lib/paths";
import { loadProjectAccess } from "../../agent-app/data/operatorPolicyStore";
import { findMono, monoForSession, monoWorksOn } from "../../monos/model/mono";
import { habitRunMono } from "../../monos/model/monoHabits";
import { CLIENT_HARNESSES } from "../../orchestration/model/modelRoles";
import { supportsExactModel } from "../../sessions/model/models";
import { isProviderHidden } from "../../sessions/model/projectProviders";
import { newChatRuntimeMode } from "../../sessions/model/session";
import { listWorktrees } from "../../source-control/model/worktrees";
import type { ReadyItem } from "./types";

/**
 * Slot 13: the window that owns sessions registers how a Ready item is
 * launched (as a background tab), so project home and the chat's Ready card
 * can start picked items without reaching into App.
 */
type Starter = (item: ReadyItem) => Promise<string>;

let starter: Starter | null = null;

export function setReadyStarter(next: Starter | null): void {
  starter = next;
}

/** The session ID a Ready item opens as: the one `sessions.start` would have used. */
export function readySessionId(item: ReadyItem): string {
  return item.id.replace(/^ready-/, "app-");
}

/** A suggestion can outlive the access and provider settings it was made under. */
export async function checkedReadyLaunch(
  item: ReadyItem,
  sourceCwd?: string,
): Promise<ReadyItem["launch"]> {
  const { launch } = item;
  const { cwd, harness, worktreeCwd } = launch;
  if (
    pathKey(item.project) !== pathKey(cwd) ||
    (launch.sessionPatch?.startedBy && !sourceCwd)
  ) {
    throw new Error("The original project or session is no longer available.");
  }
  // A restored list can be clicked while the first probe still shows every
  // provider as absent. Join that probe before rechecking the launch. Skip it
  // when the provider is already known: a stale probe re-checks every CLI and
  // added up to 2 s to each Start.
  if (!isHarnessAvailable(harness)) {
    await probeHarnessAvailability();
  }
  const access = await loadProjectAccess(cwd, sourceCwd, worktreeCwd);
  if (access.denial) throw new Error(access.denial.message);
  if (!access.operator) throw new Error("Operator is off in this project.");
  if (access.client && !CLIENT_HARNESSES.includes(harness)) {
    throw new Error("Client projects can only start Claude or Codex sessions.");
  }
  if (worktreeCwd && pathKey(worktreeCwd) !== pathKey(cwd)) {
    // Check both ends: an old registration can survive reuse of the directory.
    const { worktrees } = await listWorktrees(cwd, { light: true });
    const main = worktrees.find((tree) => tree.isMain);
    const chosen = worktrees.find((tree) => pathKey(tree.path) === pathKey(worktreeCwd));
    const unavailable = "The worktree is no longer available in this project.";
    if (!main || !chosen || chosen.missing || chosen.prunable) throw new Error(unavailable);
    const checkout = await listWorktrees(chosen.path, { light: true });
    if (!checkout.worktrees.some((tree) => tree.isMain && pathKey(tree.path) === pathKey(main.path))) {
      throw new Error(unavailable);
    }
  }
  // Regular sessions set startedBy. A Mono or habit uses the current roster,
  // including when its original chat is no longer open.
  if (!launch.sessionPatch?.startedBy && item.from) {
    const mono = item.fromMonoId
      ? findMono(item.fromMonoId)
      : monoForSession(item.from) ?? findMono(habitRunMono(item.from) ?? "");
    if (!mono || !monoWorksOn(mono, cwd))
      throw new Error("The Mono no longer has access to this project.");
  }
  if (
    !isHarnessAvailable(harness) ||
    isProviderHidden(cwd, harness) ||
    isProviderHidden(worktreeCwd, harness)
  ) {
    throw new Error("This provider is unavailable in this project.");
  }
  // A restored catalog can be only a prefix. Never let launch resolution
  // substitute the default for the model the user accepted.
  if (launch.model && !supportsExactModel(harness, launch.model)) {
    await refreshHarnessCatalogs([harness]);
    if (!supportsExactModel(harness, launch.model)) throw new Error("The suggested model is unavailable.");
  }
  return {
    ...launch,
    reveal: false,
    runtimeMode:
      newChatRuntimeMode(cwd) === "supervised" ? "supervised" : launch.runtimeMode,
  };
}

/**
 * Starts each item in order; one that fails is skipped and reported. Returns
 * the IDs that started.
 */
export async function startReadyItems(
  items: readonly ReadyItem[],
): Promise<{ started: string[]; failed: { id: string; error: string }[] }> {
  const started: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const item of items) {
    if (item.startedAt) continue;
    if (!starter) {
      failed.push({ id: item.id, error: "Sessions can't start in this window" });
      continue;
    }
    try {
      started.push(await starter(item));
    } catch (error) {
      failed.push({
        id: item.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { started, failed };
}
