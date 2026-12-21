import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  Loader,
} from "../../../shared/ui/icons";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { powerClock, powerInterval } from "../../power/model/powerMode";
import { Modal } from "../../../shared/ui/Modal";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  sessionDisplayTitle,
  type Session,
} from "../../sessions/model/session";
import {
  DEFAULT_IDLE_THRESHOLD_HOURS,
  IDLE_NOTICE_SWAP_PERCENT,
  IDLE_THRESHOLD_OPTIONS,
  emptyIdleSummary,
  emptyPressure,
  formatIdleDuration,
  formatMemoryBytes,
  isIdleNoticeActive,
  samplePressure,
  SUGGEST_MAX,
  suggestStops,
  type IdleSummary,
  type StopSuggestion,
  type PressureState,
  type ResourceSample,
} from "../model/resourcePressure";

type OwnedProcess = {
  pid: number;
  identity: string;
  sessionId: string;
  cwd: string;
  command: string;
  cpuPercent: number;
  memoryBytes: number;
  agent: boolean;
};
type IdleAgentSession = {
  pid: number;
  identity: string;
  account: string;
  name: string;
  cwd: string;
  idleMs: number;
  memoryBytes: number;
  sessionCount: number;
  ownedByMonocode: boolean;
  monocodeSessionId: string | null;
};
type CloseIdleResult = {
  closed: number;
  skipped: number;
  freedBytes: number;
  errors: string[];
};
type Props = {
  sessions: RefObject<Session[]>;
  onStopAgent: (id: string) => void | Promise<unknown>;
  onStopSession: (id: string) => void | Promise<unknown>;
  onPressureChange?: (active: boolean) => void;
  /** The footer's slot. Without one, monitoring continues without a notice. */
  chipHost?: HTMLElement | null;
  /** Pill-shaped chip, for the inset layout's footer. */
  insetChip?: boolean;
};

/** Local subscriptions keep resource sampling out of the workspace render loop. */
export function ResourcePressureNotice({
  sessions,
  onStopAgent,
  onStopSession,
  onPressureChange,
  chipHost,
  insetChip = false,
}: Props) {
  const [pressure, setPressure] = useState<PressureState>(emptyPressure);
  const [idleSummary, setIdleSummary] = useState<IdleSummary>(emptyIdleSummary);
  const [open, setOpen] = useState(false);
  const [processes, setProcesses] = useState<OwnedProcess[]>([]);
  const [idleSessions, setIdleSessions] = useState<IdleAgentSession[]>([]);
  const [idleThreshold, setIdleThreshold] = useState<number>(
    DEFAULT_IDLE_THRESHOLD_HOURS,
  );
  const [loadedIdleThreshold, setLoadedIdleThreshold] = useState<number | null>(
    null,
  );
  const [idleSupported, setIdleSupported] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [stopError, setStopError] = useState("");
  const [idleFetchError, setIdleFetchError] = useState("");
  const [idleResult, setIdleResult] = useState("");
  const [idleCloseError, setIdleCloseError] = useState("");
  const [stopping, setStopping] = useState<string>();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const lockIdleOverscroll = useLockOverscroll<HTMLDivElement>();
  // Suggestions keep their places while the dialog is open, so a refresh
  // never swaps another session's Stop under the pointer. One leaves only
  // when its work has ended.
  const shownSuggestions = useRef<StopSuggestion[]>([]);
  const endedSuggestions = useRef(new Set<string>());
  useEffect(() => {
    if (!open) {
      shownSuggestions.current = [];
      endedSuggestions.current = new Set();
      // A reopened dialog pins suggestions from fresh numbers, not old ones.
      setProcesses([]);
    }
  }, [open]);
  useEffect(() => {
    onPressureChange?.(pressure.active);
  }, [pressure.active, onPressureChange]);

  useEffect(() => {
    if (!chipHost) setOpen(false);
  }, [chipHost]);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    let lastTick = performance.now();
    let stalls = 0;
    let lastPoll = lastTick;
    let state = emptyPressure();
    let polling = false;
    // Power saving ticks every 5 s and reads usage every 12 s instead of 0.5 s
    // and 3 s. Stalls are still measured against the gap this tick waited.
    let gap = powerClock(500);
    const tick = () => {
      const now = performance.now();
      if (document.hidden) {
        stalls = 0;
        lastPoll = now;
        state = { ...state, high: 0, low: 0 };
      } else {
        const delay = now - lastTick - gap;
        if (delay > 100) stalls += delay;
        if (!polling && now - lastPoll >= powerInterval(3_000)) {
          const stallShare = Math.min(1, stalls / (now - lastPoll));
          stalls = 0;
          lastPoll = now;
          polling = true;
          void invoke<Omit<ResourceSample, "stallShare">>("resource_usage")
            .then((usage) => {
              if (!alive) return;
              const sample = { ...usage, stallShare };
              state = samplePressure(state, sample, now);
              setPressure((previous) =>
                previous.active === state.active &&
                previous.reasons.join() === state.reasons.join()
                  ? previous
                  : state,
              );
              const nextCount = usage.idleSessionsCount ?? 0;
              const nextBytes = usage.idleSessionsBytes ?? 0;
              const nextSwap = usage.swapUsedPercent ?? null;
              setIdleSummary((previous) =>
                previous.count === nextCount &&
                previous.bytes === nextBytes &&
                previous.swapUsedPercent === nextSwap
                  ? previous
                  : {
                      count: nextCount,
                      bytes: nextBytes,
                      swapUsedPercent: nextSwap,
                    },
              );
            })
            .catch(() => {})
            .finally(() => {
              polling = false;
            });
        }
      }
      lastTick = now;
      gap = powerClock(500);
      timer = window.setTimeout(tick, gap);
    };
    timer = window.setTimeout(tick, gap);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!open || !chipHost) return;
    let alive = true;
    let timer = 0;
    setLoading(true);
    const refresh = async () => {
      const [procResult, idleFetchResult] = await Promise.allSettled([
        invoke<OwnedProcess[]>("resource_processes"),
        invoke<IdleAgentSession[]>("resource_idle_sessions", {
          minIdleHours: idleThreshold,
        }),
      ]);
      if (!alive) return;
      if (procResult.status === "fulfilled") {
        const rows = procResult.value;
        // Keep controls under the pointer while CPU usage changes between polls.
        setProcesses((previous) => {
          const remaining = new Map(rows.map((row) => [row.identity, row]));
          const ordered: OwnedProcess[] = [];
          for (const old of previous) {
            const row = remaining.get(old.identity);
            if (row) ordered.push(row);
            remaining.delete(old.identity);
          }
          // Sessions seen for the first time come in busiest first; after
          // that their place holds still.
          const newCpu = new Map<string, number>();
          for (const row of remaining.values()) {
            newCpu.set(
              row.sessionId,
              (newCpu.get(row.sessionId) ?? 0) + row.cpuPercent,
            );
          }
          const fresh = [...remaining.values()].sort(
            (a, b) =>
              (newCpu.get(b.sessionId) ?? 0) - (newCpu.get(a.sessionId) ?? 0),
          );
          const sessionOrder = new Map(
            [...new Set(previous.map((row) => row.sessionId))].map(
              (id, index) => [id, index],
            ),
          );
          return [...ordered, ...fresh].sort(
            (a, b) =>
              (sessionOrder.get(a.sessionId) ?? sessionOrder.size) -
              (sessionOrder.get(b.sessionId) ?? sessionOrder.size),
          );
        });
        setError("");
      } else {
        setError(String(procResult.reason));
      }
      if (idleFetchResult.status === "fulfilled") {
        const rows = idleFetchResult.value;
        setIdleSupported(true);
        setIdleFetchError("");
        setLoadedIdleThreshold(idleThreshold);
        setIdleSessions((previous) => {
          const remaining = new Map(rows.map((row) => [row.identity, row]));
          const ordered: IdleAgentSession[] = [];
          for (const old of previous) {
            const row = remaining.get(old.identity);
            if (row) ordered.push(row);
            remaining.delete(old.identity);
          }
          return [...ordered, ...remaining.values()];
        });
        if (idleThreshold === DEFAULT_IDLE_THRESHOLD_HOURS) {
          const totalBytes = rows.reduce(
            (sum, row) => sum + row.memoryBytes,
            0,
          );
          setIdleSummary((previous) =>
            previous.count === rows.length && previous.bytes === totalBytes
              ? previous
              : { ...previous, count: rows.length, bytes: totalBytes },
          );
        }
      } else {
        setIdleFetchError(String(idleFetchResult.reason));
      }
      setLoading(false);
      timer = window.setTimeout(refresh, 3_000);
    };
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, stopping, chipHost, idleThreshold]);

  const idleNotice = isIdleNoticeActive(idleSummary);
  const showChip = pressure.active || idleNotice;
  if (!showChip && !open) return null;
  const sessionFor = (id: string) =>
    sessions.current.find((session) => session.id === id);
  const titleFor = (id: string) => {
    const session = sessionFor(id);
    return session
      ? sessionDisplayTitle(session.title, session.harness)
      : "Background work";
  };
  const idleTitleFor = (item: IdleAgentSession) => {
    if (item.monocodeSessionId) {
      const session = sessionFor(item.monocodeSessionId);
      if (session) {
        return sessionDisplayTitle(session.title, session.harness);
      }
    }
    if (item.name) return item.name;
    return folderBasename(item.cwd) || `PID ${item.pid}`;
  };
  const stopWork = async (
    identity: string,
    stop: () => void | Promise<unknown>,
  ) => {
    setStopError("");
    setStopping(identity);
    try {
      await stop();
    } catch (error) {
      setStopError(String(error));
    } finally {
      setStopping(undefined);
    }
  };
  const closeIdle = async (
    key: string,
    targets: { pid: number; identity: string }[],
  ) => {
    if (targets.length === 0) return;
    setIdleCloseError("");
    setIdleResult("");
    setStopping(key);
    try {
      const result = await invoke<CloseIdleResult>(
        "resource_close_idle_sessions",
        {
          minIdleHours: idleThreshold,
          targets,
        },
      );
      if (result.closed > 0) {
        const noun = result.closed === 1 ? "session" : "sessions";
        const freed =
          result.freedBytes > 0
            ? ` (~${formatMemoryBytes(result.freedBytes)} freed)`
            : "";
        const suffix = result.skipped > 0 ? ` · ${result.skipped} skipped` : "";
        setIdleResult(
          `Asked ${result.closed} idle ${noun} to exit${freed}${suffix}`,
        );
        if (idleThreshold === DEFAULT_IDLE_THRESHOLD_HOURS) {
          setIdleSummary((previous) => ({
            ...previous,
            count: Math.max(0, previous.count - result.closed),
            bytes: Math.max(0, previous.bytes - result.freedBytes),
          }));
        }
      } else if (result.skipped > 0) {
        setIdleResult(
          `No sessions closed (${result.skipped} became active or already exited)`,
        );
      } else {
        setIdleResult("No idle sessions left to close.");
      }
      if (result.errors.length > 0) {
        setIdleCloseError(result.errors[0]);
      }
    } catch (err) {
      setIdleCloseError(String(err));
    } finally {
      setStopping(undefined);
    }
  };
  const groups = new Map<string, OwnedProcess[]>();
  for (const process of processes) {
    const group = groups.get(process.sessionId);
    if (group) group.push(process);
    else groups.set(process.sessionId, [process]);
  }
  const reasons = pressure.reasons.map((reason) =>
    reason === "CPU saturation"
      ? "High CPU usage"
      : reason === "Memory pressure"
        ? "Low available memory"
        : "Slow response",
  );
  const suggestionKey = (item: StopSuggestion) =>
    item.kind === "tool" ? (item.identity ?? "") : `session:${item.sessionId}`;
  // Once a row has ended it stays ended, even if the session starts new work.
  const ended = new Set(endedSuggestions.current);
  // Shown rows stay in place, even if pressure clears, until the dialog closes.
  const kept = shownSuggestions.current.map((old): StopSuggestion => {
    const key = suggestionKey(old);
    if (ended.has(key)) return old;
    const rows = processes.filter((row) =>
      old.kind === "tool"
        ? row.identity === old.identity
        : row.sessionId === old.sessionId,
    );
    if (
      !rows.length ||
      (old.kind === "session" && !sessionFor(old.sessionId))
    ) {
      ended.add(key);
      return { ...old, cpuPercent: 0, memoryBytes: 0 };
    }
    return {
      ...old,
      cpuPercent: rows.reduce((sum, row) => sum + row.cpuPercent, 0),
      memoryBytes: rows.reduce((sum, row) => sum + row.memoryBytes, 0),
    };
  });
  // Placeholders for ended work don't count toward the limit.
  const liveKept = kept.filter((item) => !ended.has(suggestionKey(item)));
  // Sessions already on the list aren't ranked again (an ended tool's session
  // can still get a new suggestion).
  const pinnedSessions = new Set(
    kept
      .filter(
        (item) => item.kind === "session" || !ended.has(suggestionKey(item)),
      )
      .map((item) => item.sessionId),
  );
  const ranked = pressure.active
    ? suggestStops(
        processes.filter((row) => !pinnedSessions.has(row.sessionId)),
        pressure.reasons,
        (id) => !!sessionFor(id),
      )
    : [];
  const suggestions = [
    ...kept,
    ...ranked.slice(0, Math.max(0, SUGGEST_MAX - liveKept.length)),
  ];
  if (open) {
    shownSuggestions.current = suggestions;
    endedSuggestions.current = ended;
  }
  const byMemory =
    pressure.reasons.includes("Memory pressure") &&
    !pressure.reasons.includes("CPU saturation");
  const ownCpu = processes.reduce((sum, row) => sum + row.cpuPercent, 0);
  const highSwap =
    (idleSummary.swapUsedPercent ?? 0) >= IDLE_NOTICE_SWAP_PERCENT;
  const totalIdleBytes = idleSessions.reduce(
    (sum, item) => sum + item.memoryBytes,
    0,
  );
  const idleStale = !!idleFetchError || loadedIdleThreshold !== idleThreshold;
  const showIdleSection =
    idleSupported ||
    idleNotice ||
    idleSessions.length > 0 ||
    !!idleFetchError ||
    !!idleResult ||
    !!idleCloseError;
  // With nothing idle, the empty idle picker moves under the running list.
  const idleBelow = pressure.active && idleSessions.length === 0;
  const idleSection = showIdleSection ? (
    <div className="mt-4" data-idle-sessions-section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <p className="text-[11px] font-medium text-content/45">
            Idle sessions
          </p>
          <select
            aria-label="Idle session threshold"
            value={idleThreshold}
            disabled={!!stopping}
            onChange={(event) => {
              setIdleResult("");
              setIdleCloseError("");
              setLoadedIdleThreshold(null);
              setIdleThreshold(Number(event.target.value));
            }}
            className="h-6 rounded-md bg-content/6 px-1.5 text-[11px] text-content/70 outline-none hover:bg-content/10 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
          >
            {IDLE_THRESHOLD_OPTIONS.map((hours) => (
              <option key={hours} value={hours}>
                {hours}h+
              </option>
            ))}
          </select>
        </div>
        {idleSessions.length > 0 ? (
          <button
            type="button"
            aria-label={`Close all idle sessions (${idleThreshold}h+)`}
            disabled={!!stopping || idleStale}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-content/6 px-2.5 text-[12px] font-medium text-content/80 tabular-nums transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 dark:hover:text-red-400"
            onClick={() =>
              void closeIdle(
                "idle:all",
                idleSessions.map((item) => ({
                  pid: item.pid,
                  identity: item.identity,
                })),
              )
            }
          >
            {stopping === "idle:all" ? (
              <>
                <Loader className="size-3 animate-spin" />
                Closing…
              </>
            ) : (
              `Close all (${idleSessions.length} · ${formatMemoryBytes(totalIdleBytes)})`
            )}
          </button>
        ) : null}
      </div>
      {idleFetchError ? (
        <p
          role="alert"
          title={idleFetchError}
          className="mb-2 text-[11px] text-red-500 dark:text-red-400"
        >
          Couldn't refresh idle sessions. Trying again…
        </p>
      ) : null}
      {idleResult ? (
        <p
          role="status"
          className="mb-2 text-[11px] text-emerald-600 dark:text-emerald-400"
        >
          {idleResult}
        </p>
      ) : null}
      {idleCloseError ? (
        <p
          role="alert"
          title={idleCloseError}
          className="mb-2 text-[11px] text-red-500 dark:text-red-400"
        >
          Couldn't close idle session. {idleCloseError}
        </p>
      ) : null}
      {idleSessions.length > 0 ? (
        <div
          ref={lockIdleOverscroll}
          role="list"
          aria-label="Idle agent sessions"
          className="max-h-[min(220px,32dvh)] space-y-1.5 overflow-y-auto overscroll-contain"
        >
          {idleSessions.map((item) => {
            const title = idleTitleFor(item);
            const folder = folderBasename(item.cwd);
            const rowKey = `idle:${item.identity}`;
            return (
              <div
                key={item.identity}
                role="listitem"
                data-idle-session={item.pid}
                className="flex items-center gap-2.5 rounded-lg bg-content/[0.03] px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[12px] font-medium text-content"
                    title={item.cwd || title}
                  >
                    {title}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] tabular-nums text-content/45">
                    {item.account}
                    {folder ? ` · ${folder}` : ""}
                    {` · idle ${formatIdleDuration(item.idleMs)}`}
                    {` · ${formatMemoryBytes(item.memoryBytes)}`}
                    {item.sessionCount > 1
                      ? ` · ${item.sessionCount} sessions`
                      : ""}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Close idle session ${title} (PID ${item.pid})`}
                  title="Ask this idle session to exit cleanly"
                  disabled={!!stopping || idleStale}
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-content/6 px-2 text-[11px] text-content/65 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 dark:hover:text-red-400"
                  onClick={() =>
                    void closeIdle(rowKey, [
                      { pid: item.pid, identity: item.identity },
                    ])
                  }
                >
                  {stopping === rowKey ? "Closing…" : "Close"}
                </button>
              </div>
            );
          })}
        </div>
      ) : !loading && !idleFetchError ? (
        <p className="py-2 text-[12px] text-content/45">
          No sessions idle {idleThreshold}h+.
        </p>
      ) : null}
    </div>
  ) : null;
  return (
    <>
      {showChip && chipHost
        ? createPortal(
            pressure.active ? (
              <button
                type="button"
                aria-label="High resource usage"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(true)}
                title={`${reasons.join(" · ")}${idleSummary.count > 0 ? ` · ${idleSummary.count} idle` : ""} · Review running work`}
                className={`inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap ${insetChip ? "rounded-full px-2" : "rounded-md px-1.5"} text-content/55 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-2 focus-visible:outline-accent ${open ? "bg-content/8 text-content" : ""}`}
              >
                <CircleAlert
                  className="size-3.5 shrink-0 text-amber-500 dark:text-amber-400"
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span>High usage</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label="Idle sessions"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(true)}
                title={`${idleSummary.count} idle ${idleSummary.count === 1 ? "session" : "sessions"} (${DEFAULT_IDLE_THRESHOLD_HOURS}h+) using ${formatMemoryBytes(idleSummary.bytes)} · Review and close`}
                className={`inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap ${insetChip ? "rounded-full px-2" : "rounded-md px-1.5"} text-content/55 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-2 focus-visible:outline-accent ${open ? "bg-content/8 text-content" : ""}`}
              >
                <Clock
                  className={`size-3.5 shrink-0 ${highSwap ? "text-amber-500 dark:text-amber-400" : "text-content/45"}`}
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span className="tabular-nums">
                  {idleSummary.count} idle ·{" "}
                  {formatMemoryBytes(idleSummary.bytes)}
                </span>
              </button>
            ),
            chipHost,
          )
        : null}
      {open && chipHost ? (
        <Modal
          title="Running work"
          size="sm"
          fitViewport
          onClose={() => setOpen(false)}
        >
          <div className="p-4 text-[13px]">
            <div className="flex items-start gap-2.5 rounded-lg bg-content/[0.04] px-3 py-2.5">
              {pressure.active ? (
                <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-500 dark:text-amber-400" />
              ) : idleSessions.length > 0 || idleNotice ? (
                <Clock
                  className={`mt-0.5 size-4 shrink-0 ${highSwap ? "text-amber-500 dark:text-amber-400" : "text-content/55"}`}
                />
              ) : (
                <Check className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              )}
              <div className="min-w-0">
                <p className="text-[12px] font-medium">
                  {pressure.active
                    ? `${reasons.join(" · ")}${highSwap && idleSummary.swapUsedPercent !== null ? ` · ${idleSummary.swapUsedPercent}% swap` : ""}`
                    : idleSessions.length > 0
                      ? `${idleSessions.length} idle ${idleSessions.length === 1 ? "session" : "sessions"} (${idleThreshold}h+)`
                      : idleNotice
                        ? `${idleSummary.count} idle ${idleSummary.count === 1 ? "session" : "sessions"} (${DEFAULT_IDLE_THRESHOLD_HOURS}h+)`
                        : "Usage is back to normal"}
                </p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-content/55">
                  {pressure.active
                    ? "Things may feel slower. Stop work or close idle sessions."
                    : idleSessions.length > 0 || idleNotice
                      ? `Holding ${formatMemoryBytes(idleSessions.length > 0 ? totalIdleBytes : idleSummary.bytes)} across this Mac${highSwap && idleSummary.swapUsedPercent !== null ? ` (${idleSummary.swapUsedPercent}% swap used)` : ""}.`
                      : "The slowdown has cleared. You can close this window."}
                </p>
              </div>
            </div>
            {error ? (
              <p
                role="alert"
                title={error}
                className="mt-3 text-[12px] text-red-500 dark:text-red-400"
              >
                Couldn't load running work. Trying again…
              </p>
            ) : null}
            {stopError ? (
              <p
                role="alert"
                title={stopError}
                className="mt-3 text-[12px] text-red-500 dark:text-red-400"
              >
                Couldn't stop this work. Please try again.
              </p>
            ) : null}
            {loading && !processes.length && !idleSessions.length ? (
              <p
                role="status"
                className="flex items-center justify-center gap-2 py-8 text-[12px] text-content/50"
              >
                <Loader className="size-3.5 animate-spin" />
                Checking running work…
              </p>
            ) : !processes.length &&
              !idleSessions.length &&
              !error &&
              !showIdleSection ? (
              <p className="py-6 text-center text-[12px] leading-relaxed text-content/50">
                No running work found in MonoCode.
                {pressure.active
                  ? " Other apps may be using these resources."
                  : ""}
              </p>
            ) : null}
            {suggestions.length ? (
              <div className="mt-4" data-stop-suggestions>
                <p className="mb-2 text-[11px] font-medium text-content/45">
                  Suggested
                </p>
                <div
                  role="list"
                  aria-label="Suggested work to stop"
                  className="space-y-1.5"
                >
                  {suggestions.map((item) => {
                    const title = titleFor(item.sessionId);
                    const key = suggestionKey(item);
                    const gone = ended.has(key);
                    const load = byMemory
                      ? `${formatMemoryBytes(item.memoryBytes)} memory`
                      : `${formatCpu(item.cpuPercent)} CPU · ${formatMemoryBytes(item.memoryBytes)}`;
                    return (
                      <div
                        key={key}
                        role="listitem"
                        data-stop-suggestion={item.kind}
                        data-stop-suggestion-ended={gone || undefined}
                        className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 ${gone ? "bg-content/[0.03]" : "bg-amber-500/[0.07]"}`}
                      >
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate text-[12px] font-medium text-content"
                            title={title}
                          >
                            {item.kind === "tool"
                              ? `Stop ${toolName(item.command ?? "")} in ${title}`
                              : `Stop ${title}`}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] tabular-nums text-content/50">
                            {gone
                              ? "Stopped"
                              : item.kind === "tool"
                                ? `Using ${load} · the agent keeps running`
                                : `Using ${load}`}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={
                            item.kind === "tool"
                              ? `Stop suggested tool in ${title} (PID ${item.pid})`
                              : `Stop suggested session ${title}`
                          }
                          disabled={!!stopping || gone}
                          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-content/8 px-2.5 text-[12px] font-medium text-content/80 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 dark:hover:text-red-400"
                          onClick={() =>
                            void stopWork(key, () =>
                              item.kind === "tool"
                                ? invoke("resource_stop_tool", {
                                    pid: item.pid,
                                    identity: item.identity,
                                  })
                                : onStopSession(item.sessionId),
                            )
                          }
                        >
                          {stopping === key ? (
                            <>
                              <Loader className="size-3 animate-spin" />
                              Stopping…
                            </>
                          ) : gone ? (
                            <Check className="size-3.5 text-emerald-500" />
                          ) : (
                            "Stop"
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {suggestions.every((item) => ended.has(suggestionKey(item))) &&
            ranked.length === 0 &&
            pressure.active &&
            processes.length > 0 &&
            !byMemory &&
            !loading ? (
              <p
                data-stop-suggestions-none
                className="mt-3 text-[12px] leading-relaxed text-content/55"
              >
                No single MonoCode session stands out (all together{" "}
                {formatCpu(ownCpu)} CPU). Other apps may be the main load.
              </p>
            ) : null}
            {idleBelow ? null : idleSection}
            {processes.length ? (
              <>
                <p className="mt-4 mb-1 text-[11px] font-medium text-content/45">
                  {groups.size} {groups.size === 1 ? "session" : "sessions"}{" "}
                  running
                </p>
                <div
                  ref={lockOverscroll}
                  role="list"
                  aria-label="Running sessions"
                  className="max-h-[min(320px,45dvh)] divide-y divide-stroke overflow-y-auto overscroll-contain"
                >
                  {[...groups].map(([id, rows]) => {
                    const session = sessionFor(id);
                    const title = titleFor(id);
                    const memory = rows.reduce(
                      (sum, row) => sum + row.memoryBytes,
                      0,
                    );
                    return (
                      <div
                        key={id}
                        role="listitem"
                        data-resource-session={id}
                        className="py-3"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-content/5 text-content/50">
                            {session ? (
                              <HarnessIcon harness={session.harness} />
                            ) : (
                              <CircleAlert className="size-3.5" />
                            )}
                          </span>
                          <span
                            className="min-w-0 flex-1 truncate font-medium"
                            title={title}
                          >
                            {title}
                          </span>
                          {session ? (
                            <button
                              type="button"
                              aria-label={`Stop session ${title}`}
                              title="Stop this session and pause queued work"
                              disabled={!!stopping}
                              className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-content/6 px-2.5 text-[12px] text-content/70 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 dark:hover:text-red-400"
                              onClick={() =>
                                void stopWork(`session:${id}`, () =>
                                  onStopSession(id),
                                )
                              }
                            >
                              {stopping === `session:${id}` ? (
                                <>
                                  <Loader className="size-3 animate-spin" />
                                  Stopping…
                                </>
                              ) : (
                                "Stop"
                              )}
                            </button>
                          ) : null}
                        </div>
                        <details className="group/processes ml-[34px] mt-0.5">
                          <summary className="flex cursor-pointer list-none items-center gap-1 text-[11px] text-content/45 hover:text-content/75 [&::-webkit-details-marker]:hidden">
                            <ChevronDown className="size-3 shrink-0 -rotate-90 transition-transform group-open/processes:rotate-0" />
                            {rows.length}{" "}
                            {rows.length === 1 ? "process" : "processes"} ·{" "}
                            {formatMemoryBytes(memory)} memory ·{" "}
                            <span className="tabular-nums">
                              {formatCpu(
                                rows.reduce(
                                  (sum, row) => sum + row.cpuPercent,
                                  0,
                                ),
                              )}{" "}
                              CPU
                            </span>
                          </summary>
                          <div className="mt-2 space-y-2 border-l border-stroke pl-2.5">
                            {rows.map((process) => (
                              <div
                                key={process.identity}
                                className="flex min-w-0 items-center gap-2"
                              >
                                <div className="min-w-0 flex-1">
                                  <code
                                    className="block truncate text-[11px] text-content/65"
                                    title={process.command}
                                  >
                                    {process.command}
                                  </code>
                                  <p
                                    className="truncate text-[10px] tabular-nums text-content/40"
                                    title={process.cwd}
                                  >
                                    {process.cpuPercent.toFixed(0)}% CPU ·{" "}
                                    {formatMemoryBytes(process.memoryBytes)} ·
                                    PID {process.pid}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  aria-label={`${process.agent ? "Stop agent" : "Stop build/tool"} for ${title} (PID ${process.pid})`}
                                  title={
                                    process.agent
                                      ? "Interrupt the agent"
                                      : "Stop this tool; keep the agent running"
                                  }
                                  disabled={
                                    !!stopping || (process.agent && !session)
                                  }
                                  className="shrink-0 rounded px-1.5 py-1 text-[11px] text-content/50 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 dark:hover:text-red-400"
                                  onClick={() =>
                                    void stopWork(process.identity, () =>
                                      process.agent
                                        ? onStopAgent(id)
                                        : invoke("resource_stop_tool", {
                                            pid: process.pid,
                                            identity: process.identity,
                                          }),
                                    )
                                  }
                                >
                                  {stopping === process.identity
                                    ? "Stopping…"
                                    : "Stop"}
                                </button>
                              </div>
                            ))}
                          </div>
                        </details>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : null}
            {idleBelow ? idleSection : null}
            {processes.length || idleSessions.length ? (
              <p className="mt-4 text-[11px] text-content/40">
                Stopping or closing keeps your conversations saved.
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function folderBasename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed) return "";
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/** ps reports CPU per core, so 250% means two and a half cores busy. */
function formatCpu(percent: number): string {
  return `${Math.round(percent)}%`;
}

/** The program a tool runs, without its path or arguments. */
function toolName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? "";
  return first.split("/").pop() || "tool";
}
