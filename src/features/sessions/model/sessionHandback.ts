/**
 * Slot 6b: the brief a lead gives a session it starts, and the handback card
 * the lead gets when that session's turn ends. Pure: callers pass sessions.
 */
import type { Block, Session } from "./session";

/** What a started session is asked to do; sent as its first message. */
export type SessionBrief = {
  /** One or more sentences: what "done" looks like. */
  goal: string;
  /** Files the worker should start from. */
  files?: string[];
  /** Branch the worker works on. */
  branch?: string;
  /** The command or check that decides "done", e.g. "npm test". */
  check?: string;
};

export type HandbackCheck = "passed" | "failed" | "not reported";

/** A started session's report, shown as a card in its lead's chat. */
export type HandbackMeta = {
  workerId: string;
  title: string;
  /** The worker's branch, when known. */
  branch?: string;
  /** The check named in the brief, when there was one. */
  checkName?: string;
  check: HandbackCheck;
  /** The text after "Check: passed|failed", trimmed, at most 200 chars. */
  checkDetail?: string;
  /** First paragraph of the worker's last reply (Check/Risks lines removed), at most 400 chars. */
  changed?: string;
  /** Text after a "Risks:" line, at most 300 chars. */
  risks?: string;
  /** How the turn ended. */
  outcome: "done" | "failed" | "stopped";
  /** Epoch ms. */
  at: number;
};

/** Parse the CLI's `brief` field. Throws an Error with a plain message on bad input. */
export function parseBrief(input: unknown): SessionBrief {
  void input;
  throw new Error("not implemented");
}

/** The worker's first message: the brief as a short card, then the prompt. */
export function briefText(brief: SessionBrief, prompt: string): string {
  void brief;
  void prompt;
  throw new Error("not implemented");
}

/** The handback for a worker whose turn just ended. */
export function handbackFromWorker(
  worker: Pick<Session, "id" | "title" | "branch" | "brief" | "blocks">,
  outcome: HandbackMeta["outcome"],
  at: number,
): HandbackMeta {
  void worker;
  void outcome;
  void at;
  throw new Error("not implemented");
}

/** The handback block for the lead's chat. */
export function handbackBlock(meta: HandbackMeta, id: string): Block {
  void meta;
  void id;
  throw new Error("not implemented");
}

/**
 * The lead with the handback appended. One card per worker turn: a second
 * call for the same worker with the same `at` returns the lead unchanged.
 */
export function addHandback(
  lead: Session,
  meta: HandbackMeta,
  id: string,
): Session {
  void lead;
  void meta;
  void id;
  throw new Error("not implemented");
}
