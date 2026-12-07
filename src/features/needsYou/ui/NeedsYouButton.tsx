import type { MouseEvent } from "react";
import { Bell } from "../../../shared/ui/icons";

type Props = {
  count: number;
  doneCount: number;
  open: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
};

/** The pill's text: the count, capped so it stays one small chip. */
export function needsCountText(count: number): string {
  return count > 9 ? "9+" : String(count);
}

export function needsButtonLabel(count: number, doneCount: number): string {
  const waiting = count > 0 ? String(count) : "nothing waiting";
  const done = doneCount > 0 ? `, ${doneCount} done` : "";
  return `Needs you: ${waiting}${done}`;
}

/** The sidebar header's bell: amber count when something waits, else a done dot. */
export function NeedsYouButton({ count, doneCount, open, onClick }: Props) {
  const label = needsButtonLabel(count, doneCount);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-needs-you-button=""
      data-needs-count={count}
      onClick={onClick}
      className={`relative grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        open
          ? "bg-content/10 text-content"
          : count > 0
            ? "text-amber-400"
            : "text-content/55"
      }`}
    >
      <Bell className="size-3.5" strokeWidth={1.75} />
      {count > 0 ? (
        <span
          aria-hidden="true"
          data-needs-pill=""
          className="absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-amber-400 px-1 text-[9px] font-semibold leading-none tabular-nums text-black"
        >
          {needsCountText(count)}
        </span>
      ) : doneCount > 0 ? (
        <span
          aria-hidden="true"
          data-needs-done-dot=""
          className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-emerald-400"
        />
      ) : null}
    </button>
  );
}
