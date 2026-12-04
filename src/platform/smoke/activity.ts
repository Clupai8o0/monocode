/**
 * How much the page does on its own over a window of time: animation frames it
 * drew, timer callbacks that fired, and CSS/Web animations still running at the
 * end. Unlike CPU time it does not move with the load on the machine, so it
 * compares power modes fairly. Timers made with `setInterval` before the sample
 * starts are not seen (every power-aware timer re-arms with `setTimeout`).
 */
export type ActivitySample = {
  frames: number;
  timers: number;
  animations: number;
};

export async function sampleActivity(ms: number): Promise<ActivitySample> {
  const original = {
    raf: window.requestAnimationFrame,
    timeout: window.setTimeout,
    interval: window.setInterval,
  };
  const frameTimes = new Set<number>();
  let timers = 0;
  const counted =
    (callback: TimerHandler) =>
    (...args: unknown[]) => {
      timers += 1;
      if (typeof callback === "function") {
        (callback as (...a: unknown[]) => void)(...args);
      }
    };
  window.requestAnimationFrame = (callback) =>
    original.raf.call(window, (time) => {
      frameTimes.add(time);
      callback(time);
    });
  // Both wrappers return the browser's own timer id, so clearTimeout still works.
  window.setTimeout = ((
    callback: TimerHandler,
    delay?: number,
    ...rest: unknown[]
  ) =>
    original.timeout.call(
      window,
      counted(callback),
      delay,
      ...rest,
    )) as unknown as typeof window.setTimeout;
  window.setInterval = ((
    callback: TimerHandler,
    delay?: number,
    ...rest: unknown[]
  ) =>
    original.interval.call(
      window,
      counted(callback),
      delay,
      ...rest,
    )) as unknown as typeof window.setInterval;
  try {
    await new Promise<void>((resolve) => {
      original.timeout.call(window, resolve, ms);
    });
  } finally {
    window.requestAnimationFrame = original.raf;
    window.setTimeout = original.timeout;
    window.setInterval = original.interval;
  }
  const animations =
    typeof document.getAnimations === "function"
      ? document
          .getAnimations()
          .filter((animation) => animation.playState === "running").length
      : 0;
  return { frames: frameTimes.size, timers, animations };
}
