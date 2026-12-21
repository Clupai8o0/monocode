import { useSyncExternalStore } from "react";
import { powerTimer } from "../../power/model/powerTimers";
import { loadCostReport, type CostReport } from "../data/costReport";

const START_DELAY_MS = 4_000;
const POLL_MS = 5 * 60_000;

type CostSnapshot = {
  report: CostReport | null;
  loadedAt: number;
  loading: boolean;
  error: string | null;
};

let snapshot: CostSnapshot = {
  report: null,
  loadedAt: 0,
  loading: false,
  error: null,
};
const listeners = new Set<() => void>();
let pending: Promise<void> | null = null;
let firstScanAt: number | undefined;
let mounts = 0;
let stopScans: (() => void) | undefined;

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSnapshot() {
  return snapshot;
}

export function useCostReport() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function publish(next: CostSnapshot) {
  snapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

/** `asked`: the user opened the panel or pressed refresh, so skip the start-up delay. */
export function refreshCostIfStale(
  maxAgeMs = 60_000,
  asked = false,
): Promise<void> {
  if (pending) {
    return pending;
  }
  const now = Date.now();
  if (
    (!asked &&
      (firstScanAt === undefined || now < firstScanAt || document.hidden)) ||
    (snapshot.report && now - snapshot.loadedAt < maxAgeMs)
  ) {
    return Promise.resolve();
  }

  pending = loadCostReport().then(
    (report) => {
      pending = null;
      publish({ report, loadedAt: Date.now(), loading: false, error: null });
    },
    (error: unknown) => {
      pending = null;
      publish({
        ...snapshot,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  );
  publish({ ...snapshot, loading: true, error: null });
  return pending;
}

/** Multiple footers share one timer and keep the same cache across remounts. */
export function startCostScans() {
  mounts++;
  if (mounts === 1) {
    firstScanAt ??= Date.now() + START_DELAY_MS;
    const poll = () => void refreshCostIfStale();
    const catchUp = () => void refreshCostIfStale(POLL_MS);
    let stopPoll: (() => void) | undefined;
    const timer = setTimeout(
      () => {
        catchUp();
        stopPoll = powerTimer(poll, POLL_MS, "poll");
      },
      Math.max(0, firstScanAt - Date.now()),
    );
    document.addEventListener("visibilitychange", catchUp);
    stopScans = () => {
      clearTimeout(timer);
      stopPoll?.();
      document.removeEventListener("visibilitychange", catchUp);
    };
  }
  return () => {
    mounts--;
    if (mounts === 0) {
      stopScans?.();
      stopScans = undefined;
    }
  };
}
