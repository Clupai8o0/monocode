import { describe, expect, it } from "vitest";
import { createSmokeResult, serializeSmokeResult } from "./result";

describe("smoke result", () => {
  it("builds the contract shape", () => {
    const tracker = createSmokeResult("hello", 1000);
    tracker.mark("ready", 120);
    tracker.rss("idle", 42);
    tracker.addSnapshot("01-start.png");
    tracker.addStep({ i: 0, do: "waitFor", ok: true, ms: 100 });
    const json = JSON.parse(serializeSmokeResult(tracker.result));
    expect(json).toMatchObject({
      name: "hello",
      ok: true,
      launchedAtMs: 1000,
      marks: { ready: 120 },
      rss: { idle: 42 },
      timings: {},
      snapshots: ["01-start.png"],
      steps: [{ i: 0, do: "waitFor", ok: true, ms: 100 }],
    });
  });
});
