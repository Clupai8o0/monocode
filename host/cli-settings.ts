import { isAbsolute } from "node:path";
import { REMOTE_PROVIDERS } from "../src/features/connections/model/protocol";
import { RUNTIME_MODES } from "../src/features/sessions/model/session";
import type { HostStore } from "./store";

export const CLI_SETTING_KEYS = ["sessions.harness", "sessions.model", "sessions.mode", "projects.parent"] as const;
type CliSettingKey = (typeof CLI_SETTING_KEYS)[number];

export function requireCliSettingKey(key: unknown): CliSettingKey {
  const found = CLI_SETTING_KEYS.find((candidate) => candidate === key);
  if (!found) {
    throw new Error(`Unknown setting ${String(key)}; use one of ${CLI_SETTING_KEYS.join(", ")}`);
  }
  return found;
}

export function readCliSettings(store: HostStore): Record<CliSettingKey, string | null> {
  const read = store.db.prepare("SELECT value FROM metadata WHERE key=?");
  return Object.fromEntries(CLI_SETTING_KEYS.map((key) => {
    const row = read.get(`setting:${key}`);
    return [key, row ? String(row.value) : null];
  })) as Record<CliSettingKey, string | null>;
}

export function writeCliSetting(store: HostStore, key: string, value: unknown): string | null {
  const setting = requireCliSettingKey(key);
  if (value === null) {
    store.db.prepare("DELETE FROM metadata WHERE key=?").run(`setting:${setting}`);
    return null;
  }
  switch (setting) {
    case "sessions.harness":
      if (!REMOTE_PROVIDERS.some((provider) => provider === value)) {
        throw new Error(`Unknown harness ${String(value)}`);
      }
      break;
    case "sessions.mode":
      if (!RUNTIME_MODES.some((mode) => mode === value)) {
        throw new Error(`Unknown permission mode ${String(value)}`);
      }
      break;
    case "sessions.model":
      if (typeof value !== "string" || value.length < 1 || value.length > 200 || value.includes("\0")) {
        throw new Error(`Invalid model ${String(value)}`);
      }
      break;
    case "projects.parent":
      if (typeof value !== "string" || !isAbsolute(value)) {
        throw new Error("projects.parent must be an absolute path");
      }
      break;
  }
  const text = String(value);
  store.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)")
    .run(`setting:${setting}`, text);
  return text;
}
