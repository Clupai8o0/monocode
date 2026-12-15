import { useSyncExternalStore } from "react";

/**
 * Slot 13: which project's home is open, if any. The project menu and a
 * chat's Ready card open it; one host in the window shows it.
 */
let open: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function openProjectHome(project: string): void {
  open = project;
  emit();
}

export function closeProjectHome(): void {
  if (open === null) return;
  open = null;
  emit();
}

export function useOpenProjectHome(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
}
