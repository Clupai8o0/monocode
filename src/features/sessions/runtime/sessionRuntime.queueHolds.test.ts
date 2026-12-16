import { describe, expect, it } from "vitest";
import { flush, refused, setup } from "./sessionRuntime.testkit";
import { TurnNotReadyError } from "./runtimeTypes";

type Harness = ReturnType<typeof setup>;

/** A turn "a" is running and accepted. */
async function busy(): Promise<Harness> {
  const h = setup();
  h.send("a");
  h.turns[0].sink.accepted();
  return h;
}

async function finish(h: Harness, at: number, status: "completed" | "failed" = "completed") {
  h.turns[at].sink.accepted();
  h.turns[at].resolve(status === "failed" ? { status, error: "boom" } : { status });
  await flush();
}

const started = (h: Harness) => h.turns.map((t) => t.request.id);

/**
 * The open findings from the queue review (spec continue-in-harness, "Queue
 * holds"). Each row replays the sequence that used to go wrong.
 */
const findings: [string, () => Promise<void>][] = [
  [
    "a user pause made during a handoff launch is released by Resume, not by the launch",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      h.runtime.dispatch({ type: "queue.hold", owner: "handoff", key: "new" });
      h.runtime.dispatch({ type: "queue.pause" });
      // The launch failed: it gives back only its own hold.
      h.runtime.dispatch({ type: "queue.release", owner: "handoff", key: "new" });
      await finish(h, 0);
      expect(started(h)).toEqual(["a"]);
      expect(h.runtime.snapshot()).toMatchObject({ queuePaused: true, holdReason: "paused" });
      h.runtime.dispatch({ type: "queue.resume" });
      expect(started(h)).toEqual(["a", "q"]);
      expect(h.runtime.snapshot().holds).toEqual([]);
    },
  ],
  [
    "a failure hold on one row stays a failure, and the next row is not stuck",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      await finish(h, 0, "failed");
      expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["q"], holdReason: "failed" });
      h.runtime.dispatch({ type: "queue.hold", owner: "handoff", key: "new" });
      expect(h.runtime.snapshot().holdReason).toBe("moving");
      h.runtime.dispatch({ type: "queue.release", owner: "handoff", key: "new" });
      expect(h.runtime.snapshot()).toMatchObject({ heldIds: ["q"], holdReason: "failed" });
      h.send("next");
      expect(started(h)).toEqual(["a", "next"]);
    },
  ],
  [
    "after Wait for it, rows added later are held too, until the continuation lets go",
    async () => {
      const h = await busy();
      // Taken with nothing queued yet.
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      h.send("later", "queue");
      h.send("later2", "queue");
      expect(h.runtime.snapshot().heldIds).toEqual(["later", "later2"]);
      await finish(h, 0);
      expect(started(h)).toEqual(["a"]);
      // Resume is the user's: it never frees the continuation's rows.
      h.runtime.dispatch({ type: "queue.resume" });
      expect(started(h)).toEqual(["a"]);
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c1" });
      expect(started(h)).toEqual(["a", "later"]);
    },
  ],
  [
    "a steer the turn never took is held by a waiting continuation",
    async () => {
      const h = await busy();
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      h.send("s", "steer");
      // The turn ends before it takes the steer.
      await finish(h, 0);
      h.steers[0]?.reject(new TurnNotReadyError("ended"));
      await flush();
      expect(started(h)).toEqual(["a"]);
      expect(h.runtime.snapshot().heldIds).toContain("s");
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c1" });
      expect(started(h)).toEqual(["a", "s"]);
    },
  ],
  [
    "Retry clears a rejected steer's failure but not its waiting continuation",
    async () => {
      const h = await busy();
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      h.send("s", "steer");
      await finish(h, 0);
      h.steers[0].reject(new Error("refused"));
      await flush();
      expect(h.runtime.snapshot().queue[0].error).toBe("refused");
      expect(h.runtime.snapshot().holds).toContainEqual(
        expect.objectContaining({ owner: "failure", ids: ["s"] }),
      );
      h.runtime.dispatch({ type: "queue.resume" });
      expect(started(h)).toEqual(["a"]);
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c1" });
      expect(started(h)).toEqual(["a", "s"]);
    },
  ],
  [
    "a steer sent before the turn started is held by a waiting continuation",
    async () => {
      const h = setup();
      h.send("a");
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      h.send("s", "steer");
      // The turn ends without ever taking it.
      h.turns[0].resolve({ status: "completed" });
      await flush();
      expect(started(h)).toEqual(["a"]);
      expect(h.runtime.snapshot().heldIds).toContain("s");
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c1" });
      expect(started(h)).toEqual(["a", "s"]);
    },
  ],
  [
    "the old agent is not done while a steer waits for its answer",
    async () => {
      const h = await busy();
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      h.send("s", "steer");
      let done = false;
      await finish(h, 0);
      void h.runtime.stopped().then(() => {
        done = true;
      });
      await flush();
      expect(done).toBe(false);
      h.steers[0].reject(new TurnNotReadyError("ended"));
      await flush();
      expect(done).toBe(true);
      // The steer came back held, so the continuation carries it.
      expect(h.runtime.snapshot().heldIds).toContain("s");
      expect(started(h)).toEqual(["a"]);
    },
  ],
  [
    "a walled target gives the queue back",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      await finish(h, 0);
      expect(started(h)).toEqual(["a"]);
      // The picked harness is no longer allowed: the continuation ends.
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c1" });
      expect(started(h)).toEqual(["a", "q"]);
      expect(h.runtime.snapshot().queuePaused).toBe(false);
    },
  ],
  [
    "a failed launch gives the queue back",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      await finish(h, 0);
      expect(started(h)).toEqual(["a", "q"]);
      h.send("r", "queue");
      h.runtime.dispatch({ type: "queue.hold", owner: "handoff", key: "new" });
      await finish(h, 1);
      expect(started(h)).toEqual(["a", "q"]);
      h.runtime.dispatch({ type: "queue.release", owner: "handoff", key: "new" });
      expect(started(h)).toEqual(["a", "q", "r"]);
      expect(h.runtime.snapshot().queuePaused).toBe(false);
    },
  ],
  [
    "another owner's release does not free a hold",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      h.runtime.dispatch({ type: "queue.hold", owner: "continue", key: "c1" });
      h.runtime.dispatch({ type: "queue.hold", owner: "handoff", key: "new" });
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c2" });
      h.runtime.dispatch({ type: "queue.release", owner: "continue", key: "c1" });
      await finish(h, 0);
      expect(started(h)).toEqual(["a"]);
      h.runtime.dispatch({ type: "queue.release", owner: "handoff", key: "new" });
      expect(started(h)).toEqual(["a", "q"]);
    },
  ],
  [
    "a carried follow-up runs exactly once, in the new session only",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      h.runtime.dispatch({ type: "queue.hold", owner: "handoff", key: "new" });
      // Send now would run it here as well as in the new session.
      refused(h.runtime.dispatch({ type: "queue.sendNow", id: "q" }), "held");
      await finish(h, 0);
      expect(started(h)).toEqual(["a"]);
      // The launch worked: the carried row leaves, then the hold goes.
      h.runtime.dispatch({ type: "queue.remove", id: "q" });
      h.runtime.dispatch({ type: "queue.release", owner: "handoff", key: "new" });
      await flush();
      expect(started(h)).toEqual(["a"]);
      expect(h.ids()).toEqual([]);
    },
  ],
  [
    "a user pause still lets a new send run (plan row 1)",
    async () => {
      const h = await busy();
      h.send("q", "queue");
      h.runtime.dispatch({ type: "queue.pause" });
      h.send("new", "queue");
      await finish(h, 0);
      expect(started(h)).toEqual(["a", "new"]);
      expect(h.ids()).toEqual(["q"]);
    },
  ],
];

describe("SessionRuntime queue holds: open findings", () => {
  it.each(findings)("%s", async (_name, run) => {
    await run();
  });
});
