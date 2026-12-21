import { describe, expect, it } from "vitest";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import { DEFAULT_ROUTING, harnessState } from "./routingPolicy";
import {
  blockedReason,
  blockedText,
  DEFAULT_WEIGHT,
  defaultModelRoleTable,
  effectiveRoleList,
  MODEL_ROLES,
  modelFamily,
  type ModelAvailability,
  type ModelRoleEntry,
  parseModelRoleTable,
  pickForRole,
  rankEntries,
  skippedText,
} from "./modelRoles";

describe("parseModelRoleTable", () => {
  it("returns {} for non-objects", () => {
    for (const raw of [null, undefined, "lead", 42, true, []]) {
      expect(parseModelRoleTable(raw)).toEqual({});
    }
  });

  it("drops unknown roles and non-array role values, and keeps empty arrays", () => {
    expect(
      parseModelRoleTable({
        unknownRole: [{ harness: "claude", model: "sonnet", weight: 50 }],
        lead: "not-an-array",
        frontend: [],
        backend: null,
      }),
    ).toEqual({ frontend: [] });
  });

  it("drops rows with invalid shapes, unknown harnesses, bad models, or non-number weights", () => {
    const maxModel = "m".repeat(256);
    const parsed = parseModelRoleTable({
      lead: [
        null,
        "bad-row",
        [],
        { harness: "unknown", model: "sonnet", weight: 50 },
        { harness: 123, model: "sonnet", weight: 50 },
        { harness: "claude", model: 123, weight: 50 },
        { harness: "claude", model: "", weight: 50 },
        { harness: "claude", model: "   ", weight: 50 },
        { harness: "claude", model: "m".repeat(257), weight: 50 },
        { harness: "claude", model: "sonnet", weight: "50" },
        { harness: "claude", model: "sonnet", weight: null },
        { harness: "claude", model: "sonnet", weight: Number.NaN },
        { harness: "claude", model: "sonnet", weight: Number.POSITIVE_INFINITY },
        { harness: "claude", model: "sonnet", weight: Number.NEGATIVE_INFINITY },
        { harness: "claude", model: `  ${maxModel}  `, weight: 50 },
      ],
    });

    expect(parsed).toEqual({
      lead: [{ harness: "claude", model: maxModel, weight: 50 }],
    });
  });

  it("clamps and rounds weights, and defaults missing weight to 50", () => {
    const parsed = parseModelRoleTable({
      tests: [
        { harness: "claude", model: "m-default" },
        { harness: "claude", model: "m-low", weight: -12 },
        { harness: "claude", model: "m-neg-frac", weight: -0.2 },
        { harness: "claude", model: "m-high", weight: 140 },
        { harness: "claude", model: "m-down", weight: 64.4 },
        { harness: "claude", model: "m-up", weight: 64.5 },
      ],
    });

    expect(parsed.tests).toEqual([
      { harness: "claude", model: "m-default", weight: DEFAULT_WEIGHT },
      { harness: "claude", model: "m-low", weight: 0 },
      { harness: "claude", model: "m-neg-frac", weight: 0 },
      { harness: "claude", model: "m-high", weight: 100 },
      { harness: "claude", model: "m-down", weight: 64 },
      { harness: "claude", model: "m-up", weight: 65 },
    ]);
  });

  it("keeps the first duplicate harness+model per role while allowing repeats across roles", () => {
    const parsed = parseModelRoleTable({
      frontend: [
        { harness: "codex", model: "gpt-6", weight: 80 },
        { harness: "codex", model: "gpt-6", weight: 20 },
        { harness: "codex", model: "  gpt-6  ", weight: 10 },
        { harness: "cursor", model: "gpt-6", weight: 40 },
      ],
      backend: [{ harness: "codex", model: "gpt-6", weight: 90 }],
    });

    expect(parsed).toEqual({
      frontend: [
        { harness: "codex", model: "gpt-6", weight: 80 },
        { harness: "cursor", model: "gpt-6", weight: 40 },
      ],
      backend: [{ harness: "codex", model: "gpt-6", weight: 90 }],
    });
  });
});

describe("rankEntries", () => {
  it("sorts by weight descending, keeps list order on ties, and does not mutate input", () => {
    const input: ModelRoleEntry[] = [
      { harness: "grok", model: "grok-first", weight: 60 },
      { harness: "codex", model: "gpt-low", weight: 30 },
      { harness: "claude", model: "claude-top", weight: 90 },
      { harness: "opencode", model: "open-second", weight: 60 },
      { harness: "cursor", model: "cursor-third", weight: 60 },
    ];
    const snapshot = input.map((entry) => ({ ...entry }));

    const ranked = rankEntries(input);

    expect(ranked.map((entry) => entry.model)).toEqual([
      "claude-top",
      "grok-first",
      "open-second",
      "cursor-third",
      "gpt-low",
    ]);
    expect(ranked).not.toBe(input);
    expect(input).toEqual(snapshot);
  });
});

describe("defaultModelRoleTable", () => {
  it("orders Claude then Codex then given order, skips empty harnesses, and assigns 60/55/50", () => {
    const table = defaultModelRoleTable([
      { harness: "grok", models: [{ id: "grok-1" }, { id: "grok-2" }] },
      { harness: "pi", models: [] },
      { harness: "codex", models: [{ id: "gpt-6" }, { id: "o4-mini" }] },
      { harness: "opencode", models: [{ id: "glm-5" }] },
      { harness: "claude", models: [{ id: "claude-opus" }, { id: "claude-sonnet" }] },
    ]);

    const expected: ModelRoleEntry[] = [
      { harness: "claude", model: "claude-opus", weight: 60 },
      { harness: "codex", model: "gpt-6", weight: 55 },
      { harness: "grok", model: "grok-1", weight: 50 },
      { harness: "opencode", model: "glm-5", weight: 50 },
    ];

    expect(Object.keys(table)).toEqual([...MODEL_ROLES]);
    for (const role of MODEL_ROLES) {
      expect(table[role]).toEqual(expected);
    }
  });

  it("populates every role with independent arrays and row copies", () => {
    const empty = defaultModelRoleTable([]);
    expect(Object.keys(empty)).toEqual([...MODEL_ROLES]);
    for (const role of MODEL_ROLES) {
      expect(empty[role]).toEqual([]);
    }

    const table = defaultModelRoleTable([
      { harness: "claude", models: [{ id: "claude-opus" }] },
      { harness: "codex", models: [{ id: "gpt-6" }] },
    ]);

    table.lead[0].weight = 99;
    table.lead[0].model = "mutated";
    table.lead.push({ harness: "grok", model: "grok-4", weight: 10 });

    expect(table.frontend).toEqual([
      { harness: "claude", model: "claude-opus", weight: 60 },
      { harness: "codex", model: "gpt-6", weight: 55 },
    ]);
  });
});

describe("effectiveRoleList", () => {
  const defaultRows: ModelRoleEntry[] = [{ harness: "claude", model: "default-m", weight: 60 }];
  const globalFrontend: ModelRoleEntry[] = [{ harness: "codex", model: "global-fe", weight: 70 }];
  const globalBackend: ModelRoleEntry[] = [{ harness: "codex", model: "global-be", weight: 70 }];
  const projectFrontend: ModelRoleEntry[] = [{ harness: "antigravity", model: "proj-fe", weight: 80 }];

  it("replaces global with project list for that role only, even when project list is []", () => {
    const global = { frontend: globalFrontend, backend: globalBackend };
    const defaults = { frontend: defaultRows, backend: defaultRows };

    expect(
      effectiveRoleList("frontend", global, { frontend: projectFrontend }, defaults),
    ).toBe(projectFrontend);
    expect(
      effectiveRoleList("backend", global, { frontend: projectFrontend }, defaults),
    ).toBe(globalBackend);
    expect(
      effectiveRoleList("frontend", global, { frontend: [] }, defaults),
    ).toEqual([]);
  });

  it("falls back to global, then defaults, then []", () => {
    expect(
      effectiveRoleList("frontend", { frontend: globalFrontend }, undefined, { frontend: defaultRows }),
    ).toBe(globalFrontend);
    expect(
      effectiveRoleList("frontend", { frontend: [] }, undefined, { frontend: defaultRows }),
    ).toEqual([]);
    expect(
      effectiveRoleList("frontend", {}, {}, { frontend: defaultRows }),
    ).toBe(defaultRows);
    expect(effectiveRoleList("frontend", undefined, undefined, {})).toEqual([]);
  });
});

describe("modelFamily", () => {
  it.each([
    ["claude", "sonnet", "claude"],
    ["claude", "claude:sonnet", "claude"],
    ["opencode", "claude-sonnet", "claude"],
    ["cursor", "cursor:claude-sonnet", "claude"],
    ["opencode", "opencode:anthropic/claude-sonnet", "claude"],
    ["codex", "gpt-6", "codex"],
    ["opencode", "gpt-6", "codex"],
    ["opencode", "opencode:gpt-6", "codex"],
    ["cursor", "gpt-6", "codex"],
    ["codex", "o4-mini", "codex"],
    ["cursor", "cursor:o3", "codex"],
    ["grok", "grok:grok-4.6", "grok"],
    ["cursor", "cursor:grok-4.6", "grok"],
    ["opencode", "opencode:openrouter/x-ai/grok-4", "grok"],
    ["antigravity", "antigravity:gemini-4-carbon-high", "gemini"],
    ["opencode", "opencode:google/gemini-4", "gemini"],
    ["opencode", "opencode:glm-5", "opencode"],
    ["opencode", "other", "opencode"],
  ] as [HarnessId, string, string][])("maps %s + %s to %s", (harness, model, expected) => {
    expect(modelFamily(harness, model)).toBe(expected);
  });
});

describe("blockedReason and pickForRole", () => {
  const baseInstalled: ModelAvailability["installed"] = [
    { harness: "claude", models: [{ id: "sonnet" }] },
    { harness: "codex", models: [{ id: "gpt-6" }] },
    { harness: "cursor", models: [{ id: "gpt-6" }, { id: "composer-2" }] },
    { harness: "antigravity", models: [{ id: "gemini-4" }] },
  ];

  it("explains a lower weight winning by reset or pace and reports reserves after quota", () => {
    const now = 1_800_000_000_000;
    const entries: ModelRoleEntry[] = [
      { harness: "cursor", model: "composer-2", weight: 100 },
      { harness: "codex", model: "gpt-6", weight: 90 },
      { harness: "claude", model: "sonnet", weight: 50 },
    ];
    const availability: ModelAvailability = {
      installed: baseInstalled, client: false,
      routing: {
        settings: DEFAULT_ROUTING, now,
        stateOf: (h) => harnessState(h === "codex" ? [] : [{
          id: h, updatedAt: now, usedPercent: h === "cursor" ? 62 : 57, headroom: 38,
          resetsAt: now + 14 * 3_600_000, windowMinutes: 10_080,
        }], DEFAULT_ROUTING.reserve[h]?.keep, DEFAULT_ROUTING, now),
      },
    };
    const result = pickForRole(entries, availability);
    expect(result.pick).toBe(entries[2]);
    expect(result.why).toBe("Claude first: 43% left, resets in 14h");
    expect(result.skipped.map(skippedText)).toEqual(["Cursor skipped: kept in reserve (62% used, keeps 50%)"]);
    expect(blockedReason(entries[0], { ...availability, quotaUntil: () => null })?.reason).toBe("quota");
    const state = availability.routing!.stateOf;
    availability.routing!.stateOf = (h) => ({ ...state(h), burn: false, burnUntil: undefined });
    expect(pickForRole(entries, availability).why).toContain("Claude first");
    expect(pickForRole([entries[2]], availability).why).toBeUndefined();
  });

  it("blocks non-Claude/Codex harnesses on client projects", () => {
    const availability: ModelAvailability = { installed: baseInstalled, client: true };
    expect(blockedReason({ harness: "antigravity", model: "gemini-4" }, availability)).toEqual({
      harness: "antigravity",
      model: "gemini-4",
      reason: "client",
    });
    expect(blockedReason({ harness: "cursor", model: "composer-2" }, availability)).toEqual({
      harness: "cursor",
      model: "composer-2",
      reason: "client",
    });
    expect(blockedReason({ harness: "claude", model: "sonnet" }, availability)).toBeNull();
    expect(blockedReason({ harness: "codex", model: "gpt-6" }, availability)).toBeNull();
  });

  it("blocks missing harnesses or missing models with not-installed", () => {
    const availability: ModelAvailability = { installed: baseInstalled, client: false };
    expect(blockedReason({ harness: "grok", model: "grok-4" }, availability)).toEqual({
      harness: "grok",
      model: "grok-4",
      reason: "not-installed",
    });
    expect(blockedReason({ harness: "codex", model: "missing-model" }, availability)).toEqual({
      harness: "codex",
      model: "missing-model",
      reason: "not-installed",
    });
  });

  it("handles quotaUntil returning a timestamp, null, or undefined", () => {
    const resetAt = new Date(2026, 0, 1, 14, 5).getTime();
    const availability: ModelAvailability = {
      installed: baseInstalled,
      client: false,
      quotaUntil: (harness) => {
        if (harness === "codex") return resetAt;
        if (harness === "cursor") return null;
        return undefined;
      },
    };

    expect(blockedReason({ harness: "codex", model: "gpt-6" }, availability)).toEqual({
      harness: "codex",
      model: "gpt-6",
      reason: "quota",
      until: resetAt,
    });

    const unknownReset = blockedReason({ harness: "cursor", model: "composer-2" }, availability);
    expect(unknownReset).toEqual({
      harness: "cursor",
      model: "composer-2",
      reason: "quota",
    });
    expect(unknownReset).not.toHaveProperty("until");

    expect(blockedReason({ harness: "claude", model: "sonnet" }, availability)).toBeNull();
  });

  it("slot 11c: asks quota per model, so one Antigravity pool can be out", () => {
    const availability: ModelAvailability = {
      installed: [{ harness: "antigravity", models: [{ id: "antigravity:claude-opus-5-5-high" }, { id: "antigravity:gemini-4-neon-high" }] }],
      client: false,
      quotaUntil: (_harness, model) => (model?.includes("claude") ? 5 : undefined),
    };
    expect(blockedReason({ harness: "antigravity", model: "antigravity:claude-opus-5-5-high" }, availability)?.reason).toBe("quota");
    expect(blockedReason({ harness: "antigravity", model: "antigravity:gemini-4-neon-high" }, availability)).toBeNull();
  });

  it("checks reasons in order: client > not-installed > quota", () => {
    const resetAt = new Date(2026, 0, 1, 14, 5).getTime();
    const availability: ModelAvailability = {
      installed: [{ harness: "codex", models: [{ id: "gpt-6" }] }],
      client: true,
      quotaUntil: () => resetAt,
    };

    // Non-client harness that is also uninstalled and out of quota -> "client".
    expect(blockedReason({ harness: "grok", model: "grok-4" }, availability)).toEqual({
      harness: "grok",
      model: "grok-4",
      reason: "client",
    });

    // Client harness that is uninstalled and out of quota -> "not-installed".
    expect(blockedReason({ harness: "claude", model: "sonnet" }, availability)).toEqual({
      harness: "claude",
      model: "sonnet",
      reason: "not-installed",
    });

    // Installed client harness with missing model and out of quota -> "not-installed".
    expect(blockedReason({ harness: "codex", model: "other" }, availability)).toEqual({
      harness: "codex",
      model: "other",
      reason: "not-installed",
    });

    // Installed client harness & model that is out of quota -> "quota".
    expect(blockedReason({ harness: "codex", model: "gpt-6" }, availability)).toEqual({
      harness: "codex",
      model: "gpt-6",
      reason: "quota",
      until: resetAt,
    });
  });

  it("picks the first allowed entry by rank and records skipped rows in rank order", () => {
    const resetAt = new Date(2026, 0, 1, 14, 5).getTime();
    const entries: ModelRoleEntry[] = [
      { harness: "claude", model: "sonnet", weight: 50 },
      { harness: "antigravity", model: "gemini-4", weight: 90 },
      { harness: "codex", model: "missing", weight: 80 },
      { harness: "codex", model: "gpt-6", weight: 70 },
      { harness: "claude", model: "extra", weight: 10 },
    ];
    const availability: ModelAvailability = {
      installed: baseInstalled,
      client: true,
      quotaUntil: (harness) => (harness === "codex" ? resetAt : undefined),
    };

    const result = pickForRole(entries, availability);

    expect(result).toEqual({
      pick: { harness: "claude", model: "sonnet", weight: 50 },
      skipped: [
        { harness: "antigravity", model: "gemini-4", reason: "client" },
        { harness: "codex", model: "missing", reason: "not-installed" },
        { harness: "codex", model: "gpt-6", reason: "quota", until: resetAt },
      ],
    });
  });

  it("skips excludeFamily rows silently across harnesses", () => {
    const entries: ModelRoleEntry[] = [
      { harness: "codex", model: "gpt-6", weight: 95 },
      { harness: "cursor", model: "gpt-6", weight: 90 },
      { harness: "cursor", model: "cursor:o3", weight: 85 },
      { harness: "grok", model: "uninstalled", weight: 70 },
      { harness: "antigravity", model: "gemini-4", weight: 60 },
    ];
    const availability: ModelAvailability = {
      installed: baseInstalled,
      client: false,
    };

    const result = pickForRole(entries, availability, {
      excludeFamily: modelFamily("codex", "gpt-6"),
    });

    expect(result).toEqual({
      pick: { harness: "antigravity", model: "gemini-4", weight: 60 },
      skipped: [{ harness: "grok", model: "uninstalled", reason: "not-installed" }],
    });
  });

  it("returns { skipped } without pick when nothing is allowed", () => {
    const entries: ModelRoleEntry[] = [
      { harness: "codex", model: "gpt-6", weight: 80 },
      { harness: "grok", model: "grok-4", weight: 60 },
    ];
    const availability: ModelAvailability = {
      installed: baseInstalled,
      client: true,
    };

    const result = pickForRole(entries, availability, { excludeFamily: "codex" });

    expect(result).toEqual({
      skipped: [{ harness: "grok", model: "grok-4", reason: "client" }],
    });
    expect("pick" in result).toBe(false);
  });
});

describe("blockedText and skippedText", () => {
  it("formats blocked reasons and local HH:MM quota reset times", () => {
    const until = new Date(2026, 0, 1, 14, 5).getTime();

    expect(blockedText({ reason: "client" })).toBe("client project");
    expect(blockedText({ reason: "not-installed" })).toBe("not installed");
    expect(blockedText({ reason: "quota" })).toBe("out of quota");
    expect(blockedText({ reason: "quota", until })).toBe("out of quota until 14:05");

    expect(
      skippedText({ harness: "codex", model: "gpt-6", reason: "quota", until }),
    ).toBe("Codex skipped: out of quota until 14:05");
    expect(
      skippedText({ harness: "antigravity", model: "gemini-4", reason: "client" }),
    ).toBe("Antigravity skipped: client project");
    expect(
      skippedText({ harness: "claude", model: "sonnet", reason: "not-installed" }),
    ).toBe("Claude Code skipped: not installed");
  });
});

describe("pickForRole speed", () => {
  it("runs 1000 picks over 50 rows and a 10x200 catalog in under 1000 ms", () => {
    const tenHarnesses = HARNESSES.slice(0, 10);
    const installed: ModelAvailability["installed"] = tenHarnesses.map((harness) => ({
      harness,
      models: Array.from({ length: 200 }, (_, i) => ({ id: `${harness}-model-${i}` })),
    }));

    // 49 rows blocked at the end of the 200-model scan; 50th (lowest weight) succeeds.
    const allowedHarness = tenHarnesses[9];
    const entries: ModelRoleEntry[] = Array.from({ length: 50 }, (_, i) => {
      if (i === 49) {
        return { harness: allowedHarness, model: `${allowedHarness}-model-199`, weight: 1 };
      }
      const harness = tenHarnesses[i % 9];
      return { harness, model: `${harness}-model-199`, weight: 100 - i };
    });
    const availability: ModelAvailability = {
      installed,
      client: false,
      quotaUntil: (harness) => (harness === allowedHarness ? undefined : null),
    };

    const start = performance.now();
    let picked: ModelRoleEntry | undefined;
    for (let i = 0; i < 1000; i++) {
      picked = pickForRole(entries, availability).pick;
    }
    const elapsedMs = performance.now() - start;

    expect(picked).toEqual({
      harness: allowedHarness,
      model: `${allowedHarness}-model-199`,
      weight: 1,
    });
    expect(elapsedMs).toBeLessThan(1000);
  });
});

describe("pickForRole speed budget", () => {
  it("picks in under 1 ms for a 12-row list", () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({
      harness: (i % 2 ? "claude" : "codex") as "claude" | "codex",
      model: `${i % 2 ? "claude" : "codex"}:m${i}`,
      weight: (i * 7) % 100,
    }));
    const availability = {
      installed: [
        { harness: "claude" as const, models: entries.filter((e) => e.harness === "claude").map((e) => ({ id: e.model })) },
        { harness: "codex" as const, models: entries.filter((e) => e.harness === "codex").map((e) => ({ id: e.model })) },
      ],
      client: false,
      quotaUntil: (harness: string) => (harness === "codex" ? Date.now() + 60_000 : undefined),
    };
    const runs = 2000;
    const start = performance.now();
    for (let i = 0; i < runs; i++) pickForRole(entries, availability);
    const each = (performance.now() - start) / runs;
    console.info(`pickForRole: ${each.toFixed(4)} ms per pick`);
    expect(each).toBeLessThan(1);
  });
});
