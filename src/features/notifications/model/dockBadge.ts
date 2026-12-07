import { invoke } from "@tauri-apps/api/core";

let lastCount = -1;

/**
 * Push the needs-you count (slot 5: the same count as the window title and
 * the sidebar) to the macOS Dock badge. `force` re-sends after the window
 * regains focus.
 */
export function syncDockBadge(count: number, force = false): void {
  if (count === lastCount && !force) return;
  lastCount = count;
  void invoke("set_dock_badge", { count }).catch(() => {});
}
