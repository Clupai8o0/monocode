import { CornerDownRight } from "../../../shared/ui/icons";
import type { HandedOffLink } from "../model/session";

const BUTTON =
  "flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-content/10 hover:text-content";

const REASON: Record<HandedOffLink["reason"], string> = {
  limit: "usage limit",
  long: "long thread",
  switch: "",
};

/** Composer-top strip linking a chat to the session its work moved to or from. */
export function HandedOffNotice({
  link,
  direction,
  onOpen,
}: {
  link: HandedOffLink;
  direction: "to" | "from";
  onOpen?: () => void;
}) {
  const lead =
    link.reason === "switch"
      ? direction === "to"
        ? "Continued in"
        : "Continued from"
      : direction === "to"
        ? "Work moved to"
        : "Continues from";
  return (
    <div
      className="px-2 text-content/55"
      role="status"
      data-handed-off-to={direction === "to" ? "" : undefined}
      data-handed-off-from={direction === "from" ? "" : undefined}
    >
      <div className="relative z-0 flex h-8 items-center gap-2 rounded-t-[10px] border border-b-0 border-content/10 bg-content/5 px-2 text-[12px]">
        <CornerDownRight className="size-3.5 shrink-0 text-content/55" />
        <span className="min-w-0 truncate text-content/85">
          {`${lead} “${link.title}”`}
        </span>
        <span className="min-w-0 flex-1 truncate">{REASON[link.reason]}</span>
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className={BUTTON}
            data-handed-off-open
          >
            Open
          </button>
        ) : null}
      </div>
    </div>
  );
}
