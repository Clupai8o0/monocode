import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "../../../shared/ui/icons";
import { useReadyItems } from "../model/readyList";
import { ReadyList } from "./ReadyList";

type Props = {
  sessionId: string;
  project: string;
  onOpenProjectHome?: () => void;
};

// A chat's card shows what that chat suggested, naming the destination when
// it differs from this chat's project.
export function ReadyCard({ sessionId, project, onOpenProjectHome }: Props) {
  const items = useReadyItems(undefined, sessionId);
  const unstarted = items.filter((item) => !item.startedAt);
  const [open, setOpen] = useState(unstarted.length > 0);

  useEffect(() => {
    if (unstarted.length > 0) setOpen(true);
  }, [unstarted.length]);

  if (items.length === 0) return null;

  return (
    <div
      data-ready-card
      className="rounded-lg border border-content/10 bg-content/[0.03] px-3 py-2.5 font-sans text-[12.5px]"
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 flex-1 items-baseline gap-1.5 rounded px-0.5 py-0.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          aria-expanded={open}
        >
          <span className="shrink-0 text-[11px] font-medium text-content/45">
            Ready to start
          </span>
          {unstarted.length > 0 ? (
            <span className="text-[11px] font-medium text-content/55">
              {unstarted.length} ready
            </span>
          ) : null}
          <span className="ml-auto shrink-0 text-content/45">
            {open ? (
              <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden />
            )}
          </span>
        </button>
        {onOpenProjectHome ? (
          <button
            type="button"
            onClick={onOpenProjectHome}
            className="shrink-0 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            Open project home
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="mt-2">
          <ReadyList
            items={items}
            homeProject={project}
            onOpenSession={(id) => {
              window.dispatchEvent(
                new CustomEvent("monocode:open-session", {
                  detail: { sessionId: id },
                }),
              );
            }}
          />
        </div>
      ) : null}
    </div>
  );
}