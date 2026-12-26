import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostEngine } from "./engine";
import { NodeMirror, withoutClients } from "./node-mirror";
import { createHostServer } from "./server";
import { HostStore } from "./store";

const nodeId = "mac-1";
const project = { id: "p", name: "App", cwd: "/Users/sam/app" };
const summary = {
  id: "chat:1", projectId: "p", title: "Fix", harness: "claude",
  revision: 900, updatedAt: 1234, status: "running", runId: "run", needsInput: true,
};
const content = {
  projectId: "p", revision: 901, updatedAt: 1234, status: "running", runId: "run",
  session: {
    id: summary.id, title: summary.title, harness: "claude", cwd: project.cwd,
    model: "opus", modelSettings: {}, runtimeMode: "supervised",
    blocks: [{ id: "ask", role: "tool", text: "Allow edit?" }],
  },
};
const entry = { summary, contentKey: "v1", content };
const publish = { nodeId, name: "Mac", projects: [project], sessions: [entry] };
const projectId = "node:mac-1:p";
const sessionId = "node:mac-1:chat:1";
const approve = {
  type: "approve", commandId: "approve-1", sessionId, runId: "run", requestId: 42, decision: "allow",
};
const ack = { nodeId, commandId: approve.commandId, receipt: { accepted: true } };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-mirror-"));
  const store = new HostStore(join(directory, "host.db"));
  const local = store.addProject(directory, "Host project", "cli");
  const device = store.issueDevice("Paired");
  let engine = new HostEngine(store, {});
  let server = createHostServer(engine, []);
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const restart = async () => {
    await engine.close();
    engine = new HostEngine(store, {});
    server = createHostServer(engine, []);
  };
  // Use the authenticated HTTP handler, including disconnects, without a port.
  function request(method: string, params: unknown = {}, token = device.token) {
    const input = Object.assign(Readable.from([Buffer.from(JSON.stringify({
      version: 1, environmentId: store.environmentId, method, params,
    }))]), { method: "POST", url: "/rpc", headers: { authorization: `Bearer ${token}` } });
    const connection = new EventEmitter();
    const result = new Promise<any>((resolve, reject) => {
      const response = Object.assign(connection, {
        destroyed: false,
        setHeader() {},
        writeHead() { return response; },
        end(body: string) {
          const reply = JSON.parse(body);
          if (reply.error) reject(new Error(reply.error));
          else resolve(reply.result);
        },
      });
      server.emit("request", input, response);
    });
    return { result, connection };
  }
  const rpc = (method: string, params?: unknown, token?: string) => request(method, params, token).result;
  return { rpc, request, restart, local, store, engine };
}

describe("phone hub mirror", () => {
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const icon = digest(Buffer.from(data, "base64"));
  const look = { cwd: project.cwd, name: "Market", color: "#123abc", sprite: "0123456789abcdef", icon };

  it("loads a mirror saved before projects had looks and removal dates", async () => {
    const { rpc, restart, store } = setup();
    const path = join(store.directory, "node-mirror.json");
    await rpc("node.publish", publish);
    const saved = JSON.parse(readFileSync(path, "utf8"));
    for (const field of ["looks", "seen", "removedAt"]) delete saved.nodes[0][field];
    writeFileSync(path, JSON.stringify(saved));
    await restart();
    expect(await rpc("sessions.list", { projectId })).toMatchObject([{ id: sessionId }]);
    expect(await rpc("node.publish", publish)).toEqual({ need: [] });
  });

  it("keeps remote looks by cwd across restarts, asks again for bytes and forgets unused icons", async () => {
    const { rpc, restart, store, engine } = setup();
    const update = { ...publish, looks: [look], seen: ["unrelated"] };
    expect(await rpc("node.publish", update)).toEqual({ need: [], needIcons: [icon] });
    const first = engine.listPosition();
    await rpc("node.publish", update);
    expect(engine.listPosition()).toEqual(first);
    const withIcon = { ...update, icons: { [icon]: data } };
    expect(await rpc("node.publish", withIcon)).toEqual({ need: [] });
    expect(await rpc("projects.icon", { projectId, icon })).toEqual({ data });
    expect(await rpc("projects.icon", { projectId, icon: "0".repeat(64) })).toEqual({ data: null });
    const saved = readFileSync(join(store.directory, "node-mirror.json"), "utf8");
    expect(saved).not.toContain(data);
    expect(saved).not.toContain("unrelated");
    await restart();
    expect(await rpc("projects.icon", { projectId, icon })).toEqual({ data: null });
    expect(await rpc("node.publish", update)).toMatchObject({ needIcons: [icon] });
    await rpc("node.publish", withIcon);
    await rpc("node.publish", { ...publish, looks: [{ ...look, cwd: project.cwd + "2" }] });
    expect(await rpc("projects.icon", { projectId, icon })).toEqual({ data: null });
    await rpc("node.publish", publish);
    expect(await rpc("node.publish", update)).toMatchObject({ needIcons: [icon] });
  });

  it("drops malformed looks, client paths and excess entries without losing chats or valid looks", async () => {
    const { rpc, engine } = setup();
    const client = { ...look, cwd: "~/Documents/projects/upwork/shop" };
    expect(withoutClients({ ...publish, looks: [client, look] }).looks).toEqual([look]);
    const invalid = [null, 3, ...[
      { color: "#abcd" }, { color: ["#123abc"] }, { sprite: "A".repeat(16) }, { sprite: "0" },
      { icon: "a".repeat(63) }, { name: "x".repeat(513) }, { name: false }, { cwd: "a".repeat(4097) },
    ].map(change => ({ ...look, ...change })), client];
    expect(await rpc("node.publish", { ...publish, looks: invalid, icons: [data] })).toEqual({ need: [] });
    expect(await rpc("sessions.list", { projectId })).toHaveLength(1);
    const before = engine.listPosition();
    await rpc("node.publish", { ...publish, looks: [null, look] });
    expect(engine.listPosition().listRevision).toBeGreaterThan(before.listRevision);
    const many = Array.from({ length: 201 }, (_, i) => ({ ...look, cwd: "/" + i, icon: i.toString(16).padStart(64, "0") }));
    expect((await rpc("node.publish", { ...publish, looks: many })).needIcons).toHaveLength(200);
  });

  it("checks base64, PNG signature, dimensions, size and digest independently", async () => {
    const { rpc } = setup();
    const big = Buffer.from(data, "base64");
    big.writeUInt32BE(129, 16);
    const over = Buffer.concat([Buffer.from(data, "base64"), Buffer.alloc(65537)]);
    const png = Buffer.from(data, "base64");
    const bad = [Buffer.from("not png"), big, over, png.subarray(0, 33), png.subarray(0, -12)];
    const invalid = Object.fromEntries(bad.map(bytes => [digest(bytes), bytes.toString("base64")]));
    invalid["a".repeat(64)] = data;
    const looks = Object.keys(invalid).map((icon, i) => ({ ...look, cwd: "/" + i, icon }));
    const update = { ...publish, looks: [look, ...looks] };
    expect(await rpc("node.publish", { ...update, icons: { [icon]: data + "!" } }))
      .toMatchObject({ needIcons: expect.arrayContaining([icon]) });
    const answer = await rpc("node.publish", { ...update, icons: { ...invalid, [icon]: data } });
    expect(answer.needIcons.sort()).toEqual(Object.keys(invalid).sort());
    expect(await rpc("projects.icon", { projectId, icon })).toEqual({ data });
  });

  it("evicts the oldest content across publishes per node and globally, keeping summaries and revisions", () => {
    const mirror = new NodeMirror(undefined, vi.fn(), () => { throw new Error("unexpected command"); });
    const text = "é".repeat(3 * 1024 * 1024);
    function fill(machine: string, count: number, time: number, include = count - 1) {
      const sessions = Array.from({ length: count }, (_, i) => {
        const id = String(i);
        const row = { summary: { ...summary, id, updatedAt: time + i }, contentKey: "v1" };
        if (i !== include) return row;
        return { ...row, content: { ...content, session: {
          ...content.session, id, blocks: [{ id, text, role: "user" }],
        } } };
      });
      return mirror.publish({ ...publish, nodeId: machine, sessions });
    }
    try {
      fill("a", 1, 0);
      fill("a", 2, 0);
      const old = mirror.revisionOf("node:a:0")!;
      expect(fill("a", 3, 0)).toEqual({ need: ["0"] });
      expect(mirror.revisionOf("node:a:0")).toBeGreaterThan(old);
      expect(mirror.sync("node:a:0", old)).toMatchObject({ value: { session: { blocks: [] } } });
      expect(mirror.summaries("node:a:p")).toHaveLength(3);
      const missing = mirror.revisionOf("node:a:0");
      // An immediately re-evicted snapshot must not wake a watcher again.
      expect(fill("a", 3, 0, 0)).toEqual({ need: ["0"] });
      expect(mirror.revisionOf("node:a:0")).toBe(missing);
      const next = mirror.revisionOf("node:a:1")!;
      for (const machine of ["b", "c", "d", "e"]) {
        fill(machine, 1, 100);
        fill(machine, 2, 100);
      }
      fill("f", 1, 200);
      expect(mirror.revisionOf("node:a:1")).toBeGreaterThan(next);
      expect(mirror.sync("node:a:1", next)).toMatchObject({ value: { session: { blocks: [] } } });
      expect(fill("a", 3, 0)).toEqual({ need: ["0", "1"] });
    } finally {
      mirror.close();
    }
  });

  it("accepts only unresolved approvals before the 60 latest blocks", async () => {
    const { rpc } = setup();
    const ask = { ...content.session.blocks[0], approval: { requestId: 42 } };
    const tail = Array.from({ length: 60 }, (_, i) => ({ id: String(i), role: "assistant", text: "ok" }));
    const withAsk = (first: unknown) => rpc("node.publish", { ...publish, sessions: [{
      ...entry, content: { ...content, session: { ...content.session, blocks: [first, ...tail] } },
    }] });
    await expect(withAsk(ask)).resolves.toEqual({ need: [] });
    expect((await rpc("sessions.sync", { sessionId })).value.session.blocks).toEqual([ask, ...tail]);
    await expect(withAsk({ ...ask, approval: { requestId: 42, decided: "deny" } })).rejects.toThrow();
  });

  it("wakes list and session watches, prefixes both IDs and uses hub revisions for snapshots", async () => {
    const { rpc, local, store, engine } = setup();
    const first = await rpc("sessions.watch", { known: {} });
    const listing = rpc("sessions.watch", { known: {}, listRevision: first.listRevision });
    await setImmediate();
    expect(engine.pendingWatchCount).toBe(1);
    expect(await rpc("node.publish", publish)).toEqual({ need: [] });
    const listed = await listing;
    expect(listed.listRevision).toBeGreaterThan(first.listRevision);
    expect(await rpc("projects.list")).toEqual([
      { ...local, machine: { id: store.environmentId, name: hostname(), online: true, lastSeenAt: expect.any(Number) } },
      { ...project, id: projectId, machine: { id: nodeId, name: "Mac", online: true, lastSeenAt: expect.any(Number) } },
    ]);
    const rows = await rpc("sessions.list", { projectId });
    const revision = rows[0].revision;
    expect(revision).not.toBe(summary.revision);
    expect(rows).toMatchObject([{ ...summary, id: sessionId, projectId, revision }]);
    expect(await rpc("sessions.sync", { sessionId })).toEqual({
      kind: "snapshot", value: { ...content, projectId, revision, session: { ...content.session, id: sessionId } },
    });
    expect(await rpc("sessions.sync", { sessionId, revision })).toEqual({ kind: "unchanged", revision });
    const watching = rpc("sessions.watch", { known: { [sessionId]: revision }, listRevision: listed.listRevision });
    await setImmediate();
    await rpc("node.publish", publish);
    expect(engine.pendingWatchCount).toBe(1);
    const next = { ...entry, contentKey: "v2", summary: { ...summary, needsInput: false } };
    const start = performance.now();
    await rpc("node.publish", { ...publish, sessions: [next] });
    const changed = await watching;
    expect(performance.now() - start).toBeLessThan(1000);
    const updated = await rpc("sessions.sync", { sessionId, revision });
    expect(updated.kind).toBe("snapshot");
    expect(updated.value.revision).toBeGreaterThan(revision);
    expect(changed.listRevision).toBeGreaterThan(listed.listRevision);
    expect(changed.changed).toEqual([{ id: sessionId, revision: updated.value.revision }]);
    await rpc("node.publish", { ...publish, projects: [], sessions: [] });
    expect(await rpc("sessions.watch", { known: { [sessionId]: revision }, listRevision: changed.listRevision }))
      .toMatchObject({ changed: [{ id: sessionId, revision: -1 }] });
    expect(await rpc("projects.list")).toHaveLength(1);
    await expect(rpc("sessions.sync", { sessionId })).rejects.toThrow("Session not found on this machine");
    await rpc("node.publish", publish);
    expect((await rpc("sessions.sync", { sessionId })).value.revision).toBeGreaterThan(updated.value.revision);
  });

  it("asks repeatedly for missing content and only reuses content with the same key", async () => {
    const { rpc } = setup();
    const without = (contentKey: string) => rpc("node.publish", { ...publish, sessions: [{ summary, contentKey }] });
    expect(await without("v1")).toEqual({ need: [summary.id] });
    expect(await without("v1")).toEqual({ need: [summary.id] });
    const [missing] = await rpc("sessions.list", { projectId });
    await rpc("node.publish", publish);
    expect(await without("v1")).toEqual({ need: [] });
    const synced = await rpc("sessions.sync", { sessionId, revision: missing.revision });
    expect(synced.value.session.blocks).toEqual(content.session.blocks);
    expect(await without("v2")).toEqual({ need: [summary.id] });
    const interim = await rpc("sessions.sync", { sessionId, revision: synced.value.revision });
    expect(interim).toMatchObject({ kind: "snapshot", value: { session: { id: sessionId, blocks: [] } } });
    expect(await without("v2")).toEqual({ need: [summary.id] });
    await rpc("node.publish", { ...publish, sessions: [{ ...entry, contentKey: "v2" }] });
    expect(await without("v2")).toEqual({ need: [] });
    const filled = await rpc("sessions.sync", { sessionId, revision: interim.value.revision });
    expect(filled.value.session.blocks).toEqual(content.session.blocks);
  });

  it("accepts 200 rows and 60 blocks, and watches prefixed IDs longer than 128 characters", async () => {
    const { rpc } = setup();
    const id = "s".repeat(128);
    const blocks = Array.from({ length: 60 }, (_, index) => ({ id: String(index), role: "user", text: "hi" }));
    const sessions = Array.from({ length: 199 }, (_, index) => ({
      summary: { ...summary, id: `chat-${index}` }, contentKey: "v1",
    }));
    const last = {
      ...entry, summary: { ...summary, id },
      content: { ...content, session: { ...content.session, id, blocks } },
    };
    expect(await rpc("node.publish", { ...publish, sessions: [...sessions, last] }))
      .toEqual({ need: sessions.map((entry) => entry.summary.id) });
    const longId = `node:${nodeId}:${id}`;
    const { value } = await rpc("sessions.sync", { sessionId: longId });
    expect(value.session.blocks).toHaveLength(60);
    expect((await rpc("sessions.watch", { known: { [longId]: 0 } })).changed)
      .toEqual([{ id: longId, revision: value.revision }]);
  });

  it("keeps equal local IDs separate across nodes, including waiting command polls", async () => {
    const { rpc } = setup();
    await rpc("node.publish", publish);
    const other = { ...publish, nodeId: "other", name: "Studio" };
    await rpc("node.publish", other);
    const otherId = "node:other:chat:1";
    const first = rpc("node.commands", { nodeId });
    const second = rpc("node.commands", { nodeId: "other" });
    await setImmediate();
    const one = rpc("commands.dispatch", approve);
    const two = rpc("commands.dispatch", { ...approve, commandId: "two", sessionId: otherId });
    expect(await first).toEqual({ commands: [{ ...approve, sessionId: summary.id }] });
    expect(await second).toEqual({ commands: [{ ...approve, sessionId: summary.id, commandId: "two" }] });
    await rpc("node.ack", { ...ack, nodeId: "other", commandId: "two" });
    await rpc("node.ack", ack);
    expect((await one).sessionId).toBe(sessionId);
    expect((await two).sessionId).toBe(otherId);
    await rpc("node.publish", { ...other, sessions: [] });
    expect(await rpc("sessions.list", { projectId: "node:other:p" })).toEqual([]);
    expect(await rpc("sessions.list", { projectId })).toMatchObject([{ id: sessionId }]);
  });

  it("persists the last good set across restart and requires a fresh publish to go online", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 17, 9, 5));
    const { rpc, restart } = setup();
    await rpc("node.publish", publish);
    const lastSeenAt = Date.now();
    const before = await rpc("sessions.sync", { sessionId });
    await restart();
    expect((await rpc("projects.list"))[1].machine.online).toBe(false);
    expect(await rpc("sessions.sync", { sessionId })).toEqual(before);
    await expect(rpc("commands.dispatch", approve)).rejects.toThrow(/Mac is offline since \d\d:\d\d/);
    await vi.advanceTimersByTimeAsync(60_000);
    await rpc("node.commands", { nodeId, timeoutMs: 0 });
    expect((await rpc("projects.list"))[1].machine).toMatchObject({ online: false, lastSeenAt });
    await restart();
    await expect(rpc("commands.dispatch", approve)).rejects.toThrow("Mac is offline since 09:05");
    const sessions = [{ summary, contentKey: entry.contentKey }];
    expect(await rpc("node.publish", { ...publish, sessions })).toEqual({ need: [] });
    expect((await rpc("projects.list"))[1].machine.online).toBe(true);
  });

  it("validates the whole publish before replacing rows, including client paths, identity and size", async () => {
    const { rpc } = setup();
    await expect(rpc("node.publish", publish, "invalid")).rejects.toThrow(/credential/);
    await rpc("node.publish", publish);
    const cwd = "/Users/sam/Documents/Projects/demo/../Upwork/private";
    for (const invalid of [
      { projects: [{ ...project, cwd }] },
      { sessions: [{ ...entry, summary: { ...summary, cwd } }] },
      { sessions: [{ ...entry, content: { ...content, session: { ...content.session, cwd } } }] },
      { sessions: [{ ...entry, content: { ...content, session: { ...content.session, worktreeCwd: cwd } } }] },
    ]) {
      await expect(rpc("node.publish", { ...publish, ...invalid })).rejects.toThrow(/client/i);
    }
    for (const invalid of [
      { nodeId: "bad:id" }, { projects: [] }, { sessions: [entry, entry] },
      { sessions: [{ ...entry, summary: { ...summary, id: "other" } }] },
      { sessions: Array.from({ length: 201 }, (_, index) => ({
        summary: { ...summary, id: `id-${index}` }, contentKey: "v1",
      })) },
      { sessions: [{ ...entry, content: { ...content, session: { ...content.session, blocks: Array(61).fill({}) } } }] },
    ]) {
      await expect(rpc("node.publish", { ...publish, ...invalid })).rejects.toThrow();
    }
    await expect(rpc("node.publish", { ...publish, padding: "é".repeat(4 * 1024 * 1024) })).rejects.toThrow(/large|8 MB/);
    expect(await rpc("sessions.list", { projectId })).toMatchObject([{ id: sessionId }]);
  });

  it("gives the newest waiting poll the command after sharing is toggled", async () => {
    const { rpc } = setup();
    await rpc("node.publish", publish);
    const old = rpc("node.commands", { nodeId });
    await setImmediate();
    const current = rpc("node.commands", { nodeId });
    await setImmediate();
    const pending = rpc("commands.dispatch", approve);
    await setImmediate();
    const prior = await old;
    await rpc("node.ack", ack);
    await pending;
    expect(prior).toEqual({ commands: [] });
    expect(await current).toEqual({ commands: [{ ...approve, sessionId: summary.id }] });
  });

  it("redelivers an unacked command just once and replays the receipt, including after a restart", async () => {
    const { rpc, restart } = setup();
    await rpc("node.publish", publish);
    const waiting = rpc("node.commands", { nodeId });
    await setImmediate();
    const first = rpc("commands.dispatch", approve);
    const retry = rpc("commands.dispatch", approve);
    expect(await waiting).toEqual({ commands: [{ ...approve, sessionId: summary.id }] });
    const redelivery = await rpc("node.commands", { nodeId, timeoutMs: 0 });
    expect(await rpc("node.commands", { nodeId, timeoutMs: 0 })).toEqual({ commands: [] });
    await expect(rpc("node.ack", { ...ack, nodeId: "other" })).rejects.toThrow();
    expect(await rpc("node.ack", ack)).toEqual({ ok: true });
    const receipt = await first;
    expect(redelivery).toEqual({ commands: [{ ...approve, sessionId: summary.id }] });
    expect(receipt).toMatchObject({ sessionId, commandId: approve.commandId, revision: expect.any(Number) });
    expect(await retry).toEqual(receipt);
    expect(await rpc("commands.dispatch", approve)).toEqual(receipt);
    await expect(rpc("commands.dispatch", { ...approve, decision: "deny" })).rejects.toThrow(/command ID/i);
    await restart();
    expect(await rpc("commands.dispatch", approve)).toEqual(receipt);
  });

  it.each([
    { type: "send", text: "go" }, { type: "cancel", runId: "run" },
    { type: "answer", runId: "run", requestId: 42, reply: { kind: "skipped" } },
  ])("queues $type and passes the node's refusal back to the phone", async (fields) => {
    const { rpc } = setup();
    await rpc("node.publish", publish);
    const command = { ...fields, sessionId, commandId: "cmd" };
    const refused = expect(rpc("commands.dispatch", command)).rejects.toThrow("Read only");
    await setImmediate();
    expect(await rpc("node.commands", { nodeId: "other", timeoutMs: 0 })).toEqual({ commands: [] });
    expect(await rpc("node.commands", { nodeId })).toEqual({ commands: [{ ...command, sessionId: summary.id }] });
    await rpc("node.ack", { nodeId, commandId: "cmd", receipt: { accepted: false, error: "Read only" } });
    await refused;
    await expect(rpc("commands.dispatch", command)).rejects.toThrow("Read only");
  });

  it("refuses unsupported commands, including create on a mirrored project", async () => {
    const { rpc } = setup();
    await rpc("node.publish", publish);
    for (const command of [{ type: "compact", sessionId }, { type: "create", projectId }]) {
      await expect(rpc("commands.dispatch", { ...command, commandId: "other" })).rejects.toThrow("Open it on the Mac");
    }
    expect(await rpc("node.commands", { nodeId, timeoutMs: 0 })).toEqual({ commands: [] });
  });

  it("withdraws queued commands when a session vanishes or its turn changes", async () => {
    const { rpc } = setup();
    await rpc("node.publish", publish);
    const cancel = { type: "cancel", sessionId, commandId: "stop", runId: "run" };
    const stale = expect(rpc("commands.dispatch", cancel)).rejects.toThrow(/replaced turn/);
    await setImmediate();
    const next = { summary: { ...summary, runId: "next" }, contentKey: "next" };
    await rpc("node.publish", { ...publish, sessions: [next] });
    expect(await rpc("node.commands", { nodeId, timeoutMs: 0 })).toEqual({ commands: [] });
    await stale;
    await expect(rpc("commands.dispatch", approve)).rejects.toThrow(/replaced turn/);
    const send = { type: "send", sessionId, commandId: "send", text: "go" };
    const removed = expect(rpc("commands.dispatch", send)).rejects.toThrow(/Session not found/);
    await setImmediate();
    await rpc("node.publish", { ...publish, sessions: [] });
    expect(await rpc("node.commands", { nodeId, timeoutMs: 0 })).toEqual({ commands: [] });
    await removed;
  });

  it("keeps commands for a valid poll when an earlier poll's token is revoked", async () => {
    const { store, rpc } = setup();
    await rpc("node.publish", publish);
    const device = store.issueDevice("Temporary");
    const revoked = rpc("node.commands", { nodeId }, device.token);
    await setImmediate();
    store.revokeDevice(device.id);
    const pending = rpc("commands.dispatch", approve);
    await setImmediate();
    expect(await revoked).toEqual({ commands: [] });
    expect((await rpc("node.commands", { nodeId, timeoutMs: 0 })).commands).toHaveLength(1);
    await rpc("node.ack", ack);
    await pending;
  });

  it("only accepts an ack after delivery and keeps it retryable if writing fails", async () => {
    const { rpc, store, restart } = setup();
    await rpc("node.publish", publish);
    const pending = rpc("commands.dispatch", approve);
    await setImmediate();
    await expect(rpc("node.ack", ack)).rejects.toThrow(/delivered/);
    expect((await rpc("node.commands", { nodeId, timeoutMs: 0 })).commands).toHaveLength(1);
    const file = join(store.directory, "node-mirror.json");
    renameSync(file, file + ".backup");
    mkdirSync(file);
    await expect(rpc("node.ack", ack)).rejects.toThrow();
    expect(await Promise.race([pending, Promise.resolve("waiting")])).toBe("waiting");
    rmdirSync(file);
    renameSync(file + ".backup", file);
    expect(await rpc("node.ack", ack)).toEqual({ ok: true });
    const receipt = await pending;
    await restart();
    expect(await rpc("commands.dispatch", approve)).toEqual(receipt);
  });

  it("expires an unanswered command after 15 s without sending it again on retry", async () => {
    vi.useFakeTimers();
    const { rpc } = setup();
    await rpc("node.publish", publish);
    const message = "The Mac didn't answer yet; it may still run it";
    const result = rpc("commands.dispatch", approve);
    const refused = expect(result).rejects.toThrow(message);
    await setImmediate();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(await Promise.race([result, Promise.resolve("waiting")])).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    await refused;
    await expect(rpc("commands.dispatch", approve)).rejects.toThrow(message);
    expect(await rpc("node.commands", { nodeId, timeoutMs: 0 })).toEqual({ commands: [] });
    await vi.advanceTimersByTimeAsync(600_001);
    await expect(rpc("commands.dispatch", approve)).rejects.toThrow(/offline/);
  });

  it("limits command polls to 25 s, refreshes last seen and wakes watches on expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 17, 9, 4, 40));
    const { rpc } = setup();
    await rpc("node.publish", { ...publish, name: "Studio" });
    await vi.advanceTimersByTimeAsync(22_000);
    const poll = rpc("node.commands", { nodeId, timeoutMs: 90_000 });
    await setImmediate();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await poll).toEqual({ commands: [] });
    expect((await rpc("projects.list"))[1].machine.online).toBe(true);
    const { listRevision } = await rpc("sessions.watch", { known: {} });
    const offline = rpc("sessions.watch", { known: {}, listRevision });
    await setImmediate();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await offline).listRevision).toBeGreaterThan(listRevision);
    expect((await rpc("projects.list"))[1].machine.online).toBe(false);
    await expect(rpc("commands.dispatch", approve)).rejects.toThrow("Studio is offline since 09:05");
    await rpc("node.commands", { nodeId, timeoutMs: 0 });
    expect((await rpc("projects.list"))[1].machine.online).toBe(true);
  });

  it("drops disconnected command waiters and ends outstanding polls on shutdown", async () => {
    const { rpc, request, engine } = setup();
    await rpc("node.publish", publish);
    const abandoned = request("node.commands", { nodeId });
    await setImmediate();
    abandoned.connection.emit("close");
    await expect(abandoned.result).rejects.toThrow(/aborted/);
    const pending = rpc("commands.dispatch", approve);
    await setImmediate();
    expect((await rpc("node.commands", { nodeId, timeoutMs: 0 })).commands).toHaveLength(1);
    await rpc("node.ack", ack);
    await pending;
    const stopped = expect(rpc("node.commands", { nodeId })).rejects.toThrow("Host is stopping");
    await setImmediate();
    await engine.close();
    await stopped;
  });
});
