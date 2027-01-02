import { describe, expect, it, vi, beforeEach } from "vitest";

const sent: string[] = [];
/** Spawns and kills in the order they happened, as "spawn:<id>" and "kill:<id>". */
const childOps: string[] = [];
let spawnGate: Promise<void> | undefined;
let onLine: ((line: string) => void) | undefined;
let onExit: ((code: number | null) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveGrokBinary: async () => ({ path: "/fake/grok" }),
  spawnChild: async (id: string) => {
    childOps.push(`spawn:${id}`);
    await spawnGate;
  },
  killChild: async (id: string) => {
    childOps.push(`kill:${id}`);
  },
  unwatchChild: () => undefined,
  watchChild: (
    _id: string,
    line: (l: string) => void,
    exit: (c: number | null) => void,
  ) => {
    onLine = line;
    onExit = exit;
  },
  writeChild: async (_id: string, line: string) => {
    sent.push(line);
  },
}));

const {
  cancelGrokTurn,
  compactGrokContext,
  forgetGrokEarlyStop,
  sendGrokTurn,
  respondGrokApproval,
  stopGrokSession,
} = await import("./grok");
import type { HarnessEvent } from "../../core/types";

function reply(id: number, result: unknown) {
  onLine!(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
const parse = () => sent.map((s) => JSON.parse(s));
const waitFor = async (pred: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(
    `timed out waiting for ${label}; sent=${JSON.stringify(parse().map((m) => m.method ?? `reply:${m.id}`))}`,
  );
};

const initResult = {
  protocolVersion: 1,
  authMethods: [{ id: "cached_token" }],
  _meta: {
    defaultAuthMethodId: "cached_token",
    modelState: {
      currentModelId: "grok-4.6",
      availableModels: [
        {
          modelId: "grok-4.6",
          name: "Grok 4.6",
          _meta: { totalContextTokens: 500000 },
        },
      ],
    },
  },
};

async function handshake() {
  await waitFor(
    () => parse().some((m) => m.method === "initialize"),
    "initialize",
  );
  reply(parse().find((m) => m.method === "initialize")!.id, initResult);
  await waitFor(
    () => parse().some((m) => m.method === "authenticate"),
    "authenticate",
  );
  reply(parse().find((m) => m.method === "authenticate")!.id, {});
  await waitFor(
    () => parse().some((m) => m.method === "session/new"),
    "session/new",
  );
  reply(parse().find((m) => m.method === "session/new")!.id, {
    sessionId: "S1",
    models: { currentModelId: "grok-4.6" },
  });
}

describe("grok live turn sequence", () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it("authenticates, selects the model, and prompts", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendGrokTurn({
      sessionId: "t1",
      cwd: "/repo",
      model: "grok:grok-4.6",
      modelSettings: { effort: "high" },
      runtimeMode: "supervised",
      text: "hey",
      attachments: [
        {
          id: "image-1",
          name: "screenshot.png",
          mimeType: "image/png",
          kind: "image",
          size: 3,
          data: "YWJj",
        },
      ],
      onEvent: (e) => events.push(e),
    });
    await handshake();
    await waitFor(
      () => parse().some((m) => m.method === "session/set_mode"),
      "set_mode",
    );
    reply(parse().find((m) => m.method === "session/set_mode")!.id, {});
    await waitFor(
      () => parse().some((m) => m.method === "session/prompt"),
      "prompt",
    );
    const promptRequest = parse().find((m) => m.method === "session/prompt")!;
    expect(promptRequest.params.prompt).toEqual([
      { type: "text", text: "hey" },
      { type: "image", mimeType: "image/png", data: "YWJj" },
    ]);
    reply(promptRequest.id, {
      stopReason: "end_turn",
    });
    await turn;
    expect(events.some((e) => e.type === "session.providerBound")).toBe(true);
    expect(parse().some((m) => m.method === "authenticate")).toBe(true);
    await stopGrokSession("t1");
  });

  it("surfaces a supervised permission request instead of auto-approving", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendGrokTurn({
      sessionId: "t2",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text: "run git",
      attachments: [],
      onEvent: (e) => events.push(e),
    });
    await handshake();
    await waitFor(
      () => parse().some((m) => m.method === "session/prompt"),
      "prompt",
    );
    const promptId = parse().find((m) => m.method === "session/prompt")!.id;
    onLine!(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/request_permission",
        params: {
          sessionId: "S1",
          toolCall: {
            toolCallId: "call_a",
            title: "Execute `git status`",
            kind: "execute",
            rawInput: { variant: "Bash", command: "git status" },
          },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject-once", name: "Reject", kind: "reject_once" },
          ],
        },
      }),
    );
    await waitFor(
      () => events.some((e) => e.type === "approval.requested"),
      "approval.requested",
    );
    respondGrokApproval("t2", 1, "allow");
    await waitFor(
      () => parse().some((m) => m.id === 1 && m.result),
      "permission response",
    );
    const response = parse().find((m) => m.id === 1 && m.result);
    expect(response.result.outcome.optionId).toBe("allow-once");
    reply(promptId, { stopReason: "end_turn" });
    await turn;
    await stopGrokSession("t2");
  });

  it("routes a late exit to the current turn's listener", async () => {
    const turn1Events: HarnessEvent[] = [];
    const turn2Events: HarnessEvent[] = [];
    const base = {
      sessionId: "t3",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised" as const,
      attachments: [],
    };

    const turn1 = sendGrokTurn({
      ...base,
      text: "hey",
      onEvent: (e) => turn1Events.push(e),
    });
    await handshake();
    await waitFor(
      () => parse().some((m) => m.method === "session/prompt"),
      "prompt t1",
    );
    reply(parse().find((m) => m.method === "session/prompt")!.id, {
      stopReason: "end_turn",
    });
    await turn1;

    sent.length = 0;
    const turn2 = sendGrokTurn({
      ...base,
      text: "again",
      onEvent: (e) => turn2Events.push(e),
    });
    await waitFor(
      () => parse().some((m) => m.method === "session/prompt"),
      "prompt t2",
    );
    onExit!(1);
    await turn2.catch(() => undefined);

    expect(turn2Events.some((e) => e.type === "session.ended")).toBe(true);
    expect(turn1Events.some((e) => e.type === "session.ended")).toBe(false);
    await stopGrokSession("t3");
  });

  it("compacts with Grok's ACP extension instead of a slash-command prompt", async () => {
    const turn = sendGrokTurn({
      sessionId: "t4",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text: "hey",
      attachments: [],
      onEvent: () => undefined,
    });
    await handshake();
    await waitFor(
      () => parse().some((message) => message.method === "session/prompt"),
      "session/prompt",
    );
    const prompt = parse().find(
      (message) => message.method === "session/prompt",
    )!;
    reply(prompt.id, { stopReason: "end_turn" });
    await turn;
    sent.length = 0;

    const compact = compactGrokContext({
      sessionId: "t4",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () =>
        parse().some(
          (message) => message.method === "_x.ai/compact_conversation",
        ),
      "compact_conversation",
    );
    const request = parse().find(
      (message) => message.method === "_x.ai/compact_conversation",
    )!;
    expect(request.params).toEqual({ sessionId: "S1" });
    expect(parse().some((message) => message.method === "session/prompt")).toBe(
      false,
    );
    reply(request.id, {});
    await compact;
    await stopGrokSession("t4");
  });

  it("says the turn was accepted once the prompt is out, before any reply", async () => {
    const accepted = vi.fn();
    const turn = sendGrokTurn({
      sessionId: "t5",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text: "hey",
      attachments: [],
      onEvent: () => undefined,
      onAccepted: accepted,
    });
    await handshake();
    expect(accepted).not.toHaveBeenCalled();
    await waitFor(
      () => parse().some((m) => m.method === "session/prompt"),
      "prompt",
    );
    await waitFor(() => accepted.mock.calls.length > 0, "accepted");
    expect(accepted).toHaveBeenCalledOnce();
    reply(parse().find((m) => m.method === "session/prompt")!.id, {
      stopReason: "end_turn",
    });
    await turn;
    expect(accepted).toHaveBeenCalledOnce();
    await stopGrokSession("t5");
  });

  it("does not call a turn accepted when its prompt never goes out", async () => {
    const accepted = vi.fn();
    const turn = sendGrokTurn({
      sessionId: "t6",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text: "hey",
      attachments: [],
      onEvent: () => undefined,
      onAccepted: accepted,
    });
    await waitFor(
      () => parse().some((m) => m.method === "initialize"),
      "initialize",
    );
    onExit!(1);
    await turn.catch(() => undefined);
    expect(accepted).not.toHaveBeenCalled();
    await stopGrokSession("t6");
  });

  function send(sessionId: string, text: string) {
    return sendGrokTurn({
      sessionId,
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text,
      attachments: [],
      onEvent: () => undefined,
    });
  }

  async function finishTurn(turn: Promise<void>) {
    let settled = false;
    const done = turn.finally(() => {
      settled = true;
    });
    const answered = new Set<string>();
    const answers: Record<string, unknown> = {
      initialize: initResult,
      authenticate: {},
      "session/new": { sessionId: "S1", models: { currentModelId: "grok-4.6" } },
      "session/set_mode": {},
      // Reply even to an unexpected prompt so the test can check what was sent.
      "session/prompt": { stopReason: "end_turn" },
    };
    const replies = waitFor(() => {
      for (const m of parse()) {
        if (m.method in answers && !answered.has(m.method)) {
          answered.add(m.method);
          reply(m.id, answers[m.method]);
        }
      }
      return settled;
    }, "turn to finish");
    await Promise.all([done, replies]);
  }

  it("skips a turn that Stop reached while the app was still preparing it", async () => {
    await cancelGrokTurn("early-stop");
    await finishTurn(send("early-stop", "cancel me"));
    expect(parse().some((m) => m.method === "session/prompt")).toBe(false);
    await stopGrokSession("early-stop");
  });

  it("forgets an early Stop once the app starts the next message", async () => {
    await cancelGrokTurn("early-next");
    forgetGrokEarlyStop("early-next");
    await finishTurn(send("early-next", "next"));
    expect(parse().some((m) => m.method === "session/prompt")).toBe(true);
    await stopGrokSession("early-next");
  });

  it("keeps an early Stop for a message that is already on its way", async () => {
    const turn = send("early-start", "cancel me");
    await waitFor(() => parse().some((m) => m.method === "initialize"), "initialize");
    await cancelGrokTurn("early-start");
    forgetGrokEarlyStop("early-start");
    await finishTurn(turn);
    expect(parse().some((m) => m.method === "session/prompt")).toBe(false);
    await stopGrokSession("early-start");
  });

  it("sends no prompt when Stop and the kill land while Grok is still starting", async () => {
    const turn = send("t7", "stopped before it began").catch(() => undefined);
    // Stop on the runtime: the interrupt, then the kill, with no session yet.
    await cancelGrokTurn("t7");
    await stopGrokSession("t7");
    await finishTurn(turn);
    expect(parse().some((m) => m.method === "session/prompt")).toBe(false);

    // The stop is spent: the next message starts as usual, with no stop in between.
    sent.length = 0;
    const next = send("t7", "after the stop");
    await handshake();
    await waitFor(
      () => parse().some((m) => m.method === "session/prompt"),
      "prompt after stop",
    );
    reply(parse().find((m) => m.method === "session/prompt")!.id, {
      stopReason: "end_turn",
    });
    await next;
    await stopGrokSession("t7");
  });

  const stages = ["spawn", "initialize", "session/new"] as const;
  it.each(stages)(
    "kills the child and sends nothing more when Stop lands during %s",
    async (stage) => {
      const id = `stage-${stage}`;
      const base = {
        sessionId: id,
        cwd: "/repo",
        model: "grok:grok-4.6",
        runtimeMode: "supervised" as const,
        attachments: [],
        onEvent: () => undefined,
      };
      childOps.length = 0;
      let openSpawn = () => undefined as void;
      if (stage === "spawn") {
        spawnGate = new Promise<void>((resolve) => {
          openSpawn = resolve;
        });
      }
      let settled = false;
      let failed: unknown;
      const turn = sendGrokTurn({ ...base, text: "stopped while starting" })
        .catch((error) => {
          failed = error;
        })
        .finally(() => {
          settled = true;
        });
      if (stage === "spawn") {
        await waitFor(() => childOps.includes(`spawn:${id}`), "spawn");
      } else {
        await waitFor(() => parse().some((m) => m.method === "initialize"), "initialize");
        if (stage === "session/new") {
          reply(parse().find((m) => m.method === "initialize")!.id, initResult);
          await waitFor(() => parse().some((m) => m.method === "authenticate"), "authenticate");
          reply(parse().find((m) => m.method === "authenticate")!.id, {});
          await waitFor(() => parse().some((m) => m.method === "session/new"), "session/new");
        }
      }
      const before = parse().length;
      await cancelGrokTurn(id);
      await stopGrokSession(id);
      spawnGate = undefined;
      openSpawn();
      await waitFor(() => settled, "the stopped send to settle");
      await turn;
      expect(failed).toBeUndefined();
      // Nothing more goes to a start that was stopped, and its child is killed after it was spawned.
      expect(parse().slice(before).map((m) => m.method).filter(Boolean)).toEqual([]);
      expect(childOps.lastIndexOf(`kill:${id}`)).toBeGreaterThan(childOps.lastIndexOf(`spawn:${id}`));

      sent.length = 0;
      const next = sendGrokTurn({ ...base, text: "after the stop" });
      await handshake();
      await waitFor(() => parse().some((m) => m.method === "session/prompt"), "prompt after stop");
      reply(parse().find((m) => m.method === "session/prompt")!.id, { stopReason: "end_turn" });
      await next;
      await stopGrokSession(id);
    },
  );

  it("does not compact when Stop and the kill land while Grok is still starting", async () => {
    const base = {
      sessionId: "t8",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised" as const,
      onEvent: () => undefined,
    };
    childOps.length = 0;
    let settled = false;
    let failed: unknown;
    const compact = compactGrokContext(base)
      .catch((error) => {
        failed = error;
      })
      .finally(() => {
        settled = true;
      });
    await waitFor(() => parse().some((m) => m.method === "initialize"), "initialize");
    const before = parse().length;
    await cancelGrokTurn("t8");
    await stopGrokSession("t8");
    // Without the stop reaching the start, this would wait out the 12 s start-up timeout.
    await waitFor(() => settled, "the stopped compaction to settle");
    await compact;
    expect(failed).toBeUndefined();
    expect(parse().slice(before).map((m) => m.method).filter(Boolean)).toEqual([]);
    expect(childOps.lastIndexOf("kill:t8")).toBeGreaterThan(childOps.lastIndexOf("spawn:t8"));

    // The next message starts as usual.
    sent.length = 0;
    const next = sendGrokTurn({ ...base, text: "after the stop", attachments: [] });
    await handshake();
    await waitFor(() => parse().some((m) => m.method === "session/prompt"), "prompt after stop");
    reply(parse().find((m) => m.method === "session/prompt")!.id, { stopReason: "end_turn" });
    await next;
    await stopGrokSession("t8");
  });

  it("puts the script of an approval request on its call", async () => {
    const events: HarnessEvent[] = [];
    const script = "git push\ngh pr view 5";
    const turn = sendGrokTurn({
      sessionId: "t-script",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text: "run git",
      attachments: [],
      onEvent: (e) => events.push(e),
    });
    await handshake();
    await waitFor(() => parse().some((m) => m.method === "session/prompt"), "prompt");
    const promptId = parse().find((m) => m.method === "session/prompt")!.id;
    onLine!(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "session/request_permission",
      params: {
        sessionId: "S1",
        toolCall: {
          toolCallId: "call_script",
          title: "Execute",
          kind: "execute",
          rawInput: { command: script },
        },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    }));
    await waitFor(() => events.some((e) => e.type === "approval.requested"), "approval.requested");
    expect(events.find((e) => e.type === "tool.updated")).toMatchObject({ command: script });
    respondGrokApproval("t-script", 1, "allow");
    reply(promptId, { stopReason: "end_turn" });
    await turn;
    await stopGrokSession("t-script");
  });

  it("puts no command on the approval of a tool that is not a shell", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendGrokTurn({
      sessionId: "t-query",
      cwd: "/repo",
      model: "grok:grok-4.6",
      runtimeMode: "supervised",
      text: "query",
      attachments: [],
      onEvent: (e) => events.push(e),
    });
    await handshake();
    await waitFor(() => parse().some((m) => m.method === "session/prompt"), "prompt");
    const promptId = parse().find((m) => m.method === "session/prompt")!.id;
    onLine!(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "session/request_permission",
      params: {
        sessionId: "S1",
        toolCall: {
          toolCallId: "call_query",
          title: "Run query",
          kind: "other",
          rawInput: { command: "run query" },
        },
        options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
      },
    }));
    await waitFor(() => events.some((e) => e.type === "approval.requested"), "approval.requested");
    const updated = events.find((e) => e.type === "tool.updated");
    expect(updated).toBeDefined();
    expect(updated).not.toHaveProperty("command");
    respondGrokApproval("t-query", 1, "allow");
    reply(promptId, { stopReason: "end_turn" });
    await turn;
    await stopGrokSession("t-query");
  });
});
