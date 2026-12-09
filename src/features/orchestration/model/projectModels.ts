/**
 * Slot 8b: per-project model availability rows for "Models for this project".
 *
 * Pure: imports no React, Tauri or DOM.
 */
import {
  HARNESS_TITLE,
  HARNESSES,
  type HarnessId,
} from "../../sessions/model/session";
import {
  blockedReason,
  blockedText,
  CLIENT_HARNESSES,
  type ModelAvailability,
} from "./modelRoles";

export type ProjectModelRow = {
  harness: HarnessId;
  title: string;
  model?: string;
  modelName?: string;
  allowed: boolean;
  reason?: string;
};

function harnessOrder(harness: HarnessId): number {
  if (harness === "claude") return 0;
  if (harness === "codex") return 1;
  const index = HARNESSES.indexOf(harness);
  return index >= 0 ? index + 2 : HARNESSES.length + 2;
}

/**
 * One row per installed model; one row per harness that is not installed.
 * Blocked rows carry blockedText() as reason. Claude first, then Codex, then
 * HARNESSES order.
 */
export function projectModelRows(
  all: {
    harness: HarnessId;
    installed: boolean;
    models: { id: string; name: string }[];
  }[],
  availability: ModelAvailability,
): ProjectModelRow[] {
  const ordered = all
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        harnessOrder(a.item.harness) - harnessOrder(b.item.harness) ||
        a.index - b.index,
    )
    .map(({ item }) => item);

  const rows: ProjectModelRow[] = [];
  for (const item of ordered) {
    const title = HARNESS_TITLE[item.harness];
    if (!item.installed) {
      const reason = blockedText({
        reason:
          availability.client && !CLIENT_HARNESSES.includes(item.harness)
            ? "client"
            : "not-installed",
      });
      rows.push({
        harness: item.harness,
        title,
        allowed: false,
        reason,
      });
      continue;
    }

    for (const model of item.models) {
      const blocked = blockedReason(
        { harness: item.harness, model: model.id },
        availability,
      );
      rows.push({
        harness: item.harness,
        title,
        model: model.id,
        modelName: model.name,
        allowed: blocked === null,
        ...(blocked ? { reason: blockedText(blocked) } : {}),
      });
    }
  }
  return rows;
}
