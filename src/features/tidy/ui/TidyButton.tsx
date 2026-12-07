import { Broom } from "../../../shared/ui/icons";

export function tidyButtonLabel(ready: number): string {
  return `Tidy sessions: ${ready} ready to close`;
}

/** The sidebar header's tidy button, with how many sessions said they can close. */
export function TidyButton({
  ready,
  onClick,
}: {
  ready: number;
  onClick: () => void;
}) {
  const label = tidyButtonLabel(ready);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      data-tidy-button=""
      data-tidy-ready={ready}
      onClick={onClick}
      className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-1 hover:bg-content/10 hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        ready > 0 ? "text-emerald-400" : "text-content/55"
      }`}
    >
      <Broom className="size-3.5" strokeWidth={1.75} />
      {ready > 0 ? (
        <span
          aria-hidden="true"
          className="text-[11px] font-medium leading-none tabular-nums"
        >
          {ready > 99 ? "99+" : ready}
        </span>
      ) : null}
    </button>
  );
}
