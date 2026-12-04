import { afterEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../core/types";

type Frame = { id: number; method: string; params?: Record<string, unknown> };
const child = vi.hoisted(() => ({
  sent: [] as Frame[],
  line: (_line: string) => undefined as void,
}));
const receive = (frame: unknown) => child.line(JSON.stringify(frame));
vi.mock("../../core/child", () => ({
  resolveCodexBinary: async () => ({ path: "/fake/codex" }),
  spawnChild: async () => undefined,
  killChild: async () => undefined,
  restoreMonoCodexAgentState: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (line: string) => void) => {
    child.line = line;
  },
  writeChild: async (_id: string, line: string) => {
    const frame = JSON.parse(line) as Frame;
    child.sent.push(frame);
    if (frame.id === 880 && !frame.method) {
      throw new Error("Broken pipe");
    }
    if (frame.method === "initialize") {
      receive({ id: frame.id, result: {} });
    } else if (frame.method === "thread/start") {
      receive({ id: frame.id, result: { thread: { id: "thread" } } });
    } else if (frame.method === "turn/interrupt") {
      receive({ id: frame.id, result: {} });
    }
  },
}));

const {
  sendCodexTurn,
  compactCodexContext,
  cancelCodexTurn,
  respondCodexApproval,
  forgetCodexSession,
  __codexTestReset,
} = await import("./codex");
const tick = async () => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};

afterEach(async () => {
  await forgetCodexSession("stale-test");
  __codexTestReset();
  child.sent.length = 0;
});

it.each([
  { stopped: false, early: false },
  { stopped: true, early: false },
  { stopped: true, early: true },
])(
  "drops obsolete text and completion before the next start reply; stopped=$stopped early=$early",
  async ({ stopped, early }) => {
    const config = {
      sessionId: "stale-test",
      cwd: "/repo",
      model: "codex:fake",
      runtimeMode: "supervised" as const,
      attachments: [],
      onTurnResult: () => undefined,
    };
    const first = sendCodexTurn({
      ...config,
      text: "first",
      onEvent: () => undefined,
    });
    await vi.waitFor(() =>
      expect(child.sent.filter((f) => f.method === "turn/start")).toHaveLength(
        1,
      ),
    );
    const start = child.sent.find((f) => f.method === "turn/start")!;
    if (!early) {
      receive({ id: start.id, result: { turn: { id: "old" } } });
      receive({
        method: "turn/started",
        params: { threadId: "thread", turn: { id: "old" } },
      });
    }
    await tick();
    if (stopped) {
      await cancelCodexTurn(config.sessionId);
    }
    const completion = {
      method: "turn/completed",
      params: {
        threadId: "thread",
        turn: { id: "old", status: stopped ? "interrupted" : "completed" },
      },
    };
    receive(completion);
    if (early) {
      receive({ id: start.id, result: { turn: { id: "old" } } });
    }
    await first;
    const events: HarnessEvent[] = [];
    let finished = false;
    const second = sendCodexTurn({
      ...config,
      text: "second",
      onEvent: (event) => events.push(event),
    }).then(() => {
      finished = true;
    });
    void second.catch(() => undefined);
    await vi.waitFor(() =>
      expect(child.sent.filter((f) => f.method === "turn/start")).toHaveLength(
        2,
      ),
    );
    receive({
      method: "item/agentMessage/delta",
      params: {
        threadId: "thread",
        turnId: "old",
        itemId: "old-item",
        delta: "stale text",
      },
    });
    receive(completion);
    await tick();
    expect(
      events.some(
        (e) => e.type === "message.delta" && e.text.includes("stale"),
      ),
    ).toBe(false);
    const nextStart = child.sent.filter((f) => f.method === "turn/start")[1];
    receive({ id: nextStart.id, result: { turn: { id: "new" } } });
    await tick();
    expect(finished).toBe(false);
    receive({
      method: "item/agentMessage/delta",
      params: { threadId: "thread", turnId: "new", delta: "own reply" },
    });
    receive({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "new", status: "completed" } },
    });
    await second;
    expect(events.filter((e) => e.type === "message.delta")).toEqual([
      { type: "message.delta", text: "own reply" },
    ]);
  },
);

it.each(["turn", "compaction"] as const)(
  "recovers on the next send after a %s permission response write fails",
  async (kind) => {
    const events: HarnessEvent[] = [];
    const config = {
      sessionId: "stale-test",
      cwd: "/repo",
      model: "codex:fake",
      runtimeMode: "supervised" as const,
      attachments: [],
      onEvent: (event: HarnessEvent) => events.push(event),
    };
    const method = kind === "turn" ? "turn/start" : "thread/compact/start";
    const first =
      kind === "turn"
        ? sendCodexTurn({ ...config, text: "first" })
        : compactCodexContext(config);
    void first.catch(() => undefined);
    await vi.waitFor(() =>
      expect(child.sent.filter((f) => f.method === method)).toHaveLength(1),
    );
    receive({
      id: child.sent.find((f) => f.method === method)!.id,
      result: { turn: { id: "old" } },
    });
    receive({
      method: "turn/started",
      params: { threadId: "thread", turn: { id: "old" } },
    });
    await tick();
    receive({
      id: 880,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread", itemId: "tool", command: "pwd" },
    });
    const approval = events.find((e) => e.type === "approval.requested");
    expect(approval?.type).toBe("approval.requested");
    if (approval?.type === "approval.requested") {
      respondCodexApproval(config.sessionId, approval.requestId, "allow");
    }
    await expect(first).rejects.toThrow("Broken pipe");
    // Codex may still be running the old turn: it is asked to stop.
    expect(
      child.sent.filter(
        (f) => f.method === "turn/interrupt" && f.params?.turnId === "old",
      ),
    ).toHaveLength(1);
    events.length = 0;
    let finished = false;
    const second = sendCodexTurn({ ...config, text: "second" }).then(() => {
      finished = true;
    });
    void second.catch(() => undefined);
    await vi.waitFor(() =>
      expect(child.sent.filter((f) => f.method === "turn/start")).toHaveLength(
        kind === "turn" ? 2 : 1,
      ),
    );
    receive({
      id: child.sent.filter((f) => f.method === "turn/start").at(-1)!.id,
      result: { turn: { id: "new" } },
    });
    receive({
      method: "turn/started",
      params: { threadId: "thread", turn: { id: "new" } },
    });
    await tick();
    expect(events).toContainEqual({
      type: "turn.started",
      providerTurnId: "new",
    });
    receive({
      method: "item/agentMessage/delta",
      params: { threadId: "thread", turnId: "new", delta: "own reply" },
    });
    receive({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "new", status: "completed" } },
    });
    await vi.waitFor(() => expect(finished).toBe(true), { timeout: 500 });
    await second;
    expect(events).toContainEqual({ type: "message.delta", text: "own reply" });
  },
);

it("a failed start reply after an early end does not settle the next turn", async () => {
  const config = {
    sessionId: "stale-test",
    cwd: "/repo",
    model: "codex:fake",
    runtimeMode: "supervised" as const,
    attachments: [],
    onEvent: () => undefined,
  };
  const first = sendCodexTurn({ ...config, text: "first" });
  void first.catch(() => undefined);
  await vi.waitFor(() =>
    expect(child.sent.filter((f) => f.method === "turn/start")).toHaveLength(1),
  );
  receive({
    method: "turn/started",
    params: { threadId: "thread", turn: { id: "early" } },
  });
  receive({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id: "early", status: "completed" } },
  });
  receive({
    id: child.sent.find((f) => f.method === "turn/start")!.id,
    error: { code: -32000, message: "start failed" },
  });
  await expect(first).rejects.toThrow("start failed");
  let finished = false;
  const second = sendCodexTurn({ ...config, text: "second" }).then(() => {
    finished = true;
  });
  await vi.waitFor(() =>
    expect(child.sent.filter((f) => f.method === "turn/start")).toHaveLength(2),
  );
  receive({
    id: child.sent.filter((f) => f.method === "turn/start").at(-1)!.id,
    result: { turn: { id: "new" } },
  });
  await tick();
  expect(finished).toBe(false);
  receive({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id: "new", status: "completed" } },
  });
  await vi.waitFor(() => expect(finished).toBe(true), { timeout: 500 });
  await second;
});

it("a late completion for a turn 40 turns ago does not end the next turn", async () => {
  const config = {
    sessionId: "stale-test",
    cwd: "/repo",
    model: "codex:fake",
    runtimeMode: "supervised" as const,
    attachments: [],
    onEvent: () => undefined,
  };
  const starts = () => child.sent.filter((f) => f.method === "turn/start");
  const done = (id: string) => ({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id, status: "completed" } },
  });
  for (let i = 0; i < 40; i++) {
    const turn = sendCodexTurn({ ...config, text: `turn ${i}` });
    await vi.waitFor(() => expect(starts()).toHaveLength(i + 1));
    receive({ id: starts()[i].id, result: { turn: { id: `t-${i}` } } });
    await tick();
    receive(done(`t-${i}`));
    await turn;
  }
  // Idle between turns: the oldest turn's completion arrives again.
  receive(done("t-0"));
  await tick();
  let finished = false;
  const next = sendCodexTurn({ ...config, text: "next" }).then(() => {
    finished = true;
  });
  await vi.waitFor(() => expect(starts()).toHaveLength(41));
  receive({ id: starts()[40].id, result: { turn: { id: "next" } } });
  await tick();
  expect(finished).toBe(false);
  receive(done("next"));
  await vi.waitFor(() => expect(finished).toBe(true), { timeout: 500 });
  await next;
});
