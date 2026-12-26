import type { Element, ElementContent, Root } from "hast";

export const TASK_PICKS_KEY = "monocode.taskPicks";

const MAX_TASK_PICK_BLOCKS = 200;

export type TaskPickState = "ticked" | "off";
export type TaskPicksMap = Readonly<Record<string, TaskPickState>>;

const EMPTY_PICKS: TaskPicksMap = Object.freeze({});

let storageFailed = false;
let lastRaw: string | null | undefined = undefined;
let cache = new Map<string, TaskPicksMap>();
const listeners = new Set<() => void>();

function sameBlockPicks(
  a: TaskPicksMap | undefined,
  b: TaskPicksMap,
): boolean {
  if (!a) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function parseStore(
  raw: string | null,
  previous: Map<string, TaskPicksMap>,
): Map<string, TaskPicksMap> {
  const next = new Map<string, TaskPicksMap>();
  if (!raw) return next;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Ignore malformed storage values and start from an empty map.
    return next;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return next;
  }
  for (const [blockId, entry] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const block: Record<string, TaskPickState> = {};
    let hasValid = false;
    for (const [key, value] of Object.entries(
      entry as Record<string, unknown>,
    )) {
      if (value === "ticked" || value === "off") {
        block[key] = value;
        hasValid = true;
      }
    }
    if (!hasValid) continue;
    const prev = previous.get(blockId);
    next.set(blockId, sameBlockPicks(prev, block) ? prev! : block);
  }
  return next;
}

function syncFromStorage(): void {
  if (storageFailed || typeof localStorage === "undefined") return;
  let raw: string | null;
  try {
    raw = localStorage.getItem(TASK_PICKS_KEY);
  } catch {
    // Storage reads can fail in restricted environments; stay in memory.
    storageFailed = true;
    return;
  }
  if (raw === lastRaw) return;
  lastRaw = raw;
  cache = parseStore(raw, cache);
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function onStorage(event: StorageEvent): void {
  if (storageFailed) return;
  if (event.key !== null && event.key !== TASK_PICKS_KEY) return;
  syncFromStorage();
  notify();
}

export function subscribeTaskPicks(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function blockPicks(blockId: string): TaskPicksMap {
  syncFromStorage();
  return cache.get(blockId) ?? EMPTY_PICKS;
}

export function pickKey(
  markdownBlock: number,
  occurrence: number,
  label: string,
): string {
  return `${markdownBlock}.${occurrence} ${label}`;
}

export function setTaskPick(
  blockId: string,
  key: string,
  ticked: boolean,
): void {
  syncFromStorage();
  const existing = cache.get(blockId) ?? EMPTY_PICKS;
  const nextBlock: TaskPicksMap = {
    ...existing,
    [key]: ticked ? "ticked" : "off",
  };
  cache.delete(blockId);
  cache.set(blockId, nextBlock);
  while (cache.size > MAX_TASK_PICK_BLOCKS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  if (!storageFailed && typeof localStorage !== "undefined") {
    const serialized = JSON.stringify(Object.fromEntries(cache));
    try {
      localStorage.setItem(TASK_PICKS_KEY, serialized);
      lastRaw = serialized;
    } catch {
      // Storage quota or permission errors keep picks in memory and stop reading back.
      storageFailed = true;
    }
  }
  notify();
}

/** Clear in-memory state and re-enable storage reads (for tests). */
export function resetTaskPicks(): void {
  cache = new Map();
  lastRaw = undefined;
  storageFailed = false;
}

function isCheckboxInput(node: ElementContent): boolean {
  return (
    node.type === "element" &&
    node.tagName === "input" &&
    node.properties?.type === "checkbox"
  );
}

function findTaskCheckbox(item: Element): Element | null {
  for (const child of item.children) {
    if (child.type !== "element") continue;
    if (isCheckboxInput(child)) return child;
    if (child.tagName === "p") {
      for (const grandchild of child.children) {
        if (grandchild.type === "element" && isCheckboxInput(grandchild)) {
          return grandchild;
        }
      }
    }
  }
  return null;
}

function ownItemText(nodes: ElementContent[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += node.value;
    } else if (
      node.type === "element" &&
      node.tagName !== "ul" &&
      node.tagName !== "ol"
    ) {
      out += ownItemText(node.children);
    }
  }
  return out;
}

function itemLabel(item: Element): string {
  return ownItemText(item.children).replace(/\s+/g, " ").trim();
}

/**
 * What a tick puts in the message box: the choice with the question it answers,
 * so "Leave it" still means something once it is out of the reply.
 */
export function pickText(label: string, question = ""): string {
  const choice = label.replace(/\s+\(recommended\)/i, "").trim() || label;
  const asked = question
    // The recap's own heading asks nothing, but "(Mac)" after it does.
    .replace(/^decisions? for you\b\s*(?:\(([^)]*)\))?\s*[:.]?\s*/i, (_, about) =>
      about ? `${about}: ` : "",
    )
    .replace(/[\s:.]+$/, "");
  if (!asked) return choice;
  return asked.endsWith("?") ? `${asked} ${choice}` : `${asked}: ${choice}`;
}

/**
 * Labels each GFM task list checkbox with its item's collapsed own text
 * (excluding nested lists), its zero-based occurrence count within this tree,
 * and the text a tick adds to the message box.
 */
export function rehypeTaskLabels() {
  return (tree: Root) => {
    const counts = new Map<string, number>();

    const walk = (parent: Root | Element, owner?: Element) => {
      for (const child of parent.children) {
        if (child.type !== "element") continue;
        if (child.tagName === "li") {
          const input = findTaskCheckbox(child);
          if (input) {
            const label = itemLabel(child);
            if (label) {
              const occurrence = counts.get(label) ?? 0;
              counts.set(label, occurrence + 1);
              input.properties ??= {};
              input.properties.dataTaskLabel = label;
              input.properties.dataTaskOccurrence = String(occurrence);
              input.properties.dataTaskPick = pickText(
                label,
                owner && itemLabel(owner),
              );
            }
          }
        }
        walk(child, child.tagName === "li" ? child : owner);
      }
    };

    walk(tree);
  };
}
