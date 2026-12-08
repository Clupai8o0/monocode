export type ResourceSample = {
  cpuPercent: number | null;
  memoryPressure: number | null;
  stallShare: number;
  swapUsedPercent?: number | null;
  idleSessionsCount?: number | null;
  idleSessionsBytes?: number | null;
};
export type IdleSummary = {
  count: number;
  bytes: number;
  swapUsedPercent: number | null;
};
export const DEFAULT_IDLE_THRESHOLD_HOURS = 6;
export const IDLE_THRESHOLD_OPTIONS = [1, 3, 6, 24] as const;
export const IDLE_NOTICE_MIN_COUNT = 3;
export const IDLE_NOTICE_MIN_BYTES = 512 * 1024 * 1024;
export const IDLE_NOTICE_SWAP_PERCENT = 80;

export const emptyIdleSummary = (): IdleSummary => ({
  count: 0,
  bytes: 0,
  swapUsedPercent: null,
});

export function isIdleNoticeActive(summary: IdleSummary): boolean {
  if (summary.count <= 0) return false;
  if (summary.count >= IDLE_NOTICE_MIN_COUNT) return true;
  if (summary.bytes >= IDLE_NOTICE_MIN_BYTES) return true;
  return (summary.swapUsedPercent ?? 0) >= IDLE_NOTICE_SWAP_PERCENT;
}

export function formatIdleDuration(idleMs: number): string {
  const totalMinutes = Math.max(0, Math.floor(idleMs / 60_000));
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours >= 48) {
    return `${Math.floor(totalHours / 24)}d`;
  }
  if (totalHours >= 1) {
    return `${totalHours}h`;
  }
  return `${Math.max(1, totalMinutes)}m`;
}

export function formatMemoryBytes(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb >= 1024
    ? `${(mb / 1024).toFixed(1)} GB`
    : mb < 1
      ? "<1 MB"
      : `${Math.round(mb)} MB`;
}

export type PressureState = {
  active: boolean;
  high: number;
  low: number;
  lastNotice: number;
  reasons: string[];
};
export const emptyPressure = (): PressureState => ({
  active: false,
  high: 0,
  low: 0,
  lastNotice: -Infinity,
  reasons: [],
});

/** Three high samples to enter, six healthy samples to recover, 60s cooldown. */
export function samplePressure(
  previous: PressureState,
  sample: ResourceSample,
  now: number,
): PressureState {
  const reasons = [
    (sample.cpuPercent ?? 0) >= 85 ? "CPU saturation" : "",
    (sample.memoryPressure ?? 0) >= 2 ? "Memory pressure" : "",
    sample.stallShare >= 0.1 ? "UI stalls" : "",
  ].filter(Boolean);
  const healthy =
    (sample.cpuPercent ?? 0) < 65 &&
    (sample.memoryPressure ?? 0) < 2 &&
    sample.stallShare < 0.03;
  const high = reasons.length ? previous.high + 1 : 0;
  const low = healthy ? previous.low + 1 : 0;
  if (!previous.active && high >= 3 && now - previous.lastNotice >= 60_000)
    return { active: true, high, low, lastNotice: now, reasons };
  if (previous.active && low >= 6)
    return { ...previous, active: false, high: 0, low, reasons: [] };
  return {
    ...previous,
    high,
    low,
    reasons: previous.active && reasons.length ? reasons : previous.reasons,
  };
}
