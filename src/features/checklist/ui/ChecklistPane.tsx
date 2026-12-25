import { useEffect, useRef, useSyncExternalStore } from "react";
import { ChevronRight, ListEnd } from "../../../shared/ui/icons";
import {
  loadChecklistCollapsed,
  saveChecklistCollapsed,
  subscribeChecklistCollapsed,
} from "../model/collapsed";
import type { Checklist } from "../model/types";

type Props = {
  checklist?: Checklist;
  onToggle: (index0: number) => void;
};

export function ChecklistPane({ checklist, onToggle }: Props) {
  const collapsed = useSyncExternalStore(
    subscribeChecklistCollapsed,
    loadChecklistCollapsed,
    () => false,
  );
  // Folding swaps one button for another; keep the keyboard on the new one.
  const foldButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    foldButton.current?.focus();
  }, [collapsed]);

  if (!checklist?.items.length) return null;

  const doneCount = checklist.items.filter((item) => item.done).length;
  const fold = (next: boolean) => {
    refocus.current = true;
    saveChecklistCollapsed(next);
  };

  if (collapsed) {
    return (
      <aside
        data-checklist-pane
        data-collapsed=""
        className="@max-lg:hidden flex w-10 shrink-0 flex-col items-center py-2 font-sans"
      >
        <button
          ref={foldButton}
          type="button"
          data-checklist-fold
          aria-expanded={false}
          aria-label={`Show checklist, ${doneCount} of ${checklist.items.length} done`}
          title={checklist.title}
          onClick={() => fold(false)}
          className="flex w-8 flex-col items-center gap-1 rounded-md py-1.5 text-content/50 outline-none hover:bg-content/8 hover:text-content/85 focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ListEnd className="size-4" strokeWidth={1.75} />
          <span className="text-[10.5px] font-medium tabular-nums">
            {doneCount}/{checklist.items.length}
          </span>
        </button>
      </aside>
    );
  }

  return (
    <aside
      data-checklist-pane
      className="@max-lg:hidden flex w-64 shrink-0 flex-col gap-2 overflow-y-auto overscroll-none px-3 py-3 font-sans text-[12.5px]"
    >
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold leading-snug text-content">
            {checklist.title}
          </h2>
          <p className="mt-0.5 text-[11.5px] text-content/50">
            {doneCount} of {checklist.items.length} done
          </p>
        </div>
        <button
          ref={foldButton}
          type="button"
          data-checklist-fold
          aria-expanded={true}
          aria-label="Hide checklist"
          title="Hide checklist"
          onClick={() => fold(true)}
          className="-mr-1 -mt-0.5 grid size-6 shrink-0 place-items-center rounded-md text-content/40 outline-none hover:bg-content/8 hover:text-content/85 focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ChevronRight className="size-3.5" strokeWidth={2} />
        </button>
      </div>
      <ul className="flex flex-col gap-2">
        {checklist.items.map((item, index) => (
          <li
            key={index}
            data-checklist-item
            {...(item.done ? { "data-done": "" } : {})}
            className="flex items-start gap-2"
          >
            <input
              type="checkbox"
              className="mt-0.5 size-3.5 shrink-0 rounded border-content/25 accent-accent"
              checked={item.done}
              onChange={() => onToggle(index)}
              aria-label={item.text}
            />
            <button
              type="button"
              onClick={() => onToggle(index)}
              className={`min-w-0 flex-1 text-left leading-snug focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                item.done
                  ? "text-content/50 line-through decoration-content/35"
                  : "text-content/85"
              }`}
            >
              {item.text}
              {item.who ? (
                <span className="ml-1.5 text-[10.5px] font-medium text-content/40">
                  {item.who}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
