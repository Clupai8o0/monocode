// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../sessions/model/models";
import type { ReadyItem } from "../../projectHome/model/types";
import { applyChecklistOp, EMPTY_CHECKLIST } from "../../checklist/model/checklist";
import type { Checklist } from "../../checklist/model/types";
import {
  __resetTurnStarts,
  handleAgentApp,
  STARTS_PER_TURN,
  type AgentAppHost,
} from "./agentApp";

vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "codex",
}));

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  clear: () => stored.clear(),
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => stored.set(key, value),
  removeItem: (key: string) => stored.delete(key),
});

beforeEach(() => {
  localStorage.clear();
  __resetTurnStarts();
  setHarnessModels("codex", [
    { id: "codex:test", harness: "codex", name: "Test model", settings: [] },
  ]);
});
afterEach(() => resetHarnessModelOverlays());

function fixture() {
  const source: Session = newSession("codex", "/tmp/project", "codex:test");
  source.id = "lead";
  source.blocks = [{ id: "u1", role: "user", text: "go" } as Session["blocks"][number]];
  const ready: ReadyItem[] = [];
  let list: Checklist = EMPTY_CHECKLIST;
  const host: AgentAppHost = {
    start: vi.fn(async () => {}),
    sessions: vi.fn(async () => []),
    session: vi.fn(async () => null),
    send: vi.fn(async () => ({ alreadySubmitted: false })),
    draft: vi.fn(async () => ({ alreadySaved: false, draft: true })),
    stop: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    worktrees: vi.fn(async () => ({ worktrees: [], defaultRoot: "/tmp/w" })),
    createWorktree: vi.fn(),
    notes: vi.fn(async () => []),
    note: vi.fn(async () => null),
    saveNote: vi.fn(),
    isMono: () => false,
    suggest: vi.fn((item: ReadyItem) => {
      if (ready.some((one) => one.id === item.id)) return false;
      ready.push(item);
      return true;
    }),
    checklist: vi.fn((_id: string, op) => {
      list = applyChecklistOp(list, op, "agent");
      return list;
    }),
  } as unknown as AgentAppHost;
  return { source, host, ready };
}

describe("slot 13: sessions.suggest", () => {
  it("parks three suggestions on the Ready list without starting any", async () => {
    const { source, host, ready } = fixture();
    for (const n of [1, 2, 3]) {
      const result = (await handleAgentApp(source, `s${n}`, "sessions.suggest", {
        prompt: `Piece ${n}`,
        title: `Piece ${n}`,
      }, host)) as Record<string, unknown>;
      expect(result).toMatchObject({ ready: true, id: `ready-lead-s${n}`, title: `Piece ${n}` });
    }
    expect(host.start).not.toHaveBeenCalled();
    expect(ready.map((item) => item.title)).toEqual(["Piece 1", "Piece 2", "Piece 3"]);
    expect(ready[0]).toMatchObject({ project: "/tmp/project", from: "lead", reason: "suggested" });
    expect(ready[0].launch.prompt).toContain("Piece 1");
  });

  it("is idempotent on a retried request ID", async () => {
    const { source, host, ready } = fixture();
    await handleAgentApp(source, "same", "sessions.suggest", { prompt: "One" }, host);
    const again = (await handleAgentApp(source, "same", "sessions.suggest", { prompt: "One" }, host)) as Record<string, unknown>;
    expect(again.alreadyListed).toBe(true);
    expect(ready).toHaveLength(1);
  });

  it("titles an untitled suggestion from the prompt's first line", async () => {
    const { source, host, ready } = fixture();
    await handleAgentApp(source, "t", "sessions.suggest", { prompt: "Fix the login\nmore detail" }, host);
    expect(ready[0].title).toBe("Fix the login");
  });

  it("rejects draft and unknown fields", async () => {
    const { source, host } = fixture();
    await expect(handleAgentApp(source, "d", "sessions.suggest", { prompt: "x", draft: true }, host)).rejects.toThrow(/Unknown/);
  });
});

describe("slot 13: the 5th sessions.start in one turn", () => {
  it("starts four and parks the fifth on the Ready list", async () => {
    const { source, host, ready } = fixture();
    const results: Record<string, unknown>[] = [];
    for (let n = 1; n <= STARTS_PER_TURN + 1; n++)
      results.push((await handleAgentApp(source, `w${n}`, "sessions.start", {
        prompt: `Worker ${n}`,
        notifyOnComplete: false,
      }, host)) as Record<string, unknown>);
    expect(host.start).toHaveBeenCalledTimes(4);
    expect(results[4]).toMatchObject({ ready: true, id: "ready-lead-w5" });
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ reason: "over-limit", from: "lead" });
  });

  it("keeps the Mono as the completion recipient on the parked item", async () => {
    const { source, host, ready } = fixture();
    (host as { isMono: (id: string) => boolean }).isMono = (id) => id === "lead";
    for (let n = 1; n <= STARTS_PER_TURN + 1; n++)
      await handleAgentApp(source, `n${n}`, "sessions.start", { prompt: `Worker ${n}` }, host);
    expect(ready[0]).toMatchObject({ reason: "over-limit", notifyMonoId: "lead" });
  });

  it("does not use up a start when the launch fails, and never caps a caller with no turns", async () => {
    const { source, host, ready } = fixture();
    (host.start as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    await expect(handleAgentApp(source, "f1", "sessions.start", { prompt: "x", notifyOnComplete: false }, host)).rejects.toThrow("boom");
    for (let n = 1; n <= STARTS_PER_TURN; n++)
      await handleAgentApp(source, `ok${n}`, "sessions.start", { prompt: "x", notifyOnComplete: false }, host);
    expect(ready).toHaveLength(0);
    const external = { ...source, id: "mcp", blocks: [] } as Session;
    for (let n = 1; n <= STARTS_PER_TURN + 2; n++)
      await handleAgentApp(external, `m${n}`, "sessions.start", { prompt: "x", notifyOnComplete: false }, host);
    expect(ready).toHaveLength(0);
  });

  it("refuses the fifth start when there is no Ready list (background engine)", async () => {
    const { source, host } = fixture();
    delete (host as { suggest?: unknown }).suggest;
    for (let n = 1; n <= STARTS_PER_TURN; n++)
      await handleAgentApp(source, `e${n}`, "sessions.start", { prompt: "x", notifyOnComplete: false }, host);
    await expect(
      handleAgentApp(source, "e5", "sessions.start", { prompt: "x", notifyOnComplete: false }, host),
    ).rejects.toThrow(/per turn/);
    expect(host.start).toHaveBeenCalledTimes(STARTS_PER_TURN);
  });

  it("does not count a retry twice and re-answers a parked retry", async () => {
    const { source, host, ready } = fixture();
    for (const id of ["a", "a", "b", "c", "d", "e", "e"])
      await handleAgentApp(source, id, "sessions.start", { prompt: id, notifyOnComplete: false }, host);
    expect(ready.map((item) => item.id)).toEqual(["ready-lead-e"]);
  });

  it("counts again in the next turn and never caps drafts", async () => {
    const { source, host, ready } = fixture();
    for (let n = 1; n <= 4; n++)
      await handleAgentApp(source, `x${n}`, "sessions.start", { prompt: "p", notifyOnComplete: false }, host);
    await handleAgentApp(source, "draft", "sessions.start", { prompt: "p", draft: true }, host);
    expect(ready).toHaveLength(0);
    source.blocks = [...source.blocks, { id: "u2", role: "user", text: "next" } as Session["blocks"][number]];
    await handleAgentApp(source, "y1", "sessions.start", { prompt: "p", notifyOnComplete: false }, host);
    expect(ready).toHaveLength(0);
    expect(host.start).toHaveBeenCalledTimes(6);
  });
});

describe("slot 13: checklist", () => {
  it("sets, checks and returns numbered steps", async () => {
    const { source, host } = fixture();
    await handleAgentApp(source, "c1", "checklist", { action: "set", title: "Release", items: ["One", "Two", "Three"] }, host);
    const result = (await handleAgentApp(source, "c2", "checklist", { action: "check", numbers: [2] }, host)) as { title: string; items: { number: number; done: boolean }[] };
    expect(result.title).toBe("Release");
    expect(result.items.map((item) => item.done)).toEqual([false, true, false]);
    expect(result.items[2].number).toBe(3);
  });

  it("rejects an unknown action", async () => {
    const { source, host } = fixture();
    await expect(handleAgentApp(source, "c", "checklist", { action: "explode" }, host)).rejects.toThrow(/action must be/);
  });
});
