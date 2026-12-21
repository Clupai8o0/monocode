import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { readElsewhere } from "../data/elsewhereApi";
import { agentLabel, prependTurns } from "../model/elsewhere";
import type { ElsewhereSession, TranscriptPage, Turn } from "../model/types";
import { elsewhereProjects } from "../model/useElsewhere";

type Props = {
  row: ElsewhereSession;
  ownSessionIds: readonly string[];
  onClose: () => void;
};

const turnStyle: Record<Turn["role"], string> = {
  user: "ml-auto max-w-[85%] w-fit whitespace-pre-wrap rounded-xl bg-content/5 px-3 py-2",
  assistant: "whitespace-pre-wrap text-content/90",
  tool: "truncate text-[12px] text-content/50",
};

export function ElsewhereTranscript({ row, ownSessionIds, onClose }: Props) {
  const [page, setPage] = useState<TranscriptPage>();
  const [request, setRequest] = useState<{ before?: number } | null>(
    row.hasTranscript || row.handoffPath ? {} : null,
  );
  const [failed, setFailed] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const handoff = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ turn: HTMLElement; top: number } | null>(null);
  const read = useEffectEvent((before?: number) =>
    readElsewhere(elsewhereProjects(row.projectId), row.projectId, row.id, before, 60, ownSessionIds),
  );

  useEffect(() => {
    if (!request) return;
    let disposed = false;
    async function load(before?: number) {
      try {
        const next = await read(before);
        if (disposed) return;
        if (before != null) {
          // Keys count from the end, so this same DOM node survives the prepend.
          const turn = scroller.current?.querySelector<HTMLElement>("[data-elsewhere-turn]");
          if (turn) anchor.current = { turn, top: turn.offsetTop };
        }
        setPage((current) => {
          if (!current) return next;
          return {
            ...next,
            turns: prependTurns(next.turns, current.turns),
            handoff: current.handoff,
            truncated: current.truncated || next.truncated,
            before: next.before === before ? undefined : next.before,
          };
        });
        setFailed(false);
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        if (!disposed) setRequest(null);
      }
    }
    void Promise.resolve().then(() => {
      if (!disposed) return load(request.before);
    });
    return () => { disposed = true; };
  }, [request]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !page) return;
    if (anchor.current) {
      // Older turns go below the handoff, so only shift a reader in the turns.
      const handoffBottom = handoff.current?.getBoundingClientRect().bottom;
      if (handoffBottom == null || handoffBottom < el.getBoundingClientRect().top) {
        const { turn, top } = anchor.current;
        el.scrollTop += turn.offsetTop - top;
      }
      anchor.current = null;
    } else if (!page.handoff) {
      el.scrollTop = el.scrollHeight;
    }
  }, [page]);

  function loadOlder() {
    if (!request && page?.before != null) {
      setRequest({ before: page.before });
    }
  }

  const empty = !row.hasTranscript || (page && !page.turns.length && page.before == null);
  return (
    <Modal
      size="lg"
      title={row.name || "Untitled"}
      description={`${agentLabel(row)} · ${row.cwd}`}
      onClose={onClose}
      className="h-[min(720px,calc(100dvh-80px))] [overflow-wrap:anywhere]"
    >
      <div
        ref={scroller}
        data-elsewhere-transcript=""
        data-elsewhere-transcript-scroll=""
        data-elsewhere-page-ms={page?.tookMs}
        data-elsewhere-over-budget={(page && page.tookMs >= 300) || undefined}
        aria-busy={!!request}
        onScroll={(event) => {
          if (event.currentTarget.scrollTop <= 0) loadOlder();
        }}
        className="h-full select-text space-y-3 overflow-y-auto overscroll-contain px-4 py-4 text-[13px] leading-relaxed text-content [overflow-anchor:none]"
      >
        {page?.handoff && (
          <div ref={handoff} className="whitespace-pre-wrap">{page.handoff.text}</div>
        )}
        {failed && !request && (
          <p role="alert" className="text-content/60">Could not read this session.</p>
        )}
        {page?.before != null ? (
          <button
            type="button"
            onClick={loadOlder}
            disabled={!!request}
            className="mx-auto block rounded-md px-2 py-1 text-[12px] text-content/50 hover:bg-content/5 hover:text-content"
          >
            {request ? "Loading…" : "Load older turns"}
          </button>
        ) : request && !page ? (
          <p className="text-content/50">Loading…</p>
        ) : null}
        {page?.turns.map((turn, i) => (
          <div
            key={i - page.turns.length}
            data-elsewhere-turn={turn.role}
            className={turnStyle[turn.role]}
          >
            {turn.role === "tool" ? turn.text.split("\n", 1)[0] : turn.text}
          </div>
        ))}
        {!request && empty && (
          <p className="text-content/50">No transcript for this agent yet.</p>
        )}
        {page?.truncated && (
          <p className="text-[12px] text-content/50">Some long text was shortened.</p>
        )}
      </div>
    </Modal>
  );
}
