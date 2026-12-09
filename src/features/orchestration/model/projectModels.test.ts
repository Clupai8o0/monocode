import { describe, expect, it } from "vitest";
import { HARNESS_TITLE } from "../../sessions/model/session";
import type { ModelAvailability } from "./modelRoles";
import { projectModelRows } from "./projectModels";

describe("projectModelRows", () => {
  it("allows only claude and codex on a client project and blocks every other harness with client project", () => {
    const all = [
      {
        harness: "cursor" as const,
        installed: true,
        models: [{ id: "cursor:composer-2.5", name: "Composer 2.5" }],
      },
      {
        harness: "grok" as const,
        installed: false,
        models: [{ id: "grok:grok-4.6", name: "Grok 4.6" }],
      },
      {
        harness: "codex" as const,
        installed: true,
        models: [{ id: "codex:gpt-5.4", name: "GPT-5.4" }],
      },
      {
        harness: "claude" as const,
        installed: true,
        models: [
          { id: "claude:opus-5-5", name: "Claude Opus 5.5" },
          { id: "claude:sonnet-5", name: "Claude Sonnet 5" },
        ],
      },
      {
        harness: "antigravity" as const,
        installed: true,
        models: [{ id: "antigravity:gemini-4", name: "Gemini 4" }],
      },
    ];
    const availability: ModelAvailability = {
      installed: all
        .filter((item) => item.installed)
        .map((item) => ({
          harness: item.harness,
          models: item.models.map(({ id }) => ({ id })),
        })),
      client: true,
    };

    const rows = projectModelRows(all, availability);

    expect(rows.map((row) => row.harness)).toEqual([
      "claude",
      "claude",
      "codex",
      "cursor",
      "grok",
      "antigravity",
    ]);

    const allowed = rows.filter((row) => row.allowed);
    expect(allowed.map((row) => row.harness)).toEqual([
      "claude",
      "claude",
      "codex",
    ]);
    expect(allowed.every((row) => row.reason === undefined)).toBe(true);

    const blocked = rows.filter((row) => !row.allowed);
    expect(blocked).toEqual([
      {
        harness: "cursor",
        title: HARNESS_TITLE.cursor,
        model: "cursor:composer-2.5",
        modelName: "Composer 2.5",
        allowed: false,
        reason: "client project",
      },
      {
        harness: "grok",
        title: HARNESS_TITLE.grok,
        allowed: false,
        reason: "client project",
      },
      {
        harness: "antigravity",
        title: HARNESS_TITLE.antigravity,
        model: "antigravity:gemini-4",
        modelName: "Gemini 4",
        allowed: false,
        reason: "client project",
      },
    ]);
  });

  it("shows out of quota until HH:MM for a harness that is out of quota", () => {
    const until = new Date(2026, 11, 9, 14, 5).getTime();
    const all = [
      {
        harness: "claude" as const,
        installed: true,
        models: [{ id: "claude:opus-5-5", name: "Claude Opus 5.5" }],
      },
      {
        harness: "codex" as const,
        installed: true,
        models: [{ id: "codex:gpt-5.4", name: "GPT-5.4" }],
      },
    ];
    const availability: ModelAvailability = {
      installed: all.map((item) => ({
        harness: item.harness,
        models: item.models.map(({ id }) => ({ id })),
      })),
      client: false,
      quotaUntil: (harness) => (harness === "claude" ? until : undefined),
    };

    const rows = projectModelRows(all, availability);

    expect(rows).toEqual([
      {
        harness: "claude",
        title: HARNESS_TITLE.claude,
        model: "claude:opus-5-5",
        modelName: "Claude Opus 5.5",
        allowed: false,
        reason: "out of quota until 14:05",
      },
      {
        harness: "codex",
        title: HARNESS_TITLE.codex,
        model: "codex:gpt-5.4",
        modelName: "GPT-5.4",
        allowed: true,
      },
    ]);
  });

  it("shows not installed for an uninstalled harness on a personal project", () => {
    const all = [
      {
        harness: "claude" as const,
        installed: true,
        models: [{ id: "claude:opus-5-5", name: "Claude Opus 5.5" }],
      },
      {
        harness: "opencode" as const,
        installed: false,
        models: [{ id: "opencode:glm-5", name: "GLM 5" }],
      },
    ];
    const availability: ModelAvailability = {
      installed: [
        {
          harness: "claude",
          models: [{ id: "claude:opus-5-5" }],
        },
      ],
      client: false,
    };

    const rows = projectModelRows(all, availability);

    expect(rows).toEqual([
      {
        harness: "claude",
        title: HARNESS_TITLE.claude,
        model: "claude:opus-5-5",
        modelName: "Claude Opus 5.5",
        allowed: true,
      },
      {
        harness: "opencode",
        title: HARNESS_TITLE.opencode,
        allowed: false,
        reason: "not installed",
      },
    ]);
  });
});
