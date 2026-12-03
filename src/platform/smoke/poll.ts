export type SleepFn = (ms: number) => Promise<void>;
export type NowFn = () => number;

export async function pollUntil(
  probe: () => boolean,
  options: {
    intervalMs: number;
    timeoutMs: number;
    sleep: SleepFn;
    now: NowFn;
  },
): Promise<{ ok: boolean; ms: number }> {
  const start = options.now();
  while (options.now() - start <= options.timeoutMs) {
    if (probe()) {
      return { ok: true, ms: options.now() - start };
    }
    await options.sleep(options.intervalMs);
  }
  return { ok: false, ms: options.now() - start };
}

/** Succeeds when `probe` (text present) stays false for the whole window. */
export async function pollUntilNot(
  probe: () => boolean,
  options: {
    intervalMs: number;
    timeoutMs: number;
    sleep: SleepFn;
    now: NowFn;
  },
): Promise<{ ok: boolean; ms: number }> {
  const start = options.now();
  if (!probe()) {
    return { ok: true, ms: 0 };
  }
  while (options.now() - start <= options.timeoutMs) {
    if (!probe()) {
      return { ok: true, ms: options.now() - start };
    }
    await options.sleep(options.intervalMs);
  }
  return { ok: false, ms: options.now() - start };
}
