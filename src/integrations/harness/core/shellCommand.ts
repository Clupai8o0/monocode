import { isExecuteTool } from "./preview";

/**
 * `command` for one shell tool event. `prepared` is already `shellCommandOf`.
 * An empty object means the event is not a shell call, or carries no script:
 * nothing is remembered here between events, because call ids are only unique
 * inside one chat. A reader that needs the script on a later update keeps it
 * per chat.
 */
export function shellEventFields(
  _callId: string,
  kind: string | undefined,
  title: string | undefined,
  prepared: string | undefined,
  _status?: string,
): { command: string } | Record<string, never> {
  if (!prepared || !isExecuteTool(kind, title)) {
    return {};
  }
  return { command: prepared };
}
