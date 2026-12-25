import type { HostChatRequest } from "../src/features/connections/model/protocol";
import { pendingApproval } from "../src/features/phoneHub/model/limits";
import type { Block, Session } from "../src/features/sessions/model/session";

const LINE = 140;
const TITLE = 400;
const DETAIL = 600;
const QUESTION = 4000;

/** A line of prose without its Markdown marks, "" when it says nothing. */
function plain(raw: string): string {
  // A card shows 140 characters, and a huge line makes the patterns slow.
  const line = raw.slice(0, 2000).trim();
  // Also table rules and `---`.
  if (/^[\s|:*_-]*$/.test(line)) return "";
  return line.replace(/^(?:#+\s+|>\s*|[-*]\s+|\d+\.\s+)+/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first or last line of a message. Code only when there is nothing else. */
function lineOf(text: string, last: boolean): string {
  let fence: string | undefined;
  let prose = "";
  let code = "";
  for (const raw of text.split("\n")) {
    const mark = raw.match(/^\s*(```+|~~~+)/)?.[1];
    if (mark && !fence) {
      fence = mark;
    } else if (mark && raw.trim() === mark && mark.startsWith(fence!)) {
      fence = undefined;
    } else if (fence) {
      if (last || !code) code = raw.slice(0, 2000).trim() || code;
    } else {
      const line = plain(raw);
      if (line && !last) return line;
      prose = line || prose;
    }
  }
  return prose || code;
}

function says(block: Block, running: boolean): string {
  if (running) {
    if (block.role === "tool" || block.role === "approval") return block.tool?.title?.trim() || block.text;
    if (block.role === "reasoning") return "Thinking";
    if (block.role === "user") return "Starting";
  }
  const message = block.role === "assistant" || (!running && block.role === "system" && !!block.notice);
  return message && block.text ? lineOf(block.text, running) : "";
}

/** What the agent is doing now, or the start of what it said last. */
export function chatLine(session: Session, running: boolean): string {
  for (let index = session.blocks.length - 1; index >= 0; index--) {
    const block = session.blocks[index];
    if (block.internal || block.draft) continue;
    const line = says(block, running).replace(/\s+/g, " ").trim();
    if (!line) continue;
    if (line.length <= LINE) return line;
    const space = line.lastIndexOf(" ", LINE - 1);
    // Never half of a two-part character.
    return `${line.slice(0, space > 0 ? space : LINE - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
  }
  return "";
}

/** The approval or question a card can answer. */
export function chatRequest(session: Session, runId: string | null): HostChatRequest | undefined {
  if (runId === null || session.worktreeRemoved) return undefined;
  const approvals = session.blocks.filter(pendingApproval);
  const [block] = approvals;
  if (block) {
    const title = block.tool?.title?.trim() || block.text;
    // Claude's detail for a command is the command again, as "Bash: npm test".
    const detail = block.tool?.detail?.replace(/^Bash: /, "") === title ? undefined : block.tool?.detail;
    // A person decides on what they read, so anything left out is marked.
    const cut = !title || title.length > TITLE || (detail?.length ?? 0) > DETAIL || !!block.tool?.detailOmitted;
    return {
      kind: "approval",
      runId,
      requestId: block.approval!.requestId,
      title: title.slice(0, TITLE),
      ...(detail ? { detail: detail.slice(0, DETAIL) } : {}),
      ...(cut ? { cut } : {}),
      count: approvals.length,
    };
  }
  const prompt = session.pendingQuestion;
  if (!prompt) return undefined;
  const [question] = prompt.questions;
  const count = prompt.questions.length;
  return {
    kind: "question",
    runId,
    requestId: prompt.requestId,
    ...(count === 1 && JSON.stringify(question).length <= QUESTION ? { question } : {}),
    count,
  };
}
