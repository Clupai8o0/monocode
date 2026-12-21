/**
 * Slot 8b: a project's role lists and availability, shared by the window and
 * the engine (pure: no React, Tauri or DOM).
 */
import {
  operatorModelRoles,
  type OperatorPolicy,
} from "../../agent-app/model/operatorPolicy";
import type { HarnessId } from "../../sessions/model/session";
import {
  defaultModelRoleTable,
  effectiveRoleList,
  type ModelAvailability,
} from "./modelRoles";
import type { RunModelRoles } from "./orchestration";

export function buildRunModelRoles(
  policy: OperatorPolicy,
  cwd: string,
  client: boolean,
  installed: ModelAvailability["installed"],
  quotaUntil?: (harness: HarnessId, model?: string) => number | null | undefined,
  routing?: ModelAvailability["routing"],
): RunModelRoles {
  const { global, project } = operatorModelRoles(policy, cwd);
  const defaults = defaultModelRoleTable(installed);
  return {
    availability: {
      installed,
      client,
      ...(quotaUntil ? { quotaUntil } : {}),
      ...(routing ? { routing } : {}),
    },
    list: (role) => effectiveRoleList(role, global, project, defaults),
    explicit: (role) => !!(project?.[role] ?? global?.[role]),
  };
}
