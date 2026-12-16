/**
 * The app side of "Continue in <Harness>" from the model picker. App.tsx
 * registers one host; the picker asks it what a project allows and hands it
 * the pick. Kept as a registry so the picker needs no new props through
 * SessionPane and Composer.
 */
import type { HarnessId } from "./session";

export type ContinueWhenBusy = "wait" | "stop";

export type ContinueHost = {
  /**
   * The project is a client project (only Claude and Codex allowed). With a
   * session id, its project root decides, not a worktree path.
   */
  client: (project: string | undefined, sessionId?: string) => boolean;
  /** "out of quota until 14:00" when every account of the harness is out. */
  outText: (harness: HarnessId, project: string | undefined) => string | undefined;
  /** The chat has a sent turn and can hand its work to a fresh session. */
  canContinue: (sessionId: string) => boolean;
  /** Start the linked session. `whenBusy` says what to do with a running turn. */
  continueTo: (
    sessionId: string,
    harness: HarnessId,
    model: string,
    whenBusy?: ContinueWhenBusy,
  ) => void;
};

let host: ContinueHost | null = null;

export function registerContinueHost(next: ContinueHost | null): () => void
{
  host = next;
  return () => {
    if (host === next) {
      host = null;
    }
  };
}

export function continueHost(): ContinueHost | null
{
  return host;
}
