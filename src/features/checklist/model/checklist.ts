/**
 * Side-checklist fold: mirrors the side-checklist Claude Code mod's rules so the
 * UI matches the terminal pane.
 */

import type { Checklist, ChecklistItem, ChecklistOp } from "./types";

export type { Checklist, ChecklistItem, ChecklistOp };

export const EMPTY_CHECKLIST: Checklist = { title: "Checklist", items: [] };

const DEFAULT_TITLE = "Checklist";

/** The mod's tool exactly; another server's `checklist` tool is not ours. */
export function isChecklistToolName(name: string): boolean {
  return name.trim() === "mcp__side-checklist__checklist";
}

/** Keeps only the fields the fold reads, so a stored op stays small and safe. */
export function sanitizeChecklistOp(value: unknown): ChecklistOp | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.action !== "string") return undefined;
  const op: ChecklistOp = { action: rec.action };
  if (typeof rec.title === "string") op.title = rec.title;
  if (Array.isArray(rec.items)) op.items = rec.items;
  if (Array.isArray(rec.numbers)) op.numbers = rec.numbers;
  if (typeof rec.number === "number") op.number = rec.number;
  if (typeof rec.number === "string") op.number = rec.number;
  return op;
}

function toItems(raw: unknown): ChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((one): ChecklistItem[] => {
    if (typeof one === "string") return [{ text: one, done: false }];
    if (!one || typeof one !== "object") return [];
    const o = one as Record<string, unknown>;
    if (typeof o.text !== "string") return [];
    return [
      {
        text: o.text,
        done: o.done === true,
        ...(typeof o.who === "string" && o.who ? { who: o.who } : {}),
        ...(typeof o.by === "string" && o.by ? { by: o.by } : {}),
      },
    ];
  });
}

function opNumbers(op: ChecklistOp): number[] {
  const raw = Array.isArray(op.numbers)
    ? op.numbers
    : op.number !== undefined
      ? [op.number]
      : [];
  return raw.flatMap((n) => {
    if (typeof n === "number" && Number.isInteger(n)) {
      return [n];
    }
    if (typeof n === "string" && /^\d+$/.test(n)) {
      return [Number.parseInt(n, 10)];
    }
    return [];
  });
}

/** The most steps a list keeps; the saved copy restores the same number. */
export const MAX_CHECKLIST_ITEMS = 200;

/** Applies one call; an invalid call leaves the list unchanged, as the mod does. */
export function applyChecklistOp(
  list: Checklist,
  op: ChecklistOp,
  by?: "user" | "agent",
): Checklist {
  const action = op.action;
  // A set or add with no usable steps is a bad call, not "erase the list".
  if (action === "set" || action === "add") {
    const items = toItems(op.items).filter((item) => item.text.trim());
    if (!items.length) return list;
    if (action === "add") {
      return { ...list, items: [...list.items, ...items].slice(0, MAX_CHECKLIST_ITEMS) };
    }
    const title =
      typeof op.title === "string" && op.title ? op.title : list.title;
    return { title, items: items.slice(0, MAX_CHECKLIST_ITEMS) };
  }
  if (action === "clear") {
    return { title: DEFAULT_TITLE, items: [] };
  }
  if (action === "check" || action === "uncheck" || action === "remove") {
    const numbers = opNumbers(op);
    const valid =
      numbers.length > 0 &&
      numbers.every((n) => n >= 1 && n <= list.items.length);
    if (!valid) return list;
    const picked = new Set(numbers);
    if (action === "remove") {
      return { ...list, items: list.items.filter((_, i) => !picked.has(i + 1)) };
    }
    return {
      ...list,
      items: list.items.map((item, i) => {
        if (!picked.has(i + 1)) {
          return item;
        }
        if (action === "check") {
          return by ? { ...item, done: true, by } : { ...item, done: true };
        }
        if (by) {
          const { by: _removed, ...rest } = item;
          return { ...rest, done: false };
        }
        return { ...item, done: false };
      }),
    };
  }
  return list;
}

/** Rebuilds the list from every checklist call, in order. */
export function checklistFromOps(ops: ChecklistOp[]): Checklist {
  let list = EMPTY_CHECKLIST;
  for (const op of ops) {
    list = applyChecklistOp(list, op);
  }
  return list;
}

/** User tick on a single 0-based row. */
export function toggleChecklistItem(
  list: Checklist,
  index0: number,
  by: "user",
): Checklist {
  if (index0 < 0 || index0 >= list.items.length) {
    return list;
  }
  const n = index0 + 1;
  const item = list.items[index0];
  if (item.done) {
    return applyChecklistOp(list, { action: "uncheck", number: n }, by);
  }
  return applyChecklistOp(list, { action: "check", number: n }, by);
}
