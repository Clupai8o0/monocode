/**
 * The order of a "Continue in <Harness>" move while the old agent may still be
 * running: the new session starts only once the old one is confirmed idle, and
 * a confirmation that never comes becomes a choice, not a silent start.
 */

export type IdleResult = "idle" | "timeout";

/** How long to wait for the old agent to confirm it is idle. */
export const CONTINUE_IDLE_TIMEOUT_MS = 15_000;

export function awaitIdle(
  idle: Promise<unknown>,
  timeoutMs: number,
): Promise<IdleResult> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    idle.then(
      () => {
        clearTimeout(timer);
        resolve("idle");
      },
      () => {
        clearTimeout(timer);
        resolve("timeout");
      },
    );
  });
}

export async function continueAfterTurn(deps: {
  /** Stop the turn first ("Stop and continue"); absent for "Wait for it". */
  stop?: () => Promise<unknown>;
  /** Resolves when the old agent has really stopped writing. */
  idle: () => Promise<unknown>;
  timeoutMs: number;
  start: () => void;
  /** The old agent did not confirm in time: true starts the new one anyway. */
  confirmStartAnyway: () => Promise<boolean>;
  onStopFailed?: (error: unknown) => void;
}): Promise<void> {
  // The timeout covers the stop too: a cancel that never settles must end
  // in the choice, not in a continuation stuck pending.
  const state: { failure?: { error: unknown } } = {};
  const settled = (async () => {
    if (deps.stop) {
      try {
        await deps.stop();
      } catch (error) {
        state.failure = { error };
        return;
      }
    }
    await deps.idle();
  })();
  const result = await awaitIdle(settled, deps.timeoutMs);
  if (state.failure) {
    deps.onStopFailed?.(state.failure.error);
    return;
  }
  if (result === "idle") {
    deps.start();
    return;
  }
  const anyway = await deps.confirmStartAnyway();
  // The stop can fail while the choice is open: never start after that.
  const late = state.failure as { error: unknown } | undefined;
  if (late) {
    deps.onStopFailed?.(late.error);
    return;
  }
  if (anyway) deps.start();
}

/** Follow-ups queued (also later ones) while a continuation waits need a hold. */
export function queueNeedsHold(queued: number, paused: boolean): boolean {
  return queued > 0 && !paused;
}

/** A hold the continuation itself put on the queue is not the user's pause. */
export function continueHoldReason<T extends string>(
  heldByContinue: boolean,
  actual: T | undefined,
): T | "stopped" | undefined {
  return heldByContinue ? "stopped" : actual;
}

/**
 * "Wait for it" with follow-ups queued: the queue moves to the new session
 * with the brief (spec rule 5), so the old harness must not drain it first.
 */
export function holdQueueForContinue(queued: number, hold: () => void): void {
  if (queued > 0) hold();
}
