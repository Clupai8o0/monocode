import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useAnimatedReorder } from "../../../shared/hooks/useAnimatedReorder";
import { moveItem } from "../../../shared/lib/reorder";
import { ChevronRight, GripVertical, ListEnd } from "../../../shared/ui/icons";
import {
  checklistView,
  type ChecklistGroup,
  type ChecklistOwner,
} from "../model/checklist";
import {
  loadChecklistCollapsed,
  saveChecklistCollapsed,
  subscribeChecklistCollapsed,
} from "../model/collapsed";
import type { Checklist, ChecklistItem } from "../model/types";

type Props = {
  checklist?: Checklist;
  onToggle: (index0: number) => void;
  /**
   * The user moved the steps under one heading into this order (0-based
   * places in the checklist, first to last). Left out: steps cannot be moved.
   */
  onReorder?: (order: number[]) => void;
};

const OWNER_LABEL: Record<ChecklistOwner, string> = {
  you: "Yours",
  agent: "Agent's",
};

/** `who` values the "Yours" heading already says. */
const YOU_NAMES = new Set(["you", "me", "user"]);

/** The owner tag beside a step, or nothing when a heading already says it. */
function whoTag(
  item: ChecklistItem,
  owner: ChecklistOwner,
  split: boolean,
): string | undefined {
  if (!item.who) return undefined;
  if (!split) return item.who;
  if (owner === "agent") return undefined;
  return YOU_NAMES.has(item.who.trim().toLowerCase()) ? undefined : item.who;
}

export function ChecklistPane({ checklist, onToggle, onReorder }: Props) {
  const view = useMemo(
    () => (checklist ? checklistView(checklist) : undefined),
    [checklist],
  );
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

  if (!checklist?.items.length || !view) return null;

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
      {view.owners.map((section) => (
        <section
          key={section.owner}
          data-checklist-owner={section.owner}
          className={`flex flex-col gap-2.5 ${view.split ? "mt-2" : ""}`}
        >
          {view.split ? (
            <h3 className="flex items-baseline gap-1.5 text-[12px] font-semibold text-content/80">
              {OWNER_LABEL[section.owner]}
              <span className="text-[11px] font-normal tabular-nums text-content/40">
                {section.done}/{section.total}
              </span>
            </h3>
          ) : null}
          {section.groups.map((group) => (
            <ChecklistGroupRows
              key={group.name}
              group={group}
              owner={section.owner}
              split={view.split}
              onToggle={onToggle}
              onReorder={onReorder}
            />
          ))}
        </section>
      ))}
    </aside>
  );
}

type GroupProps = {
  group: ChecklistGroup;
  owner: ChecklistOwner;
  split: boolean;
  onToggle: (index0: number) => void;
  onReorder?: (order: number[]) => void;
};

/** The steps under one heading; they can be dragged among themselves. */
function ChecklistGroupRows({
  group,
  owner,
  split,
  onToggle,
  onReorder,
}: GroupProps) {
  const { rows } = group;
  const movable = !!onReorder && rows.length > 1;
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const sortable = useAnimatedReorder(
    keys,
    (next) => {
      const byKey = new Map(rows.map((row) => [row.key, row.index]));
      onReorder?.(next.flatMap((key) => byKey.get(key) ?? []));
    },
    "y",
  );
  // A step moved with the keyboard keeps the keyboard, so it can go further.
  const stepButtons = useRef(new Map<string, HTMLButtonElement>());
  const refocusKey = useRef<string | null>(null);
  useEffect(() => {
    if (refocusKey.current === null) return;
    stepButtons.current.get(refocusKey.current)?.focus();
    refocusKey.current = null;
  }, [keys]);
  const nudge = (at: number, by: -1 | 1) => {
    const to = at + by;
    if (!movable || to < 0 || to >= rows.length) return;
    refocusKey.current = rows[at].key;
    onReorder?.(
      moveItem(
        rows.map((row) => row.index),
        at,
        to,
      ),
    );
  };

  return (
    <div
      data-checklist-group={group.name}
      className="flex flex-col gap-1.5"
    >
      {group.name ? (
        <h4 className="text-[11.5px] font-medium leading-snug text-content/50">
          {group.name}
        </h4>
      ) : null}
      <ul
        aria-label={group.name || undefined}
        className="flex flex-col gap-2"
      >
        {rows.map((row, at) => {
          const { item, index, key } = row;
          const who = whoTag(item, owner, split);
          return (
            <li
              key={key}
              ref={(node) => sortable.setItemRef(key, node)}
              data-checklist-item
              {...(item.done ? { "data-done": "" } : {})}
              className={`reorder-item group/step flex items-start gap-2 ${
                movable ? "touch-none" : ""
              }`}
              onPointerDown={(event) => {
                if (!movable) return;
                if ((event.target as HTMLElement).closest("[data-no-drag]"))
                  return;
                sortable.onItemPointerDown(key, event);
              }}
            >
              <input
                type="checkbox"
                data-no-drag
                className="mt-0.5 size-3.5 shrink-0 rounded border-content/25 accent-accent"
                checked={item.done}
                onChange={() => onToggle(index)}
                aria-label={item.text}
              />
              <button
                type="button"
                ref={(node) => {
                  if (node) stepButtons.current.set(key, node);
                  else stepButtons.current.delete(key);
                }}
                aria-keyshortcuts={movable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                onClick={() => {
                  // The click that ends a drag is not a tick.
                  if (sortable.consumeClick()) return;
                  onToggle(index);
                }}
                onKeyDown={(event) => {
                  if (!event.altKey || event.metaKey || event.ctrlKey) return;
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                    return;
                  event.preventDefault();
                  nudge(at, event.key === "ArrowUp" ? -1 : 1);
                }}
                className={`min-w-0 flex-1 text-left leading-snug focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  item.done
                    ? "text-content/50 line-through decoration-content/35"
                    : "text-content/85"
                }`}
              >
                {item.text}
                {who ? (
                  <span className="ml-1.5 text-[10.5px] font-medium text-content/40">
                    {who}
                  </span>
                ) : null}
              </button>
              {movable ? (
                <GripVertical
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-content/30 opacity-0 group-hover/step:opacity-100 group-data-[dragging]/step:opacity-100"
                  strokeWidth={1.75}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
