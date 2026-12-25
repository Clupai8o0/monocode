/**
 * Whether the checklist pane is folded down to its narrow strip. One setting
 * for the whole app, so every open chat folds and opens together, and it is
 * remembered across restarts.
 */
const COLLAPSED_KEY = "monocode.checklistCollapsed";

const listeners = new Set<() => void>();

/** Kept in memory too, so folding still works when storage is blocked. */
let collapsed: boolean | undefined;

/** False while the last fold could not be saved: memory is then the truth. */
let saved = true;

/** What storage held when that save failed; `undefined` when unreadable. */
let heldWhenUnsaved: string | null | undefined;

function stored(): string | null | undefined {
  try {
    return localStorage.getItem(COLLAPSED_KEY);
  } catch {
    return undefined;
  }
}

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
    saved = true;
  } catch {
    // Storage blocked: the pane just won't remember across restarts.
    saved = false;
    heldWhenUnsaved = stored();
  }
  for (const listener of [...listeners]) listener();
}

/** Reads what is saved; true when that changed the value held in memory. */
function readSaved(): boolean {
  let next: boolean;
  try {
    next = localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
  saved = true;
  if (next === collapsed) return false;
  collapsed = next;
  return true;
}

/** Another window folded or opened the pane: follow it. */
function onStorage(event: StorageEvent): void {
  // A null key means storage was cleared.
  if (event.key !== null && event.key !== COLLAPSED_KEY) return;
  if (readSaved()) for (const listener of [...listeners]) listener();
}

export function subscribeChecklistCollapsed(onChange: () => void): () => void {
  if (!listeners.size && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
    // Nothing was listening, so a fold made in another window meanwhile was
    // missed: catch up. React reads the value again right after subscribing.
    // An unsaved fold stays, unless another window has saved one since.
    // What storage held could not be read then: nothing to compare, keep it.
    const savedSince =
      heldWhenUnsaved !== undefined && stored() !== heldWhenUnsaved;
    if (collapsed !== undefined && (saved || savedSince)) readSaved();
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
  saved = true;
  heldWhenUnsaved = undefined;
}
