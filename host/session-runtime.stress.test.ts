import { describe, expect, it, vi } from "vitest";
import { BUSY_PHASES } from "../src/features/sessions/runtime/runtimeTypes";
import {
  idle,
  sleep,
  stressHarness,
  wait,
} from "./session-runtime.stress.testkit";

describe("host SessionRuntime hostile Codex stress", () => {
  const { make, wire, inputs, accepted } = stressHarness();

  it("garbage preserves the reply and the following send", async () => {
    const h = make();
    h.send("[[fake:garbage]] intact-garbage-reply");
    await idle(h.runtime);
    expect(wire().some((row) => !row.frame)).toBe(true);
    expect(h.text(1)).toContain("Before garbage.");
    expect(h.text(1)).toContain("You said: intact-garbage-reply");
    h.send("after-garbage");
    await idle(h.runtime);
    expect(h.text(2)).toContain("You said: after-garbage");
  });

  it("double-complete cannot end the queued turn early", async () => {
    const h = make();
    h.send("[[fake:double-complete]] first");
    h.send("[[fake:reply]] queued-own-reply", "queue");
    await idle(h.runtime);
    expect(h.text(2)).toContain("You said: queued-own-reply");
    expect(h.runtime.snapshot().turn?.seq).toBe(2);
    expect(inputs()).toHaveLength(2);
  });

  it("deaf is killed within 2000 ms and the next send succeeds", async () => {
    const h = make();
    h.send("[[fake:deaf]]");
    await wait(h.runtime, (s) => s.phase === "running");
    await h.stop();
    expect(
      h.runtime
        .snapshot()
        .log.some((entry) => entry.reason.includes("stop fallback")),
    ).toBe(true);
    h.send("after-deaf");
    await idle(h.runtime);
    expect(h.text(2)).toContain("You said: after-deaf");
  });

  it("late text from an old turn never reaches the next turn", async () => {
    const h = make();
    h.send("[[fake:late]] first");
    h.send("[[fake:reply]] second-late-check", "queue");
    await idle(h.runtime);
    expect(
      wire().some((row) => row.frame?.params?.delta === "OLD TURN LATE TEXT"),
    ).toBe(true);
    expect(h.text(2)).toContain("You said: second-late-check");
    expect(h.text()).not.toContain("OLD TURN LATE TEXT");
  });

  it("slow-start stops during initialization within 2000 ms and recovers", async () => {
    vi.stubEnv("FAKE_AGENT_SCENARIO", "slow-start secs=100");
    const h = make();
    h.send("[[fake:reply]] never-accepted");
    await vi.waitFor(
      () =>
        expect(wire().some((row) => row.frame?.method === "initialize")).toBe(
          true,
        ),
      { timeout: 2000, interval: 5 },
    );
    expect(h.runtime.snapshot().phase).toBe("starting");
    await h.stop();
    vi.stubEnv("FAKE_AGENT_SCENARIO", "reply");
    h.send("after-slow-start");
    await idle(h.runtime);
    expect(h.text(2)).toContain("You said: after-slow-start");
  });

  it("crash holds two messages, allows a new send and Retry, then resumes once in order", async () => {
    const h = make();
    const crashed = h.send("[[fake:crash]] crash-retry");
    const q1 = h.send("held-one", "queue");
    const q2 = h.send("held-two", "queue");
    await wait(h.runtime, (s) => s.phase === "failed");
    expect(h.runtime.snapshot().heldIds).toEqual([q1, q2]);
    const fresh = h.send("fresh-after-crash");
    await wait(h.runtime, (s) => s.phase === "idle");
    expect(h.text(2)).toContain("You said: fresh-after-crash");
    // Retry is defined only in failed phase: a new crash supplies that state.
    const secondCrash = h.send("[[fake:crash]] retryable-crash");
    await wait(h.runtime, (s) => s.phase === "failed");
    expect(h.runtime.dispatch({ type: "retry" }).accepted).toBe(true);
    await wait(h.runtime, (s) => s.phase === "failed" && s.turn?.seq === 4);
    expect(h.runtime.snapshot().heldIds).toEqual([q1, q2]);
    expect(inputs("held-")).toHaveLength(0);
    h.runtime.dispatch({ type: "queue.resume" });
    await idle(h.runtime);
    expect(h.started).toEqual([
      crashed,
      fresh,
      secondCrash,
      secondCrash,
      q1,
      q2,
    ]);
    expect(
      inputs("held-").map((row) => row.frame?.params?.input?.[0].text),
    ).toEqual(["held-one", "held-two"]);
    expect(h.text(5)).toContain("You said: held-one");
    expect(h.text(6)).toContain("You said: held-two");
  });

  it("delivers 20 boundary steers exactly once, with one accepted input on the wire", async () => {
    const h = make();
    for (let round = 0; round < 20; round++) {
      h.send(`[[fake:long secs=2]] race-${round}`);
      await wait(h.runtime, (s) => s.phase === "running");
      await sleep(55 + (round % 5) * 7);
      const tag = `boundary-steer-${round.toString().padStart(2, "0")}`;
      h.send(tag, "steer");
      await idle(h.runtime);
      const rows = wire();
      const attempts = rows.filter(
        (row) =>
          row.dir === "in" &&
          ["turn/start", "turn/steer"].includes(row.frame?.method ?? "") &&
          row.frame?.params?.input?.some((input) => input.text?.includes(tag)),
      );
      expect(attempts.length).toBeLessThanOrEqual(2);
      const accepted = attempts.filter((attempt) => {
        const response = rows
          .slice(rows.indexOf(attempt) + 1)
          .find(
            (row) =>
              row.dir === "out" &&
              !row.frame?.method &&
              row.frame?.id === attempt.frame?.id,
          );
        expect(response, `acknowledgement for ${tag}`).toBeDefined();
        if (response!.frame?.error) {
          expect(attempt.frame?.method).toBe("turn/steer");
          expect(response!.frame.error).toMatchObject({
            message: expect.stringMatching(/turn|active|progress/i),
          });
          return false;
        }
        return true;
      });
      expect(accepted, tag).toHaveLength(1);
      expect(h.text().split(tag).length - 1, tag).toBe(1);
    }
  }, 15_000);

  it("Enter spam queues 20 sends exactly once in order", async () => {
    const h = make();
    const first = h.send("[[fake:long secs=2]] busy");
    await wait(h.runtime, (s) => s.phase === "running");
    const tags = Array.from(
      { length: 20 },
      (_, i) => `spam-${i.toString().padStart(2, "0")}`,
    );
    const ids = tags.map((tag) => h.send(tag));
    await idle(h.runtime);
    expect(h.started).toEqual([first, ...ids]);
    expect(
      inputs()
        .slice(1)
        .map((row) => row.frame?.params?.input?.[0].text),
    ).toEqual(tags);
    tags.forEach((tag) => expect(h.text().split(tag).length - 1, tag).toBe(1));
  });

  it("Stop spam emits one interrupt and becomes idle within 2000 ms", async () => {
    const h = make();
    h.send("[[fake:hang]]");
    await wait(h.runtime, (s) => s.phase === "running");
    const at = performance.now();
    for (let i = 0; i < 10; i++) {
      h.runtime.dispatch({ type: "stop" });
    }
    await wait(h.runtime, (s) => !BUSY_PHASES.has(s.phase), 2000);
    expect(performance.now() - at).toBeLessThan(2000);
    expect(
      wire().filter(
        (row) => row.dir === "in" && row.frame?.method === "turn/interrupt",
      ),
    ).toHaveLength(1);
  });

  it("round trips 200 KB and emoji, CJK, RTL and combining marks intact", async () => {
    vi.stubEnv("FAKE_AGENT_SPEED", "0");
    const h = make();
    const texts = [
      "x".repeat(200 * 1024),
      "🙂👩🏽‍💻 中文 日本語 한국어 العربية עברית e\u0301 a\u0308",
    ];
    for (const [index, text] of texts.entries()) {
      h.send(text);
      await idle(h.runtime, 20_000);
      expect(h.text(index + 1)).toContain(`You said: ${text}\n`);
      expect(inputs().at(-1)?.frame?.params?.input?.[0].text).toBe(text);
    }
  }, 25_000);

  it("drains 10 sessions after 20 seconds of seeded send, steer and stop", async () => {
    const all = Array.from({ length: 10 }, () => make());
    const messages: Array<{
      tag: string;
      id: string;
      h: ReturnType<typeof make>;
    }> = [];
    let seed = 0x51a7;
    let iteration = 0;
    const pick = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * max);
    };
    // A fixed step count (about 20 s), so a seed replays the same run.
    for (let step = 0; step < 700; step++) {
      const h = all[pick(all.length)];
      const op = pick(3);
      if (op === 2) {
        h.runtime.dispatch({ type: "stop" });
      } else {
        const tag = `concurrent-${++iteration}-end`;
        const id = h.send(
          `[[fake:reply]] ${tag}`,
          op === 0 ? "queue" : "steer",
        );
        messages.push({ tag, id, h });
      }
      await sleep(25);
    }
    all.forEach((h) => h.runtime.dispatch({ type: "queue.resume" }));
    await Promise.all(all.map((h) => idle(h.runtime, 15_000)));
    expect(all.every((h) => !BUSY_PHASES.has(h.runtime.snapshot().phase))).toBe(
      true,
    );
    const received = inputs();
    // A steer rejected at the boundary may be re-sent as a queued turn.
    for (const { tag, id, h } of messages) {
      const rows = received.filter((row) =>
        row.frame?.params?.input?.some((input) => input.text?.includes(tag)),
      );
      if (rows.length === 0) {
        // Stop can cancel a port.start during initialization, before any wire input.
        expect(
          h.started.filter((startedId) => startedId === id),
          tag,
        ).toHaveLength(1);
        expect(
          h.stoppedBeforeAccepted.has(id),
          `Stop revoked ${tag} before acceptance`,
        ).toBe(true);
      }
      expect(rows.length, tag).toBeLessThanOrEqual(2);
      // Two attempts are fine only when Codex refused one: never two deliveries.
      expect(accepted(tag).length, tag).toBeLessThanOrEqual(1);
    }
  }, 40_000);
});
