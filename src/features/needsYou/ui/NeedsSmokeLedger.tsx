import { useEffect, useState } from "react";
import { bannerCountsForSmoke } from "../../notifications/model/notifications";
import { NEEDS_KINDS, type NeedsLedger } from "../model/needsYou";

/** Smoke scripts seed this to "1" to show the ledger. */
export const NEEDS_SMOKE_LEDGER_KEY = "monocode.smoke.needsLedger";

export function needsSmokeLedgerOn(): boolean {
  try {
    return localStorage.getItem(NEEDS_SMOKE_LEDGER_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Per kind: keys lit, times lit, times cleared, keys live now and banner
 * decisions (first and again), as data attributes a smoke step can match,
 * e.g. `[data-needs-ledger][data-approval-lit="1"][data-approval-cleared="1"]`.
 */
export function needsLedgerAttrs(
  ledger: NeedsLedger,
  banners: ReadonlyMap<string, number>,
): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const kind of NEEDS_KINDS) {
    let keys = 0;
    let lit = 0;
    let cleared = 0;
    for (const stat of ledger.stats().values()) {
      if (stat.kind !== kind) continue;
      keys += 1;
      lit += stat.lit;
      cleared += stat.cleared;
    }
    let live = 0;
    for (const item of ledger.current().values()) {
      if (item.kind === kind) live += 1;
    }
    attrs[`data-${kind}-keys`] = String(keys);
    attrs[`data-${kind}-lit`] = String(lit);
    attrs[`data-${kind}-cleared`] = String(cleared);
    attrs[`data-${kind}-live`] = String(live);
  }
  for (const [kind, count] of banners) {
    attrs[`data-banner-${kind}`] = String(count);
  }
  return attrs;
}

/**
 * Smoke only: an invisible 1px element carrying the needs-you ledger. The
 * smoke runner only matches visible elements, so it is on screen, not hidden.
 */
export function NeedsSmokeLedger({
  ledger,
  version,
}: {
  ledger: NeedsLedger;
  version: number;
}) {
  // Re-alerts fire from a timer, so banner counts are polled too.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 250);
    return () => clearInterval(timer);
  }, []);
  const attrs = needsLedgerAttrs(ledger, bannerCountsForSmoke());
  return (
    <div
      data-needs-ledger=""
      data-version={version}
      {...attrs}
      aria-hidden="true"
      style={{
        position: "fixed",
        left: 0,
        bottom: 0,
        width: 1,
        height: 1,
        opacity: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    />
  );
}
