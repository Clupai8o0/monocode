import { describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import {
  BUSY_PHASES,
  STOP_KILL_AFTER_MS,
  TurnNotReadyError,
  type PersistedRuntime,
  type RuntimeCommand,
  type TurnSink,
} from "./runtimeTypes";
import { flush, job, message, setup } from "./sessionRuntime.testkit";

/** Mulberry32: the seed and command trace printed on failure replay the run. */
function random(seed: number) {
  return (max: number) => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * max);
  };
}

function frozen(value: unknown): void {
  if (value && typeof value === "object") {
    expect(Object.isFrozen(value)).toBe(true);
    Object.values(value).forEach(frozen);
  }
}

type FuzzProviderTurn = {
  kind: "provider";
  seq: number;
  sink: TurnSink;
};

async function runSeed(seed: number) {
  const pick = random(seed);
  const ops: string[] = [];
  const sent = new Set<string>();
  const removed = new Set<string>();
  const deliveries = new Map<string, number>();
  const repeats = new Map<string, number>();
  const all: ReturnType<typeof setup>[] = [];
  const providerTurns: FuzzProviderTurn[] = [];
  const settled = new Set<object>();
  const revoked = new Set<object>();
  const observed = new Set<object>();
  const steeringDone = new Set<object>();
  const responseIds = new Set<string>();
  let joinedProviderTurns = 0;
  let nextId = 0;
  let nextJobId = 0;
  let failPersist = false;
  let failLog = false;
  let saved: PersistedRuntime | undefined;
  let savedRevision = -1;
  let publications = 0;
  let h: ReturnType<typeof setup>;
  let disposed = false;
  let time = 0;
  let stopDeadline: number | undefined;
  let stoppedSeq: number | undefined;
  const delivered = (id: string) =>
    deliveries.set(id, (deliveries.get(id) ?? 0) + 1);

  function open(restore?: PersistedRuntime) {
    publications = 0;
    let lastRevision = 0;
    const next = setup({
      restore,
      persist: (state) => {
        if (failPersist) {
          failPersist = false;
          throw new Error("fuzz persist unavailable");
        }
        saved = structuredClone(state);
        // Persist precedes subscribe notification, including during restore.
        savedRevision = lastRevision + 1;
      },
      log: () => {
        if (failLog) {
          failLog = false;
          throw new Error("fuzz log unavailable");
        }
      },
    });
    all.push(next);
    lastRevision = next.runtime.snapshot().revision;
    publications = lastRevision;
    savedRevision = saved ? lastRevision : -1;
    next.runtime.subscribe((snapshot) => {
      expect(snapshot.revision).toBe(++lastRevision);
      publications++;
      frozen(snapshot);
    });
    return next;
  }

  function activeSent() {
    return h.turns.find((turn) => !settled.has(turn) && !revoked.has(turn));
  }

  function activeProvider() {
    return providerTurns.find(
      (turn) => !settled.has(turn) && !revoked.has(turn),
    );
  }

  function active() {
    return activeSent() ?? activeProvider();
  }

  function command(command: RuntimeCommand) {
    ops.push(JSON.stringify(command));
    const before = h.runtime.snapshot();
    const receipt = h.runtime.dispatch(command);
    if (receipt.accepted && command.type === "send") {
      sent.add(command.message.id);
      expect(h.runtime.snapshot().heldIds).not.toContain(command.message.id);
    }
    if (receipt.accepted && command.type === "queue.remove") {
      removed.add(command.id);
    }
    if (command.type === "retry" && before.turn?.origin) {
      expect(receipt).toMatchObject({ accepted: false, reason: "not-failed" });
    }
    if (receipt.accepted && command.type === "retry") {
      const id = before.failure!.request.id;
      repeats.set(id, (repeats.get(id) ?? 0) + 1);
    }
    if (command.type === "job.stop") {
      const known = before.jobs.some((j) => j.id === command.id);
      expect(receipt.accepted).toBe(known);
      if (!known) {
        expect(receipt).toMatchObject({
          accepted: false,
          reason: "unknown-job",
        });
      }
    }
    if (
      receipt.accepted &&
      command.type === "stop" &&
      before.phase !== "stopping"
    ) {
      stopDeadline = time + STOP_KILL_AFTER_MS;
      stoppedSeq = before.turn!.seq;
    }
  }

  function observe() {
    for (const turn of h.turns) {
      if (!observed.has(turn)) {
        observed.add(turn);
        delivered(turn.request.id);
      }
    }
    for (const [kind, mock] of [
      ["approval", h.port.respondApproval],
      ["question", h.port.respondQuestion],
    ] as const) {
      mock.mock.calls.forEach((args, index) => {
        const call = `${all.length}:${kind}:call:${index}`;
        if (responseIds.has(call)) {
          return;
        }
        const key = `${all.length}:${kind}:${args[0]}`;
        expect(responseIds.has(key), `duplicate response ${key}`).toBe(false);
        responseIds.add(key);
        responseIds.add(call);
      });
    }
  }

  function check() {
    observe();
    const s = h.runtime.snapshot();
    frozen(s);
    expect(s.revision).toBe(publications);
    expect(new Set(s.heldIds).size).toBe(s.heldIds.length);
    const waiting = [...s.queue, ...s.pendingSteers];
    expect(s.heldIds.every((id) => waiting.some((m) => m.id === id))).toBe(
      true,
    );
    expect(s.queuePaused).toBe(s.queue.some((m) => s.heldIds.includes(m.id)));
    for (const id of sent) {
      const count = deliveries.get(id) ?? 0;
      const places =
        Number(count > 0) +
        Number(removed.has(id)) +
        waiting.filter((m) => m.id === id).length +
        s.steeringIds.filter((steeringId) => steeringId === id).length;
      // A retry or a restored unconfirmed steer may wait after an earlier delivery.
      const replayWaiting = count > 0 && (repeats.get(id) ?? 0) >= count;
      expect(places, `ownership of ${id}`).toBe(
        replayWaiting && places === 2 ? 2 : 1,
      );
      expect(count, `duplicate delivery ${id}`).toBeLessThanOrEqual(
        1 + (repeats.get(id) ?? 0),
      );
    }
    if (!disposed) {
      const liveSent = h.turns.filter(
        (turn) => !settled.has(turn) && !revoked.has(turn),
      );
      const liveProv = providerTurns.filter(
        (turn) => !settled.has(turn) && !revoked.has(turn),
      );
      expect(liveSent.length + liveProv.length).toBeLessThanOrEqual(1);
      expect(BUSY_PHASES.has(s.phase)).toBe(
        liveSent.length + liveProv.length === 1,
      );
      if (liveProv.length === 1) {
        expect(s.turn?.origin).toBeDefined();
        expect(s.turn?.request.id).toBe(`provider:${s.turn?.seq}`);
      }
      if (liveSent.length === 1) {
        expect(s.turn?.origin).toBeUndefined();
      }
      if (!BUSY_PHASES.has(s.phase) && s.steeringIds.length === 0) {
        const firstFree = s.queue.find((m) => !s.heldIds.includes(m.id));
        if (firstFree) {
          expect(firstFree.id).toBe(s.editingId);
        }
      }
      if (stopDeadline !== undefined && time >= stopDeadline) {
        expect(s.phase === "stopping" && s.turn?.seq === stoppedSeq).toBe(
          false,
        );
        stopDeadline = undefined;
      }
    }
  }

  function finishSteer(index: number, error?: Error) {
    const steer = h.steers[index];
    steeringDone.add(steer);
    if (error) {
      steer.reject(error);
    } else {
      delivered(steer.message.id);
      steer.resolve();
    }
  }

  async function quit() {
    // A failed storage write cannot promise recovery; only quit at a saved revision.
    if (!saved || savedRevision !== h.runtime.snapshot().revision) {
      return;
    }
    ops.push("quit/restore");
    const restore = structuredClone(saved);
    const inFlight = h.steers.filter((s) => !steeringDone.has(s));
    for (const steer of inFlight) {
      repeats.set(steer.message.id, (repeats.get(steer.message.id) ?? 0) + 1);
    }
    await h.runtime.dispose();
    h.turns.forEach((turn) => revoked.add(turn));
    providerTurns.forEach((turn) => revoked.add(turn));
    joinedProviderTurns = 0;
    // Late callbacks from the abandoned child cannot reach its old owner.
    const eventCount = h.onEvent.mock.calls.length;
    h.turns.forEach((turn) =>
      turn.sink.event({ type: "message.delta", text: "stale" }),
    );
    providerTurns.forEach((turn) =>
      turn.sink.event({ type: "message.delta", text: "stale" }),
    );
    expect(h.onEvent.mock.calls).toHaveLength(eventCount);
    for (const steer of inFlight) {
      // The old server may have received it even though the saved state did not.
      if (pick(2)) {
        delivered(steer.message.id);
        steer.resolve();
      } else {
        steer.reject(new TurnNotReadyError("quit before acknowledgement"));
      }
      steeringDone.add(steer);
    }
    await flush();
    h = open(restore);
    disposed = false;
    stopDeadline = undefined;
  }

  try {
    h = open();
    for (let step = 0; step < 65; step++) {
      const s = h.runtime.snapshot();
      const turn = active();
      const sentTurn = activeSent();
      const provTurn = activeProvider();
      const queued =
        s.queue[pick(Math.max(1, s.queue.length))]?.id ?? "missing";
      const op = pick(36);
      if (op <= 6) {
        command({
          type: "send",
          message: message(`s${seed}-m${++nextId}`),
          mode: [undefined, "queue", "steer"][op % 3] as
            | "queue"
            | "steer"
            | undefined,
        });
      } else if (op === 7) {
        command({ type: "stop" });
      } else if (op === 8) {
        command({ type: "retry" });
      } else if (op === 9 || op === 10) {
        command({ type: op === 9 ? "queue.resume" : "queue.pause" });
      } else if (op === 11) {
        command({
          type: "queue.move",
          id: queued,
          index: pick(s.queue.length + 5) - 2,
        });
      } else if (op === 12 || op === 13) {
        command({
          type: op === 12 ? "queue.remove" : "queue.sendNow",
          id: queued,
        });
      } else if (op === 14) {
        command({ type: "queue.edit", id: queued, text: `edited ${step}` });
      } else if (op === 15) {
        command({ type: "queue.editing", id: pick(2) ? queued : undefined });
      } else if (op === 16 || op === 17) {
        const kind = op === 16 ? "approval" : "question";
        const id = s.requests.find((r) => r.kind === kind)?.requestId ?? step;
        command(
          op === 16
            ? { type: "approve", requestId: id, decision: "allow" }
            : {
                type: "answer",
                requestId: id,
                reply: { kind: "answered", answers: { color: ["Blue"] } },
              },
        );
        command(
          op === 16
            ? { type: "approve", requestId: id, decision: "deny" }
            : { type: "answer", requestId: id, reply: { kind: "skipped" } },
        );
      } else if (op === 18 && turn) {
        ops.push("accept");
        if (pick(2)) {
          turn.sink.accepted();
        } else {
          turn.sink.event({
            type: "turn.started",
            providerTurnId: `turn-${step}`,
          });
        }
      } else if (op === 19 && turn) {
        // Reuse the same request id within a turn to test replay protection.
        const event = {
          type: pick(2) ? "approval.requested" : "question.asked",
          requestId: all.length * 100000 + s.turn!.seq * 10 + pick(3),
        } as HarnessEvent;
        ops.push(JSON.stringify(event));
        turn.sink.event(event);
      } else if (op === 20 && turn) {
        ops.push("usage.limited");
        turn.sink.event({ type: "usage.limited", resetsAt: 4102444800000 });
      } else if (op >= 21 && op <= 24 && sentTurn) {
        ops.push(`settle ${op}`);
        settled.add(sentTurn);
        if (op === 24) {
          sentTurn.reject(new Error("rejected turn"));
        } else {
          sentTurn.resolve(
            op === 23
              ? { status: "failed", error: "failed turn" }
              : { status: op === 21 ? "completed" : "interrupted" },
          );
        }
        await flush();
        const count = h.onEvent.mock.calls.length;
        sentTurn.sink.accepted();
        sentTurn.sink.event({
          type: "message.delta",
          text: "settled turn must be silent",
        });
        expect(h.onEvent.mock.calls).toHaveLength(count);
      } else if (op === 25) {
        const choices = h.steers.flatMap((st, index) =>
          steeringDone.has(st) ? [] : [index],
        );
        if (choices.length) {
          const outcome = pick(3);
          const index = choices[pick(choices.length)];
          ops.push(`steer ${index} outcome ${outcome}`);
          finishSteer(
            index,
            outcome === 0
              ? undefined
              : outcome === 1
                ? new TurnNotReadyError("missed")
                : new Error("steer rejected"),
          );
        }
      } else if (op === 26) {
        const ms = [1, 1499, 1500, 2000][pick(4)];
        ops.push(`advance ${ms}`);
        time += ms;
        const kills = h.port.kill.mock.calls.length;
        h.advance(ms);
        if (h.port.kill.mock.calls.length > kills && turn) {
          // kill revokes ownership even when the broken start promise never settles.
          revoked.add(turn);
          joinedProviderTurns = 0;
        }
      } else if (op === 27) {
        failPersist = true;
        failLog = true;
        command({ type: "queue.editing", id: s.editingId });
      } else if (op === 28 || op === 29) {
        await quit();
      } else if (
        op === 30 &&
        pick(8) === 0 &&
        saved &&
        savedRevision === s.revision
      ) {
        ops.push("dispose (then restore for drain)");
        await h.runtime.dispose();
        disposed = true;
        h.turns.forEach((t) => revoked.add(t));
        providerTurns.forEach((t) => revoked.add(t));
        joinedProviderTurns = 0;
        expect(h.runtime.dispatch({ type: "stop" })).toMatchObject({
          accepted: false,
          reason: "disposed",
        });
      } else if (op === 31 || op === 32) {
        const origin = op === 31 ? "job" : "follow-up";
        ops.push(`provider.turnStarted(${origin})`);
        const wasBusy = BUSY_PHASES.has(s.phase);
        const sink = h.watch.turnStarted(origin);
        if (wasBusy) {
          if (provTurn) joinedProviderTurns += 1;
          expect(h.runtime.snapshot().turn?.seq).toBe(s.turn?.seq);
          sink.event({ type: "message.delta", text: "joined" });
        } else {
          const after = h.runtime.snapshot();
          expect(after.phase).toBe("running");
          expect(after.turn?.origin).toBe(origin);
          providerTurns.push({
            kind: "provider",
            seq: after.turn!.seq,
            sink,
          });
        }
      } else if (op === 33) {
        const result =
          pick(3) === 0
            ? ({ status: "failed", error: "provider failed" } as const)
            : pick(2) === 0
              ? ({ status: "interrupted" } as const)
              : ({ status: "completed" } as const);
        ops.push(`provider.turnEnded(${result.status})`);
        if (provTurn && joinedProviderTurns > 0) {
          joinedProviderTurns -= 1;
          h.watch.turnEnded(result);
        } else if (provTurn) {
          settled.add(provTurn);
          h.watch.turnEnded(result);
          await flush();
          const count = h.onEvent.mock.calls.length;
          provTurn.sink.accepted();
          provTurn.sink.event({
            type: "message.delta",
            text: "settled provider turn must be silent",
          });
          expect(h.onEvent.mock.calls).toHaveLength(count);
        } else {
          const before = h.runtime.snapshot();
          h.watch.turnEnded(result);
          expect(h.runtime.snapshot()).toBe(before);
        }
      } else if (op === 34) {
        const mode = pick(3);
        const nextJobs =
          mode === 0
            ? s.jobs.map((j) => ({ ...j }))
            : mode === 1
              ? []
              : [
                  ...s.jobs.slice(0, 1),
                  job(`j${++nextJobId}`, {
                    kind: pick(2) ? "shell" : "agent",
                  }),
                ];
        ops.push(`provider.jobs(${nextJobs.length})`);
        const beforeRev = s.revision;
        const unchanged =
          nextJobs.length === s.jobs.length &&
          nextJobs.every(
            (j, idx) =>
              j.id === s.jobs[idx].id &&
              j.description === s.jobs[idx].description &&
              j.kind === s.jobs[idx].kind &&
              j.startedAt === s.jobs[idx].startedAt,
          );
        h.watch.jobs(nextJobs);
        expect(h.runtime.snapshot().revision).toBe(
          unchanged ? beforeRev : beforeRev + 1,
        );
      } else if (op === 35) {
        const target =
          pick(2) && s.jobs.length
            ? s.jobs[pick(s.jobs.length)].id
            : "missing-job";
        command({ type: "job.stop", id: target });
      }
      await flush();
      check();
      if (disposed) {
        await quit();
      }
    }
    command({ type: "queue.editing" });
    command({ type: "queue.resume" });
    command({ type: "send", message: message(`s${seed}-drain`) });
    for (let i = 0; i < 200; i++) {
      const sentTurn = activeSent();
      const provTurn = activeProvider();
      if (sentTurn) {
        sentTurn.sink.accepted();
      }
      h.steers.forEach((steer, index) => {
        if (!steeringDone.has(steer)) {
          finishSteer(index);
        }
      });
      await flush();
      if (sentTurn) {
        settled.add(sentTurn);
        sentTurn.resolve({ status: "completed" });
      } else if (provTurn) {
        while (joinedProviderTurns > 0) {
          joinedProviderTurns -= 1;
          h.watch.turnEnded({ status: "completed" });
        }
        settled.add(provTurn);
        h.watch.turnEnded({ status: "completed" });
      }
      command({ type: "queue.resume" });
      await flush();
      check();
      if (
        !active() &&
        !h.runtime.snapshot().queue.length &&
        !h.runtime.snapshot().steeringIds.length
      ) {
        break;
      }
    }
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      queue: [],
      pendingSteers: [],
      steeringIds: [],
    });
    for (const id of sent) {
      expect((deliveries.get(id) ?? 0) > 0 || removed.has(id), id).toBe(true);
    }
  } catch (error) {
    throw new Error(
      `Fuzz seed ${seed}\n${ops.join("\n")}\n${error instanceof Error ? error.stack : error}`,
    );
  } finally {
    await Promise.all(all.map((instance) => instance.runtime.dispose()));
    all.forEach((instance) => instance.advance(STOP_KILL_AFTER_MS));
  }
}

describe("SessionRuntime seeded adversarial operations", () => {
  it("preserves ownership and lifecycle invariants for 300 seeds × 65 operations", async () => {
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      for (let seed = 1; seed <= 300; seed++) {
        await runSeed(seed);
      }
    } finally {
      errors.mockRestore();
    }
  }, 60_000);
});
