// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostCommand } from "../../connections/model/protocol";
import type { Session } from "../../sessions/model/session";
import type { HubChat, HubEntry } from "./phoneHub";
import * as looks from "./looks";
import { MAX_PUBLISH_BODY } from "./limits";
import { startPublisher } from "./publisher";

const row = {
  id: "chat", title: "Chat", model: "test", cwd: "/app", harness: "claude",
  runtimeMode: "supervised", createdAt: 1, updatedAt: 2,
} as const;
const session: Session = { ...row, blocks: [], modelSettings: {} };
const send: HostCommand = { type: "send", text: "Hello", sessionId: "chat", commandId: "c1" };
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup(publisher = startPublisher) {
  const publish = vi.fn(async (_params: { sessions: HubEntry[]; icons?: Record<string, string> }) => ({ need: [] as string[] }));
  const commands = vi.fn(() => new Promise<{ commands: HostCommand[] }>(() => undefined));
  const ack = vi.fn(async (_params: unknown) => ({ ok: true }));
  const request = vi.fn(async (_machine: string, method: string, params: unknown) => {
    if (method === "node.publish") return publish(params as { sessions: HubEntry[] });
    if (method === "node.commands") return commands();
    if (method === "node.ack") return ack(params);
    throw new Error(method);
  });
  const dispatch = vi.fn().mockReturnValue({ accepted: true, revision: 2 });
  const runtime = vi.fn<(id: string) => {
    dispatch: typeof dispatch; snapshot: () => { phase: "running" | "idle"; turn: { seq: number } };
  } | undefined>(
    () => ({ dispatch, snapshot: () => ({ phase: "running", turn: { seq: 2 } }) }),
  );
  const status = vi.fn();
  const saving = vi.fn(() => false);
  const read = vi.fn(async (_clients: boolean): Promise<{ name: string; chats: HubChat[] }> => ({ name: "Mac", chats: [{ row, session }] }));
  const start = (load: () => Promise<Session> = async () => session) => publisher({
    machineId: "hub", nodeId: "mac", request, runtime, status, saving, read, load,
  });
  return { publish, commands, ack, request, runtime, dispatch, status, saving, read, start };
}

it("only sends requested icons in bounded batches, after chat content and the rail fit", async () => {
  const keys = ["a", "b", "c", "d", "e"].map(c => c.repeat(64));
  const icons = new Map(keys.map(key => [key, "A".repeat(80_000)]));
  const rail = keys.map((icon, i) => ({ cwd: "/" + i, color: "#112233", sprite: "0".repeat(16), icon }));
  vi.spyOn(looks, "createLooks").mockReturnValue(() => ({ looks: rail, icons }));
  const { publish, start, read } = setup();
  const wanted = new Set(keys.slice(0, 4));
  publish.mockImplementation(async params => {
    for (const key of Object.keys(params.icons ?? {})) wanted.delete(key);
    return { need: [], needIcons: [...wanted] };
  });
  const hub = start();
  await tick();
  const sent = () => publish.mock.calls.map(([params]) => params);
  expect(sent()[0]).toMatchObject({ looks: rail });
  expect(Object.keys(sent()[0].icons ?? {})).toEqual([]);
  const next = { ...row, updatedAt: 3 };
  const text = "x".repeat(MAX_PUBLISH_BODY - 10_000);
  read.mockResolvedValue({ name: "Mac", chats: [{ row: next, session: {
    ...session, blocks: [{ id: "m", role: "user", text }],
  } }] });
  await tick(1000);
  expect(sent()[1].sessions[0].content?.session.blocks[0].text.length).toBe(text.length);
  expect(JSON.stringify(sent()[1]).length).toBeLessThan(MAX_PUBLISH_BODY);
  await tick(2000);
  expect(sent().flatMap(params => Object.keys(params.icons ?? {}))).toEqual(keys.slice(0, 4));
  for (const params of sent()) expect(JSON.stringify(params.icons ?? {}).length).toBeLessThanOrEqual(256 * 1024);
  hub.stop();
});

it("counts the full rail and local seen list before fitting chat snapshots", async () => {
  const { publish, request, runtime, status, saving } = setup();
  const rail = Array.from({ length: 200 }, (_, i) => "/work/" + i);
  const seen = Array.from({ length: 1000 }, (_, i) => String(i).padStart(36, "0"));
  const chats = ["first", "second"].map(id => ({
    row: { ...row, id },
    session: { ...session, id, blocks: [{ id, role: "user" as const, text: "x".repeat(MAX_PUBLISH_BODY / 2 - 22_000) }] },
  }));
  const hub = startPublisher({
    machineId: "local-engine", nodeId: "mac", request, runtime, status, saving,
    read: async () => ({ name: "Mac", chats, rail, seen: () => seen }), load: async () => null,
  });
  await tick(1000);
  expect(publish.mock.calls.map(([params]) => params.sessions.filter(e => e.content).map(e => e.summary.id)))
    .toEqual([["first"], ["second"]]);
  for (const [params] of publish.mock.calls) {
    expect(params).toMatchObject({ seen, looks: expect.any(Array) });
    expect(JSON.stringify(params).length).toBeLessThan(MAX_PUBLISH_BODY);
  }
  hub.stop();
});

it("marks a project only its open chats name, so removing it still counts", async () => {
  const { publish, request, runtime, status, saving } = setup();
  const hub = startPublisher({
    machineId: "local-engine", nodeId: "mac", request, runtime, status, saving,
    read: async () => ({ name: "Mac", chats: [{ row, session }], rail: ["/pin/"] }), load: async () => null,
  });
  await tick(1000);
  const { looks } = publish.mock.calls[0][0] as unknown as { looks: { cwd: string; offRail?: true }[] };
  expect(looks.map(look => look.offRail)).toEqual([undefined, true]);
  hub.stop();
});

it("doesn't starve smaller chats behind a single oversized snapshot", async () => {
  const { start, publish, read } = setup();
  const huge: Session = { ...session, blocks: [
    { id: "paste", role: "user", text: "x".repeat(15 * 1024 * 1024) },
    { id: "reply", role: "assistant", text: "Done" },
  ] };
  read.mockResolvedValue({ name: "Mac", chats: [
    { row, session: huge },
    { row: { ...row, id: "small" }, session: { ...session, id: "small" } },
  ] });
  const hub = start();
  await tick(1000);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[0][0].sessions[0].content?.session.blocks).toEqual(huge.blocks.slice(1));
  expect(publish.mock.calls[0][0].sessions[1].content?.session.id).toBe("small");
  hub.stop();
});

it("shares client projects only while the engine here says a phone may see them", async () => {
  const { publish, request, runtime, status, saving, read } = setup();
  const client = { ...row, id: "client", cwd: "/Users/me/Documents/projects/upwork/acme" };
  const answers = publish as unknown as { mockResolvedValue: (value: { need: string[]; clients?: true }) => void };
  const run = (machineId: string) => startPublisher({
    machineId, nodeId: "mac", request, runtime, status, saving, read, load: async () => ({ ...session, ...client }),
  });
  read.mockResolvedValue({ name: "Mac", chats: [{ row: client }] });
  const last = () => publish.mock.calls[publish.mock.calls.length - 1][0].sessions.map(({ summary }) => summary.id);
  answers.mockResolvedValue({ need: [], clients: true });

  // Another computer can say so, but doesn't get them.
  const other = run("hub");
  await tick(20_000);
  expect(read.mock.calls.every(([clients]) => clients === false)).toBe(true);
  expect(last()).toEqual([]);
  other.stop();

  read.mockClear();
  const hub = run("local-engine");
  await tick();
  expect(last()).toEqual([]);
  await tick(1000);
  expect(read.mock.calls).toEqual([[false], [true]]);
  expect(last()).toEqual(["client"]);

  answers.mockResolvedValue({ need: [] });
  await tick(15_000);
  await tick(1000);
  expect(read.mock.calls[read.mock.calls.length - 1]).toEqual([false]);
  hub.stop();
});

it("stops only the turn the phone actually saw", async () => {
  const { start, commands, dispatch, ack } = setup();
  commands.mockResolvedValueOnce({ commands: [
    { type: "cancel", commandId: "old", sessionId: "chat", runId: "turn-1" },
    { type: "cancel", commandId: "current", sessionId: "chat", runId: "turn-2" },
  ] });
  const hub = start();
  await tick();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "stop" });
  expect(ack).toHaveBeenCalledWith({
    nodeId: "mac", commandId: "old", receipt: { accepted: false, error: "That turn has ended" },
  });
  hub.stop();
});

it("rejects a reused approval or question id from an earlier turn", async () => {
  const { start, commands, dispatch, ack } = setup();
  const request = { sessionId: "chat", requestId: 1, runId: "turn-1" };
  commands.mockResolvedValueOnce({ commands: [
    { ...request, type: "approve", commandId: "old", decision: "allow" },
    { ...request, type: "answer", commandId: "stale", reply: { kind: "skipped" } },
    { ...request, type: "answer", commandId: "now", runId: "turn-2", reply: { kind: "skipped" } },
  ] });
  const hub = start();
  await tick();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "answer", requestId: 1, reply: { kind: "skipped" } });
  for (const commandId of ["old", "stale"]) {
    expect(ack).toHaveBeenCalledWith({
      nodeId: "mac", commandId, receipt: { accepted: false, error: "That request has ended" },
    });
  }
  hub.stop();
});

it("refuses even a matching last turn when the runtime has gone idle", async () => {
  const { start, runtime, dispatch, commands, ack } = setup();
  runtime.mockReturnValue({ dispatch, snapshot: () => ({ phase: "idle", turn: { seq: 2 } }) });
  commands.mockResolvedValueOnce({ commands: [{
    type: "approve", commandId: "ended", sessionId: "chat", requestId: 1, runId: "turn-2", decision: "allow",
  }] });
  const hub = start();
  await tick();
  expect(dispatch).not.toHaveBeenCalled();
  expect(ack).toHaveBeenCalledWith({
    nodeId: "mac", commandId: "ended", receipt: { accepted: false, error: "That request has ended" },
  });
  hub.stop();
});

it("budgets the UTF-8 RPC envelope and all summaries, then prioritizes deferred content", async () => {
  const { start, read, publish } = setup();
  const chats = ["first", "second"].map(id => ({
    row: { ...row, id },
    session: { ...session, id, blocks: [
      { id, role: "user" as const, text: "é".repeat(2 * 1024 * 1024 - 128) },
    ] },
  }));
  read.mockResolvedValue({ name: "Mac", chats });
  const hub = start();
  await tick();
  expect(publish.mock.calls[0][0].sessions.map(entry => entry.summary.id)).toEqual(["first", "second"]);
  expect(publish.mock.calls[0][0].sessions.map(entry => !!entry.content)).toEqual([true, false]);
  chats[0].row.updatedAt++;
  hub.changed();
  await tick(1000);
  expect(publish.mock.calls[1][0].sessions.map(entry => !!entry.content)).toEqual([false, true]);
  for (const [params] of publish.mock.calls) {
    const rpc = { version: 1, environmentId: "a".repeat(36), method: "node.publish", params };
    expect(new TextEncoder().encode(JSON.stringify(rpc)).length).toBeLessThan(8 * 1024 * 1024);
  }
  hub.stop();
});

it("keeps the summary of a chat whose only block cannot fit", async () => {
  const { start, read, publish } = setup();
  read.mockResolvedValue({ name: "Mac", chats: [{ row, session: { ...session, blocks: [
    { id: "large", role: "user", text: "a".repeat(9 * 1024 * 1024) },
  ] } }] });
  const hub = start();
  await tick();
  expect(publish.mock.calls[0][0].sessions[0].summary.id).toBe(row.id);
  expect(!!publish.mock.calls[0][0].sessions[0].content).toBe(false);
  hub.stop();
});

it("prioritizes a pending question and approval over an oversized final block", async () => {
  const { start, read, publish } = setup();
  const ask = { id: "ask", role: "approval" as const, text: "Run?", approval: { requestId: 1 } };
  const pendingQuestion = { requestId: 2, questions: [] };
  read.mockResolvedValue({ name: "Mac", chats: [{ row, session: { ...session, pendingQuestion, blocks: [
    ask, { id: "large", role: "assistant", text: "x".repeat(9 * 1024 * 1024) },
  ] } }] });
  const hub = start();
  await tick();
  expect(publish.mock.calls[0][0].sessions[0].content?.session).toMatchObject({ pendingQuestion, blocks: [ask] });
  hub.stop();
});

it("drains overflow in order without continuously resending content the mirror cannot retain", async () => {
  const { start, read, publish } = setup();
  const text = "x".repeat(6 * 1024 * 1024);
  const chats = ["a", "b", "c", "d", "e"].map(id => ({
    row: { ...row, id },
    session: { ...session, id, blocks: [{ id, role: "user" as const, text }] },
  }));
  read.mockResolvedValue({ name: "Mac", chats });
  const kept = new Set<string>();
  publish.mockImplementation(async ({ sessions }) => {
    for (const entry of sessions) {
      if (entry.content && kept.size < 2) kept.add(entry.summary.id);
    }
    return { need: chats.map(chat => chat.row.id).filter(id => !kept.has(id)) };
  });
  const hub = start();
  await tick(10_000);
  const delivered = publish.mock.calls.flatMap(([params]) =>
    params.sessions.filter(entry => entry.content).map(entry => entry.summary.id));
  expect(delivered).toEqual(["a", "b", "c", "d", "e"]);
  // A new version of an evicted chat can overflow behind another edit.
  // Its previous version's retry delay must not hold up the new one.
  chats[0].row.updatedAt++;
  chats[2].row.updatedAt++;
  hub.changed();
  await tick(1000);
  expect(publish.mock.calls.at(-1)?.[0].sessions.filter(entry => entry.content).map(entry => entry.summary.id))
    .toEqual(["c"]);
  hub.stop();
});

it("checks a saved chat's actual worktree even when its content would be deferred", async () => {
  const { start, read, publish } = setup();
  const text = "x".repeat(5 * 1024 * 1024);
  const live = ["a", "b"].map(id => ({
    row: { ...row, id }, session: { ...session, id, blocks: [{ id, role: "user" as const, text }] },
  }));
  read.mockResolvedValue({ name: "Mac", chats: [...live, { row }] });
  const hub = start(async () => ({ ...session, worktreeCwd: "/Users/me/Documents/projects/upwork/private" }));
  await tick();
  expect(publish.mock.calls[0][0].sessions.map(entry => entry.summary.id)).toEqual(["a", "b"]);
  hub.stop();
});

it("continues to service commands even if the first publish fails", async () => {
  const { start, publish, commands, dispatch } = setup();
  publish.mockRejectedValueOnce(new Error("publish unavailable"));
  commands.mockResolvedValueOnce({ commands: [send] });
  const hub = start();
  await tick();
  expect(commands).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(1);
  hub.stop();
});

it("keeps commands routed to the last published chat during backoff until removal succeeds", async () => {
  const { start, read, publish, commands, ack, dispatch } = setup();
  let deliver!: (batch: { commands: HostCommand[] }) => void;
  commands.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
  const hub = start();
  await tick();
  read.mockResolvedValue({ name: "Mac", chats: [] });
  publish.mockRejectedValueOnce(new Error("offline"));
  hub.changed();
  await tick(1000);
  expect(publish.mock.calls[1][0].sessions).toEqual([]);
  deliver({ commands: [send] });
  await tick();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(ack).toHaveBeenCalledWith({ nodeId: "mac", commandId: "c1", receipt: { accepted: true } });

  await tick(1000);
  expect(publish.mock.calls[2][0].sessions).toEqual([]);
  deliver({ commands: [{ ...send, commandId: "removed" }] });
  await tick();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(ack).toHaveBeenLastCalledWith({
    nodeId: "mac", commandId: "removed", receipt: { accepted: false, error: "Open it on the Mac to answer this chat" },
  });
  hub.stop();
});

it("drops an expired receipt and continues through the batch and the next poll", async () => {
  const { start, commands, ack, dispatch } = setup();
  commands.mockResolvedValueOnce({ commands: [send, { ...send, commandId: "second" }] });
  ack.mockRejectedValueOnce(new Error("Unknown node command"));
  const hub = start();
  await tick();
  expect(commands).toHaveBeenCalledTimes(2);
  expect(console.warn).toHaveBeenCalled();
  await tick(30_000);
  expect(ack).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(2);
  hub.stop();
});

it("deduplicates a delivery across sharing toggles while the first ack is in flight", async () => {
  const { start, commands, dispatch, ack } = setup();
  commands.mockResolvedValueOnce({ commands: [send] }).mockResolvedValueOnce({ commands: [send] });
  ack.mockImplementationOnce(() => new Promise(() => undefined));
  const old = start();
  await tick();
  old.stop();
  const current = start();
  await tick();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(ack).toHaveBeenCalledTimes(2);
  current.stop();
});

it("records a send before dispatch and acknowledges redelivery after a window reload", async () => {
  const first = setup();
  first.commands.mockResolvedValueOnce({ commands: [send] });
  first.ack.mockImplementationOnce(() => new Promise(() => undefined));
  let storedAtDispatch: string | null = null;
  first.dispatch.mockImplementation(() => {
    storedAtDispatch = localStorage.getItem(localStorage.key(0)!);
    return { accepted: true, revision: 2 };
  });
  const old = first.start();
  await tick();
  expect(first.dispatch).toHaveBeenCalledTimes(1);
  expect(first.ack).toHaveBeenCalledTimes(1);
  old.stop();

  vi.resetModules();
  const reloaded = setup((await import("./publisher")).startPublisher);
  reloaded.commands.mockResolvedValueOnce({ commands: [send] });
  const current = reloaded.start();
  await tick();
  expect(reloaded.dispatch).not.toHaveBeenCalled();
  expect(reloaded.ack).toHaveBeenCalledExactlyOnceWith({
    nodeId: "mac", commandId: send.commandId, receipt: { accepted: true },
  });
  expect(storedAtDispatch).toContain(send.commandId);
  expect(storedAtDispatch).not.toContain(send.text);
  current.stop();
});

it("won't run a command when its id cannot be persisted", async () => {
  const { start, commands, dispatch, ack } = setup();
  const setItem = vi.fn(() => { throw new Error("Storage full"); });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem });
  commands.mockResolvedValueOnce({ commands: [send] });
  const hub = start();
  await tick();
  expect(setItem).toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(ack).toHaveBeenCalledWith({
    nodeId: "mac", commandId: send.commandId, receipt: { accepted: false, error: expect.any(String) },
  });
  expect(console.warn).toHaveBeenCalled();
  hub.stop();
});

it("keeps the rejection if dispatch throws before a reload", async () => {
  const first = setup();
  first.commands.mockResolvedValueOnce({ commands: [send] });
  first.dispatch.mockImplementation(() => { throw new Error("Runtime stopped"); });
  first.ack.mockImplementationOnce(() => new Promise(() => undefined));
  const old = first.start();
  await tick();
  old.stop();
  expect(first.ack).toHaveBeenCalledWith(expect.objectContaining({
    receipt: { accepted: false, error: expect.any(String) },
  }));

  const reloaded = setup();
  reloaded.commands.mockResolvedValueOnce({ commands: [send] });
  const current = reloaded.start();
  await tick();
  expect(reloaded.dispatch).not.toHaveBeenCalled();
  expect(reloaded.ack).toHaveBeenCalledExactlyOnceWith(first.ack.mock.calls[0][0]);
  current.stop();
});

it("drops the success reservation when storage can't hold the rejection", async () => {
  const first = setup();
  const store = new Map<string, string>();
  let writes = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === "monocode.phoneHub.receipts.v1" && ++writes === 2) throw new Error("Storage full");
      store.set(key, value);
    },
  });
  first.commands.mockResolvedValueOnce({ commands: [send] });
  first.dispatch.mockReturnValue({ accepted: false, reason: "Busy" });
  const old = first.start();
  await tick();
  old.stop();
  expect(first.ack).toHaveBeenCalledWith(expect.objectContaining({
    receipt: { accepted: false, error: "Busy" },
  }));
  expect(store.get("monocode.phoneHub.receipts.v1") ?? "[]").not.toContain(send.commandId);

  const reloaded = setup();
  reloaded.commands.mockResolvedValueOnce({ commands: [send] });
  reloaded.dispatch.mockReturnValue({ accepted: false, reason: "Busy" });
  const current = reloaded.start();
  await tick();
  expect(reloaded.ack).not.toHaveBeenCalledWith(expect.objectContaining({ receipt: { accepted: true } }));
  current.stop();
});

it("remembers only the latest 500 commands for ten minutes", async () => {
  const { start, commands, dispatch } = setup();
  const batch = Array.from({ length: 501 }, (_, i) => ({ ...send, commandId: String(i) }));
  commands.mockResolvedValueOnce({ commands: batch })
    .mockResolvedValueOnce({ commands: [batch[500], batch[0]] });
  const first = start();
  await tick();
  expect(dispatch).toHaveBeenCalledTimes(502);
  expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.objectContaining({ id: "phone-0" }) }));
  first.stop();

  vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
  commands.mockResolvedValueOnce({ commands: [batch[500]] });
  const later = start();
  await tick();
  expect(dispatch).toHaveBeenCalledTimes(503);
  later.stop();
});

it("includes a transcript update delivered synchronously after the runtime notification", async () => {
  const { start, read, publish } = setup();
  const hub = start();
  await tick(2000);
  hub.changed();
  read.mockResolvedValue({ name: "Mac", chats: [{
    row: { ...row, updatedAt: 3 },
    session: { ...session, pendingQuestion: { requestId: 9, questions: [] } },
  }] });
  hub.changed();
  await tick();
  expect(publish.mock.calls[1][0].sessions[0].summary.needsInput).toBe(true);
  hub.stop();
});

it("keeps live chats and commands working when an old transcript can't be loaded", async () => {
  const { start, read, publish, commands } = setup();
  read.mockResolvedValue({ name: "Mac", chats: [
    { row, session }, { row: { ...row, id: "corrupt" } },
  ] });
  const hub = start(async () => { throw new Error("bad record"); });
  await tick();
  expect(commands).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[0][0].sessions[0].content?.session.id).toBe("chat");
  expect(console.warn).toHaveBeenCalled();
  hub.stop();
});

it("keeps an unloaded chat's pending turn on heartbeats until the transcript changes", async () => {
  const { start, read, publish } = setup();
  const pending = { ...session, pendingQuestion: { requestId: 9, questions: [] } };
  const load = vi.fn(async () => session);
  const runtime = { revision: 4, phase: "running" as const, turn: { seq: 2 } };
  read.mockResolvedValueOnce({ name: "Mac", chats: [{ row, session: pending, runtime }] });
  // The sidebar can lag behind the live timestamp on unload, then catch up.
  read.mockResolvedValueOnce({ name: "Mac", chats: [{ row: { ...row, updatedAt: 1 } }] });
  read.mockResolvedValue({ name: "Mac", chats: [{ row }] });
  const hub = start(load);
  await tick(30_000);
  expect(load).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledTimes(3);
  expect(publish.mock.calls[0][0].sessions[0].content?.session).toEqual(pending);
  for (const [params] of publish.mock.calls.slice(1)) {
    expect(params.sessions[0]).not.toHaveProperty("content");
    expect(params.sessions[0].contentKey).toBe(publish.mock.calls[0][0].sessions[0].contentKey);
    expect(params.sessions[0].summary).toMatchObject({
      needsInput: true, status: "running", runId: "turn-2", updatedAt: row.updatedAt, revision: row.updatedAt,
    });
  }
  read.mockResolvedValue({ name: "Mac", chats: [{ row: { ...row, updatedAt: 3 } }] });
  hub.changed();
  await tick(1000);
  expect(load).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[3][0].sessions[0].summary).toMatchObject({ needsInput: false, status: "idle", runId: null });
  hub.stop();
});

it("keeps the last accepted saved chat summary when a later publish fails", async () => {
  const { start, read, publish } = setup();
  const load = vi.fn(async () => ({
    ...session, busy: true, pendingQuestion: { requestId: 1, questions: [] },
  }));
  read.mockResolvedValue({ name: "Mac", chats: [{ row }] });
  const hub = start(load);
  await tick();
  read.mockResolvedValueOnce({ name: "Mac", chats: [{ row: { ...row, updatedAt: 3 }, session }] });
  publish.mockRejectedValueOnce(new Error("offline"));
  hub.changed();
  await tick(2000);
  expect(load).toHaveBeenCalledTimes(1);
  const retry = publish.mock.calls[2][0].sessions[0];
  expect(retry).not.toHaveProperty("content");
  expect(retry.summary).toMatchObject({ needsInput: true, status: "running", runId: null });
  hub.stop();
});

it("coalesces edits, honors power changes, sends requested content and heartbeats", async () => {
  const { start, request, publish, saving, status } = setup();
  publish.mockResolvedValueOnce({ need: ["chat"] });
  const hub = start();
  await tick();
  expect(request).toHaveBeenCalledWith("hub", "node.publish", expect.objectContaining({
    name: "Mac", nodeId: "mac", projects: [expect.objectContaining({ cwd: "/app" })],
  }));
  expect(status).toHaveBeenCalledWith(expect.objectContaining({ count: 1, lastSent: Date.now() }));
  await tick(999);
  expect(publish).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(publish.mock.calls[1][0].sessions[0].content).toBeDefined();
  hub.changed();
  hub.changed();
  saving.mockReturnValue(true);
  hub.changed();
  await tick(4999);
  expect(publish).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(publish.mock.calls[2][0].sessions[0]).not.toHaveProperty("content");
  await tick(15_000);
  expect(publish).toHaveBeenCalledTimes(4);
  hub.stop();
  await tick(30_000);
  expect(publish).toHaveBeenCalledTimes(4);
});

it("uses a completed long poll to catch up if the hidden window's timer was suspended", async () => {
  const { start, publish, commands } = setup();
  let wake!: () => void;
  commands.mockImplementationOnce(() => new Promise(resolve => { wake = () => resolve({ commands: [] }); }));
  const hub = start();
  await tick();
  hub.changed();
  // Only the wall clock advances. No timeout or animation frame fires.
  vi.setSystemTime(Date.now() + 25_000);
  wake();
  await tick();
  expect(publish).toHaveBeenCalledTimes(2);
  hub.stop();
});

it("polls back to back, acknowledges every outcome and won't dispatch an unpublished id", async () => {
  const { start, commands, request, ack, dispatch, runtime } = setup();
  commands.mockResolvedValueOnce({ commands: [
    send,
    { type: "approve", sessionId: "chat", runId: "turn-2", requestId: 1, decision: "allow", commandId: "c2" },
    { ...send, commandId: "c3", sessionId: "private" },
    { type: "compact", sessionId: "chat", commandId: "c4" },
  ] });
  dispatch.mockReturnValueOnce({ accepted: true }).mockReturnValueOnce({ accepted: false, reason: "stale-request" });
  const hub = start();
  await tick();
  expect(request).toHaveBeenCalledWith("hub", "node.commands", { nodeId: "mac", timeoutMs: 25_000 });
  expect(commands).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(runtime.mock.calls.map(args => args[0])).toEqual(["chat", "chat"]);
  expect(ack.mock.calls.map(([params]) => params)).toEqual([
    { nodeId: "mac", commandId: "c1", receipt: { accepted: true } },
    { nodeId: "mac", commandId: "c2", receipt: { accepted: false, error: "stale-request" } },
    { nodeId: "mac", commandId: "c3", receipt: { accepted: false, error: "Open it on the Mac to answer this chat" } },
    { nodeId: "mac", commandId: "c4", receipt: { accepted: false, error: "Open it on the Mac" } },
  ]);
  hub.stop();
});

it("retries a failed acknowledgement without repeating the send, including on redelivery", async () => {
  const { start, commands, ack, dispatch } = setup();
  commands.mockResolvedValueOnce({ commands: [send] }).mockResolvedValueOnce({ commands: [send] });
  ack.mockRejectedValueOnce(new Error("lost response"));
  const hub = start();
  await tick(999);
  expect(ack).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(ack).toHaveBeenCalledTimes(3);
  expect(dispatch).toHaveBeenCalledTimes(1);
  hub.stop();
});

it("retries only the ack even after the persisted receipt expires", async () => {
  const { start, commands, ack, dispatch } = setup();
  commands.mockResolvedValueOnce({ commands: [send] });
  ack.mockRejectedValueOnce(new Error("offline"));
  const hub = start();
  await tick();
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await tick(1000);
  expect(ack).toHaveBeenCalledTimes(2);
  expect(ack.mock.calls[1]).toEqual(ack.mock.calls[0]);
  expect(dispatch).toHaveBeenCalledTimes(1);
  hub.stop();
});

it("doubles poll backoff up to 30 s and resets it after a success", async () => {
  const { start, commands, status } = setup();
  const delays = [1, 2, 4, 8, 16, 30, 30];
  for (const _ of delays) commands.mockRejectedValueOnce(new Error("offline"));
  commands.mockResolvedValueOnce({ commands: [] }).mockRejectedValueOnce(new Error("lost"));
  const hub = start();
  await tick();
  for (const [index, delay] of delays.entries()) {
    await tick(delay * 1000 - 1);
    expect(commands).toHaveBeenCalledTimes(index + 1);
    await tick(1);
  }
  expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ error: expect.stringContaining("lost") }));
  await tick(1000);
  expect(commands).toHaveBeenCalledTimes(delays.length + 3);
  expect(console.warn).toHaveBeenCalledTimes(delays.length + 1);
  hub.stop();
});

it("retries a failed publication with its content and doesn't overlap requests", async () => {
  const { start, publish } = setup();
  publish.mockRejectedValueOnce(new Error("one")).mockRejectedValueOnce(new Error("two"));
  let finish!: () => void;
  publish.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ need: [] }); }));
  const hub = start();
  await tick(2999);
  expect(publish).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(publish.mock.calls[2][0].sessions[0].content).toBeDefined();
  hub.changed();
  await tick(16_000);
  expect(publish).toHaveBeenCalledTimes(3);
  finish();
  await tick();
  expect(publish).toHaveBeenCalledTimes(4);
  hub.stop();
});

it("refuses chats without runtimes and ignores a poll settling after switch-off", async () => {
  const { start, commands, ack, dispatch, runtime } = setup();
  runtime.mockImplementation(() => undefined);
  let resolve!: (result: { commands: HostCommand[] }) => void;
  commands.mockResolvedValueOnce({ commands: [send] }).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const hub = start();
  await tick();
  expect(ack).toHaveBeenCalledWith({
    nodeId: "mac", commandId: "c1", receipt: { accepted: false, error: "Open it on the Mac to answer this chat" },
  });
  hub.stop();
  resolve({ commands: [{ ...send, commandId: "late" }] });
  await tick();
  expect(dispatch).not.toHaveBeenCalled();
  expect(ack).toHaveBeenCalledTimes(1);
});

it("sends the empty list only after the publish already on its way", async () => {
  const { start, publish } = setup();
  let finish!: () => void;
  publish.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ need: [] });
  }));
  const hub = start();
  await tick();
  hub.retire();
  const next = start();
  await tick();
  expect(publish).toHaveBeenCalledTimes(1);
  finish();
  await tick();
  expect(publish.mock.calls.map(([params]) => params.sessions.length)).toEqual([1, 0, 1]);
  expect(publish.mock.calls[1][0]).toEqual({ nodeId: "mac", name: "Mac", here: undefined, projects: [], sessions: [] });
  next.stop();
});

it("only warns when the old hub can't be told", async () => {
  const { start, publish } = setup();
  const hub = start();
  await tick();
  publish.mockRejectedValueOnce(new Error("gone"));
  hub.retire();
  await tick();
  expect(console.warn).toHaveBeenCalledWith(
    "[phoneHub] Could not take the chats off the old hub", expect.any(Error),
  );
});
