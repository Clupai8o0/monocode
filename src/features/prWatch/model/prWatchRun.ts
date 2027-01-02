/** How often a window asks Rust what changed on watched pull requests. */
export const PR_POLL_MS = 60_000;

/** A restart waits this long, then polls once so a pending wake is not stuck until the first minute. */
export const PR_BOOT_MS = 2_000;

/**
 * A smoke run may set this to seconds. It is read once, and only a positive
 * number counts, the same way the snooze menu gates its smoke-only key.
 */
export const SMOKE_PR_POLL_KEY = "monocode.smoke.prPollSeconds";

export function smokePollSeconds(raw: string | null): number | null {
  if (raw == null) {
    return null;
  }
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function pollIntervalMs(smokeSeconds: number | null): number {
  return smokeSeconds == null ? PR_POLL_MS : smokeSeconds * 1000;
}

/** Read the smoke interval once. A missing store, or anything but a positive number, keeps the minute. */
export function readSmokePollSeconds(): number | null {
  try {
    return smokePollSeconds(localStorage.getItem(SMOKE_PR_POLL_KEY));
  } catch {
    return null;
  }
}

/** A tick that is still running is skipped, so two polls never overlap. */
export function beginTick(running: boolean): boolean {
  return !running;
}
