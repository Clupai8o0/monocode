import { memo, useEffect, useMemo, useState } from "react";
import { projectName } from "../../../shared/lib/paths";
import {
  sessionDisplayTitle,
  type Session,
} from "../../sessions/model/session";
import { toolCallLabel } from "../../sessions/model/transcriptActivity";
import type { NeedsItem } from "../model/needsYou";
import { watchControlsMove } from "./MovableControls";
import { NeedsYouButton } from "./NeedsYouButton";
import { NeedsYouList, type NeedsListRow } from "./NeedsYouList";

type Props = {
  items: readonly NeedsItem[];
  /** Distinct sessions in `items`. */
  count: number;
  /** Finished turns not looked at yet (quieter; listed after the needs). */
  doneIds: ReadonlySet<string>;
  /** Reads a session at open time (stable, so streaming never re-renders). */
  lookup: (sessionId: string) => Session | undefined;
  onOpenSession: (sessionId: string) => void;
  /** Clears the done marks and every case that needs no answer. */
  onClear?: () => void;
};

function needsRowSince(session: Session, item: NeedsItem): number | undefined {
  if (item.kind === "approval" && item.requestId !== undefined) {
    for (const block of session.blocks) {
      if (
        block.approval?.requestId === item.requestId &&
        !block.approval.decided
      ) {
        return block.sentAt ?? block.startedAt;
      }
    }
  }
  // A question carries no time of its own; the last block's time could be
  // long before it was asked, so show no wait rather than a wrong one.
  return undefined;
}

function needsRowPreview(
  session: Session,
  item: NeedsItem,
): string | undefined {
  if (item.kind === "question") {
    const question = session.pendingQuestion;
    if (!question || question.requestId !== item.requestId) return undefined;
    return question.title || question.questions[0]?.prompt || undefined;
  }
  if (item.kind !== "approval") return undefined;
  const block = session.blocks.find(
    (entry) =>
      entry.approval?.requestId === item.requestId && !entry.approval?.decided,
  );
  return block ? toolCallLabel(block, session.cwd) : undefined;
}

/** Slot 5: the top strip's bell and its list of what waits on the user. */
export const NeedsYouControl = memo(function NeedsYouControl({
  items,
  count,
  doneIds,
  lookup,
  onOpenSession,
  onClear,
}: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  // The list hangs off the bell, so it closes when the bell changes place.
  useEffect(
    () =>
      anchor ? watchControlsMove(anchor, () => setAnchor(null)) : undefined,
    [anchor],
  );
  const rows = useMemo(() => {
    if (!open) return [];
    const out: NeedsListRow[] = [];
    const listed = new Set<string>();
    for (const item of items) {
      // One row per session: its most urgent case (items come sorted).
      if (listed.has(item.sessionId)) continue;
      const session = lookup(item.sessionId);
      if (!session) continue;
      listed.add(item.sessionId);
      out.push({
        key: item.key,
        sessionId: item.sessionId,
        title: sessionDisplayTitle(session.title, session.harness),
        projectName: projectName(session.cwd),
        kind: item.kind,
        since: needsRowSince(session, item),
        preview: needsRowPreview(session, item),
      });
    }
    for (const id of doneIds) {
      const session = lookup(id);
      if (!session || listed.has(id) || session.ephemeral) continue;
      out.push({
        key: `${id}|done`,
        sessionId: id,
        title: sessionDisplayTitle(session.title, session.harness),
        projectName: projectName(session.cwd),
        kind: "done",
      });
    }
    return out;
  }, [open, items, doneIds, lookup]);

  return (
    <>
      <NeedsYouButton
        count={count}
        doneCount={doneIds.size}
        open={open}
        onClick={(event) => {
          const target = event.currentTarget;
          setAnchor((current) => (current ? null : target));
        }}
      />
      {anchor ? (
        <NeedsYouList
          anchor={anchor}
          rows={rows}
          onOpen={onOpenSession}
          onClose={() => setAnchor(null)}
          onClear={onClear}
        />
      ) : null}
    </>
  );
});
