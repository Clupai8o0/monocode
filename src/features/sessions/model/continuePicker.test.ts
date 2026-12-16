import { describe, expect, it } from "vitest";
import type { AgentModel } from "./models";
import {
  continueLabel,
  orderHarnesses,
  pickerAction,
  pickerWalls,
  searchAllHarnesses,
  wallNote,
} from "./continuePicker";

const m = (harness: AgentModel["harness"], id: string, name: string, provider?: string): AgentModel => ({
  id,
  harness,
  name,
  ...(provider ? { provider: { id: provider.toLowerCase(), name: provider } } : {}),
});

describe("orderHarnesses", () => {
  it("puts the current harness first and keeps the rest in order", () => {
    expect(orderHarnesses("codex", ["claude", "codex", "cursor"])).toEqual(["codex", "claude", "cursor"]);
  });
  it("leaves the list alone when the current harness is not in it", () => {
    expect(orderHarnesses("grok", ["claude", "codex"])).toEqual(["claude", "codex"]);
  });
  it("does not mutate its input", () => {
    const list = ["claude", "codex"] as const;
    orderHarnesses("codex", list);
    expect(list).toEqual(["claude", "codex"]);
  });
});

describe("pickerWalls", () => {
  it("walls every harness outside Claude and Codex in a client project", () => {
    expect(pickerWalls(["claude", "codex", "cursor", "grok"], { client: true, hidden: [] })).toEqual([
      { harness: "cursor", reason: "client project" },
      { harness: "grok", reason: "client project" },
    ]);
  });
  it("walls a project's hidden providers", () => {
    expect(pickerWalls(["claude", "codex", "cursor"], { client: false, hidden: ["cursor"] })).toEqual([
      { harness: "cursor", reason: "hidden for this project" },
    ]);
  });
  it("names client first when both apply", () => {
    expect(pickerWalls(["cursor"], { client: true, hidden: ["cursor"] })).toEqual([
      { harness: "cursor", reason: "client project" },
    ]);
  });
  it("walls nothing in an open project", () => {
    expect(pickerWalls(["claude", "cursor"], { client: false, hidden: [] })).toEqual([]);
  });
});

describe("wallNote", () => {
  it("is null with no walls", () => {
    expect(wallNote([])).toBeNull();
  });
  it("groups harness titles by reason", () => {
    expect(
      wallNote([
        { harness: "cursor", reason: "client project" },
        { harness: "grok", reason: "client project" },
        { harness: "pi", reason: "hidden for this project" },
      ]),
    ).toBe("Hidden here: Cursor, Grok Build (client project); Pi (hidden for this project)");
  });
});

describe("searchAllHarnesses", () => {
  const models = [
    m("claude", "claude:opus", "Claude Opus 5.5"),
    m("codex", "codex:gpt", "GPT-6.1 Sol"),
    m("claude", "claude:sonnet", "Claude Sonnet 5.5"),
    m("opencode", "oc:glm", "GLM 5.4", "OpenRouter"),
    m("cursor", "cursor:composer", "Composer 2.5"),
  ];
  const order = ["codex", "claude", "cursor", "opencode"] as const;

  it("matches across every harness, grouped in harness order", () => {
    expect(searchAllHarnesses(models, order, "5").map((item) => item.id)).toEqual([
      "claude:opus",
      "claude:sonnet",
      "cursor:composer",
      "oc:glm",
    ]);
  });
  it("matches the harness title and provider name, case-insensitive", () => {
    expect(searchAllHarnesses(models, order, "CLAUDE CODE").map((item) => item.id)).toEqual([
      "claude:opus",
      "claude:sonnet",
    ]);
    expect(searchAllHarnesses(models, order, "openrouter").map((item) => item.id)).toEqual(["oc:glm"]);
  });
  it("drops models of harnesses not in the order", () => {
    expect(searchAllHarnesses(models, ["codex"], "")).toEqual([models[1]]);
  });
  it("trims the query; empty returns all in harness order", () => {
    expect(searchAllHarnesses(models, order, "  ").map((item) => item.harness)).toEqual([
      "codex",
      "claude",
      "claude",
      "cursor",
      "opencode",
    ]);
  });
});

describe("pickerAction", () => {
  it("switches within the same harness", () => {
    expect(pickerAction({ current: "codex", target: "codex", canContinue: true })).toBe("switch");
  });
  it("continues to another harness when the chat can continue", () => {
    expect(pickerAction({ current: "codex", target: "claude", canContinue: true })).toBe("continue");
  });
  it("switches in place when the chat cannot continue (not started, no host)", () => {
    expect(pickerAction({ current: "codex", target: "claude", canContinue: false })).toBe("switch");
  });
});

describe("continueLabel", () => {
  it("names the harness", () => {
    expect(continueLabel("claude")).toBe("Continue in Claude Code");
    expect(continueLabel("codex")).toBe("Continue in Codex");
  });
});
