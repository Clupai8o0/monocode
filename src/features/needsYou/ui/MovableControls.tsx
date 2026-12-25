import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const LEAVE_EVENT = "movable-controls-leave";

/** Runs `onLeave` when the movable controls holding `element` leave their header. */
export function watchControlsLeave(
  element: HTMLElement,
  onLeave: () => void,
): () => void {
  const host = element.closest("[data-movable-controls]");
  host?.addEventListener(LEAVE_EVENT, onLeave);
  return () => host?.removeEventListener(LEAVE_EVENT, onLeave);
}

/**
 * One set of controls that several headers take turns showing. It stays
 * mounted while it moves, or while no header has room for it, so an open
 * panel or an Undo on offer survives a layout change.
 *
 * Call `mount` in one place that always renders, and put `slot` wherever it should show.
 */
export function useMovableControls(): {
  slot: ReactNode;
  mount: (controls: ReactNode) => ReactNode;
} {
  const [movable] = useState(() => {
    const host = document.createElement("div");
    host.dataset.movableControls = "";
    host.className = "flex shrink-0 items-center gap-1";
    return {
      slot: <ControlsSlot host={host} />,
      mount: (controls: ReactNode) => createPortal(controls, host),
    };
  });
  return movable;
}

function ControlsSlot({ host }: { host: HTMLElement }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    slot?.append(host);
    return () => {
      host.dispatchEvent(new Event(LEAVE_EVENT));
      // The next header may already have taken it.
      if (host.parentNode === slot) host.remove();
    };
  }, [host]);
  return <div ref={ref} className="contents" />;
}
