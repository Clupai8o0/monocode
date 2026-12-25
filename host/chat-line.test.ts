import { describe, expect, it } from "vitest";
import type { Block, Session } from "../src/features/sessions/model/session";
import { chatLine, chatRequest } from "./chat-line";

let count = 0;
function block(role: Block["role"], text: string, more: Partial<Block> = {}): Block {
  return { id: `b${count++}`, role, text, ...more };
}
function session(blocks: Block[], more: Partial<Session> = {}): Session {
  return { blocks, ...more } as Session;
}
const line = (running: boolean, ...blocks: Block[]) => chatLine(session(blocks), running);
const approval = (requestId: number, tool: Block["tool"], text = "text", decided?: "allow") =>
  block("approval", text, { tool, approval: { requestId, decided } });

describe("chatLine", () => {
  it("says what a running chat is doing, from its newest block", () => {
    const said = block("assistant", "First\n\nLast one\n\n");
    for (const status of [undefined, "in_progress", "completed", "failed"]) {
      expect(line(true, said, block("tool", "text", { tool: { title: "Read  a\nfile", status } }))).toBe("Read a file");
    }
    expect(line(true, approval(1, undefined, "Run tests"))).toBe("Run tests");
    expect(line(true, said, block("reasoning", "hmm"))).toBe("Thinking");
    expect(line(true, said)).toBe("Last one");
    expect(line(true, said, block("user", "Go"))).toBe("Starting");
    expect(line(true, said, block("assistant", ""))).toBe("Last one");
  });

  it("says how a quiet chat's last message or notice starts", () => {
    const said = block("assistant", "\nFirst\nLast");
    const tool = block("tool", "Read");
    expect(line(false, said, tool, block("system", "status"), block("user", "next"))).toBe("First");
    expect(line(false, said, block("system", "Stopped by you.", { notice: "interrupt" }))).toBe("Stopped by you.");
    expect(line(false, block("system", "Failed", { notice: "error" }), said)).toBe("First");
    expect(line(false, tool)).toBe("");
    expect(line(false)).toBe("");
  });

  it("skips hidden prompts and drafts", () => {
    const said = block("assistant", "Done");
    expect(line(true, said, block("user", "x", { internal: true }), block("user", "y", { draft: true }))).toBe("Done");
    expect(line(false, said, block("assistant", "secret", { internal: true }))).toBe("Done");
  });

  it("takes off Markdown marks and passes over fences and rules", () => {
    for (const mark of ["## ", "> ", "- ", "* ", "1. ", "> - "]) {
      expect(line(false, block("assistant", `${mark}Item`))).toBe("Item");
    }
    expect(line(false, block("assistant", "**Bold** __too__ `code` [text](http://x.y)"))).toBe("Bold too code text");
    expect(line(false, block("assistant", "---\n|---|:-:|\n```ts\nconst a = 1;\n```\nAfter"))).toBe("After");
    expect(line(true, block("assistant", "Before\n```\nconst a = 1;\n```"))).toBe("Before");
    expect(line(true, block("assistant", "Before\n```\nstill streaming"))).toBe("Before");
    expect(line(false, block("assistant", "```\nonly\ncode\n```"))).toBe("only");
    expect(line(true, block("assistant", "```\nonly\ncode\n```"))).toBe("code");
    expect(line(false, block("assistant", "Older"), block("assistant", "---"))).toBe("Older");
  });

  it("cuts a long line at a word", () => {
    const long = line(false, block("assistant", "word ".repeat(100)));
    expect(long).toBe(`${"word ".repeat(28).trim()}…`);
    expect(long.length).toBeLessThanOrEqual(140);
    expect(line(false, block("assistant", "x".repeat(500)))).toBe(`${"x".repeat(139)}…`);
    expect(line(false, block("assistant", "x".repeat(140)))).toHaveLength(140);
  });
});

describe("chatRequest", () => {
  it("is nothing without a run, with the worktree gone or with nothing waiting", () => {
    const waiting = [approval(1, { title: "Run" })];
    expect(chatRequest(session(waiting), null)).toBeUndefined();
    expect(chatRequest(session(waiting, { worktreeRemoved: true }), "r")).toBeUndefined();
    expect(chatRequest(session([approval(1, { title: "Run" }, "", "allow")]), "r")).toBeUndefined();
  });

  it("gives the oldest waiting approval and how many there are", () => {
    const blocks = [
      approval(1, { title: "Done" }, "", "allow"),
      approval(2, { title: " Run ", detail: "npm test\n-- all" }),
      approval(3, { title: "Next" }),
    ];
    const question = { requestId: 9, questions: [] };
    expect(chatRequest(session(blocks, { pendingQuestion: question }), "r")).toStrictEqual(
      { kind: "approval", runId: "r", requestId: 2, title: "Run", detail: "npm test\n-- all", count: 2 },
    );
    expect(chatRequest(session([approval(1, { title: " ", detail: "Run it" }, "Run it")]), "r")).toStrictEqual(
      { kind: "approval", runId: "r", requestId: 1, title: "Run it", count: 1 },
    );
    expect(chatRequest(session([approval(1, { title: "npm test", detail: "Bash: npm test" })]), "r")).toStrictEqual(
      { kind: "approval", runId: "r", requestId: 1, title: "npm test", count: 1 },
    );
  });

  it("marks whatever it leaves out", () => {
    const ask = (tool: Block["tool"], text?: string) => chatRequest(session([approval(1, tool, text)]), "r");
    expect(ask({ title: "t".repeat(400), detail: "d".repeat(600) })).not.toHaveProperty("cut");
    expect(ask({ title: "t".repeat(401) })).toMatchObject({ title: "t".repeat(400), cut: true });
    expect(ask({ title: "t", detail: "d".repeat(601) })).toMatchObject({ detail: "d".repeat(600), cut: true });
    expect(ask({ title: "t", detailOmitted: true })).toMatchObject({ cut: true });
    expect(ask(undefined, "")).toMatchObject({ title: "", cut: true });
  });

  it("carries a question only when a card can show all of it", () => {
    const one = { id: "q", prompt: "Which?", multiSelect: false, allowCustom: true, options: [] };
    const ask = (...questions: (typeof one)[]) =>
      chatRequest(session([], { pendingQuestion: { requestId: 4, questions } }), "r");
    expect(ask(one)).toStrictEqual({ kind: "question", runId: "r", requestId: 4, question: one, count: 1 });
    expect(ask(one, one)).toStrictEqual({ kind: "question", runId: "r", requestId: 4, count: 2 });
    expect(ask({ ...one, prompt: "?".repeat(4000) })).toStrictEqual({ kind: "question", runId: "r", requestId: 4, count: 1 });
  });
});
