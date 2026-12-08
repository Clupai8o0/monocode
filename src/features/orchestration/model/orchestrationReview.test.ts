import { describe, expect, it } from "vitest";
import { pickReviewer, reviewPrompt } from "./orchestrationReview";
import type { HarnessId } from "../../sessions/model/session";

const choices = [
  { harness: "claude" as const, models: [{ id: "claude:sonnet", name: "Claude" }] },
  { harness: "codex" as const, models: [{ id: "gpt-6", name: "GPT" }] },
  { harness: "opencode" as const, models: [{ id: "other", name: "Other" }] },
];

describe("pickReviewer", () => {
  it.each([
    ["claude", "sonnet", "codex"],
    ["codex", "gpt-6", "claude"],
    ["opencode", "claude-sonnet", "codex"],
    ["opencode", "gpt-6", "claude"],
    ["cursor", "cursor:claude-sonnet", "codex"],
    ["opencode", "opencode:anthropic/claude-sonnet", "codex"],
    ["opencode", "opencode:gpt-6", "claude"],
  ] as [HarnessId, string, HarnessId][])("%s/%s prefers %s", (harness, model, expected) => {
    expect(pickReviewer(harness, model, choices)?.harness).toBe(expected);
  });

  it("never uses the same vendor through another harness", () => {
    expect(pickReviewer("claude", "sonnet", [
      { harness: "opencode", models: [{ id: "claude-sonnet", name: "Claude" }] },
    ])).toBeUndefined();
    expect(pickReviewer("codex", "gpt-6", [
      { harness: "cursor", models: [{ id: "gpt-6", name: "GPT" }] },
    ])).toBeUndefined();
  });

  it("counts Grok and Gemini once across harnesses", () => {
    expect(pickReviewer("grok", "grok:grok-4.6", [
      { harness: "cursor", models: [{ id: "cursor:grok-4.6", name: "Grok" }] },
      { harness: "opencode", models: [{ id: "opencode:openrouter/x-ai/grok-4", name: "Grok" }] },
    ])).toBeUndefined();
    expect(pickReviewer("antigravity", "antigravity:gemini-4-carbon-high", [
      { harness: "opencode", models: [{ id: "opencode:google/gemini-4", name: "Gemini" }, { id: "opencode:glm-5", name: "GLM" }] },
    ])).toEqual({ harness: "opencode", model: "opencode:glm-5" });
    expect(pickReviewer("codex", "o4-mini", [
      { harness: "cursor", models: [{ id: "cursor:o3", name: "o3" }] },
    ])).toBeUndefined();
  });

  it("falls back to preferred vendor on another harness, then any different family", () => {
    expect(pickReviewer("codex", "gpt-6", [
      { harness: "opencode", models: [{ id: "other", name: "Other" }, { id: "opencode:anthropic/claude-sonnet", name: "Claude" }] },
    ])).toEqual({ harness: "opencode", model: "opencode:anthropic/claude-sonnet" });
    expect(pickReviewer("claude", "sonnet", choices.slice(2))).toEqual({ harness: "opencode", model: "other" });
  });

  it("caps the diff and labels a cut with all changed files", () => {
    const prompt = reviewPrompt({ title: "Task", prompt: "Fix it" }, { diff: "x".repeat(120_001), files: ["a.ts", "b.bin"] });
    expect(prompt).toContain("No findings.");
    expect(prompt).toContain("cut");
    expect(prompt).toContain("b.bin");
    expect(prompt).toContain("x".repeat(120_000));
    expect(prompt).not.toContain("x".repeat(120_001));
  });
});
