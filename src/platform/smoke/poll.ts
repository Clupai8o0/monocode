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

/** Poll with immediate check, MutationObserver, and interval fallback. */
export async function waitUntilDom(
  probe: () => boolean,
  options: {
    timeoutMs: number;
    intervalMs: number;
    sleep: SleepFn;
    now: NowFn;
    root?: ParentNode;
    subscribe?: (check: () => void) => () => void;
  },
): Promise<{ ok: boolean }> {
  const start = options.now();
  const root = options.root ?? document.body;

  if (probe()) {
    return { ok: true };
  }

  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | undefined;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      unsubscribe?.();
      resolve({ ok });
    };

    const check = () => {
      if (probe()) finish(true);
    };

    const observer = new MutationObserver(() => check());
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    unsubscribe = options.subscribe?.(check);
    if (settled) unsubscribe?.();

    const poll = async () => {
      while (!settled && options.now() - start <= options.timeoutMs) {
        check();
        if (settled) return;
        await options.sleep(options.intervalMs);
        check();
        if (settled) return;
      }
      if (!settled) finish(false);
    };

    void poll();
  });
}