import { lazy, Suspense, useState } from "react";
import { FileDiff } from "../../../shared/ui/icons";
import { formatInteger } from "../../../shared/lib/numbers";
import type { Block } from "../model/session";
import type { TurnSummary } from "../model/turnHistory";
import { useTurnTools } from "./useSessionTurns";

const TurnDiffDialog = lazy(async () => {
  const module = await import("./TurnDiffDialog");
  return { default: module.TurnDiffDialog };
});

/** Each checkpoint turn the user messages in a transcript turn started. */
export function turnCheckpointIds(blocks: readonly Block[]): string[] {
  const ids: string[] = [];
  for (const block of blocks) {
    const id = block.role === "user" ? block.checkpointTurnId : undefined;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** "3 files" for one finished turn's chip. */
export function turnChangesLabel(turn: Pick<TurnSummary, "files">): string {
  return `${formatInteger(turn.files)} ${turn.files === 1 ? "file" : "files"}`;
}

/**
 * Slot 3: what one finished turn changed in the worktree, shell edits
 * included. Sits at the end of the turn; a click opens that turn's diff.
 */
export function TurnChangesChip({ turnId }: { turnId: string }) {
  const tools = useTurnTools();
  const [open, setOpen] = useState(false);
  const turn = tools?.turns?.get(turnId);
  if (!tools || !turn || turn.active || turn.files === 0) return null;
  return (
    <div data-turn-changes={turnId} className="px-4 pt-0.5 pb-1 font-sans">
      <button
        type="button"
        title="Show what this turn changed"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-content/50 hover:bg-content/8 hover:text-content/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <FileDiff className="size-3.5" strokeWidth={1.75} />
        <span data-turn-changes-files>{turnChangesLabel(turn)}</span>
        <span className="flex gap-1.5 font-semibold tabular-nums">
          <span className="text-diff-add-fg">
            +{formatInteger(turn.additions)}
          </span>
          <span className="text-diff-del-fg">
            −{formatInteger(turn.deletions)}
          </span>
        </span>
      </button>
      {open ? (
        <Suspense fallback={null}>
          <TurnDiffDialog
            sessionId={tools.sessionId}
            turnId={turnId}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
