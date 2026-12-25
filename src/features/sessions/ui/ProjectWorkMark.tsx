import { Check } from "../../../shared/ui/icons";
import type { ProjectWork } from "../model/projectWork";
import { TerminalSpinner } from "./TerminalSpinner";

/** The spinner and check a chat row shows, summed up for its project. */
export function ProjectWorkMark({ work, busy }: { work: ProjectWork; busy: boolean }) {
  // A chat waiting on the user still counts as busy; the needs badge speaks
  // for it, so `busy` only stands in while the project has published nothing.
  const working =
    work.working > 0 || work.hidden > 0 || (busy && !work.chats.length);
  if (!working && !work.done) return null;
  // A chat that finished shows beside the ones still working, so a project
  // with several chats does not hide the one that is ready.
  return (
    <>
      {working && (
        <span
          aria-hidden
          data-project-working={Math.max(work.working, 1)}
          className="shrink-0 inline-flex items-center gap-0.5"
        >
          <TerminalSpinner className="inline-block w-3.5 select-none text-center text-[11px] leading-none text-accent" />
          {work.working > 1 && (
            <span className="text-[10px] tabular-nums leading-none text-content/60">
              {work.working}
            </span>
          )}
        </span>
      )}
      {work.done > 0 && (
        <span
          aria-hidden
          data-project-done={work.done}
          className="shrink-0 inline-flex items-center gap-0.5"
        >
          <span className="grid size-4 place-items-center motion-safe:animate-[popover-open_150ms_ease-out]">
            <Check className="size-3.5 text-emerald-400" strokeWidth={2.25} aria-hidden />
          </span>
          {work.done > 1 && (
            <span className="text-[10px] tabular-nums leading-none text-content/60">
              {work.done}
            </span>
          )}
        </span>
      )}
    </>
  );
}
