import { useRef, useState } from "react";
import { RotateCcw } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import type { Block } from "../model/session";
import { useTurnTools } from "./useSessionTurns";

export const REWIND_BUSY_REASON = "Wait for the agent to finish this turn";

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * The confirm step for a code rewind: what happens, Rewind / Cancel, and
 * the error when the rewind is refused.
 */
export function RewindCodeConfirm({
  busy,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = () => {
    if (running || busy) return;
    setRunning(true);
    setError(null);
    onConfirm().then(
      () => setRunning(false),
      (caught: unknown) => {
        setRunning(false);
        setError(message(caught));
      },
    );
  };
  return (
    <div data-rewind-confirm className="flex flex-col gap-3 p-3 font-sans">
      <p className="text-[12px] leading-snug text-content/80">
        Put the files back to how they were before this message? Later changes
        are saved, so you can undo.
      </p>
      {busy ? (
        <p className="text-[11px] text-content/50">{REWIND_BUSY_REASON}.</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[11px] text-red-400">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-1">
        <button
          type="button"
          onClick={onCancel}
          className="h-7 rounded-md px-2.5 text-[12px] text-content/60 hover:bg-content/8 hover:text-content"
        >
          Cancel
        </button>
        <button
          type="button"
          data-confirm
          disabled={busy || running}
          title={busy ? REWIND_BUSY_REASON : undefined}
          onClick={confirm}
          className="primary-action h-7 rounded-md px-3 text-[12px] font-medium disabled:opacity-50"
        >
          {running ? "Rewinding…" : "Rewind"}
        </button>
      </div>
    </div>
  );
}

/**
 * "Rewind code to here" in a user message's actions. Shown only for a
 * message whose turn has a before snapshot; disabled while the chat runs.
 */
export function RewindCodeAction({ block }: { block: Block }) {
  const tools = useTurnTools();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const turnId = block.checkpointTurnId;
  const onRewindCode = tools?.onRewindCode;
  if (!tools || !onRewindCode || !turnId || block.draft) return null;
  const turn = tools.turns?.get(turnId);
  if (!turn?.rewindable) return null;
  const busy = tools.busy;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        title={busy ? REWIND_BUSY_REASON : "Rewind code to here"}
        aria-label="Rewind code to here"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={busy}
        data-rewind-code={block.id}
        onClick={() => setOpen((value) => !value)}
        className="rounded-md p-1 text-content/40 outline-none hover:bg-content/8 hover:text-content/70 focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <RotateCcw className="size-3.5" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover
          anchor={trigger}
          side="bottom"
          align="end"
          gap={6}
          width={300}
          constrainHeight={false}
          role="dialog"
          aria-label="Rewind code to here"
          onDismiss={() => setOpen(false)}
        >
          <RewindCodeConfirm
            busy={busy}
            onCancel={() => setOpen(false)}
            onConfirm={async () => {
              await onRewindCode(block.id);
              setOpen(false);
            }}
          />
        </Popover>
      ) : null}
    </>
  );
}
