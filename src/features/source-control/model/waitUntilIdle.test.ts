import { describe, expect, it } from "vitest";
import { waitUntilIdle } from "./waitUntilIdle";

describe("waitUntilIdle", () => {
  it("resolves at once when idle", async () => {
    await expect(waitUntilIdle(() => false)).resolves.toBeUndefined();
  });

  it("waits until the turn ends", async () => {
    let calls = 0;
    await waitUntilIdle(() => ++calls < 3, { intervalMs: 1 });
    expect(calls).toBe(3);
  });

  it("rejects when the chat is gone", async () => {
    let calls = 0;
    await expect(
      waitUntilIdle(() => (++calls < 2 ? true : undefined), { intervalMs: 1 }),
    ).rejects.toThrow(/closed/);
  });

  it("gives up after the timeout", async () => {
    await expect(
      waitUntilIdle(() => true, { intervalMs: 1, timeoutMs: 5 }),
    ).rejects.toThrow(/still running/);
  });
});
