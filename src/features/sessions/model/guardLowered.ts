import { enforcesDangerGuard } from "../../../integrations/harness/core/dangerGuard";
import type { RuntimeMode } from "./session";

/**
 * A Mono's full access leans on a check only some providers have (see
 * `dangerGuard.ts`). Moving its chat to a provider without that check puts
 * the chat on Auto, and this remembers it so the way back restores full
 * access and so the Mono's habit runs follow the chat meanwhile.
 */
const KEY = "monocode.monoGuardLowered.v1";

function read(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function write(ids: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // Without storage the chat simply stays on the mode it was given.
  }
}

/** A key is a chat's id, or `mono:<id>` for the Mono its habits belong to. */
export function markGuardLowered(sessionId: string): void {
  const ids = read();
  if (!ids.includes(sessionId)) write([...ids, sessionId]);
}

export function clearGuardLowered(sessionId: string): void {
  const ids = read();
  if (ids.includes(sessionId)) write(ids.filter((id) => id !== sessionId));
}

export function guardLowered(sessionId: string): boolean {
  return read().includes(sessionId);
}

/** The mode a habit run gets, given its Mono's chat and provider. */
export function habitRunMode(
  saved: RuntimeMode | undefined,
  harness: string,
  monoKey: string,
): RuntimeMode {
  const mode = saved ?? "full-access";
  return mode === "full-access" &&
    !enforcesDangerGuard(harness) &&
    guardLowered(monoKey)
    ? "auto"
    : mode;
}
