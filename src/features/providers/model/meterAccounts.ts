import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

/**
 * Logins MonoCode only meters and never runs sessions on, such as a client's
 * Codex seat. Each is a folder named `meter-<name>` under
 * `provider-accounts/<provider>/`. It is never added to `providerAccounts`, so
 * Auto, account pickers, and session creation skip it; only the All usage panel
 * reads its windows.
 */
export type MeterAccount = {
  provider: "codex";
  id: string;
  /** Where the folder points, with `~` for the home folder. */
  home: string;
};

const PREFIX = "meter-";
const SMOKE_SEED_KEY = "monocode.smoke.meterAccounts";

export function isMeterAccount(value: unknown): value is MeterAccount {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    entry.provider === "codex" &&
    typeof entry.id === "string" &&
    entry.id.startsWith(PREFIX) &&
    entry.id.length > PREFIX.length &&
    typeof entry.home === "string"
  );
}

/** "meter-codex-3" reads as "codex-3". */
export function meterAccountName(account: MeterAccount): string {
  return account.id.slice(PREFIX.length);
}

function readSmokeSeed(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const value =
      typeof localStorage.getItem === "function"
        ? localStorage.getItem(SMOKE_SEED_KEY)
        : (localStorage as unknown as Record<string, unknown>)[SMOKE_SEED_KEY];
    return typeof value === "string" ? value : null;
  } catch {
    // Storage can be unavailable in restricted webview or test contexts.
    return null;
  }
}

export async function loadMeterAccounts(): Promise<MeterAccount[]> {
  const seed = readSmokeSeed();
  if (seed !== null) {
    try {
      const parsed: unknown = JSON.parse(seed);
      return Array.isArray(parsed) ? parsed.filter(isMeterAccount) : [];
    } catch {
      // Malformed smoke seed falls back to an empty list rather than invoking Tauri.
      return [];
    }
  }
  try {
    const found = await invoke<unknown>("meter_accounts");
    return Array.isArray(found) ? found.filter(isMeterAccount) : [];
  } catch {
    // Meter-only rows are optional; failing discovery should not block the usage panel.
    return [];
  }
}

/** Read once per mount; a new meter folder shows the next time the panel opens. */
export function useMeterAccounts(): MeterAccount[] {
  const [accounts, setAccounts] = useState<MeterAccount[]>([]);
  useEffect(() => {
    let live = true;
    void loadMeterAccounts().then((found) => {
      if (live) setAccounts(found);
    });
    return () => {
      live = false;
    };
  }, []);
  return accounts;
}
