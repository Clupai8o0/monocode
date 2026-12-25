import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { sameProjectPath } from "../../projects/model/recents";
import { syncDockBadge } from "../../notifications/model/dockBadge";
import {
  announceSessionNeeds,
  isWindowFocused,
  subscribeWindowFocused,
} from "../../notifications/model/notifications";
import { runtimeFor } from "../../sessions/runtime/appRuntimes";
import { BUSY_PHASES } from "../../sessions/runtime/runtimeTypes";
import type { Session } from "../../sessions/model/session";
import { powerTimer } from "../../power/model/powerTimers";
import {
  bannersDue,
  moreUrgent,
  dueAgain,
  failureKey,
  NEEDS_AGAIN_MS,
  NeedsLedger,
  needsBySession,
  needsCount,
  needsCountByProject,
  needsItems,
  type NeedsItem,
  type NeedsKind,
  type RuntimeView,
} from "../model/needsYou";
import {
  markFailuresSeen,
  seenFailures,
  subscribeSeenFailures,
} from "../model/seenFailures";
import {
  clearedNeeds,
  clearNeeds,
  keepClearedNeeds,
  subscribeClearedNeeds,
  withoutCleared,
} from "../model/clearedNeeds";
import { publishNeedsItems, publishProjectNeeds } from "../model/projectNeeds";
import { runtimeViews, subscribeRuntimeViews } from "./runtimeViews";

/** A failed turn or limit older than this at launch is not news: no banner. */
const FRESH_ENDING_MS = 60_000;
const AGAIN_TICK_MS = 15_000;
/** Smoke runs shorten the 5-minute re-alert (`localStorage`, read at launch). */
const AGAIN_MS_KEY = "monocode.needsYou.againMs";

function againDelay(): number {
  try {
    const raw = Number(localStorage.getItem(AGAIN_MS_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : NEEDS_AGAIN_MS;
  } catch {
    return NEEDS_AGAIN_MS;
  }
}

export type NeedsYouState = {
  items: readonly NeedsItem[];
  /** Most urgent kind per session; a waiting worker also marks its lead. */
  bySession: ReadonlyMap<string, NeedsKind>;
  /** Distinct sessions that need the user. */
  count: number;
  /** Distinct sessions per project path. */
  byProject: ReadonlyMap<string, number>;
  /** Times each key lit and cleared (smoke ledger). */
  ledger: NeedsLedger;
  /** Bumps whenever the ledger changes, for the smoke element. */
  ledgerVersion: number;
  /** Clears what can be cleared: failed, limit and paused-queue cases.
   * Approvals and questions stay, because an agent waits on them. */
  clear: () => void;
};

function sameItems(a: readonly NeedsItem[], b: readonly NeedsItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.key === other.key &&
        item.kind === other.kind &&
        item.projectPath === other.projectPath
      );
    })
  );
}

/** The earliest known usage-limit reset still ahead, to re-check then. */
function nextReset(
  sessions: readonly Session[],
  runtimes: ReadonlyMap<string, RuntimeView>,
  now: number,
): number | undefined {
  let next: number | undefined;
  const consider = (at: number | undefined) => {
    if (at !== undefined && at > now && (next === undefined || at < next)) {
      next = at;
    }
  };
  for (const session of sessions) consider(session.usageLimit?.resetsAt);
  for (const view of runtimes.values()) consider(view.failure?.resetsAt);
  return next;
}

/**
 * Whether a failure or limit is news: its turn ended within the last minute.
 * Providers without a runtime report limits only on the live session. Its
 * usageLimit is never restored from disk.
 */
function freshEnding(item: NeedsItem, now: number): boolean | undefined {
  const snapshot = runtimeFor(item.sessionId)?.snapshot();
  if (!snapshot) return item.kind === "limit";
  // lastEnding is still the previous turn's until this one ends.
  if (BUSY_PHASES.has(snapshot.phase)) return undefined;
  const ending = snapshot.lastEnding;
  return ending !== undefined && now - ending.at < FRESH_ENDING_MS;
}

function failureMessage(sessionId: string): string | undefined {
  return runtimeFor(sessionId)?.snapshot().failure?.message;
}

/**
 * Slot 5: the one needs-you state for the window. Owns the banners (one per
 * case), the 5-minute re-alert, the Dock badge and marking failures seen.
 * `sessions` should be every session the window knows, ephemeral included
 * (the model skips the hidden ones).
 */
export function useNeedsYou(
  sessions: readonly Session[],
  activeSessionId: string | undefined,
  /** The worker open in the active lead's agents panel, if any. */
  inspectedWorkerId?: string | null,
): NeedsYouState {
  const runtimes = useSyncExternalStore(subscribeRuntimeViews, runtimeViews);
  const seen = useSyncExternalStore(subscribeSeenFailures, seenFailures);
  const focused = useSyncExternalStore(subscribeWindowFocused, isWindowFocused);
  const [clock, setClock] = useState(() => Date.now());

  const cleared = useSyncExternalStore(subscribeClearedNeeds, clearedNeeds);

  const standing = useMemo(
    () =>
      needsItems({
        sessions,
        runtimes,
        seenFailures: seen,
        now: Math.max(clock, Date.now()),
      }),
    [sessions, runtimes, seen, clock],
  );
  // A cleared case is forgotten once it ends, so the next one shows again.
  useEffect(() => {
    keepClearedNeeds(new Set(standing.map((item) => item.key)));
  }, [standing]);
  const computed = useMemo(
    () => withoutCleared(standing, cleared),
    [standing, cleared],
  );
  const itemsRef = useRef<readonly NeedsItem[]>(computed);
  if (!sameItems(itemsRef.current, computed)) itemsRef.current = computed;
  const items = itemsRef.current;

  // Wake at the next known limit reset, so the limit clears on time.
  useEffect(() => {
    const now = Date.now();
    // A provider lookup can date only the session's limit. Remember the
    // expired turn before dismissing the notice removes that reset time.
    const expired: string[] = [];
    for (const session of sessions) {
      const reset = session.usageLimit?.resetsAt;
      if (reset === undefined || reset > now) continue;
      const rt = runtimes.get(session.id);
      if (rt?.phase === "failed" && rt.failure?.kind === "limit" && rt.failure.resetsAt === undefined) {
        expired.push(failureKey(session.id, rt));
      }
    }
    if (expired.length) markFailuresSeen(expired);
    const at = nextReset(sessions, runtimes, now);
    if (at === undefined) return;
    const timer = setTimeout(
      () => setClock(Date.now()),
      Math.min(at - Date.now() + 50, 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
    // clock: after one reset fires, schedule the next one.
  }, [sessions, runtimes, clock]);

  // Opening a failed chat (window focused) counts as seeing the failure; so
  // does a failed worker shown in the active lead's agents panel.
  const inspectedLead = inspectedWorkerId
    ? sessions.find((s) => s.id === inspectedWorkerId)?.orchestrationLeadId
    : undefined;
  const shownWorker =
    inspectedLead && inspectedLead === activeSessionId
      ? inspectedWorkerId
      : undefined;
  useEffect(() => {
    if (!focused || !activeSessionId) return;
    const keys = items
      .filter(
        (item) =>
          item.kind === "failed" &&
          (item.sessionId === activeSessionId ||
            item.sessionId === shownWorker),
      )
      .map((item) => item.key);
    if (keys.length > 0) markFailuresSeen(keys);
  }, [items, activeSessionId, shownWorker, focused]);

  const clear = useCallback(() => {
    const current = itemsRef.current;
    // A failure also stays cleared across a restart.
    const failed = current
      .filter((item) => item.kind === "failed")
      .map((item) => item.key);
    if (failed.length > 0) markFailuresSeen(failed);
    clearNeeds(current);
  }, []);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const activeRef = useRef(activeSessionId);
  activeRef.current = activeSessionId;

  // One banner per case. A session shows one at a time: a second case
  // waits until the first clears, then gets its own banner.
  const ledgerRef = useRef<NeedsLedger | null>(null);
  ledgerRef.current ??= new NeedsLedger();
  const ledger = ledgerRef.current;
  const [ledgerVersion, setLedgerVersion] = useState(0);
  /** Decided keys: true = bannered, false = skipped (stale, no request id). */
  const announcedRef = useRef(new Map<string, boolean>());
  useEffect(() => {
    const { lit, cleared } = ledger.update(items);
    if (lit.length > 0 || cleared.length > 0) {
      setLedgerVersion((version) => version + 1);
    }
    // Runs on runtime changes too: a case waiting for its turn to end is
    // decided once the ending arrives.
    const now = Date.now();
    const due = bannersDue(
      items,
      cleared,
      announcedRef.current,
      (item) =>
        item.kind === "approval" || item.kind === "question"
          ? item.requestId !== undefined
          : freshEnding(item, now),
    );
    for (const item of due) {
      const session = sessionsRef.current.find((s) => s.id === item.sessionId);
      if (!session) continue;
      const visible = item.sessionId === activeRef.current;
      if (item.kind === "approval" || item.kind === "question") {
        if (item.requestId === undefined) continue;
        void announceSessionNeeds(
          session,
          { kind: item.kind, requestId: item.requestId },
          visible,
        );
      } else if (item.kind === "failed" || item.kind === "limit") {
        void announceSessionNeeds(
          session,
          { kind: item.kind, message: failureMessage(item.sessionId) },
          visible,
        );
      }
    }
  }, [items, ledger, runtimes]);

  // Once more after 5 minutes unanswered, unless the chat is on screen.
  const firstSeenRef = useRef(new Map<string, number>());
  const alertedRef = useRef(new Set<string>());
  const liveRef = useRef(items);
  liveRef.current = items;
  useEffect(() => {
    const delay = againDelay();
    const tick = () => {
      const skip = new Set<string>();
      if (isWindowFocused()) {
        for (const item of liveRef.current) {
          if (item.sessionId === activeRef.current) skip.add(item.key);
        }
      }
      const due = dueAgain(
        liveRef.current,
        firstSeenRef.current,
        alertedRef.current,
        Date.now(),
        delay,
        skip,
      );
      const bannered = new Set<string>();
      for (const item of due) {
        if (bannered.has(item.sessionId) || item.requestId === undefined)
          continue;
        if (item.kind !== "approval" && item.kind !== "question") continue;
        const session = sessionsRef.current.find(
          (s) => s.id === item.sessionId,
        );
        if (!session) continue;
        bannered.add(item.sessionId);
        void announceSessionNeeds(
          session,
          { kind: item.kind, requestId: item.requestId },
          false,
          true,
        );
      }
    };
    tick();
    return powerTimer(
      tick,
      Math.min(AGAIN_TICK_MS, Math.max(250, delay / 4)),
      "poll",
    );
  }, []);
  // A new item is stamped at once rather than at the next tick.
  useEffect(() => {
    dueAgain(
      items,
      firstSeenRef.current,
      alertedRef.current,
      Date.now(),
      againDelay(),
      new Set(items.map((item) => item.key)),
    );
  }, [items]);

  const count = useMemo(() => needsCount(items), [items]);
  useEffect(() => {
    syncDockBadge(count);
  }, [count]);
  useEffect(() => {
    if (focused) syncDockBadge(count, true);
    // Only on focus changes; the effect above follows the count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused]);

  const bySession = useMemo(() => {
    const own = needsBySession(items);
    const map = new Map(own);
    // A waiting worker also lights its lead (shown in the lead's panel), when
    // more urgent than what the lead already shows.
    for (const session of sessions) {
      const kind = own.get(session.id);
      const lead = session.orchestrationLeadId;
      if (!kind || !lead) continue;
      const current = map.get(lead);
      if (!current || moreUrgent(kind, current)) map.set(lead, kind);
    }
    return map;
  }, [items, sessions]);
  const bySessionRef = useRef(bySession);
  if (!sameKindMap(bySessionRef.current, bySession))
    bySessionRef.current = bySession;

  const byProject = useMemo(
    () => needsCountByProject(items, sameProjectPath),
    [items],
  );
  useEffect(() => {
    publishProjectNeeds(byProject);
    publishNeedsItems(items);
  }, [byProject, items]);

  return {
    items,
    bySession: bySessionRef.current,
    count,
    byProject,
    ledger,
    ledgerVersion,
    clear,
  };
}

function sameKindMap(
  a: ReadonlyMap<string, NeedsKind>,
  b: ReadonlyMap<string, NeedsKind>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}
