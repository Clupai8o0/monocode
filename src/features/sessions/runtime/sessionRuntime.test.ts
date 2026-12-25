import { describe, expect, it, vi } from "vitest";
import {
  BUSY_PHASES,
  RUNTIME_LOG_LIMIT,
  STOP_KILL_AFTER_MS,
  TurnNotReadyError,
  type PersistedRuntime,
  type RuntimeSnapshot,
} from "./runtimeTypes";
import { deferred, flush, message, refused, setup } from "./sessionRuntime.testkit";

describe("SessionRuntime", () => {
  it.each(["provider accepted", "steer requested"])(
    "keeps pending steer order across a synchronous %s listener",
    (reason) => {
      const h = setup();
      h.send("a");
      h.send("s1", "steer");
      h.send("s2", "steer");
      let sent = false;
      h.runtime.subscribe((s) => {
        if (!sent && s.log.at(-1)?.reason === reason) {
          sent = true;
          h.send("s3", "steer");
        }
      });
      h.turns[0].sink.accepted();
      expect(h.steers.map((s) => s.message.id)).toEqual(["s1", "s2", "s3"]);
    },
  );

  it("delivers revisions in order when a subscriber dispatches synchronously", () => {
    const h = setup();
    const revisions: number[] = [];
    h.runtime.subscribe((s) => {
      if (s.revision === 1) h.runtime.dispatch({ type: "queue.pause" });
    });
    h.runtime.subscribe((s) => revisions.push(s.revision));
    h.send("a");
    expect(revisions).toEqual([1, 2]);
  });
  it("starts the port before a starting subscriber can cancel it", () => {
    const h = setup();
    h.runtime.subscribe((s) => {
      if (s.phase === "starting") h.runtime.dispatch({ type: "stop" });
    });
    h.send("a");
    expect(h.port.start.mock.invocationCallOrder[0]).toBeLessThan(
      h.port.cancel.mock.invocationCallOrder[0],
    );
  });
  it.each(["send", "queue.sendNow"] as const)(
    "%s bypasses a paused queue with an old steer pending",
    async (type) => {
      const h = setup();
      h.send("a");
      h.turns[0].sink.accepted();
      h.send("s", "steer");
      h.send("queued", "queue");
      h.runtime.dispatch({ type: "queue.pause" });
      h.turns[0].resolve({ status: "completed" });
      await flush();
      h.runtime.dispatch(
        type === "send"
          ? { type, message: message("fresh") }
          : { type, id: "queued" },
      );
      h.steers[0].resolve();
      await flush();
      expect(h.turns[1].request.id).toBe(type === "send" ? "fresh" : "queued");
    },
  );

  it("retains starting steers if a subscriber stops synchronously on acceptance", async () => {
    const h = setup();
    h.send("a");
    h.send("s1", "steer");
    h.send("s2", "steer");
    h.runtime.subscribe((s) => {
      if (s.phase === "running") h.runtime.dispatch({ type: "stop" });
    });
    h.turns[0].sink.accepted();
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.ids()).toEqual(["s1", "s2"]);
    expect(h.runtime.snapshot().queuePaused).toBe(true);
  });
  it("holds a late missed steer after stop even when the queue was empty at settlement", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("s", "steer");
    h.runtime.dispatch({ type: "stop" });
    h.turns[0].resolve({ status: "interrupted" });
    await flush();
    h.steers[0].reject(new TurnNotReadyError("stopped"));
    await flush();
    expect(h.turns).toHaveLength(1);
    expect(h.runtime.snapshot()).toMatchObject({
      queuePaused: true,
      queue: [message("s")],
    });
  });
  it.each(["accepted", "turn.ready", "turn.started"] as const)(
    "accepts through %s and keeps the provider turn id",
    (accept) => {
      const h = setup();
      expect(h.send("first").accepted).toBe(true);
      expect(h.runtime.snapshot().phase).toBe("starting");
      if (accept === "accepted") h.turns[0].sink.accepted();
      else if (accept === "turn.ready") h.turns[0].sink.event({ type: accept });
      else
        h.turns[0].sink.event({ type: accept, providerTurnId: "provider-1" });
      expect(h.runtime.snapshot()).toMatchObject({
        phase: "running",
        turn: { seq: 1, startedAt: 100, acceptedAt: 100 },
      });
      h.turns[0].sink.event({
        type: "turn.started",
        providerTurnId: "provider-1",
      });
      expect(h.runtime.snapshot().turn?.providerTurnId).toBe("provider-1");
    },
  );

  it("pumps queued messages in order only after the start promise settles", async () => {
    const h = setup();
    h.send("a");
    h.send("b", "queue");
    h.send("c", "queue");
    h.turns[0].sink.event({ type: "message.completed" });
    expect(h.turns).toHaveLength(1);
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns[1].request.id).toBe("b");
    expect(h.ids()).toEqual(["c"]);
    h.turns[1].resolve({ status: "completed" });
    await flush();
    expect(h.turns[2].request.id).toBe("c");
    h.turns[2].resolve({ status: "completed" });
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      queue: [],
      lastEnding: { status: "completed" },
    });
  });
  it.each([false, true])(
    "holds starting steers in order; accepted=%s",
    async (accepted) => {
      const h = setup();
      h.send("a");
      h.send("normal", "queue");
      h.send("s1", "steer");
      h.send("s2", "steer");
      expect(h.port.steer).not.toHaveBeenCalled();
      expect(h.runtime.snapshot().pendingSteers.map((m) => m.id)).toEqual([
        "s1",
        "s2",
      ]);
      if (accepted) {
        h.turns[0].sink.accepted();
        expect(h.steers.map((s) => s.message.id)).toEqual(["s1", "s2"]);
        h.steers.forEach((s) => s.resolve());
        await flush();
        h.turns[0].resolve({ status: "completed" });
        await flush();
        expect(h.turns[1].request.id).toBe("normal");
      } else {
        h.turns[0].resolve({ status: "completed" });
        await flush();
        expect(h.turns[1].request.id).toBe("s1");
        expect(h.ids()).toEqual(["s2", "normal"]);
      }
    },
  );

  it.each([
    ["before", "taken"],
    ["after", "taken"],
    ["before", "missed"],
    ["after", "missed"],
  ] as const)(
    "handles steer result %s turn settle: %s exactly once",
    async (order, outcome) => {
      const h = setup();
      h.send("a");
      h.turns[0].sink.accepted();
      h.send("normal", "queue");
      h.send("last-second", "steer");
      expect(h.port.steer).toHaveBeenCalledTimes(1);
      expect(h.runtime.snapshot().steeringIds).toEqual(["last-second"]);
      const result = () =>
        outcome === "taken"
          ? h.steers[0].resolve()
          : h.steers[0].reject(new TurnNotReadyError("ended"));
      if (order === "before") {
        result();
        await flush();
      }
      h.turns[0].resolve({ status: "completed" });
      await flush();
      if (order === "after") {
        expect(h.turns).toHaveLength(1);
        result();
        await flush();
      }
      expect(h.turns[1].request.id).toBe(
        outcome === "taken" ? "normal" : "last-second",
      );
      h.turns[1].resolve({ status: "completed" });
      await flush();
      if (outcome === "missed") {
        expect(h.turns[2].request.id).toBe("normal");
        h.turns[2].resolve({ status: "completed" });
        await flush();
      }
      expect(
        h.turns.filter((t) => t.request.id === "last-second"),
      ).toHaveLength(outcome === "taken" ? 0 : 1);
      expect(h.runtime.snapshot()).toMatchObject({
        phase: "idle",
        queue: [],
        steeringIds: [],
      });
    },
  );

  it("preserves missed steer order even when their RPCs reject backwards", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("s1", "steer");
    h.send("s2", "steer");
    h.send("normal", "queue");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.steers[1].reject(new TurnNotReadyError("ended"));
    await flush();
    h.steers[0].reject(new TurnNotReadyError("ended"));
    await flush();
    expect(h.turns[1].request.id).toBe("s1");
    expect(h.ids()).toEqual(["s2", "normal"]);
  });
  it("keeps an unexpected steer error available and pauses the queue", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("s", "steer");
    h.steers[0].reject(new Error("network"));
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({
      queuePaused: true,
      queue: [{ id: "s", error: "network" }],
    });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns).toHaveLength(1);
  });
  it("stops once, holds what waited at Stop and runs what was sent after it", async () => {
    const h = setup();
    h.send("a");
    h.send("s", "steer");
    h.runtime.dispatch({ type: "stop" });
    h.runtime.dispatch({ type: "stop" });
    h.send("during-stop", "steer");
    expect(h.runtime.snapshot().phase).toBe("stopping");
    expect(h.port.cancel).toHaveBeenCalledTimes(1);
    h.turns[0].sink.accepted();
    expect(h.runtime.snapshot().phase).toBe("stopping");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.runtime.snapshot().log.map((l) => l.reason)).toContain(
      "turn stopped",
    );
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "starting",
      queuePaused: true,
      heldIds: ["s"],
      pendingSteers: [],
    });
    expect(h.turns[1].request.id).toBe("during-stop");
    expect(h.ids()).toEqual(["s"]);
    expect(h.timers.size).toBe(0);
  });
  it("kills at the stop deadline even when kill hangs and ignores late settlement", async () => {
    const h = setup();
    h.port.kill.mockImplementation(() => new Promise(() => {}));
    h.send("a");
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS - 1);
    expect(h.port.kill).not.toHaveBeenCalled();
    h.advance(1);
    await flush();
    expect(h.port.kill).toHaveBeenCalledTimes(1);
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      lastEnding: { status: "stopped" },
    });
    expect(h.runtime.snapshot().log.at(-1)?.reason).toBe(
      "stop fallback: killed after 1500 ms",
    );
    h.send("new");
    const snapshot = h.runtime.snapshot();
    h.turns[0].reject(new Error("late"));
    await flush();
    h.turns[0].sink.accepted();
    h.turns[0].sink.event({ type: "session.error", message: "late" });
    expect(h.runtime.snapshot()).toBe(snapshot);
    expect(h.onEvent).not.toHaveBeenCalled();
  });
  it.each([false, true])("waits for a later kill before settling stopped (first kill fails: %s)", async (fails) => {
    const h = setup();
    const first = deferred<void>();
    const second = deferred<void>();
    h.port.kill.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    h.send("first");
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS);
    const done = vi.fn();
    const stopped = h.runtime.stopped();
    void stopped.then(done, done);
    h.send("next");
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS);
    const failure = new Error("first kill failed");
    if (fails) first.reject(failure);
    else first.resolve();
    await flush();
    expect(done).not.toHaveBeenCalled();
    second.resolve();
    if (fails) await expect(stopped).rejects.toBe(failure);
    else await expect(stopped).resolves.toBeUndefined();
    expect(done).toHaveBeenCalledOnce();
  });
  it("keeps an earlier stop pending when a later child exits first", async () => {
    const h = setup();
    const first = deferred<void>();
    h.port.kill.mockReturnValueOnce(first.promise);
    for (const id of ["first", "next"]) {
      h.send(id);
      h.runtime.dispatch({ type: "stop" });
      h.advance(STOP_KILL_AFTER_MS);
      await flush();
    }
    expect(h.runtime.snapshot().stopUnconfirmed).toBe(true);
    first.resolve();
    await h.runtime.stopped();
    expect(h.runtime.snapshot().stopUnconfirmed).toBe(false);
  });
  it("clears a failed stop confirmation only after a later turn succeeds", async () => {
    const h = setup();
    h.port.kill.mockRejectedValueOnce(new Error("unconfirmed"));
    h.send("first");
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS);
    await expect(h.runtime.stopped()).rejects.toThrow("unconfirmed");
    h.send("retry");
    h.turns[1].resolve({ status: "failed", error: "offline" });
    await flush();
    await expect(h.runtime.stopped()).rejects.toThrow("unconfirmed");
    h.send("next");
    h.turns[2].resolve({ status: "completed" });
    await flush();
    await expect(h.runtime.stopped()).resolves.toBeUndefined();
  });
  it("never kills a child whose provider already ended the turn", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    // The provider's end-of-turn frame came; the port is still checkpointing.
    h.turns[0].sink.providerEnded?.();
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS);
    await flush();
    expect(h.port.kill).not.toHaveBeenCalled();
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      lastEnding: { status: "stopped" },
    });
    expect(h.runtime.snapshot().log.at(-1)?.reason).toBe(
      "stop fallback: provider ended, port still finishing",
    );
    h.runtime.dispose();
    h.advance(STOP_KILL_AFTER_MS);
    await flush();
    expect(h.port.kill).not.toHaveBeenCalled();
  });
  it("kills again once the port sends the provider another message", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.turns[0].sink.providerEnded?.();
    // A repair reply inside the same turn: the child is working again.
    h.turns[0].sink.providerEnded?.(false);
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS);
    await flush();
    expect(h.port.kill).toHaveBeenCalledTimes(1);
    expect(h.runtime.snapshot().log.slice(-2).map((entry) => entry.reason)).toEqual([
      "stop fallback: killed after 1500 ms",
      "stop confirmed",
    ]);
  });
  it("logs cancel and kill errors instead of swallowing them", async () => {
    const h = setup();
    h.port.cancel.mockRejectedValue(new Error("cancel broken"));
    h.port.kill.mockRejectedValue(new Error("kill broken"));
    h.send("a");
    h.runtime.dispatch({ type: "stop" });
    await flush();
    h.advance(STOP_KILL_AFTER_MS);
    await flush();
    expect(
      h.runtime
        .snapshot()
        .log.map((l) => l.reason)
        .join(" "),
    ).toContain("cancel broken");
    expect(h.log.mock.calls.map(([e]) => e.reason).join(" ")).toContain(
      "kill broken",
    );
    expect(BUSY_PHASES.has(h.runtime.snapshot().phase)).toBe(false);
  });
  it("drops provider events once the turn settles", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.event({ type: "message.delta", text: "live" });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    const snapshot = h.runtime.snapshot();
    h.turns[0].sink.event({
      type: "approval.requested",
      requestId: 1,
      title: "late",
    });
    h.turns[0].sink.accepted();
    expect(h.runtime.snapshot()).toBe(snapshot);
    expect(h.onEvent).toHaveBeenCalledTimes(1);
  });
  it.each(["approval", "question"] as const)(
    "answers a %s once, remembers resolved ids, refuses stale ids",
    async (kind) => {
      const h = setup();
      h.send("a");
      h.turns[0].sink.accepted();
      h.turns[0].sink.event(
        kind === "approval"
          ? { type: "approval.requested", requestId: 7, title: "permission" }
          : { type: "question.asked", requestId: 7, questions: [] },
      );
      const command =
        kind === "approval"
          ? {
              type: "approve" as const,
              requestId: 7,
              decision: "allow" as const,
            }
          : {
              type: "answer" as const,
              requestId: 7,
              reply: {
                kind: "answered" as const,
                answers: { color: ["Blue"] },
              },
            };
      refused(
        h.runtime.dispatch({ ...command, requestId: 99 }),
        "unknown-request",
      );
      expect(h.runtime.dispatch(command).accepted).toBe(true);
      expect(h.runtime.snapshot().requests[0].status).toBe("answered");
      refused(h.runtime.dispatch(command), "already-answered");
      expect(
        kind === "approval" ? h.port.respondApproval : h.port.respondQuestion,
      ).toHaveBeenCalledTimes(1);
      h.turns[0].sink.event(
        kind === "approval"
          ? { type: "approval.resolved", requestId: 7, decision: "allow" }
          : { type: "question.resolved", requestId: 7, decision: "answered" },
      );
      expect(h.runtime.snapshot().requests).toEqual([]);
      refused(h.runtime.dispatch(command), "already-answered");
      h.turns[0].resolve({ status: "completed" });
      await flush();
      h.send("b");
      refused(h.runtime.dispatch(command), "stale-request");
    },
  );

  it("marks provider-resolved and unanswered old requests stale on turn end", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.event({
      type: "approval.requested",
      requestId: 1,
      title: "a",
    });
    h.turns[0].sink.event({
      type: "question.asked",
      requestId: 2,
      questions: [],
    });
    h.turns[0].sink.event({
      type: "approval.resolved",
      requestId: 1,
      decision: "cancelled",
    });
    expect(
      h.runtime.dispatch({ type: "approve", requestId: 1, decision: "allow" }),
    ).toMatchObject({ reason: "already-answered" });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.runtime.snapshot().requests).toEqual([]);
    expect(
      h.runtime.dispatch({
        type: "answer",
        requestId: 2,
        reply: { kind: "skipped" },
      }),
    ).toMatchObject({ reason: "stale-request" });
  });
  it.each(["start", "crash", "limit"] as const)(
    "classifies %s failures and retries the original request",
    async (kind) => {
      const h = setup();
      h.send("a");
      h.send("queued", "queue");
      if (kind !== "start") h.turns[0].sink.accepted();
      const resetsAt = new Date(2026, 0, 1, 14, 5).getTime();
      if (kind === "limit")
        h.turns[0].sink.event({ type: "usage.limited", resetsAt });
      h.turns[0].resolve({ status: "failed", error: "broken" });
      await flush();
      const expected =
        kind === "start"
          ? "Codex couldn't start: broken"
          : kind === "crash"
            ? "Codex stopped unexpectedly: broken"
            : "Codex hit its usage limit. It resets at 14:05.";
      expect(h.runtime.snapshot()).toMatchObject({
        phase: "failed",
        queuePaused: true,
        failure: { kind, message: expected, request: message("a") },
        lastEnding: { status: "failed", kind },
      });
      expect(h.runtime.dispatch({ type: "retry" }).accepted).toBe(true);
      expect(h.turns[1].request).toEqual(message("a"));
      expect(h.runtime.snapshot().failure).toBeUndefined();
      refused(h.runtime.dispatch({ type: "retry" }), "not-failed");
    },
  );

  it("uses start failure before limit if never accepted, and handles synchronous throws", async () => {
    const h = setup({ providerLabel: "Agent" });
    h.port.start.mockImplementation(() => {
      throw new Error("spawn");
    });
    h.send("a");
    await flush();
    expect(h.runtime.snapshot().failure?.message).toBe(
      "Agent couldn't start: spawn",
    );
    const other = setup();
    other.send("b");
    other.turns[0].sink.event({ type: "usage.limited" });
    other.turns[0].reject("offline");
    await flush();
    expect(other.runtime.snapshot().failure?.kind).toBe("start");
  });
  it("formats limits without a known reset and spontaneous interruption", async () => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    h.turns[0].sink.event({ type: "usage.limited" });
    h.turns[0].reject(new Error("limit"));
    await flush();
    expect(h.runtime.snapshot().failure?.message).toBe(
      "Codex hit its usage limit.",
    );
    h.send("b");
    h.turns[1].resolve({ status: "interrupted" });
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      lastEnding: { status: "stopped" },
    });
  });
  it("edits, moves with clamping, removes, and blocks the pump while the head is edited", async () => {
    const h = setup();
    h.send("a");
    h.send("b", "queue");
    h.send("c", "queue");
    const attachments = [
      {
        id: "file",
        name: "a",
        mimeType: "text/plain",
        size: 1,
        kind: "file" as const,
      },
    ];
    h.runtime.dispatch({
      type: "queue.edit",
      id: "b",
      text: "edited",
      attachments,
    });
    expect(h.runtime.snapshot().queue[0]).toMatchObject({
      text: "edited",
      attachments,
    });
    h.runtime.dispatch({ type: "queue.move", id: "c", index: -100 });
    expect(h.ids()).toEqual(["c", "b"]);
    h.runtime.dispatch({ type: "queue.move", id: "c", index: 100 });
    expect(h.ids()).toEqual(["b", "c"]);
    h.runtime.dispatch({ type: "queue.editing", id: "b" });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns).toHaveLength(1);
    h.runtime.dispatch({ type: "queue.editing", id: undefined });
    expect(h.turns[1].request.text).toBe("edited");
    h.runtime.dispatch({ type: "queue.remove", id: "c" });
    expect(h.ids()).toEqual([]);
    for (const type of [
      "queue.edit",
      "queue.remove",
      "queue.move",
      "queue.sendNow",
    ] as const) {
      expect(
        h.runtime.dispatch({ type, id: "missing", text: "x", index: 0 }),
      ).toMatchObject({ accepted: false, reason: "unknown-message" });
    }
  });
  it("pause and resume control pumping; new sends bypass a paused queue", async () => {
    const h = setup();
    h.send("a");
    h.send("b", "queue");
    h.runtime.dispatch({ type: "queue.pause" });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.send("fresh");
    expect(h.turns[1].request.id).toBe("fresh");
    expect(h.ids()).toEqual(["b"]);
    h.turns[1].resolve({ status: "completed" });
    await flush();
    h.runtime.dispatch({ type: "queue.resume" });
    expect(h.turns[2].request.id).toBe("b");
  });
  it("an idle send joins an unpaused queue behind a blocked head", async () => {
    const h = setup();
    h.send("a");
    h.send("b", "queue");
    h.runtime.dispatch({ type: "queue.editing", id: "b" });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.send("c");
    expect(h.ids()).toEqual(["b", "c"]);
    expect(h.turns).toHaveLength(1);
    h.runtime.dispatch({ type: "queue.editing" });
    expect(h.turns[1].request.id).toBe("b");
  });
  it.each([false, true])("Send now runs the habit next (held: %s)", async (held) => {
    const h = setup();
    h.send("a");
    h.turns[0].sink.accepted();
    const habitTurn = { runtimeMode: "supervised", clientOnly: true } as const;
    h.runtime.dispatch({ type: "send", message: { ...message("b"), habitTurn } });
    h.send("later", "queue");
    if (held) h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c" });
    h.runtime.dispatch({ type: "queue.sendNow", id: "b" });
    expect(h.steers).toHaveLength(0);
    h.turns[0].resolve({ status: "completed" });
    await flush();
    if (held) {
      expect(h.turns).toHaveLength(1);
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c" });
    }
    expect(h.turns[1].request).toMatchObject({ id: "b", habitTurn });
    expect(h.ids()).toEqual(["later"]);
  });
  it.each(["running", "starting", "idle", "stopping"] as const)(
    "sendNow routes a queued message while %s",
    async (phase) => {
      const h = setup();
      h.send("a");
      h.send("b", "queue");
      if (phase === "running") h.turns[0].sink.accepted();
      if (phase === "stopping") {
        h.runtime.dispatch({ type: "stop" });
        h.send("later", "queue");
      }
      if (phase === "idle") {
        h.runtime.dispatch({ type: "queue.pause" });
        h.turns[0].resolve({ status: "completed" });
        await flush();
      }
      h.runtime.dispatch({ type: "queue.sendNow", id: "b" });
      if (phase === "running") expect(h.steers[0].message.id).toBe("b");
      if (phase === "starting")
        expect(h.runtime.snapshot().pendingSteers[0].id).toBe("b");
      if (phase === "idle") expect(h.turns[1].request.id).toBe("b");
      if (phase === "stopping") expect(h.ids()).toEqual(["b", "later"]);
    },
  );

  it.each([
    "starting",
    "running",
    "stopping",
    "idle",
    "failed",
    "interrupted",
  ] as const)("restores %s and can send again", (phase) => {
    const restore: PersistedRuntime = {
      sessionId: "test",
      phase,
      turn: { seq: 8, request: message("a"), startedAt: 1 },
      queue: [message("b")],
      queuePaused: true,
    };
    const h = setup({ restore });
    if (BUSY_PHASES.has(phase)) {
      expect(h.runtime.snapshot()).toMatchObject({
        phase: "interrupted",
        lastEnding: { status: "interrupted", reason: "app-quit" },
        queuePaused: true,
      });
      expect(h.runtime.snapshot().log[0].reason).toBe("restored after quit");
    } else expect(h.runtime.snapshot().phase).toBe(phase);
    expect(h.ids()).toEqual(["b"]);
    h.send("new");
    expect(h.turns[0].request.id).toBe("new");
    expect(h.runtime.snapshot().turn?.seq).toBe(9);
  });
  it("persists the exact fields synchronously on every change", async () => {
    const h = setup();
    let seen = 0;
    h.runtime.subscribe((snapshot) => {
      seen++;
      expect(h.persist).toHaveBeenCalledTimes(seen);
      const {
        sessionId,
        phase,
        turn,
        lastEnding,
        failure,
        queue,
        holds,
        heldIds,
        queuePaused,
      } = snapshot;
      expect(h.persist.mock.calls.at(-1)?.[0]).toEqual({
        sessionId,
        phase,
        turn,
        lastEnding,
        failure,
        queue: [...queue],
        holds: [...holds],
        heldIds: [...heldIds],
        queuePaused,
        savedAt: expect.any(Number),
        unconfirmed: [],
      });
    });
    h.send("a");
    h.turns[0].sink.accepted();
    h.send("b", "queue");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(seen).toBeGreaterThan(3);
  });
  it("publishes immutable snapshots, synchronous subscribers, consecutive revisions and bounded reasons", () => {
    const h = setup();
    const snapshots: RuntimeSnapshot[] = [];
    const initial = h.runtime.snapshot();
    const off = h.runtime.subscribe((s) => snapshots.push(s));
    h.send("a");
    expect(snapshots).toHaveLength(1);
    h.send("b", "queue");
    const old = h.runtime.snapshot();
    h.runtime.dispatch({ type: "queue.edit", id: "b", text: "changed" });
    expect(old.queue[0].text).toBe("b");
    expect(initial.phase).toBe("idle");
    for (let i = 0; i < RUNTIME_LOG_LIMIT + 10; i++)
      h.runtime.dispatch({ type: i % 2 ? "queue.resume" : "queue.pause" });
    expect(new Set(snapshots).size).toBe(snapshots.length);
    snapshots.forEach((s, i) => expect(s.revision).toBe(i + 1));
    const log = h.runtime.snapshot().log;
    expect(log).toHaveLength(RUNTIME_LOG_LIMIT);
    expect(log.every((l) => l.reason.length > 0)).toBe(true);
    expect(log.at(-1)?.revision).toBe(h.runtime.snapshot().revision);
    off();
    const count = snapshots.length;
    h.send("c", "queue");
    expect(snapshots).toHaveLength(count);
  });
  it("dispose cancels once, clears timers, refuses commands and stops notifications", async () => {
    const h = setup();
    h.send("a");
    h.runtime.dispatch({ type: "stop" });
    const listener = vi.fn();
    h.runtime.subscribe(listener);
    await h.runtime.dispose();
    await h.runtime.dispose();
    expect(h.port.cancel).toHaveBeenCalledTimes(1);
    // The stop's own timer is gone; only the dispose kill fallback remains.
    expect(h.timers.size).toBe(1);
    refused(h.send("later"), "disposed");
    h.turns[0].sink.accepted();
    h.turns[0].resolve({ status: "completed" });
    await flush();
    h.advance(STOP_KILL_AFTER_MS);
    expect(h.port.kill).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    const other = setup();
    other.send("a");
    await other.runtime.dispose();
    expect(other.port.cancel).toHaveBeenCalledTimes(1);
  });
});
