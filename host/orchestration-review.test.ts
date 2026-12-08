import { describe, expect, it, vi } from "vitest";
import { runReviewText } from "./orchestration-review";
import type { HostProvider } from "./providers";

function provider(): HostProvider {
  return {
    send: vi.fn(async (input) => {
      input.onEvent({ type: "message.delta", text: "No findings." });
      input.onTurnResult?.({ status: "completed" });
    }),
    cancel: vi.fn(async () => {}), stop: vi.fn(async () => {}), bind: vi.fn(), approve: vi.fn(), answer: vi.fn(),
  };
}

describe("engine review text", () => {
  it("uses the provider's text adapter with plan intent", async () => {
    const fake = provider();
    fake.runTextPrompt = vi.fn(async () => "No findings.");
    const input = { cwd: process.cwd(), prompt: "review", model: "codex:gpt-test", intent: "plan" as const, signal: new AbortController().signal };
    expect(await runReviewText(fake, input)).toBe("No findings.");
    expect(fake.runTextPrompt).toHaveBeenCalledWith({ ...input, model: "gpt-test" });
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("falls back to a disposable plan session and stops it after collecting text", async () => {
    const fake = provider();
    expect(await runReviewText(fake, { cwd: process.cwd(), prompt: "review", model: "test" })).toBe("No findings.");
    expect(fake.send).toHaveBeenCalledWith(expect.objectContaining({ intent: "plan", ephemeral: true, runtimeMode: "supervised" }));
    expect(fake.stop).toHaveBeenCalledWith(expect.stringMatching(/^review-/));
  });

  it("does not turn a failed reviewer result into clean advice", async () => {
    const fake = provider();
    fake.send = async (input) => input.onTurnResult?.({ status: "failed", error: "provider down" });
    await expect(runReviewText(fake, { cwd: process.cwd(), prompt: "review" })).rejects.toThrow("provider down");
    expect(fake.stop).toHaveBeenCalled();
  });

  it("aborts even if a provider never resolves send after being stopped", async () => {
    const fake = provider();
    fake.send = async () => new Promise(() => {});
    const abort = new AbortController();
    const pending = runReviewText(fake, { cwd: process.cwd(), prompt: "review", signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toThrow();
    expect(fake.stop).toHaveBeenCalled();
  });
});
