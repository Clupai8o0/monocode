import { useCallback, useSyncExternalStore } from "react";
import { usageLimitFromError } from "../model/usageLimit";
import { runtimeFor, runtimeNotice, subscribeRuntimeRegistry } from "./appRuntimes";
import type { HoldReason, RuntimeFailure, RuntimeSnapshot } from "./runtimeTypes";

const noop = () => () => undefined;

/** The session's runtime snapshot, or undefined when it has no runtime. */
export function useRuntimeSnapshot(sessionId: string | undefined): RuntimeSnapshot | undefined {
  const runtime = useSyncExternalStore(subscribeRuntimeRegistry, () =>
    sessionId ? runtimeFor(sessionId) : undefined,
  );
  const subscribe = useCallback(
    (listener: () => void) => (runtime ? runtime.subscribe(listener) : noop()),
    [runtime],
  );
  return useSyncExternalStore(subscribe, () => runtime?.snapshot());
}

/** Why the session's queue is held, or undefined. Re-renders only when it changes. */
export function useHoldReason(sessionId: string | undefined): HoldReason | undefined {
  const find = () => (sessionId ? runtimeFor(sessionId) : undefined);
  const runtime = useSyncExternalStore(subscribeRuntimeRegistry, find, find);
  const subscribe = useCallback(
    (listener: () => void) => (runtime ? runtime.subscribe(listener) : noop()),
    [runtime],
  );
  const read = () => runtime?.snapshot().holdReason;
  return useSyncExternalStore(subscribe, read, read);
}

function isUsageLimitFailure(failure: RuntimeFailure | undefined): boolean {
  if (!failure) return false;
  if (failure.kind === "limit") return true;
  return Boolean(
    usageLimitFromError(failure.detail ?? "") ||
      usageLimitFromError(failure.message),
  );
}

/**
 * Plain-language line above the composer when the last turn failed, with
 * Retry. Reads the runtime directly.
 */
export function RuntimeNotice({
  sessionId,
  hasUsageLimit = false,
}: {
  sessionId?: string;
  hasUsageLimit?: boolean;
}) {
  const snapshot = useRuntimeSnapshot(sessionId);
  const notice = snapshot ? runtimeNotice(snapshot) : undefined;
  if (!notice || !sessionId) {
    return null;
  }
  if (hasUsageLimit && isUsageLimitFailure(snapshot?.failure)) {
    return null;
  }
  return (
    <div
      role="status"
      data-testid="runtime-notice"
      className="mb-2 flex items-center gap-3 rounded-lg bg-[var(--color-surface-2,rgba(127,127,127,0.12))] px-3 py-2 text-[13px]"
    >
      <span className="min-w-0 flex-1">{notice.text}</span>
      {notice.retry ? (
        <button
          type="button"
          className="shrink-0 rounded-md px-2 py-1 font-medium hover:bg-[rgba(127,127,127,0.18)]"
          onClick={() => runtimeFor(sessionId)?.dispatch({ type: "retry" })}
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}
