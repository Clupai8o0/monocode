import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { messageLog } from "../src/features/messages/model/messageLog";
import { TurnNotReadyError, type ProviderSessionWatcher, type SendTurnInput } from "../src/integrations/harness/core/types";
import type { HostProvider } from "./providers";
import { setAddedAgents, type AddedAgent } from "../src/features/sessions/model/addedAgents";
import { PhoneAccess } from "./access";
import { HostEngine, parseCommand } from "./engine";
import { archivePhoneProject } from "./project-archive";
import { EngineOrchestrationHost } from "./orchestration";
import { HostStore } from "./store";
import { readAttachmentChunk, sentFile, writeAttachmentChunk } from "./attachments";

const acpHostProvider = vi.hoisted(() => vi.fn());
vi.mock("../src/integrations/harness/providers/acp/acpAdapter", () => ({ acpHostProvider }));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setup(harness: "codex" | "claude" | "grok" | "antigravity" = "codex", orchestrate = false, accept = true) {
  const directory = mkdtempSync(join(tmpdir(), "monocode-engine-test-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = store.addProject(directory, "Test");
  const turns: Array<{ input: SendTurnInput; finish: () => void }> = [];
  const provider: HostProvider = {
    send: vi.fn(
      (input) =>
        new Promise<void>((resolve) => {
          turns.push({ input, finish: resolve });
          if (accept) input.onAccepted?.();
        }),
    ),
    cancel: vi.fn(async (id) => {
      turns.findLast((turn) => turn.input.sessionId === id)?.finish();
    }),
    stop: vi.fn(async (id) => {
      turns.findLast((turn) => turn.input.sessionId === id)?.finish();
    }),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const policyPath = join(directory, "operator-policy.json");
  const engine = new HostEngine(store, { codex: provider, claude: provider, grok: provider, antigravity: provider }, undefined, {
    operatorPolicyPath: policyPath, cliPath: "/test/Clupiler",
  });
  const created = engine.command({
    type: "create",
    commandId: "create",
    projectId: project.id,
    harness,
    model: `${harness}:test`,
    runtimeMode: "supervised",
    ...(orchestrate ? { orchestrate: {} } : {}),
  });
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    directory,
    policyPath,
    store,
    provider,
    project,
    engine,
    turns,
    id: created.sessionId,
  };
}

describe("added agents", () => {
  const agent: AddedAgent = { id: "acp-example", name: "Example", command: "example", args: [], env: [] };
  const create = {
    type: "create", commandId: "added", harness: agent.id, model: `${agent.id}:default`, runtimeMode: "supervised",
  };
  const missing = "This agent isn't on this computer's list. Add it in Settings → More agents.";

  afterEach(() => {
    setAddedAgents([]);
    acpHostProvider.mockReset();
  });

  it("finishes a removed agent's turn, retains its conversation on restart and refuses the next message", async () => {
    const { engine, store, project, turns, provider } = setup();
    setAddedAgents([agent]);
    acpHostProvider.mockReturnValue(provider);
    const { sessionId } = engine.command({ ...create, projectId: project.id });
    const send = { type: "send", commandId: "initial", sessionId, text: "Check the changes" };
    engine.command(send);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(store.session(sessionId).session.title).toContain(send.text);
    engine.command({ ...send, commandId: "queued", text: "Wait here" });
    setAddedAgents([]);
    expect(() => engine.command({ ...send, commandId: "during" })).toThrow(missing);
    turns[0].input.onEvent({ type: "session.providerBound", providerSessionId: "retained" });
    turns[0].input.onEvent({ type: "message.delta", text: "Finished after removal" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    expect(provider.bind).not.toHaveBeenCalled();
    expect(store.session(sessionId).session.queueStatus).toBe("paused");
    engine.command({ type: "removeQueued", commandId: "discard", sessionId, messageId: "queued" });
    expect(store.session(sessionId).session.queuedMessages ?? []).toEqual([]);
    expect(() => engine.command({ ...send, commandId: "after" })).toThrow(missing);
    await engine.close();
    const restored = new HostEngine(store, { codex: provider });
    cleanups.push(() => restored.close());
    await restored.control.ready;
    expect(restored.session(sessionId)?.session).toMatchObject({ harness: agent.id, providerSessionId: "retained" });
    expect(restored.session(sessionId)?.session.blocks.some(block => block.text === "Finished after removal")).toBe(true);
    expect(() => restored.command({ ...send, commandId: "restarted" })).toThrow(missing);
    await restored.stopSession(sessionId);
    expect(acpHostProvider).toHaveBeenCalledTimes(1);
    expect(provider.send).toHaveBeenCalledTimes(1);
    setAddedAgents([agent]);
    restored.command({ ...send, commandId: "restored" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(provider.bind).toHaveBeenCalledWith(sessionId, "retained", expect.any(String), "default");
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
  });

  it("stops what a removed agent still has open, without starting it again", async () => {
    const { engine, project, turns, provider } = setup();
    setAddedAgents([agent]);
    acpHostProvider.mockReturnValue(provider);
    const { sessionId } = engine.command({ ...create, projectId: project.id });
    engine.command({ type: "send", commandId: "initial", sessionId, text: "Hello" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].finish();
    await vi.waitFor(() => expect(engine.session(sessionId)?.status).toBe("idle"));
    vi.mocked(provider.stop).mockClear();
    setAddedAgents([]);
    await engine.stopSession(sessionId);
    expect(provider.stop).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(acpHostProvider).toHaveBeenCalledTimes(1);
  });

  it("does not let an added agent lead others", () => {
    const { engine, store, project, provider } = setup();
    setAddedAgents([agent]);
    acpHostProvider.mockReturnValue(provider);
    const before = store.sessions().length;
    expect(() => engine.command({ ...create, projectId: project.id, orchestrate: {} })).toThrow(
      "Example can't lead other agents. Pick a built-in agent for this.");
    expect(store.sessions().length).toBe(before);
  });

  it("does not pass the prompt to a replacement approved during turn preparation", async () => {
    const { engine, store, project, provider } = setup();
    setAddedAgents([agent]);
    acpHostProvider.mockReturnValue(provider);
    const { sessionId } = engine.command({ ...create, projectId: project.id });
    engine.command({ type: "send", commandId: "initial", sessionId, text: "Check the changes" });
    setAddedAgents([{ ...agent, command: "replacement" }]);
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    expect(provider.send).not.toHaveBeenCalled();
    expect(store.session(sessionId).session.blocks.some(block => block.text?.includes("This agent changed."))).toBe(true);
  });

  it("refuses an added agent for both an ordinary chat and an explicitly requested client worker", async () => {
    const { engine, project, policyPath, provider } = setup();
    setAddedAgents([agent]);
    acpHostProvider.mockReturnValue(provider);
    engine.control.refreshAvailability(["codex", agent.id]);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    expect(() => engine.command({ ...create, projectId: project.id })).toThrow(/not allowed in a client project/);
    const lead = engine.command({
      ...create, commandId: "lead", harness: "codex", model: "codex:test", projectId: project.id,
      orchestrate: { allowedHarnesses: ["codex", agent.id] },
    });
    await engine.control.beforeTurn(lead.sessionId, "Coordinate");
    await expect(engine.control.handle({
      namespace: "control", sessionId: lead.sessionId, action: "delegate", requestId: "delegate",
      input: { harness: agent.id, model: create.model, title: "Work", prompt: "Work", files: ["."] },
    })).rejects.toThrow(/not allowed/);
    expect(engine.control.orchestrator.run(lead.sessionId)?.tasks).toHaveLength(0);
    expect(provider.send).not.toHaveBeenCalled();
  });
});

describe("phone background jobs", () => {
  const job = { id: "job", startedAt: 100, kind: "shell" as const, description: "Check types" };

  it("never treats model reports in an engine snapshot as live provider work", () => {
    const { store, id } = setup();
    const previous = store.session(id);
    const run = { id: "r", route: "cursor:gpt-6.3-astra", task: "ask" as const, startedAt: 1, expiresAt: Date.now() + 60_000 };
    store.save({ ...previous, revision: previous.revision + 1, session: { ...previous.session, modelRuns: [run] } }, {});
    for (const revision of [undefined, previous.revision]) {
      const sync = store.sync(id, revision);
      expect(sync).not.toHaveProperty("value.session.running");
      expect(sync).not.toHaveProperty("value.session.modelRuns");
    }
  });

  it("records the real Claude adapter's reply when the fake CLI wakes itself after the last job", async () => {
    const { orchestrationFixture } = await import("./orchestration.testkit");
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const id = f.create();
    f.send(id, "[[fake:background secs=5]]");
    const first = f.store.session(id).runId;
    await vi.waitFor(() => {
      const { session, status, runId } = f.store.session(id);
      expect(session.blocks.at(-1)).toMatchObject({ role: "assistant", text: "Job finished." });
      expect(session.blocks.filter(b => b.role === "user")).toHaveLength(1);
      expect(runId).not.toBe(first);
      expect(status).toBe("idle");
      expect(f.engine.busyCount).toBe(0);
    }, { timeout: 4_000 });
  });

  async function parked(orchestrate = false, fullAccess = false) {
    const h = setup("claude", orchestrate);
    const { engine, provider, turns, store, id } = h;
    const unwatch = vi.fn();
    let watcher!: ProviderSessionWatcher;
    provider.watchSession = (_, watch) => { watcher = watch; return unwatch; };
    const send = (commandId: string) => engine.command({ type: "send", commandId, sessionId: id, text: commandId });
    if (fullAccess) engine.command({ type: "configure", commandId: "full", sessionId: id,
      model: "claude:test", modelSettings: {}, runtimeMode: "full-access" });
    send("first");
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    watcher.jobs([job]);
    turns[0].input.onEvent({ type: "message.delta", text: "Started." });
    turns[0].input.onEvent({ type: "turn.metrics", costUsd: 1 });
    turns[0].finish();
    await setImmediate();
    expect(store.session(id).status).toBe("idle");
    return { ...h, watcher, unwatch, send };
  }

  it("lists the idle provider's jobs, waking list watchers without moving the chat", async () => {
    const { engine, id, store, project, watcher } = await parked();
    const { updatedAt, revision } = store.session(id);
    expect(store.summaries(project.id)[0]).toMatchObject({ status: "idle", background: 1, waiting: true });
    expect(store.recentSummaries(1)[0]).toMatchObject({ background: 1, line: "Started." });
    const position = engine.listPosition();
    const watch = engine.watch({ ...position, known: {}, timeoutMs: 500 }, new AbortController().signal);
    watcher.jobs([]);
    expect((await watch).listRevision).toBeGreaterThan(position.listRevision);
    expect(store.recentSummaries(1)[0]).toMatchObject({ status: "idle", updatedAt, revision: revision + 1 });
    expect(store.summaries(project.id)[0]).not.toHaveProperty("background");
    expect(engine.sync(id, revision)).not.toHaveProperty("value.session.running");
  });

  it("wakes list watchers when shell replaces agent without changing the count", async () => {
    const { engine, id, store, project, watcher } = await parked();
    const { updatedAt, revision } = store.session(id);
    const position = engine.listPosition();
    const watch = engine.watch({ ...position, known: {}, timeoutMs: 500 }, new AbortController().signal);
    watcher.jobs([{ ...job, id: "shell2", kind: "agent" }]);
    await setImmediate();
    expect(store.summaries(project.id)[0].waiting).toBeUndefined();
    watcher.jobs([{ ...job, id: "shell2" }]);
    await setImmediate();
    expect(store.summaries(project.id)[0]).toMatchObject({ background: 1, waiting: true, updatedAt, revision });
    expect((await watch).listRevision).toBeGreaterThan(position.listRevision);
  });

  it("forgets both kinds of work on restart, including at a reader's last revision", async () => {
    const { engine, store, id, provider, directory } = await parked();
    engine.reportRun(id, { action: "start", id: "outside", route: "grok:grok-4.7" });
    const [row] = store.recentSummaries(1);
    expect(row.background).toBe(2);
    const saved = store.db.prepare("SELECT summary, snapshot FROM sessions WHERE id=?").get(id);
    expect(JSON.stringify(saved)).not.toMatch(/background|modelRuns|grok-4.7|Check types/);
    await engine.close();
    const reopened = new HostStore(join(directory, "host.db"));
    const next = new HostEngine(reopened, { claude: provider });
    cleanups.push(async () => { await next.close(); reopened.close(); });
    expect(reopened.recentSummaries(1)[0]).not.toHaveProperty("background");
    expect(next.sync(id, row.revision)).toMatchObject({ kind: "delta", value: { updatedAt: row.updatedAt } });
    expect(next.sync(id)).not.toHaveProperty("value.session.running");
  });

  it("expires outside runs without a reader or provider and never blocks settings", async () => {
    const { engine, store, id } = setup();
    vi.useFakeTimers();
    cleanups.push(() => { vi.useRealTimers(); });
    const start = { action: "start" as const, id: "x", route: "agy:claude-opus-5-5-high", ttlSec: 30 };
    engine.reportRun(id, start);
    engine.reportRun(id, { ...start, id: "y", ttlSec: 60 });
    expect(engine.busyCount).toBe(0);
    engine.command({ type: "configure", commandId: "change", sessionId: id, model: "codex:test",
      modelSettings: {}, runtimeMode: "supervised" });
    const { revision, updatedAt } = store.session(id);
    await vi.advanceTimersByTimeAsync(20_000);
    const watch = engine.watch({ ...engine.listPosition(), known: { [id]: revision }, timeoutMs: 15_000 },
      new AbortController().signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await watch).changed).toEqual([{ id, revision: revision + 1 }]);
    expect(store.recentSummaries(1)[0]).toMatchObject({ background: 1, updatedAt });
    expect(engine.sync(id, revision)).toMatchObject({ kind: "delta", value: { session: { running: [{ id: "y" }] } } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.recentSummaries(1)[0]).not.toHaveProperty("background");
    expect(engine.sync(id)).not.toHaveProperty("value.session.running");
  });

  it.each(["archive", "delete", "move"])("drops model reports and revokes the token on %s", kind => {
    const { engine, id } = setup();
    const { app } = engine.control.grants.prepare(id, false);
    engine.reportRun(id, { action: "start", id: "r", route: "codex" });
    if (kind === "delete") engine.deleteSession(id);
    else if (kind === "move") engine.command({ type: "retire", commandId: "move", sessionId: id,
      movedTo: { machine: "Mac", machineId: "mac", sessionId: "new", at: 1 } });
    else {
      engine.updateSession(id, { archived: true });
      engine.updateSession(id, { archived: false });
    }
    expect(() => engine.control.grants.resolve("app", app, "runs.report")).toThrow(/revoked/);
    if (kind !== "delete") expect(engine.sync(id)).not.toHaveProperty("value.session.running");
  });

  it("refuses to tighten permissions until the parked full-access process is gone", async () => {
    const { engine, id, watcher, turns } = await parked(false, true);
    const change = { type: "configure", commandId: "tighten", sessionId: id,
      model: "claude:test", modelSettings: {}, runtimeMode: "supervised" };
    expect(turns[0].input.runtimeMode).toBe("full-access");
    expect(() => engine.command(change)).toThrow(/background/);
    watcher.jobs([]);
    expect(() => engine.command(change)).toThrow(/background/);
    expect(engine.session(id)?.session.runtimeMode).toBe("full-access");
    await engine.stopSession(id);
    engine.command(change);
    expect(engine.session(id)?.session.runtimeMode).toBe("supervised");
  });

  it("blocks an engine-only project archive while an idle chat has a parked job", async () => {
    const { engine, project } = await parked();
    await expect(archivePhoneProject(engine, { ...project, machine: { name: "Mac" } }, () => ["chat"], new Map()))
      .rejects.toThrow(/running/);
    expect(engine.mirror.removalTime(project.id)).toBeUndefined();
  });

  it("routes idle subagent requests to a live run until the last response", async () => {
    const { engine, store, id, turns, project, provider } = await parked();
    const emit = turns[0].input.onEvent;
    const prior = store.session(id).runId;
    emit({ type: "approval.requested", requestId: 7, title: "Run" });
    const { runId } = store.session(id);
    expect(runId).not.toBe(prior);
    const summary = () => store.summaries(project.id)[0];
    expect(summary()).toMatchObject({ status: "running", request: { kind: "approval", requestId: 7, runId } });
    emit({ type: "question.asked", requestId: 8, questions: [
      { id: "q", prompt: "Ready?", options: [], multiSelect: false, allowCustom: true },
    ] });
    engine.command({ type: "approve", sessionId: id, commandId: "allow", runId, requestId: 7, decision: "allow" });
    expect(provider.approve).toHaveBeenCalledWith(id, 7, "allow");
    emit({ type: "approval.resolved", requestId: 7, decision: "allow" });
    await setImmediate();
    expect(summary()).toMatchObject({ status: "running", request: { kind: "question", requestId: 8, runId } });
    engine.command({ type: "answer", sessionId: id, commandId: "skip", runId, requestId: 8, reply: { kind: "skipped" } });
    expect(provider.answer).toHaveBeenCalledWith(id, 8, { kind: "skipped" });
    emit({ type: "question.resolved", requestId: 8, decision: "skipped" });
    await setImmediate();
    expect(summary()).toMatchObject({ status: "idle", needsInput: false });
    expect(provider.send).toHaveBeenCalledOnce();
    expect(provider.stop).not.toHaveBeenCalled();
  });

  it("shows a new subagent in a promptless wake after the previous prompt was timed", async () => {
    const { engine, id, watcher } = await parked();
    watcher.jobs([]);
    const emit = watcher.turnStarted("follow-up");
    emit({ type: "tool.started", title: "Explore", kind: "agent", callId: "new" });
    expect(engine.sync(id)).toMatchObject({ value: { session: { running: [{ id: "new" }] } } });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(engine.sync(id)).not.toHaveProperty("value.session.running");
  });

  it("keeps an idle question arriving in the same batch as the send result through a wake", async () => {
    const { engine, store, id, send, turns, watcher } = await parked();
    send("second");
    await setImmediate();
    const { input, finish } = turns[1];
    input.onTurnResult?.({ status: "completed" });
    finish();
    input.onEvent({ type: "question.asked", requestId: 9, questions: [
      { id: "q", prompt: "Ready?", options: [], multiSelect: false, allowCustom: true },
    ] });
    await setImmediate();
    const { runId, status, session } = store.session(id);
    expect(status).toBe("running");
    expect(session.pendingQuestion?.requestId).toBe(9);
    const wake = watcher.turnStarted("job");
    engine.command({ type: "answer", sessionId: id, commandId: "skip", runId, requestId: 9, reply: { kind: "skipped" } });
    wake({ type: "question.resolved", requestId: 9, decision: "skipped" });
    await setImmediate();
    expect(store.session(id).status).toBe("running");
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(store.session(id).status).toBe("idle");
  });

  it("publishes a job wake with its own run, ordered blocks and actionable phone requests", async () => {
    const { engine, store, id, watcher, provider, project, unwatch } = await parked();
    watcher.jobs([]);
    const previous = store.session(id);
    const watch = () => engine.watch({ ...engine.listPosition(), timeoutMs: 500, known: { [id]: store.session(id).revision } },
      new AbortController().signal);
    const start = watch();
    const emit = watcher.turnStarted("job");
    const { runId, revision } = store.session(id);
    expect((await start).changed).toEqual([{ id, revision }]);
    expect(runId).toBeTruthy();
    expect(runId).not.toBe(previous.runId);
    const summary = () => store.summaries(project.id)[0];
    expect(summary()).toMatchObject({ runId, status: "running" });
    expect(engine.sync(id, previous.revision)).toMatchObject({ value: { session: { busy: true } } });
    emit({ type: "message.delta", text: "Checking." });
    emit({ type: "tool.started", callId: "cmd", title: "Run" });
    emit({ type: "approval.requested", callId: "cmd", requestId: 7, title: "Run" });
    expect(summary()).toMatchObject({ needsInput: true, request: { kind: "approval", requestId: 7, runId } });
    engine.command({ type: "approve", commandId: "allow", sessionId: id, runId, requestId: 7, decision: "allow" });
    expect(provider.approve).toHaveBeenCalledWith(id, 7, "allow");
    emit({ type: "tool.updated", callId: "cmd", status: "completed" });
    emit({ type: "question.asked", requestId: 8, questions: [
      { id: "q", prompt: "Ready?", options: [], multiSelect: false, allowCustom: true },
    ] });
    expect(summary()).toMatchObject({ needsInput: true, request: { kind: "question", requestId: 8, runId } });
    engine.command({ type: "answer", commandId: "skip", sessionId: id, runId, requestId: 8, reply: { kind: "skipped" } });
    expect(provider.answer).toHaveBeenCalledWith(id, 8, { kind: "skipped" });
    emit({ type: "message.delta", text: "Done." });
    emit({ type: "turn.metrics", costUsd: 2 });
    const end = watch();
    const { listRevision } = engine.listPosition();
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect((await end).listRevision).toBeGreaterThan(listRevision);
    expect(summary()).toMatchObject({ runId, status: "idle", needsInput: false, line: "Done." });
    expect(store.session(id).session.blocks).toMatchObject([
      { role: "user", text: "first", turnMetrics: { costUsd: 1 } },
      { role: "assistant", text: "Started." },
      { role: "system", text: "Woken by a finished background job" },
      { role: "assistant", text: "Checking." },
      { role: "tool", approval: { decided: "allow" } },
      { role: "assistant", text: "Done.", streaming: false },
    ]);
    expect(store.session(id).session.usageTotals?.costUsd).toBe(3);
    expect(provider.send).toHaveBeenCalledOnce();
    expect(provider.stop).toHaveBeenCalledOnce();
    expect(unwatch).toHaveBeenCalledOnce();
  });

  it("keeps a message queued when the login may no longer work in this folder", async () => {
    const { engine, store, provider, id, send, watcher } = await parked();
    provider.steer = vi.fn(async () => {});
    watcher.turnStarted("follow-up");
    send("held");
    vi.spyOn(engine.control, "checkClientSeat").mockImplementation(() => {
      throw new Error("not in this folder");
    });
    expect(() => engine.command({ type: "sendQueued", sessionId: id, commandId: "now", messageId: "held" }))
      .toThrow("not in this folder");
    await setImmediate();
    expect(provider.steer).not.toHaveBeenCalled();
    expect(store.session(id).session.queuedMessages?.map(m => m.id)).toEqual(["held"]);
    expect(store.session(id).unconfirmedSteers ?? []).toEqual([]);
  });

  it("steers a provider follow-up and sends the queued remainder once after its last event", async () => {
    const { engine, store, provider, id, send, turns, watcher } = await parked();
    provider.steer = vi.fn(async () => {});
    const emit = watcher.turnStarted("follow-up");
    emit({ type: "message.delta", text: "More" });
    send("next");
    send("steer");
    engine.command({ type: "sendQueued", sessionId: id, commandId: "now", messageId: "steer" });
    await setImmediate();
    expect(provider.steer).toHaveBeenCalledOnce();
    expect(turns).toHaveLength(1);
    emit({ type: "message.delta", text: " here." });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    emit({ type: "message.delta", text: "late" });
    watcher.turnEnded({ status: "failed", error: "late" });
    send("next");
    expect(turns.map(t => t.input.text)).toEqual(["first", "next"]);
    turns[1].finish();
    await setImmediate();
    expect(store.session(id).session.blocks.map(b => b.text)).toEqual(["first", "Started.", "More here.", "steer", "next"]);
    expect(store.session(id).session.queuedMessages).toBeUndefined();
  });

  it("sends once as a new turn when Send now lands immediately after the provider result", async () => {
    const { engine, provider, id, send, turns, watcher } = await parked();
    provider.steer = vi.fn(async () => {});
    watcher.turnStarted("job");
    send("next");
    watcher.turnEnded({ status: "completed" });
    engine.command({ type: "sendQueued", sessionId: id, commandId: "now", messageId: "next" });
    await setImmediate();
    expect(provider.steer).not.toHaveBeenCalled();
    expect(turns.map(t => t.input.text)).toEqual(["first", "next"]);
    turns[1].finish();
  });

  it.each(["starting", "running"])("joins a %s send, preserving separate streams and the send's ownership", async phase => {
    const { id, store, turns, send, watcher } = await parked();
    send("second");
    const { runId } = store.session(id);
    if (phase === "running") {
      await setImmediate();
      turns[1].input.onEvent({ type: "message.delta", text: "Before" });
    }
    const emit = watcher.turnStarted("job");
    emit({ type: "message.delta", text: "Joined" });
    await setImmediate();
    emit({ type: "message.delta", text: " reply" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(store.session(id)).toMatchObject({ status: "running", runId });
    emit({ type: "message.delta", text: "stale" });
    turns[1].input.onEvent({ type: "message.delta", text: "After" });
    turns[1].finish();
    await setImmediate();
    expect(store.session(id).session.blocks.slice(2).map(b => b.text)).toEqual([
      "second", ...(phase === "running" ? ["Before"] : []), "Joined reply", "After",
    ]);
  });

  it.each(["send", "wake"])("keeps a background job's approval that arrives just before a %s ends", async kind => {
    const { engine, store, id, send, turns, watcher, provider } = await parked();
    let emit;
    if (kind === "send") {
      send("second");
      await setImmediate();
      emit = turns[1].input.onEvent;
    } else {
      emit = watcher.turnStarted("job");
    }
    emit({ type: "approval.requested", requestId: 7, title: "Run" });
    if (kind === "send") turns[1].finish();
    else watcher.turnEnded({ status: "completed" });
    await setImmediate();
    const { runId } = store.session(id);
    expect(engine.session(id)).toMatchObject({ status: "running" });
    engine.command({ type: "approve", sessionId: id, commandId: "allow", runId, requestId: 7, decision: "allow" });
    expect(provider.approve).toHaveBeenCalledWith(id, 7, "allow");
    turns.at(-1)!.input.onEvent({ type: "approval.resolved", requestId: 7, decision: "allow" });
    await setImmediate();
    expect(store.session(id).status).toBe("idle");
    expect(provider.stop).not.toHaveBeenCalled();
  });

  it("hears a background job's approval while the next send is still being prepared", async () => {
    const { engine, store, id, send, turns, provider } = await parked();
    send("second");
    const { runId } = store.session(id);
    turns[0].input.onEvent({ type: "approval.requested", requestId: 7, title: "Run" });
    turns[0].input.onEvent({ type: "message.delta", text: "stale" });
    await setImmediate();
    engine.command({ type: "approve", sessionId: id, commandId: "allow", runId, requestId: 7, decision: "allow" });
    expect(provider.approve).toHaveBeenCalledWith(id, 7, "allow");
    turns[1].input.onEvent({ type: "approval.resolved", requestId: 7, decision: "allow" });
    turns[1].finish();
    await setImmediate();
    expect(store.session(id)).toMatchObject({ status: "idle", runId });
    expect(JSON.stringify(store.session(id).session.blocks)).not.toContain("stale");
  });

  it("releases a held queue when a message chosen during a wake just misses it", async () => {
    const { engine, id, store, turns, send, watcher, provider } = await parked();
    provider.steer = vi.fn(async () => { throw new TurnNotReadyError("ended"); });
    watcher.turnStarted("job");
    send("later");
    send("chosen");
    watcher.turnEnded({ status: "failed", error: "Bad job" });
    await setImmediate();
    expect(store.session(id).session.queueStatus).toBe("paused");
    watcher.turnStarted("job");
    engine.command({ type: "sendQueued", sessionId: id, commandId: "now", messageId: "chosen" });
    await setImmediate();
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    await setImmediate();
    expect(provider.steer).toHaveBeenCalledOnce();
    expect(turns.map(t => t.input.text)).toEqual(["first", "chosen"]);
  });

  it("releases a held queue when a waiting command is chosen during a wake", async () => {
    const { engine, id, store, turns, send, watcher } = await parked();
    watcher.turnStarted("job");
    send("later");
    send("/review");
    watcher.turnEnded({ status: "failed", error: "Bad job" });
    await setImmediate();
    expect(store.session(id).session.queueStatus).toBe("paused");
    watcher.turnStarted("job");
    engine.command({ type: "sendQueued", sessionId: id, commandId: "now", messageId: "/review" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    await setImmediate();
    expect(turns.map(t => t.input.text)).toEqual(["first", "/review"]);
  });

  it.each(["failed", "interrupted"] as const)("holds the queue when a joined turn %s", async status => {
    const { id, store, turns, send, watcher } = await parked();
    send("second");
    await setImmediate();
    watcher.turnStarted("job");
    send("later");
    if (status === "failed") watcher.turnEnded({ status, error: "Bad job" });
    turns[1].input.onTurnResult?.({ status: "completed" });
    turns[1].finish();
    await setImmediate();
    if (status === "interrupted") watcher.turnEnded({ status });
    await setImmediate();
    expect(turns).toHaveLength(2);
    expect(store.session(id).session).toMatchObject({ queueStatus: "paused", queuedMessages: [{ id: "later" }] });
    expect(store.session(id).session.blocks.at(-1)?.text).toContain(status === "failed" ? "Bad job" : "interrupted");
  });

  it("keeps a wake alive past a sent result and does not let a nested end settle it", async () => {
    const { engine, id, store, turns, send, watcher, provider } = await parked();
    send("second");
    await setImmediate();
    watcher.jobs([]);
    turns[1].finish();
    const emit = watcher.turnStarted("job");
    await setImmediate();
    expect(provider.stop).not.toHaveBeenCalled();
    expect(engine.busyCount).toBe(1);
    watcher.turnStarted("follow-up")({ type: "message.delta", text: "First" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(store.session(id).status).toBe("running");
    emit({ type: "message.delta", text: "Last" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(store.session(id).session.blocks.slice(-2).map(b => b.text)).toEqual(["First", "Last"]);
    expect(engine.busyCount).toBe(0);
  });

  it("waits for a job wake behind a long send and cancels cleanup once it starts", async () => {
    const { engine, id, project, watcher, send, turns, provider } = await parked();
    send("second");
    await setImmediate();
    vi.useFakeTimers();
    try {
      watcher.jobs([]);
      await vi.advanceTimersByTimeAsync(5_000);
      turns[1].finish();
      await vi.advanceTimersByTimeAsync(100);
      expect(engine.session(id)?.status).toBe("idle");
      await expect(engine.withIdleProject(project.id, async () => {})).rejects.toThrow(/running/);
      const emit = watcher.turnStarted("job");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(provider.stop).not.toHaveBeenCalled();
      emit({ type: "message.delta", text: "Job reply" });
      watcher.turnEnded({ status: "completed" });
      await vi.advanceTimersByTimeAsync(0);
      expect(engine.session(id)?.session.blocks.at(-1)?.text).toBe("Job reply");
      expect(provider.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["stop", "archive", "shutdown"])("protects a running wake, then handles %s even without a result", async action => {
    const { engine, store, provider, id, watcher, project, send, unwatch } = await parked();
    watcher.jobs([]);
    const emit = watcher.turnStarted("job");
    emit({ type: "message.delta", text: "Partial" });
    send("later");
    expect(engine.busyCount).toBe(1);
    expect(engine.closeIfIdle()).toBe(false);
    await expect(engine.withIdleProject(project.id, async () => {})).rejects.toThrow(/running/);
    expect(() => engine.deleteSession(id)).toThrow(/Stop/);
    expect(() => engine.command({ type: "retire", sessionId: id, commandId: "move",
      movedTo: { machine: "Other", machineId: "mac", sessionId: "other", at: 10 } })).toThrow(/Stop/);
    vi.useFakeTimers();
    try {
      if (action === "shutdown") {
        await engine.close();
      } else {
        if (action === "archive") engine.updateSession(id, { archived: true });
        const stopping = action === "stop" ? engine.stopSession(id) : undefined;
        expect(provider.cancel).toHaveBeenCalledWith(id);
        await vi.advanceTimersByTimeAsync(2_100);
        await stopping;
      }
    } finally {
      vi.useRealTimers();
    }
    expect(store.session(id)).toMatchObject({ status: action === "shutdown" ? "interrupted" : "idle",
      session: { busy: false, queueStatus: "paused", queuedMessages: [{ id: "later" }] } });
    if (action === "archive") expect(store.session(id).archived).toBe(true);
    const { revision } = store.session(id);
    emit({ type: "message.delta", text: "stale" });
    watcher.turnStarted("job")({ type: "message.delta", text: "zombie" });
    watcher.turnEnded({ status: "completed" });
    expect(store.session(id).revision).toBe(revision);
    expect(store.session(id).session.blocks.at(-1)?.notice).toBe("interrupt");
    expect(unwatch).toHaveBeenCalledOnce();
    expect(provider.stop).toHaveBeenCalledOnce();
    expect(engine.busyCount).toBe(0);
  });

  it.each(["failed", "interrupted", "exit"])("holds the queue when the wake ends with %s", async status => {
    const { watcher, send, id, store, engine, turns } = await parked();
    watcher.jobs([]);
    const emit = watcher.turnStarted("job");
    send("later");
    if (status === "exit") emit({ type: "session.ended", code: 3 });
    else watcher.turnEnded(status === "failed" ? { status, error: "Bad job" } : { status: "interrupted" });
    await setImmediate();
    expect(store.session(id).session.queueStatus).toBe("paused");
    expect(store.session(id).session.blocks.at(-1)?.text).toContain(
      status === "exit" ? "code 3" : status === "failed" ? "Bad job" : "interrupted");
    expect(engine.busyCount).toBe(0);
    expect(turns).toHaveLength(1);
  });

  it("keeps other jobs on a failed wake and never treats another wake as an owner's retry", async () => {
    const { watcher, send, id, store, provider, turns } = await parked();
    watcher.jobs([job, { ...job, id: "second" }]);
    watcher.jobs([job]);
    watcher.turnStarted("job");
    send("later");
    watcher.turnEnded({ status: "failed", error: "Bad job" });
    await setImmediate();
    expect(provider.stop).not.toHaveBeenCalled();
    watcher.jobs([]);
    watcher.turnStarted("job")({ type: "message.delta", text: "Done" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(store.session(id).session.blocks.at(-1)?.text).toBe("Done");
    expect(store.session(id).session.queueStatus).toBe("paused");
    expect(turns).toHaveLength(1);
    expect(provider.stop).toHaveBeenCalledOnce();
  });

  it("recovers a crashed provider turn without replaying it or its queue", async () => {
    const { watcher, send, id, store, directory, provider } = await parked();
    watcher.turnStarted("job")({ type: "message.delta", text: "Working" });
    send("later");
    const path = join(directory, "restart.db");
    store.db.prepare("VACUUM INTO ?").run(path);
    const restored = new HostStore(path);
    const recovered = new HostEngine(restored, { claude: provider });
    cleanups.push(async () => { await recovered.close(); restored.close(); });
    await recovered.control.ready;
    expect(restored.session(id)).toMatchObject({ status: "interrupted", runId: store.session(id).runId,
      session: { busy: false, queueStatus: "paused", queuedMessages: [{ id: "later" }] } });
    expect(restored.session(id).session.blocks.slice(-2)).toMatchObject([
      { text: "Working", streaming: false }, { notice: "interrupt" },
    ]);
    expect(recovered.busyCount).toBe(0);
    expect(provider.send).toHaveBeenCalledOnce();
  });

  it("does not resume a paused lead or consume a managed submission on a provider wake", async () => {
    const { engine, id, watcher, provider } = await parked(true);
    await engine.control.orchestrator.pauseRun(id, "paused");
    const before = vi.spyOn(engine.control, "beforeTurn");
    const done = vi.fn();
    engine.control.completions.set(id, done);
    watcher.turnStarted("job")({ type: "message.delta", text: "Update" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(engine.session(id)?.session.blocks.at(-1)?.text).toBe("Update");
    expect(before).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(engine.control.orchestrator.run(id)?.status).toBe("paused");
    expect(provider.send).toHaveBeenCalledOnce();
  });

  it("pauses an active lead when its provider turn fails", async () => {
    const { engine, id, watcher } = await parked(true);
    watcher.jobs([]);
    watcher.turnStarted("job");
    watcher.turnEnded({ status: "failed", error: "Lead failed" });
    await vi.waitFor(() => expect(engine.control.orchestrator.run(id)?.status).toBe("paused"));
  });

  it("keeps the worker's update in its chat without a second handback", async () => {
    const { engine, store, project, provider, id, turns } = setup("claude");
    let watcher!: ProviderSessionWatcher;
    provider.watchSession = (_, watch) => { watcher = watch; return () => {}; };
    const { sessionId } = engine.command({
      type: "create", commandId: "worker", projectId: project.id, harness: "claude",
      model: "claude:test", runtimeMode: "supervised",
    }, { sessionPatch: { startedBy: id } });
    engine.command({ type: "send", sessionId, commandId: "check", text: "Check" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    watcher.jobs([job]);
    turns[0].input.onEvent({ type: "message.delta", text: "Report" });
    turns[0].finish();
    await setImmediate();
    watcher.jobs([]);
    watcher.turnStarted("job")({ type: "message.delta", text: "Extra" });
    watcher.turnEnded({ status: "completed" });
    await setImmediate();
    expect(store.session(sessionId).session.blocks.at(-1)?.text).toBe("Extra");
    expect(store.session(id).session.blocks).toMatchObject([{ handback: { workerId: sessionId, changed: "Report" } }]);
  });

  it("reuses a busy provider across turns and waits for its last job's cleanup before spawning again", async () => {
    const { engine, store, provider, turns, id } = setup();
    const send = (commandId: string) => engine.command({ type: "send", commandId, sessionId: id, text: commandId });
    send("one");
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "jobs.updated", jobs: [job] });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    send("two");
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[0].input.onEvent({ type: "session.ended", code: 1 });
    expect(engine.sync(id)).toMatchObject({ value: { session: { running: [{ id: "job" }] } } });
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(provider.stop).not.toHaveBeenCalled();
    let finish!: () => void;
    vi.mocked(provider.stop).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    turns[1].input.onEvent({ type: "jobs.updated", jobs: [] });
    send("three");
    await setImmediate();
    expect(turns).toHaveLength(2);
    finish();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    turns[1].input.onEvent({ type: "jobs.updated", jobs: [job] });
    expect(engine.sync(id)).not.toHaveProperty("value.session.running");
    turns[2].finish();
  });

  it("keeps the job after settlement, wakes a watch for it alone, then forgets the process", async () => {
    const { engine, store, provider, turns, id } = setup("claude");
    const unwatch = vi.fn();
    let jobs!: (list: typeof job[]) => void;
    provider.watchSession = (_, watcher) => {
      jobs = watcher.jobs;
      return unwatch;
    };
    engine.command({ type: "send", commandId: "build", sessionId: id, text: "build" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    jobs([job]);
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(provider.stop).not.toHaveBeenCalled();
    expect(engine.busyCount).toBe(1);
    expect(engine.sync(id)).toMatchObject({ value: { session: {
      running: [{ id: "job", kind: "shell", name: "Check types", startedAt: 100 }],
    } } });
    expect(JSON.stringify(store.sessions())).not.toContain("Check types");
    const { revision } = store.session(id);
    const watch = engine.watch({ ...engine.listPosition(), known: { [id]: revision }, timeoutMs: 1000 },
      new AbortController().signal);
    jobs([{ ...job, description: "Test" }]);
    expect((await watch).changed).toEqual([{ id, revision: revision + 1 }]);
    expect(engine.sync(id, revision)).toMatchObject({
      kind: "delta", blocks: [], value: { session: { running: [{ name: "Test" }] } },
    });
    vi.useFakeTimers();
    cleanups.push(() => { vi.useRealTimers(); });
    jobs([]);
    expect(provider.stop).not.toHaveBeenCalled();
    expect(engine.busyCount).toBe(1);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(unwatch).toHaveBeenCalledOnce();
    expect(provider.stop).toHaveBeenCalledWith(id);
    jobs([job]);
    expect(engine.sync(id, revision + 1)).not.toHaveProperty("value.session.running");
    expect(engine.busyCount).toBe(0);
  });

  it("counts pending calls once, clears them on exit and ignores late events", async () => {
    const { engine, turns, id } = setup("grok");
    engine.command({ type: "send", commandId: "work", sessionId: id, text: "work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const emit = turns[0].input.onEvent;
    emit({ type: "tool.started", title: "Explore", kind: "agent", callId: "one" });
    emit({ type: "tool.started", title: "Run", kind: "agent", callId: "two" });
    emit({ type: "jobs.updated", jobs: [{ ...job, id: "one", kind: "agent" }] });
    expect(engine.sync(id)).toMatchObject({ value: { session: { running: [{ id: "one" }, { id: "two" }] } } });
    emit({ type: "session.ended", code: 1 });
    emit({ type: "jobs.updated", jobs: [job] });
    expect(engine.sync(id)).not.toHaveProperty("value.session.running");
    turns[0].finish();
  });

  it("accepts session events after the turn but never resurrects jobs after process death", async () => {
    const { engine, store, turns, id } = setup();
    engine.command({ type: "send", commandId: "work", sessionId: id, text: "work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const emit = turns[0].input.onEvent;
    emit({ type: "jobs.updated", jobs: [job] });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    const { revision } = store.session(id);
    emit({ type: "session.ended", code: 0 });
    emit({ type: "jobs.updated", jobs: [job] });
    expect(engine.sync(id, revision)).toMatchObject({ kind: "delta", blocks: [] });
    expect(engine.sync(id)).not.toHaveProperty("value.session.running");
  });
});

function pendingSteer() {
  let accept!: () => void;
  let refuse!: (reason: unknown) => void;
  const pending = new Promise<void>((resolve, reject) => { accept = resolve; refuse = reject; });
  return { steer: vi.fn(() => pending), accept, refuse };
}

async function runningQueue(...ids: string[]) {
  const h = setup();
  const { engine, id: sessionId, turns } = h;
  const send = (commandId: string, text = commandId, intent?: string) =>
    engine.command({ type: "send", commandId, sessionId, text, intent });
  send("start");
  await vi.waitFor(() => expect(turns).toHaveLength(1));
  for (const id of ids) send(id);
  const answer = pendingSteer();
  h.provider.steer = answer.steer;
  const now = (messageId: string, commandId = "now") =>
    engine.command({ type: "sendQueued", sessionId, commandId, messageId });
  const move = (messageId: string, commandId = "move") =>
    engine.command({ type: "moveQueued", sessionId, commandId, messageId });
  const session = () => h.store.session(sessionId).session;
  const queue = () => session().queuedMessages?.map(row => row.id) ?? [];
  return { ...h, ...answer, send, now, move, session, queue };
}

describe("phone queue commands", () => {
  it("validates a message id without needing an index or run id", () => {
    const base = { commandId: "cmd", sessionId: "chat", messageId: "q".repeat(200) };
    for (const type of ["sendQueued", "moveQueued", "removeQueued", "editQueued"]) {
      const command = { ...base, type, ...(type === "editQueued" ? { text: "next" } : {}) };
      expect(parseCommand(command)).toEqual(command);
      for (const messageId of [" ", "x\0", "a".repeat(201), 1, undefined]) {
        expect(() => parseCommand({ ...command, messageId })).toThrow("Invalid message ID");
      }
    }
  });

  it.each(["moveQueued", "sendQueued", "removeQueued", "editQueued"])("requires chat access for %s and hides client chats", type => {
    const { engine, store, id } = setup();
    const params = { type, sessionId: id, messageId: "m", commandId: "cmd", text: "new" };
    const check = (rights: ("chat" | "clients")[]) =>
      new PhoneAccess(store, engine.mirror, rights).check("commands.dispatch", params);
    expect(() => check([])).toThrow(/not allowed/);
    expect(check(["chat"])).toEqual(params);
    const current = store.session(id);
    store.save({ ...current, revision: current.revision + 1,
      session: { ...current.session, cwd: "/Users/me/Documents/projects/upwork/acme" } }, {});
    expect(() => check(["chat"])).toThrow("Session not found on this machine");
    expect(check(["chat", "clients"])).toEqual(params);
  });

  it("checks edit text before dispatch and requires content on the row for blank edits", async () => {
    const { engine, id, session } = await runningQueue("q");
    const edit = { type: "editQueued", sessionId: id, commandId: "edit", messageId: "q" };
    for (const text of [undefined, 3, "a\0", "a".repeat(256_001)]) {
      expect(() => parseCommand({ ...edit, text })).toThrow("Invalid prompt");
    }
    expect(parseCommand({ ...edit, text: "a".repeat(256_000) })).toHaveProperty("text.length", 256_000);
    expect(() => engine.command({ ...edit, text: " \n " })).toThrow("Invalid prompt");
    expect(session().queuedMessages?.[0].text).toBe("q");
  });

  it("fixes a refused row without sending it, then drains the edited text after the turn", async () => {
    const { engine, id, now, refuse, session, turns, steer } = await runningQueue("q");
    now("q");
    const edit = { type: "editQueued", sessionId: id, commandId: "edit", messageId: "q", text: " fixed " };
    const remove = { type: "removeQueued", sessionId: id, commandId: "remove", messageId: "q" };
    for (const command of [edit, remove]) {
      expect(() => engine.command(command)).toThrow("This message is already being sent");
    }
    refuse(new Error("Refused"));
    await setImmediate();
    expect(session()).toMatchObject({ queueStatus: "paused", queuedMessages: [{ error: "Refused" }] });
    const receipt = engine.command(edit);
    expect(engine.command(edit)).toEqual(receipt);
    expect(() => engine.command({ ...edit, text: "different" })).toThrow(/different payload/);
    expect(session().queuedMessages).toEqual([{ id: "q", text: " fixed ", attachments: [] }]);
    expect(session().queueStatus).toBe("active");
    expect(turns).toHaveLength(1);
    expect(steer).toHaveBeenCalledOnce();
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toBe(" fixed ");
    expect(engine.command(edit)).toEqual(receipt);
    expect(() => engine.command(remove)).toThrow("This message was already sent or removed");
  });

  it("unblocks the last refused row in an idle chat without starting a turn", async () => {
    const { engine, id, now, refuse, session, turns } = await runningQueue("q");
    now("q");
    refuse(new Error("Refused"));
    await setImmediate();
    turns[0].finish();
    await vi.waitFor(() => expect(session()).toMatchObject({ busy: false, queueStatus: "paused" }));
    engine.command({ type: "editQueued", sessionId: id, commandId: "edit", messageId: "q", text: "fixed" });
    await setImmediate();
    expect(session().queueStatus).toBe("active");
    expect(turns).toHaveLength(1);
    now("q", "retry");
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toBe("fixed");
  });

  it("keeps files, cards and intent, respects a pause, and clears status after the last delete", () => {
    const { engine, id, store, turns } = setup();
    const value = store.session(id);
    const file = { id: "photo", kind: "image" as const, name: "photo.png", mimeType: "image/png", size: 1, path: "/saved/photo.png" };
    const row = { id: "q", text: "before", attachments: [file], intent: "plan" as const };
    const card = { id: "card", text: "before", attachments: [],
      handoffCard: { from: "codex" as const, to: "claude" as const, brief: "handoff" } };
    const completion = { id: "done", text: "report", attachments: [],
      monoSessionCompletion: { sessionId: "job", title: "Report", status: "completed" as const } };
    store.save({ ...value, revision: value.revision + 1, session: { ...value.session, queueStatus: "paused",
      queuedMessages: [row, card, completion] } }, {});
    const session = () => store.session(id).session;
    const edit = (messageId: string) => engine.command({ type: "editQueued", sessionId: id, messageId, text: "",
      commandId: "edit-" + messageId });
    const remove = (messageId: string) => engine.command({ type: "removeQueued", sessionId: id, messageId,
      commandId: "delete-" + messageId });
    edit("q");
    edit("card");
    expect(() => edit("done")).toThrow("This message can't be edited");
    expect(session().queuedMessages).toEqual([{ ...row, text: "" }, { ...card, text: "" }, completion]);
    const receipt = remove("done");
    expect(remove("done")).toEqual(receipt);
    remove("q");
    expect(session().queueStatus).toBe("paused");
    remove("card");
    expect(session().queuedMessages).toBeUndefined();
    expect(session().queueStatus).toBeUndefined();
    expect(turns).toHaveLength(0);
  });

  it("sends card-only edits without putting the card body in the transcript", async () => {
    const { engine, id, store, turns } = setup();
    const value = store.session(id);
    const noteCard = { id: "n", slug: "note", title: "Note", body: "note context" };
    const handoffCard = { from: "codex" as const, to: "claude" as const, brief: "handoff context" };
    const queue = [{ id: "a", text: "before", attachments: [], noteCard },
      { id: "b", text: "before", attachments: [], handoffCard }];
    store.save({ ...value, revision: value.revision + 1, session: { ...value.session,
      queuedMessages: queue, queueStatus: "active" } }, {});
    for (const { id: messageId } of queue) {
      engine.command({ type: "editQueued", sessionId: id, messageId, text: "", commandId: "edit-" + messageId });
    }
    engine.command({ type: "sendQueued", sessionId: id, messageId: "a", commandId: "now" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input.text).toContain("note context");
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toContain("handoff context");
    expect(store.session(id).session.blocks.filter(block => block.role === "user")).toMatchObject([
      { text: "", noteCard: { id: "n" } }, { text: "", secondOpinion: { kind: "handoff" } },
    ]);
  });

  it("uses the latest text even when a queued send was prepared before the edit", async () => {
    const { engine, id, store, turns } = setup();
    const value = store.session(id);
    store.save({ ...value, revision: value.revision + 1, session: { ...value.session,
      queuedMessages: [{ id: "q", text: "before", attachments: [] }] } }, {});
    const prepared = { type: "send", sessionId: id, commandId: "queued-send:prepared", text: "before" };
    engine.command({ type: "editQueued", sessionId: id, messageId: "q", text: "after", commandId: "edit" });
    engine.command(prepared, { queuedId: "q" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input.text).toBe("after");
    expect(store.session(id).session.blocks[0]).toMatchObject({ id: "q", text: "after" });
  });

  it("moves up once and reports messages that left the queue", async () => {
    const { queue, move, now, store, id, turns } = await runningQueue("a", "b", "c");
    const receipt = move("c");
    expect(queue()).toEqual(["a", "c", "b"]);
    expect(move("c")).toEqual(receipt);
    expect(() => move("b")).toThrow(/different payload/);
    expect(store.sessions().find(row => row.session.id === id)?.session.queuedMessages?.map(row => row.id))
      .toEqual(["a", "c", "b"]);
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toBe("a");
    expect(() => move("a", "late")).toThrow("This message was already sent or removed");
    expect(() => now("a")).toThrow("This message was already sent or removed");
  });

  it("never moves a message down after two earlier messages leave", async () => {
    const { engine, id, now, accept, queue } = await runningQueue("a", "b", "c", "d", "e");
    const stale = { type: "moveQueued", sessionId: id, commandId: "move", messageId: "d", index: 2 };
    now("a");
    now("b", "second");
    accept();
    await setImmediate();
    expect(queue()).toEqual(["c", "d", "e"]);
    engine.command(stale);
    expect(queue()).toEqual(["d", "c", "e"]);
    engine.command({ ...stale, commandId: "first" });
    expect(queue()).toEqual(["d", "c", "e"]);
  });

  it("keeps the saved image until acceptance and appends one user block after batched output", async () => {
    const { engine, store, turns, id, now, move, session, steer, accept, queue, project } = await runningQueue();
    const attachment = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", size: 3,
      name: "file.png", mimeType: "image/png", kind: "image" };
    const data = Buffer.from("png").toString("base64");
    writeAttachmentChunk(store, { id: attachment.id, offset: 0, size: 3, data });
    engine.command({ type: "send", sessionId: id, commandId: "image", text: "", attachments: [attachment] });
    const receipt = now("image");
    expect(now("image")).toEqual(receipt);
    expect(() => now("image", "again")).toThrow("already being sent");
    expect(() => move("image")).toThrow("already being sent");
    expect(steer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: id, text: "", cwd: project.cwd, model: "codex:test", attachments: [expect.objectContaining({ data })],
    }));
    expect(store.sessions()[0].session.queuedMessages).toMatchObject([{ id: "image" }]);
    expect(session().blocks).toHaveLength(1);
    turns[0].input.onEvent({ type: "message.delta", text: "Already working" });
    const saved = vi.spyOn(store, "save");
    accept();
    await setImmediate();
    expect(saved.mock.calls.map(([value]) => [value.session.blocks.length, value.session.queuedMessages?.length]))
      .toEqual([[2, 1], [3, undefined]]);
    expect(now("image")).toEqual(receipt);
    expect(queue()).toEqual([]);
    expect(session().blocks).toMatchObject([
      { id: "start" }, { role: "assistant", text: "Already working" },
      { role: "user", id: "image", text: "", sentAt: expect.any(Number), attachments: [attachment] },
    ]);
    expect(session().blocks.at(-1)?.attachments?.[0]).not.toHaveProperty("data");
    expect(store.summaries(project.id)[0].line).toBe("Already working");
    const settled = vi.spyOn(engine.control, "settled");
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(settled).toHaveBeenCalledWith(id, { status: "completed", text: "Already working" });
    expect(session().blocks[0].durationMs).toEqual(expect.any(Number));
    expect(turns).toHaveLength(1);
  });

  it.each([false, true])("runs missed steers in submission order (reverse replies: %s)", async reverse => {
    const h = await runningQueue("later", "a", "b");
    const second = pendingSteer();
    h.now("b");
    h.provider.steer = second.steer;
    h.now("a", "second");
    h.turns[0].finish();
    for (const answer of reverse ? [second, h] : [h, second]) {
      answer.refuse(new TurnNotReadyError("ended"));
      await setImmediate();
    }
    await vi.waitFor(() => expect(h.turns).toHaveLength(2));
    expect(h.turns[1].input.text).toBe("b");
    expect(h.queue()).toEqual(["a", "later"]);
  });

  it("keeps missed steers in order when another message moves up between replies", async () => {
    const h = await runningQueue("later", "a", "b");
    const second = pendingSteer();
    h.now("a");
    h.provider.steer = second.steer;
    h.now("b", "second");
    h.refuse(new TurnNotReadyError("ended"));
    await setImmediate();
    h.move("later");
    second.refuse(new TurnNotReadyError("ended"));
    await setImmediate();
    expect(h.queue()).toEqual(["later", "a", "b"]);
  });

  it("keeps the original turn's model and metrics separate from a steer", async () => {
    const { now, accept, turns, session } = await runningQueue("extra");
    now("extra");
    accept();
    await setImmediate();
    const { onEvent } = turns[0].input;
    onEvent({ type: "session.configChanged", runningTurnModel: "codex:other" });
    onEvent({ type: "turn.metrics", inputTokens: 42, final: true });
    onEvent({ type: "turn.metrics", costUsd: 0.02, lateCost: true });
    expect(session().blocks).toMatchObject([
      { id: "start", turnModel: { id: "codex:other" }, turnMetrics: { inputTokens: 42, costUsd: 0.02 } },
      { id: "extra", sentAt: expect.any(Number), turnModel: { id: "codex:test" } },
    ]);
    expect(session().blocks[1].startedAt).toBeUndefined();
    expect(session().blocks[1].turnMetrics).toBeUndefined();
    expect(session().usageTotals?.turns).toBe(1);
  });

  it.each(["accept", "miss", "fail"])("waits for a late %s before releasing any follow-up", async outcome => {
    const { now, session, turns, queue, accept, refuse, move, store, id } = await runningQueue("a", "b", "c");
    const receipt = now("b");
    turns[0].finish();
    await setImmediate();
    expect(turns).toHaveLength(1);
    expect(queue()).toEqual(["a", "b", "c"]);
    expect(() => move("b")).toThrow("already being sent");
    if (outcome === "accept") accept();
    else refuse(outcome === "miss" ? new TurnNotReadyError("ended") : new Error("File refused"));
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(now("b")).toEqual(receipt);
    expect(turns[1].input.text).toBe(outcome === "miss" ? "b" : "a");
    if (outcome === "fail") {
      expect(session().queuedMessages).toMatchObject([{ id: "b", error: "File refused" }, { id: "c" }]);
    }
    turns[1].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2].input.text).toBe(outcome === "miss" ? "a" : "c");
    turns[2].finish();
    if (outcome === "miss") {
      await vi.waitFor(() => expect(turns).toHaveLength(4));
      turns[3].finish();
    }
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    if (outcome === "fail") {
      expect(session().queueStatus).toBe("paused");
      expect(queue()).toEqual(["b"]);
      now("b", "retry");
      await vi.waitFor(() => expect(turns).toHaveLength(4));
      expect(turns[3].input.text).toBe("b");
    }
    expect(session().blocks.filter(block => block.id === "b")).toHaveLength(1);
    expect(queue()).toEqual([]);
  });

  it("does not let a steer overtake the original prompt during provider setup", async () => {
    const { engine, id: sessionId, provider, turns } = setup("codex", false, false);
    provider.steer = vi.fn(async () => {});
    for (const text of ["start", "later", "next"]) {
      engine.command({ type: "send", sessionId, text, commandId: text });
    }
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    engine.command({ type: "sendQueued", sessionId, messageId: "next", commandId: "now" });
    expect(provider.steer).not.toHaveBeenCalled();
    turns[0].input.onAccepted?.();
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toBe("next");
  });

  it.each(["unsupported", "slash", "plan", "build"])("runs %s next without attempting a steer", async kind => {
    const { now, queue, turns, send, steer, provider } = await runningQueue("later");
    if (kind === "unsupported") provider.steer = undefined;
    const prompt = kind === "slash" ? "  /review this" : "own turn";
    const intent = kind === "plan" || kind === "build" ? kind : undefined;
    send("next", prompt, intent);
    now("next");
    expect(queue()).toEqual(["next", "later"]);
    expect(steer).not.toHaveBeenCalled();
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input).toMatchObject({ text: prompt, intent });
  });

  it("holds a synchronous rejection in place until an explicit retry", async () => {
    const { now, session, queue, provider, turns } = await runningQueue("a", "b", "c");
    provider.steer = vi.fn().mockImplementationOnce(() => { throw new Error("Refused"); }).mockResolvedValue(undefined);
    now("b");
    await setImmediate();
    expect(session().queuedMessages).toMatchObject([{ id: "a" }, { id: "b", error: "Refused" }, { id: "c" }]);
    now("b", "retry");
    await setImmediate();
    expect(queue()).toEqual(["a", "c"]);
    expect(session().blocks.at(-1)).toMatchObject({ id: "b", role: "user", text: "b" });
    expect(turns).toHaveLength(1);
  });

  it.each(["stop", "failure", "close"])("retains answers across %s and never drains the remaining queue", async end => {
    const { engine, id, session, turns, now, provider, queue, accept } = await runningQueue("a", "b", "c");
    const second = pendingSteer();
    now("b");
    provider.steer = second.steer;
    now("c", "second");
    let done: Promise<void> | undefined;
    if (end === "failure") {
      turns[0].input.onTurnResult?.({ status: "failed", error: "Provider failed" });
      turns[0].finish();
    } else {
      done = end === "close" ? engine.close() : engine.stopSession(id);
    }
    await setImmediate();
    second.refuse(new TurnNotReadyError("Turn stopped"));
    await setImmediate();
    expect(queue()).toEqual(["c", "a", "b"]);
    expect(turns).toHaveLength(1);
    accept();
    await done;
    await vi.waitFor(() => expect(session().busy).toBe(false));
    expect(session().queueStatus).toBe("paused");
    expect(session().blocks.filter(block => block.id === "b")).toHaveLength(1);
    expect(queue()).toEqual(["c", "a"]);
    expect(turns).toHaveLength(1);
  });

  it.each(["delete", "retire", "retry"])("bounds the wait after a turn, then ignores answers after %s", async action => {
    const { engine, id, turns, now, move, accept, session, queue } = await runningQueue("a", "b");
    const retire = () => engine.command({
      type: "retire", sessionId: id, commandId: "retire",
      movedTo: { machine: "Other", machineId: "mac", sessionId: "other", at: 10 },
    });
    vi.useFakeTimers();
    try {
      now("a");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(session().queuedMessages?.[0].error).toBeUndefined();
      turns[0].finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(() => engine.deleteSession(id)).toThrow(/Stop/);
      expect(() => retire()).toThrow(/Stop/);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(session()).toMatchObject({
        busy: false, queueStatus: "paused", queuedMessages: [{ id: "a", error: expect.stringContaining("not confirmed") }, { id: "b" }],
      });
      expect(turns).toHaveLength(1);
      if (action === "delete") engine.deleteSession(id);
      if (action === "retire") {
        retire();
        expect(() => now("a", "after")).toThrow(/moved/);
        expect(() => move("b")).toThrow(/moved/);
        for (const type of ["editQueued", "removeQueued"]) {
          expect(() => engine.command({ type, commandId: type, sessionId: id, messageId: "a", text: "new" })).toThrow(/moved/);
        }
      }
      if (action === "retry") now("a", "retry");
      accept();
      await vi.advanceTimersByTimeAsync(0);
      if (action === "delete") {
        expect(engine.session(id)).toBeUndefined();
      } else {
        expect(queue()).toEqual(action === "retry" ? ["b"] : ["a", "b"]);
        expect(session().blocks.filter(block => block.id === "a")).toHaveLength(action === "retry" ? 1 : 0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers the exact unanswered row and its receipt after a crash, even past a clean retry", async () => {
    const { directory, store, provider, id, turns, now, accept, steer } = await runningQueue("a", "b");
    const receipt = now("a");
    // Copy only durable state, before either the turn or the steer answers.
    const path = join(directory, "restart.db");
    store.db.prepare("VACUUM INTO ?").run(path);
    accept();
    await setImmediate();
    const restored = new HostStore(path);
    const recovered = new HostEngine(restored, { codex: provider });
    cleanups.push(async () => { await recovered.close(); restored.close(); });
    expect(restored.session(id)).toMatchObject({
      status: "interrupted", session: { busy: false, queueStatus: "paused", queuedMessages: [
        { id: "a", error: expect.stringContaining("not confirmed") }, { id: "b" },
      ] },
    });
    expect(recovered.command({ type: "sendQueued", commandId: "now", sessionId: id, messageId: "a" })).toEqual(receipt);
    expect(steer).toHaveBeenCalledTimes(1);
    expect(turns).toHaveLength(1);
    recovered.command({ type: "send", sessionId: id, commandId: "continue", text: "continue" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[1].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2].input.text).toBe("b");
    turns[2].finish();
    await vi.waitFor(() => expect(restored.session(id).status).toBe("idle"));
    expect(restored.session(id).session.queuedMessages).toMatchObject([{ id: "a" }]);
    expect(turns).toHaveLength(3);
    turns[0].finish();
  });

  it("passes a worker's whole streamed answer across worker and lead steers exactly once", async () => {
    const { engine, id, turns, send, now, store, provider } = await runningQueue();
    provider.steer = vi.fn(async () => {});
    const worker = await engine.control.handle({
      namespace: "app", sessionId: id, action: "sessions.start", requestId: "worker",
      input: { prompt: "Check output" },
    }) as { id: string };
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[1].input.onEvent({ type: "message.delta", text: "Finished checks\nCheck: pa" });
    engine.command({ type: "send", sessionId: worker.id, commandId: "worker-row", text: "Any risks?" });
    engine.command({ type: "sendQueued", sessionId: worker.id, messageId: "worker-row", commandId: "worker-now" });
    await setImmediate();
    turns[1].input.onEvent({ type: "message.delta", text: "ssed\nRisks: flaky tests" });
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(worker.id).status).toBe("idle"));
    expect(store.session(id).session.blocks.at(-1)?.handback).toMatchObject({
      changed: "Finished checks", check: "passed", risks: "flaky tests",
    });
    expect(store.session(worker.id).session.blocks.slice(-2)).toMatchObject([
      { role: "assistant", text: "Finished checks\nCheck: passed\nRisks: flaky tests" },
      { role: "user", id: "worker-row" },
    ]);
    send("join");
    now("join");
    send("next");
    send("again");
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2].input.text).toContain("Finished checks");
    turns[2].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(4));
    expect(turns[3].input.text).not.toContain("<handbacks>");
  });

  it("keeps the unsent draft beside a message that did not come from the composer", async () => {
    const { engine, id, session, turns } = await runningQueue();
    turns[0].finish();
    await vi.waitFor(() => expect(session().busy).toBe(false));
    engine.command({ type: "draft", commandId: "draft", sessionId: id, text: "still writing" });
    const send = (commandId: string, keepDraft?: boolean) =>
      engine.command({ type: "send", commandId, sessionId: id, text: commandId, ...(keepDraft ? { keepDraft } : {}) });
    send("beside", true);
    expect(session().blocks.filter((block) => block.draft)).toMatchObject([{ text: "still writing" }]);
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[1].finish();
    await vi.waitFor(() => expect(session().busy).toBe(false));
    send("from the composer");
    expect(session().blocks.some((block) => block.draft)).toBe(false);
  });

  it("dispatches an idle selection once, propagating errors and preserving the paused rest and draft", async () => {
    const { engine, id, session, project, turns, now, queue } = await runningQueue("a", "b");
    await engine.stopSession(id);
    engine.command({ type: "draft", commandId: "draft", sessionId: id, text: "still writing" });
    await engine.withIdleProject(project.id, async () => {
      expect(() => now("b")).toThrow("branch switch");
      expect(queue()).toEqual(["a", "b"]);
    });
    const receipt = now("b");
    expect(now("b")).toEqual(receipt);
    expect(queue()).toEqual(["a"]);
    expect(session().queueStatus).toBe("paused");
    expect(session().blocks.slice(-2)).toMatchObject([{ draft: true }, { id: "b", text: "b" }]);
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[1].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2].input.text).toBe("a");
    expect(queue()).toEqual([]);
  });
});

describe("background Operator with an unreadable policy", () => {
  const refusal = /Could not read Operator policy: .*Claude Code, Codex or Antigravity/;

  function chats()
  {
    const { engine, project, policyPath, store, provider, id } = setup("claude");
    const outside = engine.command({
      type: "create", commandId: "outside", projectId: project.id,
      harness: "grok", model: "grok:grok-4.6", runtimeMode: "supervised",
    }).sessionId;
    writeFileSync(policyPath, "{");
    const call = (action: string, input: Record<string, unknown> = {}, sessionId = id) =>
      engine.control.handle({ namespace: "app", sessionId, action, input, requestId: crypto.randomUUID() });
    return { engine, store, provider, policyPath, call, outside };
  }

  it.each([undefined, " lead "])("refuses an inherited outside agent before creating a chat (role %s)", async (role) => {
    const { store, call, outside } = chats();
    const before = store.sessions();
    await expect(call("sessions.start", { prompt: "start", role }, outside)).rejects.toThrow(refusal);
    expect(store.sessions()).toEqual(before);
  });

  it("skips a higher-ranked outside agent for a role until the policy is readable again", async () => {
    const { engine, policyPath, call } = chats();
    engine.control.refreshAvailability(["grok", "antigravity"]);
    const start = () => call("sessions.start", { prompt: "build", role: "frontend", draft: true });
    await expect(start()).resolves.toMatchObject({ harness: "antigravity" });
    writeFileSync(policyPath, "{}");
    await expect(start()).resolves.toMatchObject({ harness: "grok" });
  });

  it("explains why a role with no allowed agent cannot create a draft", async () => {
    const { engine, store, call } = chats();
    engine.control.refreshAvailability(["grok"]);
    const before = store.sessions();
    await expect(call("sessions.start", { prompt: "build", role: "tests", draft: true })).rejects.toThrow(refusal);
    expect(store.sessions()).toEqual(before);
  });

  it.each(["sessions.send", "sessions.draft"])("refuses %s without changing an outside chat", async (action) => {
    const { store, provider, call, outside } = chats();
    const before = store.session(outside);
    await expect(call(action, { sessionId: outside, prompt: "private" })).rejects.toThrow(refusal);
    expect(store.session(outside)).toEqual(before);
    expect(provider.send).not.toHaveBeenCalled();
    expect(messageLog().some((entry) => entry.to.sessionId === outside)).toBe(false);
  });

  it("still lists and reads outside chats and permits management in the same project", async () => {
    const { call, outside } = chats();
    const target = { sessionId: outside };
    await expect(call("sessions.list")).resolves.toMatchObject({
      sessions: expect.arrayContaining([expect.objectContaining({ id: outside })]),
    });
    await expect(call("sessions.read", target)).resolves.toBeDefined();
    await expect(call("models.list")).resolves.toHaveProperty("harnesses");
    await expect(call("runs.report", { action: "start", id: "review", route: "codex" })).resolves.toHaveProperty("runs");
    await expect(call("sessions.stop", target)).resolves.toMatchObject({ stopped: true });
    await expect(call("sessions.archive", target)).resolves.toMatchObject({ archived: true });
  });

  it("keeps the same cross-project refusal when the dispatcher trims the target ID", async () => {
    const { engine, store, call } = chats();
    const cwd = join(store.directory, "other");
    mkdirSync(cwd);
    const projectId = store.addProject(cwd, "other").id;
    const { sessionId } = engine.command({
      type: "create", commandId: "other", projectId,
      harness: "claude", model: "claude:test", runtimeMode: "supervised",
    });
    const denied = await call("sessions.read", { sessionId }).catch((error: Error) => error);
    expect(denied).toBeInstanceOf(Error);
    await expect(call("sessions.read", { sessionId: ` ${sessionId} ` })).rejects.toEqual(denied);
  });
});

describe("headless session ownership", () => {
  it("blocks a client lead before sending its prompt to the provider or title helper", async () => {
    const { engine, project, policyPath, provider, store, id } = setup("grok", true);
    provider.generateTitle = vi.fn(async () => null);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Coordinate" });
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(store.session(id).session.blocks.at(-1)?.text).toMatch(/not allowed in a client project/);
    expect(provider.send).not.toHaveBeenCalled();
    expect(provider.generateTitle).not.toHaveBeenCalled();
    expect(engine.control.orchestrator.run(id)).toBeUndefined();
  });

  it("blocks an ordinary chat in a client project before the provider or title helper sees its prompt", async () => {
    const { engine, project, policyPath, provider, store, id } = setup("grok");
    provider.generateTitle = vi.fn(async () => null);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Read the plan" });
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(store.session(id).session.blocks.at(-1)?.text).toBe("Grok Build is not allowed in a client project. Use Claude Code, Codex or Antigravity here.");
    expect(provider.send).not.toHaveBeenCalled();
    expect(provider.generateTitle).not.toHaveBeenCalled();
  });

  it("refuses to create an ordinary outside chat in a client project", () => {
    const { directory, engine, project, policyPath, store } = setup();
    const before = store.sessions().length;
    const create = (harness: "grok" | "opencode" | "antigravity" | "claude" | "codex") => engine.command({
      type: "create", commandId: `create-${harness}`, projectId: project.id, harness, model: `${harness}:test`, runtimeMode: "supervised",
    });
    writeFileSync(policyPath, JSON.stringify({ projects: { [join(directory, "elsewhere")]: { client: true } } }));
    create("grok");
    writeFileSync(policyPath, JSON.stringify({ projects: { [project.cwd]: { client: true } } }));
    expect(() => create("opencode")).toThrow(/OpenCode is not allowed in a client project/);
    create("claude");
    create("codex");
    create("antigravity");
    expect(store.sessions()).toHaveLength(before + 4);
  });

  it("keeps a queued message out of an outside chat whose project became private mid-turn", async () => {
    const { engine, project, policyPath, provider, store, turns, id } = setup("grok");
    provider.steer = vi.fn(async () => {});
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Start" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    engine.command({ type: "send", commandId: "second", sessionId: id, text: "Client detail" });
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    expect(() => engine.command({ type: "sendQueued", commandId: "now", sessionId: id, messageId: "second" })).toThrow(/not allowed in a client project/);
    expect(provider.steer).not.toHaveBeenCalled();
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).session.blocks.at(-1)?.text).toMatch(/not allowed in a client project/));
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("walls a client's worktree opened as a project of its own", async () => {
    const { directory, engine, project, policyPath, provider, store, id } = setup("grok");
    const client = join(directory, "clients", "acme");
    const home = join(client, ".git", "worktrees", "fix");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "commondir"), "../..\n");
    writeFileSync(join(project.cwd, ".git"), `gitdir: ${home}\n`);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [join(directory, "clients")] }));
    const ask = async (commandId: string) => {
      engine.command({ type: "send", commandId, sessionId: id, text: "Read the plan" });
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      expect(store.session(id).session.blocks.at(-1)?.text).toMatch(/not allowed in a client project/);
      expect(provider.send).not.toHaveBeenCalled();
    };
    await ask("first");
    rmSync(client, { recursive: true });
    await ask("second");
  });

  it("walls a client's subfolder opened from a linked worktree, and a worktree link it cannot read", async () => {
    const { directory, engine, project, policyPath, provider, store, id } = setup("grok");
    const home = join(directory, "repo", ".git", "worktrees", "fix");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "commondir"), "../..\n");
    const link = join(directory, "copy", ".git");
    const part = join(directory, "copy", "acme");
    mkdirSync(part, { recursive: true });
    writeFileSync(link, `gitdir: ${home}\n`);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [join(directory, "repo", "acme")] }));
    const { control } = engine;
    expect(() => control.checkClientHarness("grok", part, part)).toThrow(/not allowed in a client project/);
    expect(() => control.checkClientHarness("grok", project.cwd, part)).toThrow(/not allowed in a client project/);
    expect(() => control.checkClientHarness("grok", join(directory, "copy"), join(directory, "copy"))).not.toThrow();
    control.checkClientHarness("claude", part, part);

    chmodSync(link, 0o000);
    try {
      expect(() => control.checkClientHarness("grok", part, part)).toThrow();
      control.checkClientHarness("claude", part, part);
    } finally {
      chmodSync(link, 0o600);
    }
    expect(provider.send).not.toHaveBeenCalled();
    expect(store.session(id).status).toBe("idle");
  });

  it("takes no answer to an outside chat whose project became private while it waited", async () => {
    const { engine, project, policyPath, provider, store, turns, id } = setup("grok");
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Start" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const { onEvent } = turns[0].input;
    onEvent({ type: "tool.started", callId: "cmd", title: "Run" });
    onEvent({ type: "approval.requested", callId: "cmd", requestId: 7, title: "Run" });
    onEvent({ type: "question.asked", requestId: 8, questions: [
      { id: "q", prompt: "Which client?", options: [], multiSelect: false, allowCustom: true },
    ] });
    const { runId } = store.session(id);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    expect(() => engine.command({ type: "approve", commandId: "allow", sessionId: id, runId, requestId: 7, decision: "allow" }))
      .toThrow(/not allowed in a client project/);
    expect(() => engine.command({ type: "answer", commandId: "tell", sessionId: id, runId, requestId: 8, reply: { kind: "answered", answers: { q: ["Acme"] } } }))
      .toThrow(/not allowed in a client project/);
    expect(provider.approve).not.toHaveBeenCalled();
    expect(provider.answer).not.toHaveBeenCalled();

    engine.command({ type: "answer", commandId: "skip", sessionId: id, runId, requestId: 8, reply: { kind: "skipped" } });
    engine.command({ type: "approve", commandId: "deny", sessionId: id, runId, requestId: 7, decision: "deny" });
    expect(provider.answer).toHaveBeenCalledWith(id, 8, { kind: "skipped" });
    expect(provider.approve).toHaveBeenCalledWith(id, 7, "deny");
  });

  it("sends no diff to an outside reviewer once the project is a client's", async () => {
    const { directory, engine, project, policyPath, id } = setup("codex", true);
    await engine.control.beforeTurn(id, "Coordinate");
    const run = engine.control.orchestrator.run(id)!;
    const host = new EngineOrchestrationHost(engine, engine.control);
    const prompt = vi.spyOn(engine, "runTextPrompt").mockResolvedValue("No findings.");
    const review = (task = {}) => host.runReview(run, task as never, { harness: "grok", model: "grok:test" }, "The diff", new AbortController().signal);
    expect(await review()).toBe("No findings.");
    // The worker's own checkout can be the private one.
    const checkoutCwd = join(directory, "worker");
    mkdirSync(checkoutCwd);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [checkoutCwd] }));
    await expect(review({ workspace: { checkoutCwd } })).rejects.toThrow(/not allowed in a client project/);
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    await expect(review()).rejects.toThrow(/not allowed in a client project/);
    expect(prompt).toHaveBeenCalledOnce();
  });

  it.each(["claude", "antigravity"] as const)("still runs %s in a client project when the policy file is broken", async (harness) => {
    const { engine, policyPath, provider, store, id } = setup(harness);
    writeFileSync(policyPath, "{ not json");
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Hello" });
    await vi.waitFor(() => expect(provider.send).toHaveBeenCalledTimes(1));
    expect(store.session(id).status).toBe("running");
  });

  it("refuses an outside agent everywhere while the policy file is broken", async () => {
    const { engine, policyPath, provider, store, id } = setup("grok");
    writeFileSync(policyPath, "{ not json");
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Hello" });
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(provider.send).not.toHaveBeenCalled();
    expect(store.session(id).session.blocks.at(-1)?.role).toBe("system");
  });

  it("rechecks an active lead when its project becomes restricted", async () => {
    const { engine, project, policyPath, id } = setup("grok", true);
    await engine.control.beforeTurn(id, "Coordinate");
    writeFileSync(policyPath, JSON.stringify({ clientFolders: [project.cwd] }));
    await expect(engine.control.beforeTurn(id, "Continue")).rejects.toThrow(/not allowed in a client project/);
  });

  it("excludes explicit Grok delegation from a client lead's installed providers", async () => {
    const { engine, project, policyPath, id } = setup("codex", true);
    writeFileSync(policyPath, JSON.stringify({ projects: { [project.cwd]: { client: true } } }));
    await engine.control.beforeTurn(id, "Coordinate");
    const run = engine.control.orchestrator.run(id)!;
    expect([...run.allowedHarnesses!].sort()).toEqual(["antigravity", "claude", "codex"]);
    await expect(engine.control.handle({
      namespace: "control", sessionId: id, action: "delegate", requestId: "delegate",
      input: { harness: "grok", title: "Work", prompt: "Work", files: ["."] },
    })).rejects.toThrow(/not allowed/);
    expect(engine.control.orchestrator.run(id)!.tasks).toHaveLength(0);
  });

  it("uses the parent project's client and verification rules in a linked checkout", async () => {
    const { engine, store, project, policyPath, id } = setup("codex", true);
    const checkout = join(project.cwd, "linked");
    mkdirSync(checkout);
    const value = store.session(id);
    store.save({
      ...value, revision: value.revision + 1,
      session: { ...value.session, cwd: checkout, worktreeCwd: checkout },
      orchestrate: { allowedHarnesses: ["codex", "grok"] },
    }, { type: "session.test" });
    writeFileSync(policyPath, JSON.stringify({ projects: { [project.cwd]: { client: true, verifyCommand: "verify" } } }));
    await engine.control.beforeTurn(id, "Coordinate");
    const run = engine.control.orchestrator.run(id)!;
    const host = new EngineOrchestrationHost(engine, engine.control);
    expect(run.workspace).toMatchObject({ projectCwd: project.cwd, checkoutCwd: checkout, kind: "worktree" });
    expect(run.allowedHarnesses).toEqual(["codex"]);
    expect(host.modelRoles(run).availability.client).toBe(true);
    expect(await host.verifyCommand(run)).toBe("verify");
    expect(engine.session(id)!.session.cwd).toBe(checkout);
  });

  it.each([true, false])("grants Codex loopback access only for an active lead (lead=%s)", async (lead) => {
    const { engine, turns, id } = setup("codex", lead);
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input.controlsAgents === true).toBe(lead);
    turns[0].finish();
  });

  it("preserves the owner's draft across immediate and queued Operator sends", async () => {
    const { engine, store, project, turns, id } = setup();
    const source = engine.command({
      type: "create", commandId: "source", projectId: project.id, harness: "codex",
      model: "codex:test", runtimeMode: "supervised",
    }).sessionId;
    engine.command({ type: "draft", commandId: "draft", sessionId: id, text: "Later" });
    const draft = store.session(id).session.blocks[0];
    for (const prompt of ["First", "Second"]) {
      await engine.control.handle({
        namespace: "app", sessionId: source, action: "sessions.send", requestId: prompt,
        input: { sessionId: id, prompt },
      });
    }
    for (const index of [0, 1]) {
      await vi.waitFor(() => expect(turns).toHaveLength(index + 1));
      expect(store.session(id).session.blocks).toContainEqual(draft);
      turns[index].finish();
    }
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(store.session(id).session.blocks).toContainEqual(draft);
  });

  it.each([
    { draft: false, compact: false },
    { draft: true, compact: false },
    { draft: false, compact: true },
  ])("keeps launch metadata and reports the worker's result once (draft=$draft, compact=$compact)", async ({ draft, compact }) => {
    const { engine, store, turns, provider, id } = setup("claude");
    const brief = { goal: "Check output", check: "unit tests" };
    const call = {
      namespace: "app" as const, sessionId: id, action: "sessions.start", requestId: "start",
      input: { title: "Check output", prompt: "Review", draft, brief },
    };
    const result = await engine.control.handle(call) as { id: string; handback: boolean };
    expect(result.handback).toBe(true);
    expect(store.session(result.id).session).toMatchObject({ title: "Check output", startedBy: id, brief });
    if (draft) {
      expect(turns).toHaveLength(0);
      const block = store.session(result.id).session.blocks[0];
      engine.command({ type: "send", commandId: "draft-send", sessionId: result.id, draftBlockId: block.id, text: block.text });
    }
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "message.delta", text: "Looks good\nCheck: passed" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(result.id).status).toBe("idle"));
    expect(await engine.control.handle(call)).toEqual(result);
    expect(store.session(id).session.blocks).toMatchObject([{
      handback: { workerId: result.id, title: "Check output", check: "passed", checkName: "unit tests", outcome: "done" },
    }]);
    if (compact) {
      provider.compact = vi.fn(async () => {});
      engine.command({ type: "compact", commandId: "compact", sessionId: id });
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      expect(provider.compact).toHaveBeenCalledOnce();
    }
    engine.command({ type: "send", sessionId: id, commandId: "continue", text: "Continue" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toContain(result.id);
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    engine.command({ type: "send", sessionId: id, commandId: "next", text: "Next" });
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2].input.text).toBe("Next");
    turns[2].finish();
  });

  it("deduplicates launch retries but rejects a changed title or lead role", async () => {
    const { engine, id } = setup("claude");
    const call = {
      namespace: "app" as const, sessionId: id, action: "sessions.start", requestId: "launch",
      input: { prompt: "Review", draft: true, title: "Check output", role: "lead" },
    };
    const first = await engine.control.handle(call);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1_000);
    try {
      expect(await engine.control.handle(call)).toEqual(first);
      for (const change of [{ title: "Other" }, { role: "worker" }]) {
        await expect(engine.control.handle({ ...call, input: { ...call.input, ...change } }))
          .rejects.toThrow("different payload");
      }
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps a busy lead's streamed response and the worker's handback", async () => {
    const { engine, store, turns, id } = setup("claude");
    engine.command({ type: "send", commandId: "lead", sessionId: id, text: "Coordinate" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const worker = await engine.control.handle({
      namespace: "app", sessionId: id, action: "sessions.start", requestId: "worker",
      input: { prompt: "Check output" },
    }) as { id: string };
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[0].input.onEvent({ type: "message.delta", text: "Still " });
    turns[1].input.onTurnResult?.({ status: "failed", error: "Worker failed" });
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(worker.id).status).toBe("idle"));
    turns[0].input.onEvent({ type: "message.delta", text: "working" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(store.session(id).session.blocks).toMatchObject([
      { role: "user" }, { role: "assistant", text: "Still working" },
      { handback: { workerId: worker.id, outcome: "failed" } },
    ]);
  });

  it.each(["launch", "report"])("withholds a handback if the worker project is walled off after %s", async (stage) => {
    const { engine, store, turns, id, directory, policyPath } = setup("claude");
    const target = join(directory, "target");
    const alias = join(directory, "alias");
    mkdirSync(target);
    symlinkSync(target, alias, "dir");
    store.addProject(target, "target");
    const worker = await engine.control.handle({
      namespace: "app", sessionId: id, action: "sessions.start", requestId: "worker",
      input: { project: target, prompt: "Check output" },
    }) as { id: string };
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const restrict = () => writeFileSync(policyPath, JSON.stringify({ projects: { [alias]: { operator: false } } }));
    if (stage === "launch") restrict();
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(worker.id).status).toBe("idle"));
    expect(store.session(id).session.blocks).toHaveLength(stage === "launch" ? 0 : 1);
    if (stage === "report") restrict();
    engine.command({ type: "send", sessionId: id, commandId: "continue", text: "Continue" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.text).toBe("Continue");
    turns[1].finish();
  });

  it.each(["send", "compact"] as const)("clears the old draft when a normal %s starts", async (type) => {
    const { engine, store, turns, provider, id } = setup();
    provider.compact = (input) => provider.send({ ...input, text: "/compact" });
    engine.command({ type: "draft", commandId: "draft", sessionId: id, text: "Later" });
    engine.command({ type, commandId: "next", sessionId: id, text: "New work" });
    expect(store.session(id).session.blocks.some((block) => block.draft)).toBe(false);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].finish();
  });

  it("tags the note a failed or stopped turn leaves, so a CLI wait can fail on it", async () => {
    const failed = setup();
    failed.engine.command({ type: "send", commandId: "fail", sessionId: failed.id, text: "Work" });
    await vi.waitFor(() => expect(failed.turns).toHaveLength(1));
    failed.turns[0].input.onEvent({ type: "session.error", message: "Provider exited" });
    failed.turns[0].finish();
    await vi.waitFor(() => expect(failed.store.session(failed.id).status).toBe("idle"));
    const notes = failed.store.session(failed.id).session.blocks.filter((block) => block.role === "system");
    expect(notes.map((block) => block.notice)).toEqual(["error"]);

    const stopped = setup();
    stopped.engine.command({ type: "send", commandId: "stop", sessionId: stopped.id, text: "Work" });
    await vi.waitFor(() => expect(stopped.turns).toHaveLength(1));
    stopped.engine.command({
      type: "cancel", commandId: "c", sessionId: stopped.id,
      runId: stopped.store.session(stopped.id).runId!,
    });
    await vi.waitFor(() => expect(stopped.store.session(stopped.id).status).toBe("idle"));
    const note = stopped.store.session(stopped.id).session.blocks.find((block) => block.role === "system");
    expect(note).toMatchObject({ text: "Stopped by you.", notice: "interrupt" });
  });

  it("contains a persistence failure while requesting approval", async () => {
    const { engine, store, turns, provider, id } = setup();
    engine.command({ type: "send", commandId: "approval-failure", sessionId: id, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "save").mockImplementationOnce(() => { throw new Error("disk full"); });
    try {
      expect(() => turns[0].input.onEvent({ type: "approval.requested", requestId: 1, title: "Run?" })).not.toThrow();
      await vi.waitFor(() => expect(provider.stop).toHaveBeenCalled());
      await vi.waitFor(() => expect(store.session(id).status).toBe("interrupted"));
    } finally { log.mockRestore(); }
  });

  it("changes the list for a new approval, not for a running chat's growing text", async () => {
    const { engine, store, turns, id } = setup();
    engine.command({ type: "send", commandId: "go", sessionId: id, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "message.delta", text: "One" });
    await vi.waitFor(() => expect(store.session(id).session.blocks.at(-1)?.text).toBe("One"));
    const { listRevision } = engine.listPosition();
    turns[0].input.onEvent({ type: "message.delta", text: " two" });
    await vi.waitFor(() => expect(store.session(id).session.blocks.at(-1)?.text).toBe("One two"));
    expect(store.recentSummaries(1)[0].line).toBe("One two");
    expect(engine.listPosition().listRevision).toBe(listRevision);
    turns[0].input.onEvent({ type: "approval.requested", requestId: 1, title: "Run?" });
    await vi.waitFor(() => expect(engine.listPosition().listRevision).toBeGreaterThan(listRevision));
    turns[0].finish();
  });

  it("stores a remote draft with an uploaded file, then sends it in plan mode", async () => {
    const { engine, store, turns, id } = setup();
    const fileId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    expect(
      writeAttachmentChunk(store, {
        id: fileId,
        offset: 0,
        size: 5,
        data: Buffer.from("hello").toString("base64"),
      }),
    ).toEqual({ offset: 5 });
    const attachment = {
      id: fileId,
      name: "notes.txt",
      mimeType: "text/plain",
      kind: "file" as const,
      size: 5,
    };
    engine.command({
      type: "draft",
      commandId: "draft-1",
      sessionId: id,
      text: "Plan this",
      attachments: [attachment],
    });
    expect(store.session(id).session.blocks[0]).toMatchObject({
      draft: true,
      attachments: [{ name: "notes.txt" }],
    });
    expect(store.summaries(store.session(id).projectId)[0].draft).toBe(true);
    engine.command({
      type: "send",
      commandId: "send-draft",
      sessionId: id,
      text: "Plan this",
      intent: "plan",
      draftBlockId: "draft-1",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input).toMatchObject({
      intent: "plan",
      attachments: [{ name: "notes.txt", size: 5 }],
    });
    expect(turns[0].input.attachments?.[0].path).toContain(fileId);
    expect(store.summaries(store.session(id).projectId)[0].draft).toBe(false);
    turns[0].finish();
  });

  it("passes an uploaded image to the host provider on an attachment-only turn", async () => {
    const { engine, store, turns, id } = setup("claude");
    const fileId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const image = Buffer.from("image-bytes");
    writeAttachmentChunk(store, {
      id: fileId,
      offset: 0,
      size: image.length,
      data: image.toString("base64"),
    });
    engine.command({
      type: "send",
      commandId: "image-turn",
      sessionId: id,
      text: "",
      attachments: [
        {
          id: fileId,
          name: "shot.png",
          mimeType: "image/png",
          kind: "image",
          size: image.length,
        },
      ],
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input.attachments?.[0]).toMatchObject({
      name: "shot.png",
      data: image.toString("base64"),
    });
    expect(readAttachmentChunk(store, { sessionId: id, id: fileId, offset: 0 })).toEqual({
      offset: image.length, size: image.length, data: image.toString("base64"),
    });
    const other = engine.command({ type: "create", commandId: "other-session", projectId: store.session(id).projectId,
      harness: "claude", model: "claude:test", runtimeMode: "supervised" });
    expect(() => readAttachmentChunk(store, { sessionId: other.sessionId, id: fileId, offset: 0 })).toThrow();
    turns[0].finish();
  });

  it("reads a PDF by attachment id and an agent picture by block id only in their chat", async () => {
    const { engine, store, turns, directory, id: sessionId } = setup();
    const pdf = { id: crypto.randomUUID(), name: "plan.pdf", mimeType: "application/pdf", kind: "file" as const, size: 3 };
    const image = { name: "drawing.png", mimeType: "image/png", size: 3 };
    writeAttachmentChunk(store, { id: pdf.id, offset: 0, size: 3, data: "cGRm" });
    engine.command({ type: "send", commandId: "user", sessionId, text: "Draw this", attachments: [pdf] });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const path = join(directory, image.name);
    writeFileSync(path, "png");
    turns[0].input.onEvent({ type: "image.generated", itemId: "sketch", path, ...image, alt: "Sketch" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    const { session, projectId } = store.session(sessionId);
    const pictureId = session.blocks.find(block => block.role === "image")!.id;
    const other = engine.command({ type: "create", commandId: "other", projectId,
      harness: "codex", model: "codex:test", runtimeMode: "supervised" });
    for (const [id, data] of [[pdf.id, "cGRm"], [pictureId, "cG5n"]]) {
      expect(readAttachmentChunk(store, { sessionId, id, offset: 0, path: "/wrong" })).toEqual({ data, offset: 3, size: 3 });
      expect(() => readAttachmentChunk(store, { sessionId: other.sessionId, id, offset: 0 })).toThrow("Attachment not found");
    }
    expect(sentFile(session, pictureId)).toEqual({ ...image, id: pictureId, kind: "image" });
    expect(() => readAttachmentChunk(store, { sessionId, id: pictureId, offset: 0 }, session)).toThrow("incomplete");
    for (const id of [path, "user", crypto.randomUUID()]) {
      expect(() => readAttachmentChunk(store, { sessionId, id, offset: 0 })).toThrow("Attachment not found");
    }
  });

  it("removes a remote draft without starting the provider", () => {
    const { engine, store, provider, id } = setup();
    engine.command({
      type: "draft",
      commandId: "draft-2",
      sessionId: id,
      text: "Later",
    });
    engine.command({
      type: "removeDraft",
      commandId: "remove-2",
      sessionId: id,
      draftBlockId: "draft-2",
    });
    expect(store.session(id).session.blocks).toEqual([]);
    expect(provider.send).not.toHaveBeenCalled();
  });

  it("marks a reviewed host plan as built after its build turn", async () => {
    const { engine, store, turns, id } = setup();
    engine.command({
      type: "send",
      commandId: "plan-turn",
      sessionId: id,
      text: "Plan this",
      intent: "plan",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "plan", text: "# Steps\n\n1. Change code" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    const plan = store
      .session(id)
      .session.blocks.find((block) => block.role === "plan")!;
    engine.command({
      type: "send",
      commandId: "build-turn",
      sessionId: id,
      text: `Build the approved plan:\n\n${plan.text}`,
      intent: "build",
      planBlockId: plan.id,
    });
    expect(
      store.session(id).session.blocks.find((block) => block.id === plan.id)
        ?.plan?.status,
    ).toBe("building");
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(
      store.session(id).session.blocks.find((block) => block.id === plan.id)
        ?.plan?.status,
    ).toBe("built");
  });

  it("keeps a manually renamed title when first-turn generation finishes later", async () => {
    const { engine, store, provider, turns, id } = setup();
    let finishTitle: (title: {
      title: string;
      workItem: null;
    }) => void = () => {};
    provider.generateTitle = vi.fn(
      () =>
        new Promise((resolve) => {
          finishTitle = resolve;
        }),
    );
    engine.command({
      type: "send",
      commandId: "name-first-turn",
      sessionId: id,
      text: "Fix remote project titles",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    engine.updateSession(id, { title: "codex · My own title" });
    finishTitle({ title: "Generated title", workItem: null });
    await vi.waitFor(() =>
      expect(provider.generateTitle).toHaveBeenCalledTimes(1),
    );
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(store.session(id).session.title).toBe("codex · My own title");
  });

  it("uses one creation timestamp and advances only updatedAt on later commands", () => {
    let now = 1_700_000_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now++);
    try {
      const { engine, store, project, id } = setup();
      const initial = store.session(id);
      const timestamps = {
        createdAt: initial.createdAt,
        updatedAt: initial.createdAt,
        revision: 1,
      };
      expect(initial).toMatchObject(timestamps);
      expect(store.sessions(project.id)[0]).toMatchObject(timestamps);
      expect(store.summaries(project.id)[0]).toMatchObject(timestamps);

      now = initial.updatedAt + 1_000;
      engine.command({
        type: "configure",
        commandId: "configure-timestamps",
        sessionId: id,
        model: "codex:updated",
        modelSettings: {},
        runtimeMode: "supervised",
      });
      const updatedTimestamps = {
        createdAt: initial.createdAt,
        updatedAt: initial.updatedAt + 1_000,
        revision: 2,
      };
      expect(store.session(id)).toMatchObject(updatedTimestamps);
      expect(store.sessions(project.id)[0]).toMatchObject(updatedTimestamps);
      expect(store.summaries(project.id)[0]).toMatchObject(updatedTimestamps);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps remote card changes in host history and removes deleted sessions", () => {
    const { store, project, id } = setup();
    const initial = store.summaries(project.id)[0];
    expect(initial.model).toBe("codex:test");
    expect(initial.createdAt).toBe(initial.updatedAt);

    store.save(
      {
        ...store.session(id),
        revision: initial.revision + 1,
        updatedAt: initial.updatedAt + 1_000,
      },
      { type: "session.test" },
    );
    expect(store.summaries(project.id)[0]).toMatchObject({
      createdAt: initial.createdAt,
      updatedAt: initial.updatedAt + 1_000,
    });

    const updated = store.updateSession(id, {
      title: "Codex · Renamed",
      pinned: true,
      archived: true,
      linkedWorkItem: {
        kind: "issue",
        repo: "example/repo",
        number: 42,
        url: "https://github.com/example/repo/issues/42",
      },
    });
    expect(updated).toMatchObject({
      title: "Codex · Renamed",
      pinned: true,
      archived: true,
      model: "codex:test",
      linkedWorkItem: { number: 42 },
    });
    expect(store.summaries(project.id)[0]).toMatchObject({
      title: updated.title,
      pinned: true,
      archived: true,
      revision: updated.revision,
    });
    expect(store.sync(id, initial.revision)).toMatchObject({ kind: "delta" });
    store.updateSession(id, { linkedWorkItem: null });
    expect(store.summaries(project.id)[0].linkedWorkItem).toBeUndefined();

    store.deleteSession(id);
    expect(store.summaries(project.id)).toEqual([]);
    expect(() => store.session(id)).toThrow("Session not found");
  });

  it("includes the harness ID in remote summaries, including older cached rows", () => {
    const { store, project, id } = setup();
    const current = store.session(id);
    store.save(
      {
        ...current,
        revision: current.revision + 1,
        session: { ...current.session, providerSessionId: "harness-session" },
      },
      { type: "session.test" },
    );
    expect(store.summaries(project.id)[0].providerSessionId).toBe(
      "harness-session",
    );

    const legacySummary = { ...store.summaries(project.id)[0] };
    delete legacySummary.providerSessionId;
    store.db.prepare("UPDATE sessions SET summary=? WHERE id=?").run(
      JSON.stringify(legacySummary),
      id,
    );
    expect(store.summaries(project.id)[0].providerSessionId).toBe(
      "harness-session",
    );
    const repaired = store.db
      .prepare("SELECT summary FROM sessions WHERE id=?")
      .get(id)!;
    expect(JSON.parse(String(repaired.summary)).providerSessionId).toBe(
      "harness-session",
    );
  });

  it("keeps a legacy session's last known timestamp when adding creation time", () => {
    const { directory, store, project, id } = setup();
    const legacy = { ...store.session(id) };
    delete legacy.createdAt;
    store.db.prepare("UPDATE sessions SET snapshot=? WHERE id=?").run(
      JSON.stringify(legacy),
      id,
    );

    const reopened = new HostStore(join(directory, "host.db"));
    cleanups.push(() => reopened.close());
    const original = reopened.session(id);
    reopened.save(
      {
        ...original,
        revision: original.revision + 1,
        updatedAt: original.updatedAt + 1_000,
      },
      { type: "session.test" },
    );
    expect(reopened.summaries(project.id)[0]).toMatchObject({
      createdAt: original.updatedAt,
      updatedAt: original.updatedAt + 1_000,
    });
  });

  it("preserves the transaction error and invalidates cached state if rollback fails", () => {
    const { store, id } = setup();
    const cached = store.session(id);
    store.db.prepare("UPDATE sessions SET snapshot=? WHERE id=?").run(
      JSON.stringify({
        ...cached,
        session: { ...cached.session, title: "Updated" },
      }),
      id,
    );
    const exec = store.db.exec.bind(store.db);
    const rollback = vi.spyOn(store.db, "exec").mockImplementation((sql) => {
      if (sql === "ROLLBACK") throw new Error("rollback failed");
      return exec(sql);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("transaction failed");
    try {
      expect(() =>
        store.transaction(() => {
          throw original;
        }),
      ).toThrow(original);
      expect(store.session(id).session.title).toBe("Updated");
    } finally {
      rollback.mockRestore();
      log.mockRestore();
      store.db.exec("ROLLBACK");
    }
  });
  it("holds up only the chats in the checkout that a git step changes", async () => {
    const { engine, project, store, id, turns } = setup();
    const checkout = mkdtempSync(join(tmpdir(), "monocode-checkout-"));
    const value = store.session(id);
    store.save({
      ...value, revision: value.revision + 1, session: { ...value.session, cwd: checkout, worktreeCwd: checkout },
    }, { type: "session.test" });
    const send = (commandId: string) => engine.command({ type: "send", commandId, sessionId: id, text: "Work" });
    let finish = () => {};
    const step = () => new Promise<void>((resolve) => { finish = resolve; });

    const own = engine.withIdleProject(project.id, step, checkout);
    expect(() => send("own")).toThrow("branch switch");
    await expect(engine.withIdleProject(project.id, async () => {}, checkout)).rejects.toThrow("already in progress");
    await engine.withIdleProject(project.id, async () => {}, project.cwd);
    finish();
    await own;

    const other = engine.withIdleProject(project.id, step, project.cwd);
    send("other");
    finish();
    await other;
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    // It runs in its own copy, so the project's folder can still be committed.
    await engine.withIdleProject(project.id, async () => {}, project.cwd);
    await expect(engine.withIdleProject(project.id, async () => {}, checkout)).rejects.toThrow("running host sessions");
  });
  it("keeps the checkout idle while a branch switch is in progress", async () => {
    const { engine, project, id, turns } = setup();
    let finishSwitch = () => {};
    const switching = engine.withIdleProject(
      project.id,
      () =>
        new Promise<void>((resolve) => {
          finishSwitch = resolve;
        }),
    );
    expect(() =>
      engine.command({
        type: "send",
        commandId: "during-switch",
        sessionId: id,
        text: "Work",
      }),
    ).toThrow("branch switch");
    expect(() =>
      engine.command({
        type: "create",
        commandId: "new-during-switch",
        projectId: project.id,
        harness: "codex",
        model: "codex:test",
        runtimeMode: "supervised",
      }),
    ).toThrow("branch switch");
    finishSwitch();
    await switching;
    engine.command({
      type: "send",
      commandId: "after-switch",
      sessionId: id,
      text: "Work",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].finish();
  });

  it("runs provider context compaction once and persists its transcript marker", async () => {
    const { engine, store, provider, id } = setup();
    let finishCompact = () => {};
    provider.compact = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCompact = resolve;
        }),
    );
    const command = { type: "compact", commandId: "compact", sessionId: id };
    const receipt = engine.command(command);
    expect(engine.command(command)).toEqual(receipt);
    await vi.waitFor(() => expect(provider.compact).toHaveBeenCalledTimes(1));
    expect(store.session(id).session.blocks).toContainEqual(
      expect.objectContaining({ text: "/compact" }),
    );
    finishCompact();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
  });

  it("persists model and permission changes for the next turn and rejects changes mid-turn", async () => {
    const { engine, store, turns, id } = setup();
    const change = {
      type: "configure",
      commandId: "settings",
      sessionId: id,
      model: "codex:new",
      modelSettings: { reasoningEffort: "high" },
      runtimeMode: "full-access",
    };
    const receipt = engine.command(change);
    expect(engine.command(change)).toEqual(receipt);
    expect(store.session(id).session).toMatchObject({
      model: "codex:new",
      modelSettings: { reasoningEffort: "high" },
      runtimeMode: "full-access",
    });
    engine.command({
      type: "send",
      commandId: "turn",
      sessionId: id,
      text: "Continue",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input).toMatchObject({
      model: "codex:new",
      modelSettings: { reasoningEffort: "high" },
      runtimeMode: "full-access",
    });
    expect(() => engine.command({ ...change, commandId: "later" })).toThrow(
      "current turn",
    );
    turns[0].finish();
  });
  it("keeps working with no client, persists output, and deduplicates a lost acknowledgement", async () => {
    const { engine, store, turns, provider, id } = setup();
    const command = {
      type: "send",
      commandId: "send-once",
      sessionId: id,
      text: "Do the work",
    };
    const receipt = engine.command(command);
    expect(engine.command(command)).toEqual(receipt);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(provider.send).toHaveBeenCalledTimes(1);
    const before = store.session(id).revision;
    turns[0].input.onEvent({
      type: "session.providerBound",
      providerSessionId: "provider-thread",
    });
    turns[0].input.onEvent({
      type: "message.delta",
      text: "still working while disconnected",
    });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    expect(
      store
        .session(id)
        .session.blocks.some((block) => block.text.includes("still working")),
    ).toBe(true);
    expect(store.events(id, before).events?.length).toBeGreaterThan(1);
    expect(engine.command(command)).toEqual(receipt);
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(provider.bind).toHaveBeenCalledWith(
      id,
      "provider-thread",
      expect.any(String),
      "default",
    );
    expect(() =>
      engine.command({ ...command, text: "Changed payload" }),
    ).toThrow("different payload");
  });

  it.each(["codex", "claude"] as const)(
    "keeps %s turn timing and model provenance after settlement and reconnect",
    async (harness) => {
      const { engine, store, turns, id } = setup(harness);
      engine.command({
        type: "send",
        commandId: "first-turn",
        sessionId: id,
        text: "Inspect the project",
      });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      const running = store.session(id);
      expect(running.session.blocks[0]).toMatchObject({
        id: "first-turn",
        startedAt: expect.any(Number),
        turnModel: { harness, id: `${harness}:test` },
      });
      turns[0].input.onEvent({ type: "message.delta", text: "Found it" });
      turns[0].finish();
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));

      const reconnected = store.sync(id);
      expect(reconnected.kind).toBe("snapshot");
      if (reconnected.kind !== "snapshot") return;
      expect(reconnected.value.session.blocks[0]).toMatchObject({
        id: "first-turn",
        startedAt: expect.any(Number),
        durationMs: expect.any(Number),
        turnModel: { harness, id: `${harness}:test` },
      });
      expect(
        reconnected.value.session.blocks[0].durationMs,
      ).toBeGreaterThanOrEqual(0);
      expect(reconnected.value.session.blocks[1].text).toBe("Found it");

      const delta = store.sync(id, running.revision);
      expect(delta.kind).toBe("delta");
      if (delta.kind === "delta")
        expect(
          delta.blocks.some(
            (block) => block.id === "first-turn" && block.durationMs != null,
          ),
        ).toBe(true);
    },
  );

  it("accumulates usageTotals with costTurns 0 for a Codex-like token-only turn", async () => {
    const { engine, store, turns, id } = setup("codex");
    engine.command({
      type: "send",
      commandId: "codex-usage-turn",
      sessionId: id,
      text: "Check totals",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "message.delta", text: "Checked" });
    turns[0].input.onEvent({
      type: "turn.metrics",
      inputTokens: 140,
      outputTokens: 20,
      cacheReadTokens: 40,
      cacheWriteTokens: 10, final: true,
    });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));

    const persisted = store.session(id).session;
    expect(persisted.usageTotals).toEqual({
      turns: 1,
      costTurns: 0,
      inputTokens: 140,
      outputTokens: 20,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      costUsd: 0,
    });
    expect(persisted.usageTotals!.inputTokens).toBeGreaterThan(0);
  });

  it("rejects client command ids in the internal queued-send namespace", () => {
    const { engine, id } = setup();
    expect(() =>
      engine.command({ type: "send", commandId: "queued-send:abc", sessionId: id, text: "Hi" }),
    ).toThrow("reserved");
  });

  it("sends a queued attachment-only follow-up with a long command id", async () => {
    const { engine, store, turns, id } = setup();
    const fileId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    writeAttachmentChunk(store, {
      id: fileId,
      offset: 0,
      size: 5,
      data: Buffer.from("hello").toString("base64"),
    });
    const attachment = { id: fileId, name: "notes.txt", mimeType: "text/plain", kind: "file" as const, size: 5 };
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Work" });
    const longId = "q".repeat(128);
    engine.command({ type: "send", commandId: longId, sessionId: id, text: "", attachments: [attachment] });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].finish();
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(store.session(id).session.queuedMessages ?? []).toEqual([]);
    const user = store.session(id).session.blocks.filter((block) => block.role === "user").at(-1);
    expect(user).toMatchObject({ id: longId, attachments: [{ id: fileId, name: "notes.txt" }] });
  });

  it("queues a follow-up while running and accepts only one approval decision for a run", async () => {
    const { engine, store, turns, provider, id } = setup();
    engine.command({
      type: "send",
      commandId: "send",
      sessionId: id,
      text: "Work",
    });
    engine.command({
      type: "send",
      commandId: "other-send",
      sessionId: id,
      text: "More work",
    });
    expect(store.session(id).session.queuedMessages).toMatchObject([
      { id: "other-send", text: "More work" },
    ]);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({
      type: "approval.requested",
      requestId: 7,
      title: "Run a command?",
    });
    const runId = store.session(id).runId!;
    const approval = {
      type: "approve",
      commandId: "approval-1",
      sessionId: id,
      runId,
      requestId: 7,
      decision: "allow",
    };
    expect(() => engine.command({ ...approval, runId: "stale" })).toThrow(
      "finished or replaced",
    );
    engine.command(approval);
    engine.command(approval);
    expect(() =>
      engine.command({
        ...approval,
        commandId: "approval-2",
        decision: "deny",
      }),
    ).toThrow("already resolved");
    expect(provider.approve).toHaveBeenCalledTimes(1);
    expect(provider.approve).toHaveBeenCalledWith(id, 7, "allow");
  });

  it("stores pending questions and rejects a second device's stale answer", async () => {
    const { engine, store, turns, provider, id } = setup();
    engine.command({
      type: "send",
      commandId: "send",
      sessionId: id,
      text: "Work",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({
      type: "question.asked",
      requestId: 3,
      questions: [
        {
          id: "q1",
          prompt: "Choose",
          multiSelect: false,
          allowCustom: false,
          options: [{ id: "yes", label: "Yes" }],
        },
      ],
    });
    const reply = {
      type: "answer",
      commandId: "answer",
      sessionId: id,
      runId: store.session(id).runId,
      requestId: 3,
      reply: { kind: "answered", answers: { q1: ["yes"] } },
    };
    engine.command(reply);
    expect(store.session(id).session.pendingQuestion).toBeUndefined();
    expect(() =>
      engine.command({ ...reply, commandId: "other-answer" }),
    ).toThrow("already resolved");
    expect(provider.answer).toHaveBeenCalledTimes(1);
  });

  describe("follow-up queue while running", () => {
    it.each([1, null])("fails an unexpected Antigravity exit (%s) and holds the queue", async (code) => {
      const { engine, store, turns, project, id } = setup();
      const { sessionId } = engine.command({
        type: "create", commandId: "worker", projectId: project.id, harness: "antigravity",
        model: "antigravity:test", runtimeMode: "supervised",
      }, { sessionPatch: { startedBy: id } });
      engine.command({ type: "send", commandId: "first", sessionId, text: "Work" });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      engine.command({ type: "send", commandId: "queued", sessionId, text: "Later" });
      turns[0].input.onEvent({ type: "session.ended", code });
      turns[0].finish();
      await vi.waitFor(() => expect(store.session(id).session.blocks).toHaveLength(1));
      expect(store.session(id).session.blocks[0].handback?.outcome).toBe("failed");
      expect(store.session(sessionId).session).toMatchObject({
        queueStatus: "paused", queuedMessages: [{ text: "Later" }],
      });
      expect(turns).toHaveLength(1);
    });

    it("holds a fresh Claude limit even with a completed result, until a clean retry", async () => {
      const { engine, store, turns, id } = setup("claude");
      engine.command({ type: "send", commandId: "first", sessionId: id, text: "Work" });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      engine.command({ type: "send", commandId: "queued", sessionId: id, text: "Later" });
      const resetsAt = Date.now() + 60_000;
      turns[0].input.onEvent({ type: "usage.limited", resetsAt });
      turns[0].input.onTurnResult?.({ status: "completed" });
      turns[0].finish();
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      expect(store.session(id).session).toMatchObject({
        usageLimit: { resetsAt }, queueStatus: "paused", queuedMessages: [{ text: "Later" }],
      });
      expect(turns).toHaveLength(1);
      engine.command({ type: "send", commandId: "retry", sessionId: id, text: "Retry" });
      await vi.waitFor(() => expect(turns).toHaveLength(2));
      turns[1].finish();
      await vi.waitFor(() => expect(turns).toHaveLength(3));
      expect(store.session(id).session.usageLimit).toBeUndefined();
      expect(turns[2].input.text).toBe("Later");
      turns[2].finish();
    });

    it.each(["interrupted", "cancelled", "failed"] as const)(
      "holds the queue and reports a provider-only %s result to orchestration",
      async (status) => {
        const { engine, store, turns, id } = setup();
        const done = vi.fn();
        engine.control.completions.set(id, done);
        engine.command({ type: "send", commandId: "first", sessionId: id, text: "Work" });
        await vi.waitFor(() => expect(turns).toHaveLength(1));
        engine.command({ type: "send", commandId: "queued", sessionId: id, text: "Later" });
        turns[0].input.onTurnResult?.({ status, ...(status === "failed" ? { error: "Provider failed" } : {}) });
        expect(done).not.toHaveBeenCalled();
        turns[0].finish();
        await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
        expect(done).toHaveBeenCalledWith(expect.objectContaining({
          status: status === "failed" ? "failed" : "cancelled",
        }));
        expect(store.session(id).session).toMatchObject({ queueStatus: "paused", queuedMessages: [{ text: "Later" }] });
        expect(store.session(id).session.blocks.at(-1)?.notice).toBe(status === "failed" ? "error" : "interrupt");
        expect(turns).toHaveLength(1);
      },
    );

    it("queues a send, dispatches it after the turn settles, and deduplicates commandId", async () => {
      const { engine, store, turns, id } = setup();
      engine.command({
        type: "send",
        commandId: "first",
        sessionId: id,
        text: "Work",
      });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      engine.command({
        type: "send",
        commandId: "queued",
        sessionId: id,
        text: "Follow up",
      });
      engine.command({
        type: "send",
        commandId: "queued",
        sessionId: id,
        text: "Follow up",
      });
      expect(store.session(id).session.queuedMessages).toHaveLength(1);
      turns[0].finish();
      await vi.waitFor(() => expect(turns).toHaveLength(2));
      expect(turns[1].input.text).toBe("Follow up");
      const snapshot = store.session(id);
      expect(snapshot.session.blocks.some((block) => block.id === "queued")).toBe(
        true,
      );
      expect(snapshot.session.queuedMessages).toBeUndefined();
      turns[1].finish();
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    });

    it("still refuses compact and draft sends while running", async () => {
      const { engine, store, turns, id } = setup();
      engine.command({
        type: "send",
        commandId: "first",
        sessionId: id,
        text: "Work",
      });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      expect(store.session(id).status).toBe("running");
      expect(() =>
        engine.command({ type: "compact", commandId: "c", sessionId: id }),
      ).toThrow("already running");
      expect(() =>
        engine.command({
          type: "send",
          commandId: "draft-send",
          sessionId: id,
          text: "Go",
          draftBlockId: "draft",
        }),
      ).toThrow("already running");
    });

    it("keeps the queue when the turn is stopped", async () => {
      const { engine, store, turns, id } = setup();
      engine.command({
        type: "send",
        commandId: "first",
        sessionId: id,
        text: "Work",
      });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      engine.command({
        type: "send",
        commandId: "queued",
        sessionId: id,
        text: "Later",
      });
      engine.command({
        type: "cancel",
        commandId: "stop",
        sessionId: id,
        runId: store.session(id).runId!,
      });
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      expect(store.session(id).session.queuedMessages).toMatchObject([
        { id: "queued", text: "Later" },
      ]);
      expect(turns).toHaveLength(1);
    });

    it.each([
      ["a provider error", "Provider exited"],
      ["a usage limit", "You've hit your usage limit"],
    ])("releases a queue held by %s after a clean retried turn", async (_label, message) => {
      const { engine, store, turns, id } = setup();
      engine.command({ type: "send", commandId: "first", sessionId: id, text: "Work" });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      engine.command({ type: "send", commandId: "queued", sessionId: id, text: "Later" });
      turns[0].input.onEvent({ type: "session.error", message });
      turns[0].finish();
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      expect(store.session(id).session.queueStatus).toBe("paused");
      engine.command({ type: "send", commandId: "retry", sessionId: id, text: "Retry" });
      await vi.waitFor(() => expect(turns).toHaveLength(2));
      turns[1].finish();
      await vi.waitFor(() => expect(turns).toHaveLength(3));
      expect(turns[2].input.text).toBe("Later");
      turns[2].finish();
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      expect(store.session(id).session.queuedMessages ?? []).toEqual([]);
      expect(store.session(id).session.usageLimit).toBeUndefined();
    });

    it("persists a held queue across a store reload and sends it after the next clean turn", async () => {
      const { directory, engine, store, turns, provider, id } = setup();
      engine.command({
        type: "send",
        commandId: "first",
        sessionId: id,
        text: "Work",
      });
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      engine.command({
        type: "send",
        commandId: "queued",
        sessionId: id,
        text: "After reload",
      });
      engine.command({
        type: "cancel",
        commandId: "stop",
        sessionId: id,
        runId: store.session(id).runId!,
      });
      await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
      await engine.close();

      const store2 = new HostStore(join(directory, "host.db"));
      const turns2: Array<{ input: SendTurnInput; finish: () => void }> = [];
      const provider2: HostProvider = {
        send: vi.fn(
          (input) =>
            new Promise<void>((resolve) => {
              turns2.push({ input, finish: resolve });
            }),
        ),
        cancel: vi.fn(async () => {
          turns2.at(-1)?.finish();
        }),
        stop: vi.fn(async () => {
          turns2.at(-1)?.finish();
        }),
        bind: vi.fn(),
        approve: vi.fn(),
        answer: vi.fn(),
      };
      const engine2 = new HostEngine(store2, {
        codex: provider2,
        claude: provider2,
      });
      cleanups.push(async () => {
        await engine2.close();
        store2.close();
      });
      expect(store2.session(id).session.queuedMessages).toMatchObject([
        { id: "queued", text: "After reload" },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(turns2).toHaveLength(0);
      engine2.command({ type: "send", commandId: "next", sessionId: id, text: "Next" });
      await vi.waitFor(() => expect(turns2).toHaveLength(1));
      turns2[0].finish();
      await vi.waitFor(() => expect(turns2).toHaveLength(2));
      expect(turns2[1].input.text).toBe("After reload");
      turns2[1].finish();
      await vi.waitFor(() => expect(store2.session(id).status).toBe("idle"));
    });
  });

  it("restores the conversation after an idle stop and orchestration restart", async () => {
    const { engine, store, turns, id, provider } = setup("codex", true);
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "session.providerBound", providerSessionId: "thread" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    vi.mocked(provider.bind).mockClear();
    await engine.stopSession(id);
    expect(provider.bind).toHaveBeenCalledWith(id, "thread", store.session(id).session.cwd, "default");
    await engine.close();
    let binding: string | undefined;
    const recovered = new HostEngine(store, {
      codex: {
        ...provider,
        bind: (_id, thread) => { binding = thread; },
        stop: async () => { binding = undefined; },
      },
    });
    cleanups.push(() => recovered.close());
    await recovered.control.ready;
    expect(recovered.control.orchestrator.run(id)?.status).toBe("paused");
    expect(binding).toBe("thread");
  });

  it("recovers interrupted durable state without replaying an uncertain provider send", async () => {
    const { store, provider, id } = setup();
    const value = store.session(id);
    store.transaction(() =>
      store.save(
        {
          ...value,
          revision: value.revision + 1,
          status: "running",
          runId: "old-run",
          session: {
            ...value.session,
            busy: true,
            providerSessionId: "retained",
            blocks: [
              {
                id: "interrupted-turn",
                role: "user",
                text: "Work",
                startedAt: value.updatedAt - 2_000,
              },
            ],
          },
        },
        { type: "accepted" },
      ),
    );
    const recovered = new HostEngine(store, { codex: provider });
    expect(store.session(id).status).toBe("interrupted");
    expect(store.session(id).session.busy).toBe(false);
    expect(store.session(id).session.blocks[0].durationMs).toBe(2_000);
    expect(provider.send).not.toHaveBeenCalled();
    expect(provider.bind).toHaveBeenCalledWith(
      id,
      "retained",
      value.session.cwd,
      "default",
    );
    await recovered.close();
  });

  it("retries a failed event write and settles the stopped turn", async () => {
    const { engine, store, turns, id } = setup();
    engine.command({
      type: "send",
      commandId: "send",
      sessionId: id,
      text: "Work",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const original = store.save.bind(store);
    let failed = false;
    vi.spyOn(store, "save").mockImplementation((value, event) => {
      if (!failed && (event as { type?: string }).type === "events") {
        failed = true;
        throw new Error("temporary storage error");
      }
      return original(value, event);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      turns[0].input.onEvent({
        type: "message.delta",
        text: "Retained output",
      });
      turns[0].finish();
      await vi.waitFor(
        () => expect(store.session(id).status).toBe("interrupted"),
        {
          timeout: 4_000,
        },
      );
      expect(
        store
          .session(id)
          .session.blocks.some((block) => block.text === "Retained output"),
      ).toBe(true);
      expect(store.session(id).session.busy).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("retries a failed final settlement", async () => {
    const { engine, store, turns, id } = setup();
    engine.command({
      type: "send",
      commandId: "send",
      sessionId: id,
      text: "Work",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const original = store.save.bind(store);
    let failed = false;
    vi.spyOn(store, "save").mockImplementation((value, event) => {
      if (!failed && (event as { type?: string }).type === "settled") {
        failed = true;
        throw new Error("temporary storage error");
      }
      return original(value, event);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      turns[0].finish();
      await vi.waitFor(
        () => expect(store.session(id).status).toBe("interrupted"),
        {
          timeout: 4_000,
        },
      );
      expect(store.session(id).session.busy).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("batches streamed output and syncs only changed blocks", async () => {
    const { engine, store, turns, id, project } = setup();
    engine.command({
      type: "send",
      commandId: "send",
      sessionId: id,
      text: "Work",
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const started = store.session(id).revision;
    for (let index = 0; index < 50; index++)
      turns[0].input.onEvent({
        type: "message.delta",
        text: `chunk ${index} `,
      });
    expect(store.session(id).revision).toBe(started);
    await vi.waitFor(() =>
      expect(store.session(id).revision).toBe(started + 1),
    );
    const sync = store.sync(id, started);
    expect(sync.kind).toBe("delta");
    if (sync.kind !== "delta") return;
    expect(sync.blocks.map((block) => block.role)).toEqual(["assistant"]);
    expect(sync.blockIds).toHaveLength(2);

    turns[0].input.onEvent({
      type: "approval.requested",
      requestId: 1,
      title: "Run a command?",
    });
    expect(store.session(id).revision).toBe(started + 2);

    const streamed = store.session(id).revision;
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(id).status).toBe("idle"));
    const settled = store.sync(id, streamed);
    if (settled.kind !== "delta") throw new Error("Expected a delta");
    expect(
      settled.blocks.some(
        (block) => block.role === "user" && block.durationMs != null,
      ),
    ).toBe(true);
    expect(store.sync(id, store.session(id).revision).kind).toBe("unchanged");
    expect(store.sync(id).kind).toBe("snapshot");
    expect(store.summaries(project.id)[0]).toMatchObject({
      id,
      status: "idle",
      title: "codex · Work",
    });
  });

  it("requires snapshot recovery when the client's event cursor is invalid", () => {
    const { store, id } = setup();
    expect(store.events(id, 100_000).snapshot?.session.id).toBe(id);
  });

  it("validates untrusted commands before execution", () => {
    expect(() =>
      parseCommand({ type: "send", commandId: "x", sessionId: "y", text: "" }),
    ).toThrow();
    expect(() =>
      parseCommand({
        type: "create",
        commandId: "x",
        projectId: "y",
        harness: "shell",
        model: "x",
        runtimeMode: "auto",
      }),
    ).toThrow();
    expect(() =>
      parseCommand({
        type: "answer",
        commandId: "x",
        sessionId: "y",
        runId: "z",
        requestId: 1,
        reply: { kind: "answered", answers: { a: [42] } },
      }),
    ).toThrow();
  });
});

describe("the command on tool events", () => {
  it("stores and serves no shell command with an event", async () => {
    const { engine, store, turns, id } = setup();
    engine.command({ type: "send", commandId: "first", sessionId: id, text: "Start" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const { revision } = store.session(id);
    const started = { type: "tool.started", callId: "cmd", title: "git push", kind: "execute", command: "git push\ngh pr view 5" } as const;
    const updated = { type: "tool.updated", callId: "cmd", status: "completed", command: "git push" } as const;
    turns[0].input.onEvent(started);
    turns[0].input.onEvent(updated);
    const served = () => (store.events(id, revision).events ?? []).flatMap((row) => {
      const batch = (row as { event: { type: string; events?: { type: string }[] } }).event;
      return (batch.events ?? []).filter((event) => event.type.startsWith("tool."));
    });
    await vi.waitFor(() => expect(served()).toHaveLength(2));
    const { command: _started, ...expectedStarted } = started;
    const { command: _updated, ...expectedUpdated } = updated;
    expect(served()).toEqual([expectedStarted, expectedUpdated]);
  });
});
