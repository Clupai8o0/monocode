import { describe, expect, it } from "vitest";
import { pollUntilNot } from "./poll";

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("pollUntilNot", () => {
  it("waits until text disappears", async () => {
    let present = true;
    setTimeout(() => {
      present = false;
    }, 80);
    const result = await pollUntilNot(() => present, {
      intervalMs: 20,
      timeoutMs: 500,
      sleep,
      now: () => Date.now(),
    });
    expect(result.ok).toBe(true);
  });

  it("fails when text remains", async () => {
    const result = await pollUntilNot(() => true, {
      intervalMs: 20,
      timeoutMs: 60,
      sleep,
      now: () => Date.now(),
    });
    expect(result.ok).toBe(false);
  });
});
