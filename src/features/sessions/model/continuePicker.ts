import { CLIENT_HARNESSES } from "../../orchestration/model/modelRoles";
import type { AgentModel } from "./models";
import { HARNESS_TITLE, type HarnessId } from "./session";

/** Current harness first when present; otherwise unchanged order. */
export function orderHarnesses(
  current: HarnessId,
  harnesses: readonly HarnessId[],
): HarnessId[] {
  const idx = harnesses.indexOf(current);
  if (idx < 0) return [...harnesses];
  return [current, ...harnesses.filter((h) => h !== current)];
}

export type PickerWall = { harness: HarnessId; reason: string };

/** Harnesses blocked in the continue picker for this project context. */
export function pickerWalls(
  harnesses: readonly HarnessId[],
  rules: { client: boolean; hidden: readonly HarnessId[] },
): PickerWall[] {
  const hidden = new Set(rules.hidden);
  const walls: PickerWall[] = [];
  for (const harness of harnesses) {
    if (rules.client && !CLIENT_HARNESSES.includes(harness)) {
      walls.push({ harness, reason: "client project" });
    } else if (hidden.has(harness)) {
      walls.push({ harness, reason: "hidden for this project" });
    }
  }
  return walls;
}

/** One-line summary of walled harnesses, grouped by reason. */
export function wallNote(walls: readonly PickerWall[]): string | null {
  if (!walls.length) return null;
  const reasonOrder: string[] = [];
  const byReason = new Map<string, string[]>();
  for (const wall of walls) {
    if (!byReason.has(wall.reason)) {
      reasonOrder.push(wall.reason);
      byReason.set(wall.reason, []);
    }
    byReason.get(wall.reason)!.push(HARNESS_TITLE[wall.harness]);
  }
  const groups = reasonOrder.map(
    (reason) => `${byReason.get(reason)!.join(", ")} (${reason})`,
  );
  return `Hidden here: ${groups.join("; ")}`;
}

/** Search models across harnesses, respecting harness order. */
export function searchAllHarnesses(
  models: readonly AgentModel[],
  order: readonly HarnessId[],
  query: string,
): AgentModel[] {
  const needle = query.trim().toLowerCase();
  const out: AgentModel[] = [];
  for (const harness of order) {
    for (const item of models) {
      if (item.harness !== harness) continue;
      if (needle) {
        const haystack =
          `${item.name} ${HARNESS_TITLE[item.harness]} ${item.provider?.name ?? ""} ${item.provider?.id ?? ""}`.toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      out.push(item);
    }
  }
  return out;
}

/** Switch model on the same harness, or continue the chat elsewhere. */
export function pickerAction(input: {
  current: HarnessId;
  target: HarnessId;
  canContinue: boolean;
}): "switch" | "continue" {
  if (input.current === input.target) return "switch";
  return input.canContinue ? "continue" : "switch";
}

export function continueLabel(harness: HarnessId): string {
  return `Continue in ${HARNESS_TITLE[harness]}`;
}