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

const BRIEF_KEYS = new Set(["goal", "files", "branch", "check"]);
const BRANCH_RE = /^[\w./-]{1,200}$/;
const BRIEF_CLOSING =
  'When you finish, end your reply with a line "Check: passed" or "Check: failed" and what you ran, and a line "Risks: ..." if there are any.';
const CHECK_LINE_RE = /^\s*check:\s*(passed|failed|pass|fail)\b(.*)$/i;
const RISKS_LINE_RE = /^\s*risks?:\s*(.*)$/i;

/** Parse the CLI's `brief` field. Throws an Error with a plain message on bad input. */
export function parseBrief(input: unknown): SessionBrief {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("brief must be an object");
  }
  const rec = input as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!BRIEF_KEYS.has(key)) {
      throw new Error(`brief does not take ${key}`);
    }
  }

  if (typeof rec.goal !== "string") {
    throw new Error("brief.goal must be text under 2000 characters");
  }
  const goal = rec.goal.trim();
  if (goal.length < 1 || goal.length > 2000) {
    throw new Error("brief.goal must be text under 2000 characters");
  }

  const brief: SessionBrief = { goal };

  if (rec.files !== undefined) {
    if (!Array.isArray(rec.files) || rec.files.length > 50) {
      throw new Error("brief.files must be a list of paths");
    }
    const files: string[] = [];
    for (const item of rec.files) {
      if (typeof item !== "string") {
        throw new Error("brief.files must be a list of paths");
      }
      const trimmed = item.trim();
      if (trimmed.length < 1 || trimmed.length > 500) {
        throw new Error("brief.files must be a list of paths");
      }
      files.push(trimmed);
    }
    if (files.length > 0) {
      brief.files = files;
    }
  }

  if (rec.branch !== undefined) {
    if (typeof rec.branch !== "string") {
      throw new Error("brief.branch must be a branch name");
    }
    const branch = rec.branch.trim();
    if (!BRANCH_RE.test(branch)) {
      throw new Error("brief.branch must be a branch name");
    }
    brief.branch = branch;
  }

  if (rec.check !== undefined) {
    if (typeof rec.check !== "string") {
      throw new Error("brief.check must be text under 500 characters");
    }
    const check = rec.check.trim();
    if (check.length < 1 || check.length > 500) {
      throw new Error("brief.check must be text under 500 characters");
    }
    brief.check = check;
  }

  return brief;
}

/** The worker's first message: the brief as a short card, then the prompt. */
export function briefText(brief: SessionBrief, prompt: string): string {
  const lines = ["Brief", `Goal: ${brief.goal}`];
  if (brief.files && brief.files.length > 0) {
    lines.push(`Files: ${brief.files.join(", ")}`);
  }
  if (brief.branch) {
    lines.push(`Branch: ${brief.branch}`);
  }
  if (brief.check) {
    lines.push(`Check: ${brief.check}`);
  }
  lines.push("", prompt, "", BRIEF_CLOSING);
  return lines.join("\n");
}

/** Capture both the reply and its deduplication key before the queue advances. */
export function captureHandback(
  worker: Pick<Session, "id" | "title" | "branch" | "brief" | "blocks">,
  handedBack: Set<string>,
  at: number,
  forced?: HandbackMeta["outcome"],
): HandbackMeta | null {
  let start = "";
  for (let i = worker.blocks.length - 1; i >= 0; i--) {
    const block = worker.blocks[i];
    if (block.role === "user" && !block.draft) {
      start = block.id;
      break;
    }
  }
  const key = `${worker.id}:${start}`;
  if (handedBack.has(key)) return null;
  handedBack.add(key);
  const last = worker.blocks[worker.blocks.length - 1];
  const outcome = forced ?? (last?.notice === "error" ? "failed"
    : last?.notice === "interrupt" ? "stopped" : "done");
  return handbackFromWorker(worker, outcome, at);
}

/** The handback for a worker whose turn just ended. */
export function handbackFromWorker(
  worker: Pick<Session, "id" | "title" | "branch" | "brief" | "blocks">,
  outcome: HandbackMeta["outcome"],
  at: number,
): HandbackMeta {
  let lastReply: Block | undefined;
  // Only this turn's reply: stop at the user message that started it, so a
  // turn that failed before replying never reuses an older "Check: passed".
  for (let i = worker.blocks.length - 1; i >= 0; i--) {
    if (worker.blocks[i].draft) continue;
    if (worker.blocks[i].role === "user") break;
    if (worker.blocks[i].role === "assistant") {
      lastReply = worker.blocks[i];
      break;
    }
  }

  let check: HandbackCheck = "not reported";
  let checkDetail: string | undefined;
  let risks: string | undefined;
  let changed: string | undefined;

  if (lastReply) {
    const keptLines: string[] = [];
    for (const line of lastReply.text.split(/\r?\n/)) {
      const checkMatch = CHECK_LINE_RE.exec(line);
      if (checkMatch) {
        check = checkMatch[1].toLowerCase().startsWith("pass")
          ? "passed"
          : "failed";
        const detail = checkMatch[2]
          .replace(/^[\s\-:\u2013\u2014]+/, "")
          .trim()
          .slice(0, 200);
        checkDetail = detail || undefined;
        continue;
      }
      const risksMatch = RISKS_LINE_RE.exec(line);
      if (risksMatch) {
        const rawRisks = risksMatch[1].trim();
        risks =
          !rawRisks || rawRisks.toLowerCase() === "none"
            ? undefined
            : rawRisks.slice(0, 300);
        continue;
      }
      keptLines.push(line);
    }

    const firstParagraph = keptLines
      .join("\n")
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .find((p) => p.length > 0);
    if (firstParagraph) {
      changed = firstParagraph.slice(0, 400);
    }
  }

  // A worker in the shared checkout may have an empty branch: fall back to the
  // brief's, and drop the field entirely when neither names one.
  const branch = worker.branch?.trim() || worker.brief?.branch?.trim() || undefined;
  const checkName = worker.brief?.check;
  const meta: HandbackMeta = {
    workerId: worker.id,
    title: worker.title || "Untitled session",
    ...(branch ? { branch } : {}),
    ...(checkName ? { checkName } : {}),
    check,
    ...(checkDetail ? { checkDetail } : {}),
    ...(changed ? { changed } : {}),
    ...(risks ? { risks } : {}),
    outcome,
    at,
  };
  return meta;
}

/** The handback block for the lead's chat. */
export function handbackBlock(meta: HandbackMeta, id: string): Block {
  return {
    id,
    role: "system",
    text: `Handback from ${meta.title}: check ${meta.check}`,
    handback: meta,
  };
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
  const exists = lead.blocks.some(
    (b) => b.handback?.workerId === meta.workerId && b.handback.at === meta.at,
  );
  if (exists) {
    return lead;
  }
  return {
    ...lead,
    blocks: [...lead.blocks, handbackBlock(meta, id)],
  };
}

/** A stored handback, or undefined when it is not a usable one. */
export function restoreHandback(value: unknown): HandbackMeta | undefined {
  if (!value || typeof value !== "object") return undefined;
  const rec = value as Record<string, unknown>;
  const text = (key: string, max: number) =>
    typeof rec[key] === "string" ? (rec[key] as string).slice(0, max) : undefined;
  const workerId = text("workerId", 300);
  const title = text("title", 300);
  const check = rec.check;
  const outcome = rec.outcome;
  if (
    !workerId ||
    title === undefined ||
    (check !== "passed" && check !== "failed" && check !== "not reported") ||
    (outcome !== "done" && outcome !== "failed" && outcome !== "stopped") ||
    typeof rec.at !== "number" ||
    !Number.isFinite(rec.at)
  ) {
    return undefined;
  }
  const meta: HandbackMeta = { workerId, title, check, outcome, at: rec.at };
  const branch = text("branch", 200);
  const checkName = text("checkName", 200);
  const checkDetail = text("checkDetail", 200);
  const changed = text("changed", 400);
  const risks = text("risks", 300);
  if (branch) meta.branch = branch;
  if (checkName) meta.checkName = checkName;
  if (checkDetail) meta.checkDetail = checkDetail;
  if (changed) meta.changed = changed;
  if (risks) meta.risks = risks;
  return meta;
}

/** A stored brief, or undefined when it no longer parses. */
export function restoreBrief(value: unknown): SessionBrief | undefined {
  try {
    return value === undefined ? undefined : parseBrief(value);
  } catch {
    return undefined;
  }
}
