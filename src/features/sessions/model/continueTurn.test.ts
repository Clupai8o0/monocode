import { describe, expect, it, vi } from "vitest";
import {
  awaitIdle,
  continueAfterTurn,
  continueHoldReason,
  queueNeedsHold,
  holdQueueForContinue,
} from "./continueTurn";

describe("awaitIdle", () => {
  it("is idle when the confirmation arrives in time", async () => {
    expect(await awaitIdle(Promise.resolve(), 50)).toBe("idle");
  });

  it("times out when it never arrives", async () => {
    expect(await awaitIdle(new Promise(() => {}), 10)).toBe("timeout");
  });
});

describe("continueAfterTurn", () => {
  it("starts only after the old agent is confirmed idle", async () => {
    const order: string[] = [];
    let release = () => {};
    const idle = new Promise<void>((resolve) => {
      release = () => {
        order.push("idle");
        resolve();
      };
    });
    const start = vi.fn(() => order.push("start"));
    const run = continueAfterTurn({
      stop: () => Promise.resolve(),
      idle: () => idle,
      timeoutMs: 1000,
      start,
      confirmStartAnyway: () => Promise.resolve(false),
    });
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();
    release();
    await run;
    expect(order).toEqual(["idle", "start"]);
  });

  it("offers a choice on timeout and does not start unless chosen", async () => {
    const start = vi.fn();
    const confirmStartAnyway = vi.fn(() => Promise.resolve(false));
    await continueAfterTurn({
      idle: () => new Promise(() => {}),
      timeoutMs: 5,
      start,
      confirmStartAnyway,
    });
    expect(confirmStartAnyway).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("starts after a timeout when the user chooses to", async () => {
    const start = vi.fn();
    await continueAfterTurn({
      idle: () => new Promise(() => {}),
      timeoutMs: 5,
      start,
      confirmStartAnyway: () => Promise.resolve(true),
    });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("does not start when the stop itself fails", async () => {
    const start = vi.fn();
    const failed = vi.fn();
    await continueAfterTurn({
      stop: () => Promise.reject(new Error("no")),
      idle: () => Promise.resolve(),
      timeoutMs: 5,
      start,
      confirmStartAnyway: () => Promise.resolve(true),
      onStopFailed: failed,
    });
    expect(start).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("continueAfterTurn with a stop that hangs", () => {
  it("still times out into the choice", async () => {
    const start = vi.fn();
    const confirmStartAnyway = vi.fn(() => Promise.resolve(false));
    await continueAfterTurn({
      stop: () => new Promise(() => {}),
      idle: () => Promise.resolve(),
      timeoutMs: 5,
      start,
      confirmStartAnyway,
    });
    expect(confirmStartAnyway).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });
});

describe("continueHoldReason", () => {
  it("a hold the continuation put on the queue does not count as a user pause", () => {
    expect(continueHoldReason(true, "paused")).toBe("stopped");
    expect(continueHoldReason(false, "paused")).toBe("paused");
    expect(continueHoldReason(false, undefined)).toBeUndefined();
  });
});

describe("holdQueueForContinue", () => {
  it("holds the queue only when follow-ups are queued", () => {
    const hold = vi.fn();
    holdQueueForContinue(0, hold);
    expect(hold).not.toHaveBeenCalled();
    holdQueueForContinue(2, hold);
    expect(hold).toHaveBeenCalledTimes(1);
  });
});

describe("a stop that rejects after the timeout", () => {
  it("does not start when the user confirms after the failure", async () => {
    const start = vi.fn();
    const failed = vi.fn();
    let rejectStop = () => {};
    const stop = new Promise<void>((_, reject) => {
      rejectStop = () => reject(new Error("late"));
    });
    await continueAfterTurn({
      stop: () => stop,
      idle: () => Promise.resolve(),
      timeoutMs: 5,
      start,
      confirmStartAnyway: () => {
        rejectStop();
        return new Promise((resolve) => setTimeout(() => resolve(true), 5));
      },
      onStopFailed: failed,
    });
    expect(start).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("queueNeedsHold", () => {
  it("holds follow-ups added while a continuation waits", () => {
    expect(queueNeedsHold(1, false)).toBe(true);
    expect(queueNeedsHold(1, true)).toBe(false);
    expect(queueNeedsHold(0, false)).toBe(false);
  });
});
