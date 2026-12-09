import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MonoContributions } from "../model/monoContributions";

/** Last results by Mono, so reopening shows them at once. */
const loaded = new Map<string, MonoContributions>();

/** The command takes at most this many ids. */
const MAX_SESSIONS = 2000;

/**
 * Drop malformed or surplus ids so one bad entry cannot fail the whole request.
 * Callers list the newest sessions last.
 */
export function requestIds(sessionIds: readonly string[]): string[] {
  const valid = [...new Set(sessionIds)].filter((id) =>
    /^[A-Za-z0-9_-]+$/.test(id),
  );
  return valid.slice(-MAX_SESSIONS).sort();
}

/** Clear cached contributions; intended for tests. */
export function clearMonoContributionsCache(): void {
  loaded.clear();
}

/**
 * A Mono's git contributions, read on mount and whenever `refreshKey` changes.
 * Never polls; rejects silently so the calendar falls back to turns only.
 */
export function useMonoContributions(
  monoId: string,
  sessionIds: readonly string[],
  refreshKey?: number,
): MonoContributions | undefined {
  const [entry, setEntry] = useState<{
    monoId: string;
    data?: MonoContributions;
  }>(() => ({
    monoId,
    data: loaded.get(monoId),
  }));
  const idsKey = useMemo(
    () => JSON.stringify(requestIds(sessionIds)),
    [sessionIds],
  );

  useEffect(() => {
    const ids = JSON.parse(idsKey) as string[];
    if (ids.length === 0) return;
    let live = true;
    let pending: Promise<MonoContributions>;
    try {
      pending = invoke<MonoContributions>("mono_contributions", {
        sessionIds: ids,
      });
    } catch {
      return;
    }
    void pending.then(
      (next) => {
        if (!live) return;
        loaded.set(monoId, next);
        setEntry({ monoId, data: next });
      },
      () => {
        // Show turns only without surfacing an error banner.
      },
    );
    return () => {
      live = false;
    };
  }, [monoId, idsKey, refreshKey]);

  return entry.monoId === monoId ? entry.data : loaded.get(monoId);
}
