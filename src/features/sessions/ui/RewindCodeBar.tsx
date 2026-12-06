import { useState } from "react";
import { RotateCcw, X } from "../../../shared/ui/icons";
import type { CodeRewind } from "../model/session";

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** "Code rewound to before message 2 · 3 files". */
export function rewindBarLabel(rewind: CodeRewind): string {
  return `Code rewound to before message ${rewind.messageNumber} · ${rewind.files} ${
    rewind.files === 1 ? "file" : "files"
  }`;
}

/**
 * Slot 3: above the composer while a code rewind can still be undone.
 * Undo puts the files (and the branch) back as they were before the rewind.
 */
export function RewindCodeBar({
  rewind,
  busy = false,
  onUndo,
  onDismiss,
}: {
  rewind?: CodeRewind;
  busy?: boolean;
  onUndo?: () => Promise<void> | void;
  onDismiss?: () => void;
}) {
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!rewind) return null;

  const undo = () => {
    if (!onUndo || undoing || busy) return;
    setUndoing(true);
    setError(null);
    Promise.resolve()
      .then(onUndo)
      .then(
        () => setUndoing(false),
        (caught: unknown) => {
          setUndoing(false);
          setError(message(caught));
        },
      );
  };

  return (
    <section
      aria-label="Code rewound"
      data-rewind-bar
      className="px-2 pb-1.5 font-sans text-content/55"
    >
      <div className="rounded-[10px] border border-content/10 bg-content/3 px-2.5 py-1">
        <div className="flex min-h-7 items-center gap-2.5 text-[12px]">
          <RotateCcw
            aria-hidden
            className="size-3.5 shrink-0 text-content/35"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate text-content/75">
            {rewindBarLabel(rewind)}
          </span>
          {onUndo ? (
            <button
              type="button"
              data-undo
              disabled={busy || undoing}
              title={
                busy
                  ? "Wait for the agent to finish this turn"
                  : "Put the files back as they were before the rewind"
              }
              onClick={undo}
              className="flex h-6 shrink-0 items-center rounded-md px-2 text-content/60 hover:bg-content/8 hover:text-content/90 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
            >
              {undoing ? "Undoing…" : "Undo"}
            </button>
          ) : null}
          {onDismiss ? (
            <button
              type="button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={onDismiss}
              className="grid size-6 shrink-0 place-items-center rounded-md text-content/40 hover:bg-content/8 hover:text-content/80"
            >
              <X className="size-3" strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="pb-1 text-[11px] text-red-400">
            Couldn’t undo the rewind: {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
