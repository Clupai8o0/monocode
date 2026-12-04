import { describe, expect, it } from "vitest";
import { flush, setup } from "./sessionRuntime.testkit";

describe("SessionRuntime stress regressions", () => {
  it("pumps a free message moved ahead of the idle item being edited", async () => {
    const h = setup();
    h.send("first");
    h.send("editing");
    h.send("free");
    h.runtime.dispatch({ type: "queue.editing", id: "editing" });
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.turns).toHaveLength(1);
    h.runtime.dispatch({ type: "queue.move", id: "free", index: 0 });
    expect(h.turns.map((turn) => turn.request.id)).toEqual(["first", "free"]);
  });

  it("holds a restored unconfirmed steer even when the saved turn was idle", async () => {
    const h = setup();
    h.send("first");
    h.turns[0].sink.accepted();
    h.send("in-flight", "steer");
    h.turns[0].resolve({ status: "completed" });
    await flush();
    const saved = h.persist.mock.calls.at(-1)![0];
    expect(saved.phase).toBe("idle");
    const restored = setup({ restore: saved });
    expect(restored.runtime.snapshot()).toMatchObject({
      heldIds: ["in-flight"],
      queuePaused: true,
    });
    restored.send("later");
    expect(restored.turns[0].request.id).toBe("later");
    expect(restored.ids()).toEqual(["in-flight"]);
    await h.runtime.dispose();
    await restored.runtime.dispose();
  });
});
