// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeMono } from "../../monos/model/mono";
import { rememberPastChat } from "../../monos/model/monoPastChats";
import { GRAFT_MONO } from "../../monos/starters/graftMono";
import { ensureStarterMono } from "../../monos/starters/starterMono";
import { WORKFLOW_COACH_MONO } from "../../monos/starters/workflowCoachMono";
import { savePinnedProjects } from "../../projects/model/recents";
import { newSession } from "../../sessions/model/session";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";
import { handleAgentApp, type AgentAppHost } from "./agentApp";
import type { ChatSummary } from "./agentAppChats";
import type { OperatorPolicy } from "./operatorPolicy";

vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: () => true,
}));
beforeEach(() => {
  localStorage.clear();
  setHarnessModels("codex", [{ id: "codex:test", harness: "codex", name: "Test" }]);
});
afterEach(() => resetHarnessModelOverlays());

const now = Date.UTC(2026, 10, 18);
const day = 86_400_000;

function row(id: string, cwd = "/work/app", worktreeCwd?: string): ChatSummary {
  return {
    id, cwd, worktreeCwd, title: id, harness: "codex", updatedAt: now,
    userMessages: 2, failures: 1, opening: "Question",
  };
}

function fixture(rows = [row("normal")]) {
  const coach = ensureStarterMono(WORKFLOW_COACH_MONO)!;
  const source = newSession("codex", "~", "codex:test", "supervised");
  const rules: OperatorPolicy = {
    version: 1, clientFolders: ["/clients"],
    projects: { "/disabled": { operator: false }, "/key": { client: true } },
  };
  const policy = vi.fn(async () => rules);
  const canonical = vi.fn(async (path: string) => {
    if (path === "/broken") throw new Error("unresolved");
    if (path === "/alias") return "/clients/secret";
    if (path === "/off") return "/disabled";
    if (path === "/key") return "/real";
    return path;
  });
  const target = { ...newSession("codex", "/work/app"), id: "normal" };
  const host = {
    now: () => new Date(now), canonical, policy,
    projects: async () => ["/work/app", "/alias", "/key", "/off", "/broken", "remote://server/a"],
    chatSummaries: vi.fn(async (_since: number, id?: string) =>
      rows.filter((entry) => !id || entry.id === id)),
    chatSession: vi.fn(async () => target),
    monoOf: vi.fn((id: string) => id === source.id ? { id: coach, projects: [] } : undefined),
    isHabitRun: (id: string) => id === "run",
    isMono: (id: string) => id === source.id || id === "mono",
    suggest: vi.fn(() => true),
    start: vi.fn(),
  };
  const call = (action: string, input: Record<string, unknown> = {}) =>
    handleAgentApp(source, "req", action, input, host as unknown as AgentAppHost);
  const read = (sessionId: string, options = {}) => call("chats.read", { sessionId, ...options });
  return { source, target, host, call, read, rules, coach };
}

it.each(["chats.recent", "chats.read"])("reserves %s for the starter identity, even after deletion", async (action) => {
  const { host, call, coach } = fixture();
  for (const caller of [undefined, { id: "other", projects: [] }]) {
    host.monoOf.mockReturnValueOnce(caller);
    await expect(call(action)).rejects.toThrow(`${action} is only for the Workflow Coach`);
  }
  removeMono(coach);
  await expect(call(action)).rejects.toThrow("only for the Workflow Coach");
  expect(host.chatSummaries).not.toHaveBeenCalled();
});

it("checks every wall before loading a transcript and only counts hidden client chats", async () => {
  const blocked = [
    row("direct", "/clients/secret"), row("alias", "/alias"), row("rule", "/real"),
    row("tree", "/work/app", "/key"), row("tree-alias", "/work/app", "/alias"),
    row("off", "/disabled"), row("off-real", "/off"), row("off-tree", "/work/app", "/off"),
    row("broken", "/broken"), row("remote", "remote://server/a"),
    row("other-remote", "/work/app", "remote://server/a"),
    row("mono"), row("past"), row("run"),
    { ...row("inbox"), inboxAsk: true }, { ...row("worker"), orchestrationLeadId: "lead" },
  ];
  rememberPastChat("other", { id: "past", title: "Earlier", at: now });
  const { call, host, read } = fixture([...blocked, row("normal")]);
  expect(await call("chats.recent", { limit: 1 })).toEqual({
    since: now - 7 * day, hiddenClientChats: 5,
    chats: [{
      sessionId: "normal", project: "app", path: "/work/app", title: "normal",
      harness: "codex", updatedAt: now, userMessages: 2, failures: 1, opening: "Question",
    }],
  });
  expect(await call("chats.recent", { project: "secret" })).toMatchObject({ chats: [], hiddenClientChats: 5 });
  for (const { id } of blocked) await expect(read(id)).rejects.toThrow("Session was not found");
  await expect(read("missing")).rejects.toThrow("Session was not found");
  expect(host.chatSession).not.toHaveBeenCalled();
});

it("checks the live checkout too and re-reads policy for every request", async () => {
  const { rules, target, host, call, read } = fixture();
  target.worktreeCwd = "/alias";
  await expect(read("normal")).rejects.toThrow("Session was not found");
  delete target.worktreeCwd;
  await expect(read("normal")).resolves.toMatchObject({ sessionId: "normal" });
  rules.projects["/work/app"] = { client: true };
  await expect(read("normal")).rejects.toThrow("Session was not found");
  expect(host.policy).toHaveBeenCalledTimes(3);
  host.policy.mockRejectedValue(new Error("unreadable"));
  await expect(read("normal")).rejects.toThrow("unreadable");
  await expect(call("chats.recent")).rejects.toThrow("unreadable");
  await expect(call("sessions.suggest", { project: "app", prompt: "Review" })).rejects.toThrow("unreadable");
});

it("pages dated user text in a habit without replies, internal notices, tools or drafts", async () => {
  const { target, source, read, host } = fixture();
  source.id = "run";
  host.isMono = () => false;
  target.blocks = [
    { id: "first", role: "user", text: "Hello", startedAt: 42 },
    { id: "system", role: "user", text: "Secret", internal: true },
    { id: "next", role: "user", text: "x".repeat(240), sentAt: 123 },
    { id: "tool", role: "tool", text: "Secret" },
    { id: "answer", role: "assistant", text: "Answer" },
    { id: "draft", role: "user", text: "Draft", draft: true },
  ];
  const page = await read("normal", { only: "user", limit: 1, maxChars: 200 });
  expect(page).toMatchObject({
    turns: [{ turnId: "next", at: 123, user: { text: "x".repeat(200), truncated: true }, assistant: null }],
    nextBefore: "next", hasDraft: true,
  });
  expect(await read("normal", { only: "user", before: "next" })).toMatchObject({
    turns: [{ turnId: "first", at: 42 }], nextBefore: null,
  });
  expect(await read("normal", { limit: 1 })).toMatchObject({ turns: [{ assistant: { text: "Answer" } }] });
  for (const options of [{ limit: 4 }, { maxChars: 6001 }, { only: "agent" }, { before: "bad" }]) {
    await expect(read("normal", options)).rejects.toThrow();
  }
});

it("uses one summary query for 600 chats, with date, project and count filters", async () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({ ...row(String(i)), updatedAt: now - i }));
  rows.push({ ...row("old", "/work/site"), updatedAt: now - 8 * day });
  const { call, host } = fixture(rows);
  const result = await call("chats.recent") as { chats: ChatSummary[] };
  expect(result.chats).toHaveLength(100);
  expect(host.chatSummaries).toHaveBeenCalledExactlyOnceWith(now - 7 * day);
  expect(host.canonical.mock.calls.filter(([path]) => path === "/work/app")).toHaveLength(1);
  expect(host.chatSession).not.toHaveBeenCalled();
  for (const project of ["site", "/work/site"]) {
    expect(await call("chats.recent", { days: 31, project })).toMatchObject({ chats: [{ sessionId: "old" }] });
  }
  for (const options of [{ limit: 0 }, { limit: 201 }, { days: 32 }, { days: 0 }, { days: 1.5 }, { extra: 1 }]) {
    await expect(call("chats.recent", options)).rejects.toThrow();
  }
});

it("extends only Ready suggestions to known local projects with Operator on", async () => {
  const { call, host, source } = fixture();
  const input = { project: "app", title: "Add a check", prompt: "Review the tests" };
  await expect(call("sessions.suggest", input)).resolves.toMatchObject({ project: "/work/app", ready: true });
  source.id = "run";
  await expect(call("sessions.suggest", { ...input, project: "/work/app" })).resolves.toMatchObject({ ready: true });
  for (const project of ["/new", "/alias", "/key", "/off", "/broken", "remote://server/a"]) {
    await expect(call("sessions.suggest", { ...input, project })).rejects.toThrow("Project was not found");
  }
  await expect(call("sessions.suggest", { ...input, worktreeCwd: "/alias" })).rejects.toThrow("Unknown sessions.suggest fields");
  source.worktreeCwd = "/alias";
  await expect(call("sessions.suggest", input)).rejects.toThrow("Project was not found");
  delete source.worktreeCwd;
  await expect(call("sessions.start", input)).rejects.toThrow("Not one of your projects");
  await expect(call("sessions.list", { project: "app" })).rejects.toThrow("Not one of your projects");
  host.monoOf.mockReturnValue({ id: "other", projects: [] });
  await expect(call("sessions.suggest", input)).rejects.toThrow("Not one of your projects");
  expect(host.suggest).toHaveBeenCalledTimes(2);
  expect(host.start).not.toHaveBeenCalled();
});

it("shows only permitted rail paths to an unassigned Git Fixer habit", async () => {
  const { source, host, call } = fixture();
  const id = ensureStarterMono(GRAFT_MONO)!;
  host.monoOf.mockReturnValue({ id, projects: [] });
  savePinnedProjects(await host.projects());
  await expect(call("projects.look")).rejects.toThrow();
  source.id = "run";
  expect(await call("projects.look")).toEqual({ projects: ["/work/app"] });
  await expect(call("projects.look.set", { project: "app", label: "Other" })).rejects.toThrow();
});
