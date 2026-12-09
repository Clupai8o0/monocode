/**
 * Slot 8b, window side: what can run right now for one project, from caches
 * (installed harnesses, catalogs, usage bars). The engine builds its own.
 */
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { harnessQuotaUntil } from "../../providers/model/autoAccount";
import { modelsFor } from "../../sessions/model/models";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import {
  operatorModelRoles,
  operatorProject,
  type OperatorPolicy,
} from "../../agent-app/model/operatorPolicy";
import {
  defaultModelRoleTable,
  effectiveRoleList,
  pickForRole,
  skippedText,
  type ModelAvailability,
  type ModelRole,
  type RolePick,
} from "./modelRoles";
import type { RolePicker } from "./orchestrationPlan";
import type { RunModelRoles } from "./orchestration";
import { buildRunModelRoles } from "./runModelRoles";

export function installedModelChoices(): ModelAvailability["installed"] {
  return HARNESSES.filter(isHarnessAvailable).map((harness) => ({
    harness,
    models: modelsFor(harness).map(({ id }) => ({ id })),
  }));
}

export function windowModelAvailability(
  policy: OperatorPolicy,
  cwd: string,
  now = Date.now(),
): ModelAvailability {
  return {
    installed: installedModelChoices(),
    client: operatorProject(policy, cwd).client,
    quotaUntil: (harness: HarnessId) => harnessQuotaUntil(harness, now, cwd),
  };
}

/** The pick for `role` in project `cwd`, with the rows skipped on the way. */
export function windowPickForRole(
  policy: OperatorPolicy,
  cwd: string,
  role: ModelRole,
  options: { excludeFamily?: string } = {},
): RolePick {
  const availability = windowModelAvailability(policy, cwd);
  const { global, project } = operatorModelRoles(policy, cwd);
  const list = effectiveRoleList(
    role,
    global,
    project,
    defaultModelRoleTable(availability.installed),
  );
  return pickForRole(list, availability, options);
}

/** Slot 8b: fills a proposal's task from the role table, inside its catalog. */
export function windowRolePicker(policy: OperatorPolicy, cwd: string): RolePicker {
  return (role, catalog) => {
    const availability = windowModelAvailability(policy, cwd);
    const installed = availability.installed
      .map(({ harness, models }) => ({
        harness,
        models: models.filter(({ id }) =>
          catalog.some((choice) => choice.harness === harness && choice.model === id),
        ),
      }))
      .filter(({ models }) => models.length > 0);
    const { global, project } = operatorModelRoles(policy, cwd);
    const list = effectiveRoleList(role, global, project, defaultModelRoleTable(installed));
    const { pick, skipped } = pickForRole(list, { ...availability, installed });
    const note = skipped.map(skippedText).join("; ") || undefined;
    if (!pick)
      return {
        error: `no model in the ${role} list can run here${note ? ` (${note})` : ""}; change Settings → Models and roles or pick a harness and model`,
      };
    return { harness: pick.harness, model: pick.model, ...(note ? { note } : {}) };
  };
}

/** Slot 8b: a run's role lists for the Orchestrator (window host). */
export function windowModelRoles(policy: OperatorPolicy, cwd: string): RunModelRoles {
  const now = Date.now();
  return buildRunModelRoles(policy, cwd, installedModelChoices(), (harness) =>
    harnessQuotaUntil(harness, now, cwd),
  );
}
