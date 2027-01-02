import { extractShellScript } from "./preview";

/**
 * `command` for one shell tool event. `prepared` is already a `shellCommandOf` script.
 * An empty object means the event is not a shell call, or carries no script:
 * nothing is remembered here between events, because call ids are only unique
 * inside one chat. A reader that needs the script on a later update keeps it
 * per chat.
 */
export function shellEventFields(
  kind: string | undefined,
  title: string | undefined,
  prepared: string | undefined,
): { command: string } | Record<string, never> {
  if (!prepared || !isShellCall(kind, title)) {
    return {};
  }
  return { command: prepared };
}

/**
 * Stricter than `isExecuteTool`, which titles use: a title that only starts
 * with "Run" does not make a tool a shell.
 */
function isShellCall(kind?: string, title?: string): boolean {
  const key = kind?.trim().toLowerCase() ?? "";
  if (key === "execute" || key === "shell" || key === "bash") {
    return true;
  }
  if (key && key !== "other") {
    return false;
  }
  return /^(bash|shell)$/i.test(title?.trim() ?? "");
}

/** The script of the tool call a permission request asks about. */
export function permissionScript(params: unknown): string | undefined {
  const rec = asRecord(params);
  const subject = asRecord(rec?.subject);
  return extractShellScript(
    asRecord(rec?.toolCall) ??
      asRecord(rec?.tool_call) ??
      asRecord(subject?.toolCall) ??
      subject ??
      rec,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
