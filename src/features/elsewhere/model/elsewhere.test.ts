import { describe, expect, it } from "vitest";
import { ageLabel, agentLabel, prependTurns, rowKey, sortRows } from "./elsewhere";
import type { ElsewhereSession, Turn } from "./types";

const row: ElsewhereSession = {
  id: "terminal",
  projectId: "/work",
  cwd: "/work",
  state: "running",
  agent: "claude",
  hasTranscript: true,
};

describe("Elsewhere labels", () => {
  it("names the agent and includes the account when present", () => {
    expect(agentLabel({ ...row, account: "cx" })).toBe("Claude · cx");
    expect(agentLabel({ ...row, agent: "codex", account: "plus" })).toBe("Codex · plus");
    expect(agentLabel({ ...row, agent: "codex", account: "codex-3" })).toBe("Codex · codex-3");
    expect(agentLabel({ ...row, agent: "agy" })).toBe("agy");
    expect(agentLabel({ ...row, agent: "opencode" })).toBe("OpenCode");
  });

  it("uses short ages, handles clock skew and omits an unknown time", () => {
    const now = 1_800_000_000_000;
    expect(ageLabel(undefined, now)).toBe("");
    expect(ageLabel(now + 1000, now)).toBe("just now");
    expect(ageLabel(now - 59_999, now)).toBe("just now");
    expect(ageLabel(now - 60_000, now)).toBe("1m ago");
    expect(ageLabel(now - 3_600_000, now)).toBe("1h ago");
    expect(ageLabel(now - 2 * 86_400_000, now)).toBe("2d ago");
  });
});

it("sorts live rows first, newest in each group, without changing the input", () => {
  const handoff = { ...row, state: "handed-over" } as const;
  const rows: ElsewhereSession[] = [
    { ...handoff, updatedAt: 4 },
    row,
    { ...row, startedAt: 1 },
    { ...handoff, updatedAt: 5 },
    { ...row, state: "idle", updatedAt: 2 },
  ];
  expect(sortRows(rows)).toEqual([rows[4], rows[2], row, rows[3], rows[0]]);
  expect(rows[0].updatedAt).toBe(4);
});

it("keys the same handoff path separately across projects and keeps keys stable on updates", () => {
  const file = { ...row, id: "handoff:.claude/handoff.md" };
  expect(rowKey(file)).not.toBe(rowKey({ ...file, projectId: "/other" }));
  expect(rowKey(row)).toBe(rowKey({ ...row, state: "idle" }));
});

it("keeps identical turns at a page boundary, since pages never overlap", () => {
  const a: Turn = { role: "user", text: "go" };
  const b: Turn = { role: "assistant", text: "done", at: 5 };
  expect(prependTurns([a, b, a], [{ ...b }, a, b])).toEqual([a, b, a, b, a, b]);
  expect(prependTurns([b], [{ ...b, at: 8 }])).toHaveLength(2);
  expect(prependTurns([a], [{ ...a }])).toHaveLength(2);
});
