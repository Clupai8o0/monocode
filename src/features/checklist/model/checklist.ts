/**
 * Side-checklist fold: mirrors the side-checklist Claude Code mod's rules so the
 * UI matches the terminal pane.
 */

import { HARNESSES, HARNESS_TITLE } from "../../sessions/model/session";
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
  // A heading that is not text is a bad call. Kept without it, it would read
  // as "take the heading off".
  if (
    rec.action === "group" &&
    rec.group !== undefined &&
    rec.group !== null &&
    typeof rec.group !== "string"
  ) {
    return undefined;
  }
  const op: ChecklistOp = { action: rec.action };
  if (typeof rec.title === "string") op.title = rec.title;
  if (Array.isArray(rec.items)) op.items = rec.items;
  if (Array.isArray(rec.numbers)) op.numbers = rec.numbers;
  if (typeof rec.number === "number") op.number = rec.number;
  if (typeof rec.number === "string") op.number = rec.number;
  if (typeof rec.to === "number" || typeof rec.to === "string") op.to = rec.to;
  if (typeof rec.group === "string") op.group = rec.group;
  return op;
}

function toItems(raw: unknown): ChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((one): ChecklistItem[] => {
    if (typeof one === "string") {
      return [{ text: wholeChecklistText(one), done: false }];
    }
    if (!one || typeof one !== "object") return [];
    const o = one as Record<string, unknown>;
    if (typeof o.text !== "string") return [];
    const who = typeof o.who === "string" ? wholeChecklistText(o.who) : "";
    const by = typeof o.by === "string" ? wholeChecklistText(o.by) : "";
    return [
      {
        text: wholeChecklistText(o.text),
        done: o.done === true,
        ...(who ? { who } : {}),
        ...(by ? { by } : {}),
        ...(groupName(o.group) ? { group: groupName(o.group) } : {}),
      },
    ];
  });
}

/** The longest heading kept; the saved copy restores the same length. */
export const MAX_CHECKLIST_GROUP = 80;

/**
 * The first `max` characters of a text. A cut that lands inside an emoji drops
 * the whole emoji: half of one cannot be saved, and would fail the session's save.
 */
export function clipChecklistText(text: string, max: number): string {
  const cut = wholeChecklistText(text).slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * The text with any half of a two-part character that has lost its other
 * half shown as "\ufffd". An agent can send one, and a session holding one
 * cannot be saved. Swapped, not dropped: a step must stay a step, or the
 * agent's step numbers would stop matching the pane's.
 */
export function wholeChecklistText(text: string): string {
  return text.replace(HALF_EMOJI, "\ufffd");
}

/** A heading as it is stored: trimmed and capped; "" means no heading. */
function groupName(raw: unknown): string {
  return typeof raw === "string" ? clipChecklistHeading(raw) : "";
}

/**
 * Trimmed, capped, and trimmed again: a cut that ends on a space would
 * otherwise come back one character shorter after a restart, and the same
 * heading would then show twice.
 */
export function clipChecklistHeading(raw: string): string {
  return clipChecklistText(
    raw.replace(HALF_EMOJI, "").trim(),
    MAX_CHECKLIST_GROUP,
  ).trimEnd();
}

/** Half of a two-part character with no other half beside it. */
const HALF_EMOJI =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function wholeNumber(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isInteger(raw)) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    return Number.parseInt(raw, 10);
  }
  return undefined;
}

/** Drops the places the user dragged steps to, after the agent reorders. */
function withoutRanks(items: ChecklistItem[]): ChecklistItem[] {
  return items.map((item) => {
    if (item.rank === undefined) return item;
    const { rank: _dropped, ...rest } = item;
    return rest;
  });
}

function rawNumbers(op: ChecklistOp): unknown[] {
  return Array.isArray(op.numbers)
    ? op.numbers
    : op.number !== undefined
      ? [op.number]
      : [];
}

function opNumbers(op: ChecklistOp): number[] {
  return rawNumbers(op).flatMap((n) => {
    const value = wholeNumber(n);
    return value === undefined ? [] : [value];
  });
}

/**
 * Why a `move` or `group` call cannot be applied to this list, in words for
 * the agent that made it; nothing when it can. These two are refused whole:
 * moving or filing only the steps that happened to be valid would surprise.
 */
export function checklistOpProblem(
  list: Checklist,
  op: ChecklistOp,
): string | undefined {
  if (op.action !== "move" && op.action !== "group") return undefined;
  const count = list.items.length;
  if (!count) return "The checklist has no steps yet.";
  const raw = rawNumbers(op);
  const numbers = opNumbers(op);
  if (
    !numbers.length ||
    numbers.length !== raw.length ||
    numbers.some((n) => n < 1 || n > count)
  ) {
    return `"numbers" must be step numbers from 1 to ${count}.`;
  }
  if (op.action === "move") {
    if (new Set(numbers).size !== numbers.length) return "Name each step once.";
    const to = wholeNumber(op.to);
    if (to === undefined || to < 1 || to > count) {
      return `"to" must be a step number from 1 to ${count}.`;
    }
  }
  return undefined;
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
      (typeof op.title === "string" && wholeChecklistText(op.title)) ||
      list.title;
    return { title, items: items.slice(0, MAX_CHECKLIST_ITEMS) };
  }
  if (action === "clear") {
    return { title: DEFAULT_TITLE, items: [] };
  }
  if (
    action === "check" ||
    action === "uncheck" ||
    action === "remove" ||
    action === "move" ||
    action === "group"
  ) {
    const numbers = opNumbers(op);
    const valid =
      numbers.length > 0 &&
      numbers.every((n) => n >= 1 && n <= list.items.length);
    if (!valid || checklistOpProblem(list, op)) return list;
    const picked = new Set(numbers);
    if (action === "move") {
      // The picked steps travel as one block, in the order they were named;
      // the first of them ends up as step `to`.
      const to = wholeNumber(op.to) ?? 1;
      const block = numbers.map((n) => list.items[n - 1]);
      const rest = list.items.filter((_, i) => !picked.has(i + 1));
      const at = Math.min(to - 1, rest.length);
      return {
        ...list,
        // The agent's order replaces any order the user dragged.
        items: withoutRanks([...rest.slice(0, at), ...block, ...rest.slice(at)]),
      };
    }
    if (action === "group") {
      const group = groupName(op.group);
      return {
        ...list,
        items: list.items.map((item, i) => {
          if (!picked.has(i + 1) || (item.group ?? "") === group) return item;
          // A step that changes heading drops its dragged place there.
          const { group: _old, rank: _rank, ...rest } = item;
          return group ? { ...rest, group } : rest;
        }),
      };
    }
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

export type ChecklistOwner = "you" | "agent";

/**
 * Harness names that are also people's names. A step for a teammate called
 * Devin must stay with the user's steps; an agent says "agent" for its own.
 */
const PERSON_NAMES = new Set(["devin", "hermes"]);

/**
 * `who` values that mean the agent does the step itself: the general words,
 * and every harness the app runs, by id and by the name it shows.
 */
const AGENT_NAMES = new Set(
  [
    "agent",
    "the agent",
    "assistant",
    "ai",
    "bot",
    "mono",
    "gemini",
    ...HARNESSES,
    ...HARNESSES.map((id) => HARNESS_TITLE[id].toLowerCase()),
  ].filter((name) => !PERSON_NAMES.has(name)),
);

/** Whose step it is: the agent's when `who` names it, otherwise the user's. */
export function checklistOwner(item: ChecklistItem): ChecklistOwner {
  return AGENT_NAMES.has((item.who ?? "").trim().toLowerCase())
    ? "agent"
    : "you";
}

/** One step as the pane shows it. */
export type ChecklistRow = {
  /** 0-based place in `items`, which is what a tick or an agent's number uses. */
  index: number;
  item: ChecklistItem;
  /** Stable while the step keeps its text, so a row survives a reorder. */
  key: string;
};

/** Steps under one heading; `name` is "" for steps with no heading. */
export type ChecklistGroup = { name: string; rows: ChecklistRow[] };

export type ChecklistOwnerSection = {
  owner: ChecklistOwner;
  done: number;
  total: number;
  groups: ChecklistGroup[];
};

export type ChecklistView = {
  /** True when both the user and the agent have steps, so they show apart. */
  split: boolean;
  /** The user's steps first, then the agent's; one entry when not split. */
  owners: ChecklistOwnerSection[];
};

/**
 * How the pane lays the list out: the user's steps apart from the agent's,
 * steps with no heading first, then each heading in the order it first
 * appears, and inside a heading in the order the user dragged them (else the
 * list's own order).
 */
export function checklistView(list: Checklist): ChecklistView {
  const seen = new Map<string, number>();
  const rows = list.items.map((item, index): ChecklistRow => {
    const nth = seen.get(item.text) ?? 0;
    seen.set(item.text, nth + 1);
    return { index, item, key: `${nth}:${item.text}` };
  });
  const sections = new Map<ChecklistOwner, ChecklistOwnerSection>();
  for (const row of rows) {
    const owner = checklistOwner(row.item);
    let section = sections.get(owner);
    if (!section) {
      section = { owner, done: 0, total: 0, groups: [] };
      sections.set(owner, section);
    }
    section.total += 1;
    if (row.item.done) section.done += 1;
    const name = row.item.group ?? "";
    let group = section.groups.find((one) => one.name === name);
    if (!group) {
      group = { name, rows: [] };
      // Steps with no heading lead: below a headed block they would read as
      // part of it.
      if (name) section.groups.push(group);
      else section.groups.unshift(group);
    }
    group.rows.push(row);
  }
  for (const section of sections.values()) {
    for (const group of section.groups) {
      // Dragged steps keep their dragged order; steps added since go after.
      group.rows.sort(
        (a, b) =>
          (a.item.rank ?? Number.MAX_SAFE_INTEGER) -
            (b.item.rank ?? Number.MAX_SAFE_INTEGER) || a.index - b.index,
      );
    }
  }
  const owners = (["you", "agent"] as const).flatMap((owner) => {
    const section = sections.get(owner);
    return section ? [section] : [];
  });
  return { split: owners.length > 1, owners };
}

/**
 * The user dragged the steps under one heading into `order` (0-based places
 * in `items`, first to last). Only how they show changes: `items` keeps its
 * order, so the agent's step numbers still point at the same steps.
 */
export function rankChecklistRows(list: Checklist, order: number[]): Checklist {
  const valid =
    order.length > 0 &&
    new Set(order).size === order.length &&
    order.every((i) => Number.isInteger(i) && i >= 0 && i < list.items.length);
  if (!valid) return list;
  const rank = new Map(order.map((index, place) => [index, place]));
  return {
    ...list,
    items: list.items.map((item, i) => {
      const place = rank.get(i);
      return place === undefined || item.rank === place
        ? item
        : { ...item, rank: place };
    }),
  };
}
