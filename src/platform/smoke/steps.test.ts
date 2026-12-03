// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { runSmokeStep } from "./steps";

describe("press", () => {
  it("fails when its selector matches nothing visible", async () => {
    const keydown = vi.fn();
    document.body.innerHTML = `<textarea></textarea>`;
    document.addEventListener("keydown", keydown);
    const outcome = await runSmokeStep(
      { do: "press", key: "Enter", selector: "#missing" },
      {
        launchedAtMs: 0,
        now: () => 0,
        sleep: async () => undefined,
        invoke: vi.fn(),
      },
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("#missing");
    expect(keydown).not.toHaveBeenCalled();
  });
});
