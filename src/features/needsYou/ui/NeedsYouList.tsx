import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Popover, type PopoverAnchor } from "../../../shared/ui/Popover";
import { formatNeedsWaited } from "./formatNeedsWaited";
import { NEEDS_LOOK, type NeedsLookKind } from "./needsLook";

export type NeedsListRow = {
  key: string;
  sessionId: string;
  title: string;
  projectName: string;
  kind: NeedsLookKind;
  since?: number;
  preview?: string;
};

type ContentProps = {
  rows: readonly NeedsListRow[];
  onOpen: (sessionId: string) => void;
  onClose: () => void;
  /** Clears the rows that need no answer; absent, the list has no Clear. */
  onClear?: () => void;
};

/** Rows Clear leaves: an agent is waiting on the answer. */
const KEPT_ON_CLEAR: ReadonlySet<NeedsLookKind> = new Set([
  "approval",
  "question",
]);

type Props = ContentProps & { anchor: PopoverAnchor };

const LIST_WIDTH = 300;

/** The needs-you list under the sidebar's bell: one row per waiting case. */
export function NeedsYouList({ anchor, rows, onOpen, onClose, onClear }: Props) {
  return (
    <Popover
      anchor={anchor}
      side="bottom"
      align="start"
      width={LIST_WIDTH}
      maxHeight={420}
      onDismiss={onClose}
      className="overflow-y-auto overscroll-none p-1"
    >
      <NeedsYouListContent
        rows={rows}
        onOpen={onOpen}
        onClose={onClose}
        onClear={onClear}
      />
    </Popover>
  );
}

/** The list itself, apart from the popover so it can render on its own. */
export function NeedsYouListContent({
  rows,
  onOpen,
  onClose,
  onClear,
}: ContentProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [, bumpNow] = useState(0);
  const now = Date.now();

  useEffect(() => {
    const timer = window.setInterval(() => bumpNow((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLButtonElement>("[data-needs-row]")
      ?.focus({ preventScroll: true });
  }, []);

  const open = (sessionId: string) => {
    onOpen(sessionId);
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(event.key) || !listRef.current) {
      return;
    }
    const buttons = [
      ...listRef.current.querySelectorAll<HTMLButtonElement>(
        "[data-needs-row]",
      ),
    ];
    if (buttons.length === 0) {
      return;
    }
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const last = buttons.length - 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : event.key === "ArrowDown"
            ? at < 0 || at === last
              ? 0
              : at + 1
            : at <= 0
              ? last
              : at - 1;
    buttons[next].focus();
  };

  return (
    <div
      ref={listRef}
      role="menu"
      aria-label="Needs you"
      data-needs-you-list=""
      onKeyDown={onKeyDown}
      className="flex flex-col gap-0.5"
    >
      {onClear && rows.some((row) => !KEPT_ON_CLEAR.has(row.kind)) ? (
        <div className="flex justify-end px-1">
          <button
            type="button"
            data-needs-clear=""
            title="Clear finished, failed and paused rows. Requests waiting on your answer stay."
            onClick={onClear}
            className="rounded px-1.5 py-0.5 text-[11px] text-content/55 hover:bg-content/5 hover:text-content/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Clear
          </button>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <p className="px-2.5 py-3 text-[12px] text-content/50">
          Nothing needs you.
        </p>
      ) : (
        rows.map((row) => {
          const look = NEEDS_LOOK[row.kind];
          return (
            <button
              key={row.key}
              type="button"
              role="menuitem"
              data-needs-row={row.kind}
              onClick={() => open(row.sessionId)}
              className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-content/5 focus-visible:bg-content/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <look.Icon
                className={`mt-0.5 size-3.5 shrink-0 ${look.className}`}
                strokeWidth={1.75}
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-[13px] leading-snug text-content/90">
                    {row.title}
                  </span>
                  {row.since !== undefined ? (
                    <span className="shrink-0 text-[11px] tabular-nums text-content/45">
                      {formatNeedsWaited(now, row.since)}
                    </span>
                  ) : null}
                </span>
                {row.preview ? (
                  <span className="truncate text-[11px] leading-snug text-content/55">
                    {row.preview}
                  </span>
                ) : null}
                <span className="flex min-w-0 items-center gap-1.5 text-[11px] leading-snug">
                  <span className="truncate text-content/50">
                    {row.projectName}
                  </span>
                  <span className={`shrink-0 ${look.className}`}>
                    {look.label}
                  </span>
                </span>
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}
