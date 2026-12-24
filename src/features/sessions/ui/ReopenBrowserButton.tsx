import { useEffect, useState } from "react";
import { reopenHarnessLogin } from "../../../integrations/harness/core/auth";
import type { HarnessId } from "../model/session";

/** Long enough for a cold browser to show its window, so a second click does
 * not stop the sign-in whose page is just about to appear. */
const OPENING_MS = 5_000;

/** Restarts a sign-in that waits on a browser page nobody can see. */
export function ReopenBrowserButton({ harness, accountId, label = "Browser didn’t open? Try again", className = "" }: {
  harness: HarnessId;
  accountId?: string;
  label?: string;
  className?: string;
}) {
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(false), OPENING_MS);
    return () => clearTimeout(timer);
  }, [opening]);

  return (
    <button
      type="button"
      // Not `disabled`, which would drop keyboard focus.
      aria-disabled={opening}
      className={`rounded text-[11px] leading-4 text-content/55 transition-colors hover:text-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-disabled:cursor-default ${className}`}
      onClick={() => {
        if (opening) return;
        setOpening(true);
        void reopenHarnessLogin(harness, accountId);
      }}
    >
      <span aria-live="polite">{opening ? "Opening the browser…" : label}</span>
    </button>
  );
}
