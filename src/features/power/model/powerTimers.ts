import { powerClock, powerInterval, subscribePower } from "./powerMode";

/** `poll` fetches or checks something; `clock` only re-renders a time display. */
export type PowerPace = "poll" | "clock";

/**
 * A repeating timer whose gap follows power saving: `powerInterval` for polls,
 * `powerClock` for clocks. A power change re-arms the pending wait at once (it
 * does not run `run`), so leaving power saving never waits out a long gap.
 * Returns a disposer.
 */
export function powerTimer(
  run: () => void,
  ms: number,
  pace: PowerPace,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const gap = () => (pace === "poll" ? powerInterval(ms) : powerClock(ms));
  const arm = () => {
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (stopped) {
        return;
      }
      run();
      if (!stopped) {
        arm();
      }
    }, gap());
  };
  let lastGap = gap();
  const unsubscribe = subscribePower(() => {
    const next = gap();
    if (next !== lastGap && !stopped) {
      lastGap = next;
      arm();
    }
  });
  arm();
  return () => {
    stopped = true;
    unsubscribe();
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}
