// The whole way: a phone, this relay, and the engine's own link and channel.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { HostEngine } from "../../host/engine";
import { saveRelayConfig } from "../../host/relay/config";
import { RelayLink } from "../../host/relay/link";
import type { KeyPair } from "../../host/relay/noise";
import { TestPhone } from "../../host/relay/phone.testkit";
import { createHostRpc } from "../../host/server";
import { HostStore, type PhoneRight } from "../../host/store";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import { closed, connect, shutdownClients, wsUrl } from "./client";
import { startRelay } from "./relay";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function computer(options: { joinKey?: string; join?: string } = {}) {
  const relay = await startRelay({ joinKey: options.joinKey });
  const directory = mkdtempSync(join(tmpdir(), "monocode-relay-test-"));
  const store = new HostStore(join(directory, "host.db"));
  let turn: SendTurnInput | undefined;
  let finish = () => {};
  const approve = vi.fn();
  const engine = new HostEngine(store, {
    codex: {
      send: (input) => {
        turn = input;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      stop: async () => finish(),
      cancel: async () => finish(),
      bind: () => {},
      approve,
      answer: () => {},
    },
  });
  const project = await engine.openProject(directory);
  saveRelayConfig(directory, { relay: relay.url, join: options.join, name: "Test Mac" });
  const link: RelayLink = new RelayLink(store, createHostRpc(engine, ["codex"], { prewarmModels: false, phones: () => link }));
  cleanups.push(async () => {
    link.stop();
    finish();
    await engine.close();
    shutdownClients();
    await relay.stop();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  link.reload();
  return { relay, directory, store, link, project, approve, turn: () => turn! };
}

const online = (link: RelayLink) => vi.waitFor(() => expect(link.status().state).toBe("connected"), 10_000);

/** Opens what the code says, or comes back with the keys from the last time. */
async function phone(code: string, keys?: KeyPair) {
  const query = new URL(code).searchParams;
  const room = query.get("i")!;
  const socket = await connect(wsUrl(query.get("r")!, `/v1/phone/${room}`));
  const it = new TestPhone({
    room, machineKey: Buffer.from(query.get("m")!, "base64url"), keys,
    code: keys ? undefined : query.get("s")!, send: (record) => socket.send(record),
  });
  socket.on("message", (data: Buffer) => it.receive(data));
  it.start();
  return { it, socket };
}

const code = (link: RelayLink, rights: PhoneRight[] = ["chat"]) => link.code(rights).link;

test("a phone connects with a code, starts a chat and answers an approval", async () => {
  const { link, project, approve, turn } = await computer();
  await online(link);
  const { it: me } = await phone(code(link));
  expect(await me.ready).toMatchObject({ name: "Test Mac" });

  expect((await me.call("projects.list")).result).toEqual([expect.objectContaining({ id: project.id })]);
  const made = await me.call("commands.dispatch", {
    type: "create", commandId: "c1", projectId: project.id, harness: "codex", model: "codex:test", runtimeMode: "supervised",
  });
  expect(made.status).toBe(200);
  const { sessionId } = made.result;
  expect((await me.call("commands.dispatch", { type: "send", commandId: "c2", sessionId, text: "Hello" })).status).toBe(200);
  await vi.waitFor(() => expect(turn()).toBeDefined());

  turn().onEvent({ type: "approval.requested", requestId: 7, title: "Run?" });
  const asked = await vi.waitFor(async () => {
    const { result } = await me.call("sessions.get", { sessionId });
    expect(JSON.stringify(result)).toContain("Run?");
    return result;
  });
  const answered = await me.call("commands.dispatch", {
    type: "approve", commandId: "c3", sessionId, runId: asked.runId, requestId: 7, decision: "allow",
  });
  expect(answered).toMatchObject({ status: 200 });
  expect(approve).toHaveBeenCalledWith(sessionId, 7, "allow");
  expect((await me.call("files.list", { projectId: project.id })).status).toBe(403);
});

test("a phone comes back without a code, after the computer reconnected", async () => {
  const { link, directory } = await computer();
  await online(link);
  const invite = code(link);
  const first = await phone(invite);
  const { device } = await first.it.ready;
  await first.it.call("projects.list");
  expect(link.status().phones).toEqual([device]);

  const gone = closed(first.socket);
  link.stop();
  expect((await gone).code).toBe(4410);
  expect(first.it.bye).toBe("stopping");
  saveRelayConfig(directory, { name: "New name" });
  link.reload();
  await online(link);
  const again = await phone(invite, first.it.keys);
  expect(await again.it.ready).toMatchObject({ device, name: "New name" });
  expect((await again.it.call("environment.describe")).result.name).toBe("New name");
  expect((await again.it.call("projects.list")).status).toBe(200);
});

test("a removed phone is told so and stays out", async () => {
  const { link, store } = await computer();
  await online(link);
  const invite = code(link);
  const { it: me, socket } = await phone(invite);
  const { device } = await me.ready;
  await me.call("projects.list");
  const gone = closed(socket, 8_000);
  store.revokeDevice(device);
  expect((await me.call("projects.list")).status).toBe(401);
  expect((await gone).code).toBe(4401);
  expect(me.bye).toBe("revoked");
  const again = await phone(invite, me.keys);
  expect((await closed(again.socket)).code).toBe(4401);
  expect(again.it.refused).toBe("revoked");
});

test("a computer without the relay's join key says why it can't connect", async () => {
  const { link, directory } = await computer({ joinKey: "cabin-key" });
  await vi.waitFor(() => expect(link.status().error).toContain("join key"), 10_000);
  saveRelayConfig(directory, { join: "cabin-key" });
  link.reload();
  await online(link);
  expect(link.status().error).toBeUndefined();
});

test("a second copy of this computer takes over and the first one waits", async () => {
  const { link, relay, directory } = await computer();
  await online(link);
  const { roomSecret } = saveRelayConfig(directory, {});
  const other = await connect(wsUrl(relay.url, "/v1/machine"), { Authorization: `Bearer ${roomSecret}` });
  await vi.waitFor(() => expect(link.status().error).toContain("Another copy"), 10_000);
  expect(other.readyState).toBe(WebSocket.OPEN);
});

test("long answers and long requests pass, and a small one doesn't wait for them", async () => {
  const { link, project, turn } = await computer();
  await online(link);
  const { it: me } = await phone(code(link));
  await me.ready;
  const made = await me.call("commands.dispatch", {
    type: "create", commandId: "big", projectId: project.id, harness: "codex", model: "codex:test", runtimeMode: "supervised",
  });
  const { sessionId } = made.result;
  const long = "x".repeat(90_000);
  expect((await me.call("commands.dispatch", { type: "send", commandId: "big-send", sessionId, text: long })).status).toBe(200);
  await vi.waitFor(() => expect(turn()).toBeDefined());
  for (let i = 0; i < 10; i++) {
    turn().onEvent({ type: "message.delta", text: long });
    turn().onEvent({ type: "message.completed" });
  }
  await vi.waitFor(async () => expect((await me.call("sessions.get", { sessionId })).bytes).toBeGreaterThan(900_000));
  const order: string[] = [];
  const started = performance.now();
  await Promise.all([
    me.call("sessions.get", { sessionId }).then((answer) => {
      expect(answer.bytes).toBeGreaterThan(900_000);
      order.push("chat");
    }),
    me.call("projects.list").then(() => order.push("list")),
  ]);
  expect(order).toEqual(["list", "chat"]);
  expect(performance.now() - started).toBeLessThan(3_000);
});
