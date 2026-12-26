import { describe, expect, it } from "vitest";
import type { HostCommand } from "../../connections/model/protocol";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import { setup } from "../../sessions/runtime/sessionRuntime.testkit";
import {
  buildEntry, lookPaths, needsContent, phoneCommand, pickSessions, projectsFor,
  type HubChat,
} from "./phoneHub";

const now = 1_800_000_000_000;
const cutoff = now - 14 * 86_400_000;
const client = "/Users/me/Documents/projects/Upwork/private";
const row: SessionSummary = {
  id: "chat", title: "Example", harness: "codex", cwd: "/work/example",
  runtimeMode: "supervised", model: "model", createdAt: cutoff, updatedAt: now,
};
const session: Session = {
  ...row, modelSettings: {},
  blocks: Array.from({ length: 65 }, (_, i) => ({ id: String(i), role: "user", text: "message" })),
};
const chat: HubChat = { row, session };

describe("Mac mirror", () => {
  it("uses the published cwd for rail duplicates so remote matches are exact", () => {
    const projects = projectsFor([buildEntry(chat, true)]);
    expect(lookPaths(["/pin", "/pin/"], projects)).toEqual(["/pin", row.cwd]);
    expect(lookPaths([row.cwd + "/"], projects)).toEqual([row.cwd]);
  });

  it("filters before taking the most recent 200, without privileging pins", () => {
    const chats = Array.from({ length: 201 }, (_, i) => ({
      row: { ...row, id: String(i), updatedAt: cutoff + i, pinned: i === 0 },
    }));
    const selected = pickSessions([...chats, { row: { ...row, archived: true } }], now);
    expect(selected).toHaveLength(200);
    expect(selected[0].row.id).toBe("200");
    expect(selected.at(-1)?.row.id).toBe("1");
    expect(pickSessions(chats.slice(0, 2), now + 1).map(c => c.row.id)).toEqual(["1"]);
  });

  it("takes client paths when a phone may see them, but never a remote shell", () => {
    const now = row.updatedAt;
    const picked = pickSessions([
      { row: { ...row, id: "a", cwd: client } },
      { row: { ...row, id: "b", worktreeCwd: client }, session: { ...session, cwd: client } },
      { row: { ...row, id: "c", cwd: "remote://lab/Documents/projects/upwork/x" } },
    ], now, true);
    expect(picked.map(chat => chat.row.id)).toEqual(["a", "b"]);
  });

  it("excludes remote shells and client paths in history, live chats and worktrees", () => {
    const hidden = [
      { row: { ...row, cwd: client } },
      { row: { ...row, worktreeCwd: client }, session },
      { row: { ...row, cwd: "remote://lab/remote" } },
      { row, session: { ...session, cwd: client } },
      { row, session: { ...session, worktreeCwd: "~/Documents/projects/x/../upwork/proj" } },
    ];
    expect(pickSessions(hidden, now)).toEqual([]);
    const entries = [buildEntry(chat, true), buildEntry({ row: { ...row, id: "two" } }, false)];
    expect(projectsFor(entries)).toEqual([
      { id: entries[0].summary.projectId, cwd: row.cwd, name: "example" },
    ]);
  });

  it("publishes the idle session fixture decoded by the phone, including explicit null run ids", async () => {
    const idle: Session = {
      ...session, blocks: [
        { id: "prompt", role: "user", text: "Run tests" },
        { id: "ask", role: "approval", text: "Allow?", approval: { requestId: 7, decided: "allow" } },
        { id: "reply", role: "assistant", text: "Tests passed" },
      ],
    };
    const entry = buildEntry({ row, session: idle }, true);
    expect(entry.summary.runId).toBeNull();
    expect(entry.content?.runId).toBeNull();
    await expect(JSON.stringify(entry, null, 2) + "\n").toMatchFileSnapshot(
      "../../../../phone/core/src/jvmTest/resources/mac-idle-session.json",
    );
  });

  it("sends a host snapshot of the tail with the live turn and pending input", () => {
    const live: HubChat = {
      ...chat, session: { ...session, pendingQuestion: { requestId: 1, questions: [] } },
      runtime: { revision: 4, phase: "running", turn: { seq: 8 } },
    };
    const entry = buildEntry(live, true);
    expect(entry.summary).toMatchObject({
      id: "chat", harness: "codex", updatedAt: now, needsInput: true, status: "running", runId: "turn-8",
    });
    expect(entry.content).toMatchObject({
      runId: "turn-8", status: "running", projectId: entry.summary.projectId,
      session: { id: "chat", blocks: session.blocks.slice(-60) },
    });
    expect(session.blocks).toHaveLength(65);
    expect(buildEntry({ row, session: { ...session, harness: "cursor", busy: true } }, true)
      .summary).toMatchObject({ harness: "cursor", status: "running" });
  });

  it("keeps pending input before the latest 60 blocks without duplicating recent asks", () => {
    const ask = { id: "ask", role: "approval" as const, text: "Allow?", approval: { requestId: 1 } };
    const done = { ...ask, id: "done", approval: { requestId: 0, decided: "deny" as const } };
    const recent = { ...ask, id: "new", approval: { requestId: 3 } };
    const pendingQuestion = { requestId: 2, questions: [] };
    const blocks = [done, ask, ...session.blocks, recent];
    const entry = buildEntry({ row, session: { ...session, pendingQuestion, blocks } }, true);
    expect(entry.content?.session.blocks.map(block => block.id))
      .toEqual([ask, ...blocks.slice(-60)].map(block => block.id));
    expect(entry.content?.session.pendingQuestion).toEqual(pendingQuestion);
    expect(entry.summary.needsInput).toBe(true);
  });

  it("includes content only for a new key, a changed key or a hub request", () => {
    const entry = buildEntry(chat, true);
    expect(needsContent(chat, undefined, new Set())).toBe(true);
    expect(needsContent(chat, entry, new Set())).toBe(false);
    expect(needsContent({ row }, entry, new Set(["chat"]))).toBe(true);
    expect(needsContent({ ...chat, row: { ...row, updatedAt: now + 1 } }, entry, new Set())).toBe(true);
    expect(needsContent({ ...chat, runtime: { phase: "idle", revision: 1 } }, entry, new Set())).toBe(true);
    expect(buildEntry(chat, false)).not.toHaveProperty("content");
  });
});

describe("phone commands", () => {
  const ids = { commandId: "abc", sessionId: "chat", requestId: 9, runId: "other" };
  it("delivers Allow to the provider exactly once through a real SessionRuntime", () => {
    const h = setup();
    h.send("question");
    h.turns[0].sink.accepted();
    h.turns[0].sink.event({ type: "approval.requested", requestId: 9, title: "Run tests" });
    const command = phoneCommand({ type: "approve", ...ids, decision: "allow" })!;
    expect(h.runtime.dispatch(command).accepted).toBe(true);
    expect(h.runtime.dispatch(command).accepted).toBe(false);
    expect(h.port.respondApproval).toHaveBeenCalledExactlyOnceWith(9, "allow");
  });
  it("maps decisions and replies to runtime request ids", () => {
    for (const decision of ["allow", "deny"] as const) {
      expect(phoneCommand({ type: "approve", ...ids, decision })).toEqual({
        type: "approve", requestId: 9, decision,
      });
    }
    const reply = { kind: "answered", answers: { one: ["A"] } } as const satisfies
      Extract<HostCommand, { type: "answer" }>["reply"];
    expect(phoneCommand({ type: "answer", ...ids, reply })).toEqual({ type: "answer", requestId: 9, reply });
  });

  it("maps cancellation and text, and refuses other operations", () => {
    expect(phoneCommand({ type: "cancel", ...ids })).toEqual({ type: "stop" });
    expect(phoneCommand({ type: "send", ...ids, text: "Go", intent: "plan" })).toMatchObject({
      type: "send", message: { id: expect.any(String), text: "Go", attachments: [], intent: "plan" },
    });
    expect(phoneCommand({ type: "compact", ...ids })).toBeUndefined();
  });
});
