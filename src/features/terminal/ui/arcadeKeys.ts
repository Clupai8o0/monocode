import type { GridArcade } from "../arcade/gridArcade";

const HEADING: Record<string, { x: number; y: number }> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  w: { x: 0, y: -1 },
  a: { x: -1, y: 0 },
  s: { x: 0, y: 1 },
  d: { x: 1, y: 0 },
};

/** Bind only while playing. A key held through a lazy import still counts. */
export function listenForArcadeKeys(root: HTMLElement) {
  let arcade: GridArcade | undefined;
  const held = new Map<string, { x: number; y: number }>();

  function press(key: string, heading: { x: number; y: number }) {
    if (key === " ") {
      arcade?.action?.();
    } else {
      arcade?.steer(heading.x, heading.y, key);
    }
  }

  function down(event: KeyboardEvent) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
      event.isComposing || !root.contains(document.activeElement)) {
      return;
    }
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const heading = key === " " ? HEADING.ArrowUp : HEADING[key];
    if (!heading) return;
    event.preventDefault();
    event.stopPropagation();
    // A press that started in another pane (or before blur) isn't ours.
    if (event.repeat && (key === " " || !held.has(key))) return;
    held.set(key, heading);
    press(key, heading);
  }

  function up(event: KeyboardEvent) {
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const heading = held.get(key);
    if (!heading) return;
    held.delete(key);
    event.preventDefault();
    event.stopPropagation();
    arcade?.steerEnd?.(heading.x, heading.y, key);
  }

  function release() {
    for (const [key, { x, y }] of held) {
      arcade?.steerEnd?.(x, y, key);
    }
    held.clear();
  }

  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  window.addEventListener("blur", release);
  root.addEventListener("focusout", release);
  return {
    connect(board: GridArcade) {
      arcade = board;
      for (const [key, heading] of held) {
        press(key, heading);
      }
    },
    dispose() {
      release();
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", release);
      root.removeEventListener("focusout", release);
    },
  };
}
