import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { GitPullRequest } from "../../../shared/ui/icons";
import type { LinkedWorkItem } from "../../sessions/model/session";
import { prWatchClear, prWatchSet, type PrCard as PrCardData } from "../data/prWatchApi";
import { readPrCards } from "../hooks/usePrCards";
import { prCardOf, savePrCards, subscribe } from "../model/prCards";

const WATCH_ERROR_MS = 6000;
const WATCHING_TITLE =
  "Watching: this chat is woken when a check fails or a review arrives";

type Props = {
  sessionId: string;
  linked: LinkedWorkItem;
  onOpen: () => void;
  /** False where this computer cannot watch the chat (it runs on another machine). */
  canWatch?: boolean;
};

export function PrCard({ sessionId, linked, onOpen, canWatch = true }: Props) {
  const stored = useSyncExternalStore(subscribe, () => prCardOf(sessionId));
  // After a relink the store still holds the old pull request for a moment.
  const card =
    stored &&
    stored.number === linked.number &&
    stored.repo.toLowerCase() === linked.repo.toLowerCase()
      ? stored
      : undefined;
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorTimer = useRef<number | null>(null);
  const alive = useRef(true);
  const watching = pending ?? card?.watching ?? false;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (errorTimer.current != null) {
        window.clearTimeout(errorTimer.current);
      }
    };
  }, []);

  if (linked.kind !== "pr") {
    return null;
  }

  const onWatch = (next: boolean) => {
    if (pending !== null) {
      return;
    }
    if (errorTimer.current != null) {
      window.clearTimeout(errorTimer.current);
      errorTimer.current = null;
    }
    setError(null);
    setPending(next);
    void watch(sessionId, next).then(
      () => {
        if (!alive.current) {
          return;
        }
        setPending(null);
      },
      (reason: unknown) => {
        if (!alive.current) {
          return;
        }
        setPending(null);
        setError(rejectionText(reason));
        errorTimer.current = window.setTimeout(() => {
          errorTimer.current = null;
          setError(null);
        }, WATCH_ERROR_MS);
      },
    );
  };

  return (
    <div
      data-pr-card
      data-pr-card-state={card?.state}
      data-pr-card-failed={String(card?.failed ?? 0)}
      className="flex flex-col text-[12px] text-content"
    >
      <div className="flex min-w-0 items-center gap-2 py-1">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left text-content"
        >
          <GitPullRequest className="size-3 shrink-0 text-accent" strokeWidth={1.75} />
          <span className="shrink-0 tabular-nums text-accent">#{linked.number}</span>
          <span className="min-w-0 flex-1 truncate" title={card?.title ?? linked.repo}>
            {card ? card.title : linked.repo}
          </span>
          {card ? (
            <span className="shrink-0 text-[11px] text-content/55">{stateWord(card.state)}</span>
          ) : null}
          {count(card?.passed, "passed")}
          {count(card?.failed, "failed")}
          {count(card?.pending, "pending")}
        </button>
        {canWatch && card && card.wakes >= 5 ? (
          <span className="shrink-0 text-[11px] text-content/55">
            Woke this chat {card.wakes} times
          </span>
        ) : null}
        {canWatch ? (
          <button
            type="button"
            role="switch"
            aria-checked={watching}
            aria-busy={pending !== null ? true : undefined}
            aria-label="Watch"
            data-pr-watch={watching ? "on" : "off"}
            title={watching ? WATCHING_TITLE : "Watch"}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onWatch(!watching);
            }}
            className="flex shrink-0 items-center gap-1.5 rounded px-0.5 text-[11px] text-content/55 hover:text-content"
          >
            <span>Watch</span>
            <span
              aria-hidden
              className={`relative h-4 w-7 rounded-full ${watching ? "bg-accent" : "bg-content/10"}`}
            >
              <span
                className={`absolute top-0.5 size-3 rounded-full bg-content ${watching ? "left-3.5" : "left-0.5"}`}
              />
            </span>
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="pb-1 text-[11px] text-content/55">
          {error}
        </p>
      ) : null}
      {card?.note ? (
        <p data-pr-note className="pb-1 text-[11px] text-content/55">
          {card.note}
        </p>
      ) : null}
    </div>
  );
}

function count(value: number | undefined, label: string) {
  if (!value || value <= 0) {
    return null;
  }
  return (
    <span className="shrink-0 tabular-nums text-[11px] text-content/55">
      {value} {label}
    </span>
  );
}

function stateWord(state: PrCardData["state"]): string {
  if (state === "merged") {
    return "Merged";
  }
  if (state === "closed") {
    return "Closed";
  }
  return "Open";
}

function rejectionText(error: unknown): string {
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Could not update this pull request watch.";
}

async function watch(sessionId: string, next: boolean) {
  if (next) {
    const saved = await prWatchSet(sessionId);
    savePrCards((current) =>
      current.some((row) => row.sessionId === saved.sessionId)
        ? current.map((row) => (row.sessionId === saved.sessionId ? saved : row))
        : [...current, saved],
    );
    // The save dropped any read on its way, so other chats' cards are read again.
    void readPrCards();
    return;
  }
  await prWatchClear(sessionId);
  savePrCards((current) =>
    current.map((row) =>
      row.sessionId === sessionId ? { ...row, watching: false } : row,
    ),
  );
  void readPrCards();
}
