import { useEffect, useMemo, useState, useRef } from "react";
import { Check } from "../../../shared/ui/icons";
import { clearReadyItems } from "../model/readyList";
import { startReadyItems } from "../model/readyStart";
import type { ReadyItem, ReadyReason } from "../model/types";

const REASON_LABEL: Record<ReadyReason, string> = {
  suggested: "Suggested",
  "over-limit": "Over the 4-per-turn limit",
};

type Props = {
  items: readonly ReadyItem[];
  onOpenSession?: (sessionId: string) => void;
};

export function ReadyList({ items, onOpenSession }: Props) {
  const unstarted = useMemo(
    () => items.filter((item) => !item.startedAt),
    [items],
  );
  const started = useMemo(
    () => items.filter((item) => item.startedAt),
    [items],
  );

  const unstartedIds = useMemo(
    () => unstarted.map((item) => item.id).join("\0"),
    [unstarted],
  );

  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [starting, setStarting] = useState(false);
  const [failures, setFailures] = useState<Map<string, string>>(new Map());
  const [newIds, setNewIds] = useState<Set<string>>(() => new Set());

  const seen = useRef<Set<string>>(new Set());
  const userToggled = useRef(false);
  useEffect(() => {
    // Work out arrivals here, not inside a state updater: React may run an
    // updater later (or twice), so side effects there are lost or doubled.
    const fresh = unstarted
      .map((item) => item.id)
      .filter((id) => !seen.current.has(id));
    for (const id of fresh) seen.current.add(id);
    const freshSet = new Set(fresh);
    const pickFresh = !userToggled.current;
    setPicked((prev) => {
      const next = new Set<string>();
      for (const item of unstarted) {
        if (prev.has(item.id) || (pickFresh && freshSet.has(item.id))) {
          next.add(item.id);
        }
      }
      return next;
    });
    if (!pickFresh && fresh.length > 0) {
      setNewIds((prev) => new Set([...prev, ...fresh]));
    }
  }, [unstartedIds]);

  const pickedItems = unstarted.filter((item) => picked.has(item.id));
  const anyStarted = started.length > 0;

  const togglePicked = (id: string) => {
    userToggled.current = true;
    setNewIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const pickedCount = pickedItems.length;
  const startLabel =
    pickedCount === 1 ? "Start 1 session" : `Start ${pickedCount} sessions`;

  const onStart = () => {
    if (pickedItems.length === 0 || starting) return;
    setStarting(true);
    setFailures(new Map());
    void startReadyItems(pickedItems).then(({ failed }) => {
      setStarting(false);
      if (failed.length) {
        setFailures(new Map(failed.map((entry) => [entry.id, entry.error])));
      }
    });
  };

  return (
    <div
      data-ready-list
      className="flex flex-col gap-2 font-sans text-[12.5px]"
    >
      {unstarted.map((item) => (
        <ReadyRow
          key={item.id}
          item={item}
          started={false}
          checked={picked.has(item.id)}
          isNew={newIds.has(item.id)}
          onToggleCheck={() => togglePicked(item.id)}
          error={failures.get(item.id)}
        />
      ))}

      {unstarted.length > 0 ? (
        <button
          type="button"
          disabled={pickedItems.length === 0 || starting}
          onClick={onStart}
          className="self-start rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
        >
          {starting ? "Starting…" : startLabel}
        </button>
      ) : null}

      {started.map((item) => (
        <ReadyRow
          key={item.id}
          item={item}
          started
          onOpenSession={onOpenSession}
        />
      ))}

      {anyStarted ? (
        <button
          type="button"
          onClick={() => clearReadyItems(started.map((item) => item.id))}
          className="self-start rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/55 hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          Clear started
        </button>
      ) : null}
    </div>
  );
}

function ReadyRow({
  item,
  started,
  checked,
  onToggleCheck,
  onOpenSession,
  error,
  isNew,
}: {
  item: ReadyItem;
  started: boolean;
  checked?: boolean;
  isNew?: boolean;
  onToggleCheck?: () => void;
  onOpenSession?: (sessionId: string) => void;
  error?: string;
}) {
  const launchMeta = [
    item.launch.harness,
    item.launch.model?.trim() || "default",
  ].join(" · ");

  return (
    <div
      data-ready-item={item.id}
      {...(started ? { "data-started": "" } : {})}
      className="flex gap-2"
    >
      {started ? (
        <span className="mt-0.5 shrink-0 text-content/45" aria-hidden>
          <Check className="size-3.5" strokeWidth={2} />
        </span>
      ) : (
        <input
          type="checkbox"
          className="mt-1 size-3.5 shrink-0 rounded border-content/25 accent-accent"
          checked={checked}
          onChange={onToggleCheck}
          aria-label={`Pick ${item.title}`}
        />
      )}
      <div className="min-w-0 flex-1">
        {started ? (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {item.sessionId && onOpenSession ? (
              <button
                type="button"
                onClick={() => onOpenSession(item.sessionId!)}
                className="min-w-0 truncate text-left font-medium text-content line-through decoration-content/35 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                {item.title}
              </button>
            ) : (
              <span className="font-medium text-content/50 line-through decoration-content/35">
                {item.title}
              </span>
            )}
            <span className="shrink-0 text-[11px] font-medium text-content/45">
              Started
            </span>
          </div>
        ) : (
          <>
            <p className="font-medium leading-snug text-content">
              {item.title}
              {isNew ? (
                <span className="ml-1.5 text-[11px] font-medium text-accent">
                  New
                </span>
              ) : null}
            </p>
            <p className="mt-0.5 text-[11.5px] leading-snug text-content/50">
              {REASON_LABEL[item.reason]} · {launchMeta}
            </p>
            {error ? (
              <p className="mt-1 text-[11.5px] text-amber-400/90">{error}</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
