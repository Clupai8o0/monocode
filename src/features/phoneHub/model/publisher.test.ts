import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostCommand } from "../../connections/model/protocol";
import type { Session } from "../../sessions/model/session";
import type { HubChat, HubEntry } from "./phoneHub";
import { startPublisher } from "./publisher";

const row = {
  id: "chat", title: "Chat", model: "test", cwd: "/app", harness: "claude",
  runtimeMode: "supervised", createdAt: 1, updatedAt: 2,
} as const;
const session: Session = { ...row, blocks: [], modelSettings: {} };
const send: HostCommand = { type: "send", text: "Hello", sessionId: "chat", commandId: "c1" };
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup() {
  const publish = vi.fn(async (_params: { sessions: HubEntry[] }) => ({ need: [] as string[] }));
  const commands = vi.fn(() => new Promise<{ commands: HostCommand[] }>(() => undefined));
  const ack = vi.fn(async (_params: unknown) => ({ ok: true }));
  const request = vi.fn(async (_machine: string, method: string, params: unknown) => {
    if (method === "node.publish") return publish(params as { sessions: HubEntry[] });
    if (method === "node.commands") return commands();
    if (method === "node.ack") return ack(params);
    throw new Error(method);
  });
  const dispatch = vi.fn().mockReturnValue({ accepted: true, revision: 2 });
  const runtime = vi.fn<(id: string) => { dispatch: typeof dispatch; snapshot: () => { turn: { seq: number } } } | undefined>(
    () => ({ dispatch, snapshot: () => ({ turn: { seq: 2 } }) }),
  );
  const status = vi.fn();
  const saving = vi.fn(() => false);
  const read = vi.fn(async (): Promise<{ name: string; chats: HubChat[] }> => ({ name: "Mac", chats: [{ row, session }] }));
  const start = (load: () => Promise<Session> = async () => session) => startPublisher({
    machineId: "hub", nodeId: "mac", request, runtime, status, saving, read, load,
  });
  return { publish, commands, ack, request, runtime, dispatch, status, saving, read, start };
}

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
    { type: "approve", sessionId: "chat", runId: "old", requestId: 1, decision: "allow", commandId: "c2" },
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
