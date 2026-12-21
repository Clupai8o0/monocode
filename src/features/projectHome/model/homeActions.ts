import type { Session } from "../../sessions/model/session";

/**
 * Slot 13b: what project home's sections can do in the window. App registers
 * these once, so the sections under a new chat's composer and the project
 * home dialog act the same without threading callbacks through every pane.
 */
export type ProjectHomeActions = {
  /** Focus an existing session (Needs you rows, started Ready items). */
  openSession: (sessionId: string) => void;
  /** New chat in `project` with `prompt` in its composer, not sent. */
  newChat: (project: string, prompt: string) => void;
  /** Reads a session at render time (titles for Needs you rows). */
  lookupSession: (sessionId: string) => Session | undefined;
};

let actions: ProjectHomeActions | null = null;

export function registerProjectHomeActions(next: ProjectHomeActions): () => void {
  actions = next;
  return () => {
    if (actions === next) actions = null;
  };
}

/** Null until App has mounted (tests and the smoke page may leave it unset). */
export function projectHomeActions(): ProjectHomeActions | null {
  return actions;
}
