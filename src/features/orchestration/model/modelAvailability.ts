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
  type ModelAvailability,
  type ModelRole,
  type RolePick,
} from "./modelRoles";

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
