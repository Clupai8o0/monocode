/**
 * Slot 8b, window side: what can run right now for one project, from caches
 * (installed harnesses, catalogs, usage bars). The engine builds its own.
 */
import { invoke } from "@tauri-apps/api/core";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { harnessQuotaUntil } from "../../providers/model/autoAccount";
import { modelsFor } from "../../sessions/model/models";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import {
  operatorModelRoles,
  operatorProjectClient,
  type OperatorPolicy,
} from "../../agent-app/model/operatorPolicy";
import {
  MODEL_ROLES,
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

/** Whether `cwd` is a client project, by its path or its real location. */
export function windowProjectClient(policy: OperatorPolicy, cwd: string, checkout?: string): Promise<boolean> {
  return operatorProjectClient(
    policy, cwd, (path) => invoke<string>("operator_path_canonical", { path }), checkout,
  );
}

export function windowModelAvailability(
  cwd: string,
  client: boolean,
  now = Date.now(),
): ModelAvailability {
  return {
    installed: installedModelChoices(),
    client,
    quotaUntil: (harness: HarnessId, model?: string) => harnessQuotaUntil(harness, now, cwd, model),
  };
}

/** The pick for `role` in project `cwd`, with the rows skipped on the way. */
export function windowPickForRole(
  policy: OperatorPolicy,
  cwd: string,
  client: boolean,
  role: ModelRole,
  options: { excludeFamily?: string } = {},
): RolePick {
  const availability = windowModelAvailability(cwd, client);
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
export function windowRolePicker(policy: OperatorPolicy, cwd: string, client: boolean): RolePicker {
  return (role, catalog) => {
    const availability = windowModelAvailability(cwd, client);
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
export function windowModelRoles(policy: OperatorPolicy, cwd: string, client: boolean): RunModelRoles {
  const now = Date.now();
  return buildRunModelRoles(policy, cwd, client, installedModelChoices(), (harness, model) =>
    harnessQuotaUntil(harness, now, cwd, model),
  );
}

/**
 * Loads the model lists of the installed harnesses a role table names, so a
 * harness whose catalog has not been read yet is not skipped as "not installed".
 * Harnesses with a live catalog are left alone.
 */
export async function loadRoleCatalogs(policy: OperatorPolicy, cwd: string): Promise<void> {
  const { global, project } = operatorModelRoles(policy, cwd);
  const named = new Set<HarnessId>();
  for (const table of [global, project]) {
    for (const role of MODEL_ROLES) {
      for (const entry of table?.[role] ?? []) named.add(entry.harness);
    }
  }
  await refreshHarnessCatalogs([...named].filter(isHarnessAvailable));
}
