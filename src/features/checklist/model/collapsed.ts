/**
 * Whether the checklist pane is folded down to its narrow strip. One setting
 * for the whole app, so every open chat folds and opens together, and it is
 * remembered across restarts.
 */
const COLLAPSED_KEY = "monocode.checklistCollapsed";

const listeners = new Set<() => void>();

/** Kept in memory too, so folding still works when storage is blocked. */
let collapsed: boolean | undefined;

export function loadChecklistCollapsed(): boolean {
  if (collapsed === undefined) {
    try {
      collapsed = localStorage.getItem(COLLAPSED_KEY) === "1";
    } catch {
      collapsed = false;
    }
  }
  return collapsed;
}

export function saveChecklistCollapsed(next: boolean): void {
  if (loadChecklistCollapsed() === next) return;
  collapsed = next;
  try {
    localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
  } catch {
    // Storage blocked: the pane just won't remember across restarts.
  }
  for (const listener of [...listeners]) listener();
}

/** Another window folded or opened the pane: follow it. */
function onStorage(event: StorageEvent): void {
  // A null key means storage was cleared.
  if (event.key !== null && event.key !== COLLAPSED_KEY) return;
  let next: boolean;
  try {
    next = localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return;
  }
  if (next === collapsed) return;
  collapsed = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeChecklistCollapsed(onChange: () => void): () => void {
  if (!listeners.size && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (!listeners.size && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

/** Tests only: forget the value in memory so the next load reads storage. */
export function resetChecklistCollapsedForTest(): void {
  collapsed = undefined;
}
