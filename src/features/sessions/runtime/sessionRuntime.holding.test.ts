import { describe, expect, it, vi } from "vitest";
import type { QueuedMessage } from "../model/session";
import {
  STOP_KILL_AFTER_MS,
  TurnNotReadyError,
  type PersistedRuntime,
} from "./runtimeTypes";
import { flush, message, refused, setup } from "./sessionRuntime.testkit";

describe("SessionRuntime holding (review fixes)", () => {
  it("a send while stopping runs right after the stop, once", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("before", "queue");
    h.runtime.dispatch({ type: "stop" });
    expect(h.runtime.snapshot()).toMatchObject({
      queuePaused: true,
      heldIds: ["before"],
    });
    h.send("after", "queue");
    expect(h.ids()).toEqual(["after", "before"]);
    h.turns[0].resolve({ status: "interrupted" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "after"]);
    h.turns[1].sink.accepted();
    h.turns[1].resolve({ status: "completed" });
    await flush();
    expect(h.turns).toHaveLength(2);
    expect(h.ids()).toEqual(["before"]);
    h.runtime.dispatch({ type: "queue.resume" });
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "after", "before"]);
  });

  it("a failure with an empty queue holds nothing: follow-ups queued during Retry run", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].resolve({ status: "failed", error: "spawn" });
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({ phase: "failed", queuePaused: false });
    h.runtime.dispatch({ type: "retry" });
    h.turns[1].sink.accepted();
    h.send("b", "queue");
    h.turns[1].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "a", "b"]);
  });

  it("a failure holds what waited for the failed turn, not later sends", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("q", "queue");
    h.turns[0].resolve({ status: "failed", error: "boom" });
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({ phase: "failed", heldIds: ["q"] });
    h.send("new");
    expect(h.turns[1].request.id).toBe("new");
    h.send("next", "queue");
    expect(h.ids()).toEqual(["next", "q"]);
    h.turns[1].sink.accepted();
    h.turns[1].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "new", "next"]);
    expect(h.ids()).toEqual(["q"]);
  });

  it("after a quit, the restored queue goes on after the turn that picks the chat up", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "running",
        turn: { seq: 3, request: message("a"), startedAt: 1 },
        queue: [message("old")],
        queuePaused: false,
      },
    });
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "interrupted",
      heldIds: ["old"],
      queuePaused: true,
    });
    h.send("continue");
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: [], queuePaused: false });
    h.turns[0].sink.accepted();
    h.send("mine", "queue");
    expect(h.ids()).toEqual(["old", "mine"]);
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.turns[1].sink.accepted();
    h.turns[1].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["continue", "old", "mine"]);
    expect(h.ids()).toEqual([]);
  });

  it("a pause the user set before the quit outlasts the turn that picks the chat up", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "idle",
        queue: [message("old")],
        heldIds: ["old"],
        holdReason: "paused",
        queuePaused: true,
      },
    });
    h.send("new");
    h.turns[0].sink.accepted();
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["new"]);
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["old"], holdReason: "paused" });
  });

  it("an idle restore sends its saved follow-ups once the app lets go of the quit hold", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "idle",
        queue: [message("one"), message("two")],
        queuePaused: false,
        savedAt: 0,
      },
    });
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["one", "two"], holdReason: "quit" });
    h.runtime.dispatch({ type: "queue.release", owner: "quit" });
    expect(h.turns.map((t) => t.request.id)).toEqual(["one"]);
    h.turns[0].sink.accepted();
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["one", "two"]);
  });

  it("a restart never sends a queue nobody touched for a day", () => {
    const old = (restore: object) =>
      setup({
        restore: {
          sessionId: "test",
          phase: "idle",
          queue: [message("one"), message("two")],
          queuePaused: false,
          ...restore,
        },
      });
    // Saved long ago, or by a version that kept no time at all.
    for (const h of [old({ savedAt: -2 * 24 * 60 * 60 * 1000 }), old({})]) {
      h.runtime.dispatch({ type: "queue.release", owner: "quit" });
      expect(h.turns).toHaveLength(0);
      expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["one", "two"], holdReason: "quit" });
      // The user's own Resume still sends it.
      h.runtime.dispatch({ type: "queue.resume" });
      expect(h.turns.map((t) => t.request.id)).toEqual(["one"]);
    }
    // An older save is dated by its last turn.
    const dated = old({ lastEnding: { status: "completed", at: 0 } });
    dated.runtime.dispatch({ type: "queue.release", owner: "quit" });
    expect(dated.turns.map((t) => t.request.id)).toEqual(["one"]);
  });

  it("a restart leaves a steer the agent never confirmed for the user to resend", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "running",
        turn: { seq: 1, request: message("a"), startedAt: 0 },
        queue: [message("steer"), message("next")],
        queuePaused: false,
        savedAt: 0,
        unconfirmed: ["steer"],
      },
    });
    expect(h.runtime.snapshot()).toMatchObject({ phase: "interrupted", heldIds: ["steer", "next"] });
    // The Continue lifts the quit hold: the follow-up goes on, the steer waits.
    h.send("continue");
    h.turns[0].sink.accepted();
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["continue", "next"]);
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["steer"], holdReason: "quit" });
  });

  it("a second restart holds back only what the first one kept", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "idle",
        queue: [message("steer"), message("later")],
        holds: [{ owner: "quit", key: "kept", ids: ["steer"], seq: 1 }],
        heldIds: ["steer"],
        holdReason: "quit",
        queuePaused: true,
        savedAt: 0,
      },
    });
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["steer", "later"] });
    // Continue lets the newer follow-up go on; the kept one waits for Resume.
    h.runtime.dispatch({ type: "queue.release", owner: "quit" });
    expect(h.turns.map((t) => t.request.id)).toEqual(["later"]);
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["steer"], holdReason: "quit" });
  });

  it("letting go of the quit hold leaves a Stop hold in place", () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "idle",
        queue: [message("steer"), message("next")],
        heldIds: ["next"],
        holdReason: "stopped",
        queuePaused: true,
        savedAt: 0,
      },
    });
    h.runtime.dispatch({ type: "queue.release", owner: "quit" });
    expect(h.turns).toHaveLength(0);
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["steer", "next"], holdReason: "stopped" });
  });

  it("after a quit with an empty queue, follow-ups run normally", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "starting",
        turn: { seq: 3, request: message("a"), startedAt: 1 },
        queue: [],
        queuePaused: false,
      },
    });
    h.send("a2");
    h.turns[0].sink.accepted();
    h.send("b", "queue");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a2", "b"]);
  });

  it("a steer that misses a running turn after a quit runs next", async () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "running",
        turn: { seq: 3, request: message("a"), startedAt: 1 },
        queue: [],
        queuePaused: false,
      },
    });
    h.send("a2");
    h.turns[0].sink.accepted();
    h.send("st", "steer");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.steers[0].reject(new TurnNotReadyError("ended"));
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a2", "st"]);
  });

  it("older saves with only the pause flag hold their whole queue", () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "idle",
        queue: [message("x"), message("y")],
        queuePaused: true,
      },
    });
    expect(h.runtime.snapshot()).toMatchObject({
      heldIds: ["x", "y"],
      queuePaused: true,
    });
    h.send("z");
    expect(h.turns[0].request.id).toBe("z");
  });

  it("saves steers not yet confirmed, so a quit keeps them", () => {
    const h = setup();
    h.send("a");
    h.send("pending", "steer");
    expect(h.persist.mock.calls.at(-1)?.[0].queue.map((m: QueuedMessage) => m.id)).toEqual([
      "pending",
    ]);
    h.turns[0].sink.accepted();
    h.send("flying", "steer");
    const saved = h.persist.mock.calls.at(-1)?.[0] as PersistedRuntime;
    expect(saved.queue.map((m) => m.id)).toEqual(["pending", "flying"]);
    const reopened = setup({ restore: saved });
    expect(reopened.ids()).toEqual(["pending", "flying"]);
    expect(reopened.runtime.snapshot().queuePaused).toBe(true);
    h.steers[0].resolve();
    h.steers[1].resolve();
  });

  it("a throwing persist or log hook never strands a steer or a start", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let failNext = false;
    const h = setup({
      persist: () => {
        if (failNext) {
          failNext = false;
          throw new Error("quota");
        }
      },
      log: () => {
        throw new Error("log down");
      },
    });
    h.send("a");
    expect(h.turns).toHaveLength(1);
    h.turns[0].sink.accepted();
    failNext = true;
    h.send("st", "steer");
    expect(h.steers).toHaveLength(1);
    h.steers[0].resolve();
    await flush();
    h.send("q", "queue");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.runtime.snapshot().steeringIds).toEqual([]);
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "q"]);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("dispose while stopping kills a hung provider", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.runtime.dispatch({ type: "stop" });
    await h.runtime.dispose();
    expect(h.port.kill).not.toHaveBeenCalled();
    h.advance(STOP_KILL_AFTER_MS);
    expect(h.port.kill).toHaveBeenCalledTimes(1);
  });

  it("refuses answers while stopping: the provider dropped the request", () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.event({ type: "approval.requested", requestId: 7 } as never);
    h.runtime.dispatch({ type: "stop" });
    refused(
      h.runtime.dispatch({ type: "approve", requestId: 7, decision: "allow" } as never),
      "stale-request",
    );
    expect(h.port.respondApproval).not.toHaveBeenCalled();
  });

  it("a moved held message never blocks a free one behind it", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("held", "queue");
    h.runtime.dispatch({ type: "stop" });
    h.send("free", "queue");
    h.runtime.dispatch({ type: "queue.move", id: "held", index: 0 });
    expect(h.ids()).toEqual(["held", "free"]);
    h.turns[0].resolve({ status: "interrupted" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "free"]);
  });

  it("a steer that misses a failed turn is held with the rest", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("st", "steer");
    h.turns[0].resolve({ status: "failed", error: "boom" });
    await flush();
    h.steers[0].reject(new TurnNotReadyError("ended"));
    await flush();
    expect(h.turns).toHaveLength(1);
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "failed",
      heldIds: ["st"],
      queuePaused: true,
    });
  });

  it("a new message goes after free messages a held one was moved ahead of", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("held", "queue");
    h.runtime.dispatch({ type: "stop" });
    h.send("f1", "queue");
    h.runtime.dispatch({ type: "queue.move", id: "held", index: 0 });
    h.send("f2", "queue");
    expect(h.ids()).toEqual(["held", "f1", "f2"]);
    h.turns[0].resolve({ status: "interrupted" });
    await flush();
    h.turns[1].sink.accepted();
    h.turns[1].resolve({ status: "completed" });
    await flush();
    expect(h.turns.map((t) => t.request.id)).toEqual(["a", "f1", "f2"]);
  });

  it("says why the queue is held, and forgets it once nothing is held", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("q1", "queue");
    h.runtime.dispatch({ type: "stop" });
    expect(h.runtime.snapshot().holdReason).toBe("stopped");
    h.turns[0].resolve({ status: "interrupted" });
    await flush();
    expect(h.persist.mock.lastCall?.[0]).toMatchObject({ holdReason: "stopped" });
    h.runtime.dispatch({ type: "queue.resume" });
    expect(h.runtime.snapshot().holdReason).toBeUndefined();
    h.turns[1].sink.accepted();
    h.send("q2", "queue");
    h.turns[1].resolve({ status: "failed", error: "boom" });
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["q2"], holdReason: "failed" });
    h.runtime.dispatch({ type: "queue.remove", id: "q2" });
    expect(h.runtime.snapshot().holdReason).toBeUndefined();
    h.send("b");
    h.send("q3", "queue");
    h.runtime.dispatch({ type: "queue.pause" });
    expect(h.runtime.snapshot().holdReason).toBe("paused");
  });

  it("a restore after a busy quit says the app closed mid-turn", () => {
    const h = setup({
      restore: {
        sessionId: "test",
        phase: "running",
        turn: { seq: 1, request: message("a"), startedAt: 1 },
        queue: [message("old")],
        queuePaused: false,
      },
    });
    expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["old"], holdReason: "quit" });
  });

  it("an idle restore holds the queue as closed, keeping a saved reason", () => {
    const idle = (holdReason?: "stopped") =>
      setup({
        restore: {
          sessionId: "test",
          phase: "idle",
          queue: [message("steer"), message("next")],
          heldIds: holdReason ? ["next"] : [],
          holdReason,
          queuePaused: Boolean(holdReason),
          savedAt: 0,
        },
      }).runtime.snapshot();
    expect(idle()).toMatchObject({ heldIds: ["steer", "next"], holdReason: "quit" });
    expect(idle("stopped")).toMatchObject({ heldIds: ["steer", "next"], holdReason: "stopped" });
  });

  it.each([
    ["resolves false", () => Promise.resolve(false)],
    ["rejects", () => Promise.reject(new Error("pipe"))],
  ] as const)(
    "a question answer that %s is open to answer again",
    async (_, delivery) => {
      const h = setup();
      h.send("a");
      h.turns[0].sink.accepted();
      h.turns[0].sink.event({ type: "question.asked", requestId: 7, questions: [] });
      h.port.respondQuestion.mockImplementationOnce(delivery);
      const answer = {
        type: "answer" as const,
        requestId: 7,
        reply: { kind: "answered" as const, answers: { color: ["Blue"] } },
      };
      expect(h.runtime.dispatch(answer).accepted).toBe(true);
      expect(h.runtime.snapshot().requests[0].status).toBe("answered");
      await flush();
      expect(h.runtime.snapshot().requests[0]).toMatchObject({ status: "pending" });
      h.port.respondQuestion.mockReturnValueOnce(Promise.resolve(true));
      expect(h.runtime.dispatch(answer).accepted).toBe(true);
      await flush();
      expect(h.runtime.snapshot().requests[0].status).toBe("answered");
      refused(h.runtime.dispatch(answer), "already-answered");
      expect(h.port.respondQuestion).toHaveBeenCalledTimes(2);
    },
  );

  it("a failed answer after Stop is not reopened", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.turns[0].sink.event({ type: "question.asked", requestId: 7, questions: [] });
    let deliver!: (ok: boolean) => void;
    h.port.respondQuestion.mockReturnValueOnce(new Promise<boolean>((resolve) => (deliver = resolve)));
    h.runtime.dispatch({ type: "answer", requestId: 7, reply: { kind: "skipped" } });
    h.runtime.dispatch({ type: "stop" });
    deliver(false);
    await flush();
    expect(h.runtime.snapshot().requests.every((r) => r.status !== "pending")).toBe(true);
  });
});

describe("SessionRuntime after the chat moved to another provider", () => {
  it("leaves the queue and a follow-up that missed the turn waiting instead of starting them", async () => {
    let movedAway = false;
    const h = setup({ canStart: () => !movedAway });
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("queued", "queue");
    h.send("late", "steer");
    movedAway = true;
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.steers[0].reject(new TurnNotReadyError("ended"));
    await flush();
    expect(h.turns).toHaveLength(1);
    expect(h.runtime.snapshot().phase).not.toBe("starting");
    expect(h.ids().sort()).toEqual(["late", "queued"]);
    expect(h.runtime.snapshot().steeringIds).toEqual([]);
  });

  it("lists what the provider has not confirmed, follow-ups on their way first", () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("queued", "queue");
    h.send("late", "steer");
    expect(h.runtime.unsent().map((m) => m.id)).toEqual(["late", "queued"]);
    h.steers[0].resolve();
  });

  it("starts the queue as usual while the chat stays", async () => {
    const h = setup({ canStart: () => true });
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("queued", "queue");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns[1]?.request.id).toBe("queued");
  });
});
