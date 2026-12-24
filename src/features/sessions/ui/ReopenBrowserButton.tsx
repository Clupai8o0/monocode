import { useEffect, useState } from "react";
import {
  LOGIN_OPENING_MS,
  reopenHarnessLogin,
} from "../../../integrations/harness/core/auth";
import type { HarnessId } from "../model/session";

/** Restarts a sign-in that waits on a browser page nobody can see. */
export function ReopenBrowserButton({ harness, accountId, className = "" }: {
  harness: HarnessId;
  accountId?: string;
  className?: string;
}) {
  const [result, setResult] = useState<"opening" | "queued" | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), LOGIN_OPENING_MS);
    return () => clearTimeout(timer);
  }, [result]);

  return (
    <button
      type="button"
      // Not `disabled`, which would drop keyboard focus.
      aria-disabled={result != null}
      className={`rounded text-[11px] leading-4 text-content/55 transition-colors hover:text-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-disabled:cursor-default ${className}`}
      onClick={() => {
        if (result) return;
        setResult("opening");
        void reopenHarnessLogin(harness, accountId).then((waiting) => {
          if (!waiting) setResult("queued");
        });
      }}
    >
      <span aria-live="polite">
        {result === "opening"
          ? "Opening the browser…"
          : result === "queued"
            ? "Waiting for another sign-in to finish"
            : "Browser didn’t open? Try again"}
      </span>
    </button>
  );
}
