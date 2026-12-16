import { afterEach, describe, expect, it, vi } from "vitest";
import { getEventListeners } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostEngine } from "./engine";
import { HostStore } from "./store";
import type { HostProvider } from "./providers";
import type { SendTurnInput } from "../src/integrations/harness/core/types";
import {
  hostInterruptedMessage,
  SESSION_WATCH_MAX_MS,
  type HostBoot,
  type SessionWatchParams,
} from "../src/features/connections/model/protocol";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.useRealTimers();
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-watch-test-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = store.addProject(directory, "Watch");
  let turn!: SendTurnInput;
  let finish = () => {};
  const provider: HostProvider = {
    send: (input) => new Promise<void>((resolve) => { turn = input; finish = resolve; }),
    stop: async () => finish(), cancel: async () => finish(),
    bind: () => {}, approve: () => {}, answer: () => {},
  };
  const boot: HostBoot = { bootId: "watch-boot", startedAt: 10_000 };
  const engine = new HostEngine(store, { codex: provider }, boot);
  const create = (commandId = "create") => engine.command({
    type: "create", commandId, projectId: project.id,
    harness: "codex", model: "codex:test", runtimeMode: "supervised",
  }).sessionId;
  const signal = new AbortController().signal;
  const initial = () => engine.watch({ known: {}, timeoutMs: 0 }, signal);
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { engine, store, provider, create, signal, initial, turn: () => turn, finish: () => finish() };
}

describe("sessions.watch", () => {
  it("answers immediately for a missing list revision, another boot, and mismatched revisions", async () => {
    const s = setup();
    expect(await s.initial()).toEqual({ bootId: "watch-boot", listRevision: 1, changed: [], timedOut: false });
    const id = s.create();
    const current = await s.initial();
    expect(current.listRevision).toBe(2);
    expect(await s.engine.watch({ known: { [id]: 0, unknown: 2 }, listRevision: current.listRevision }, s.signal))
      .toMatchObject({ changed: [{ id, revision: 1 }, { id: "unknown", revision: -1 }], timedOut: false });
    expect(await s.engine.watch({ known: {}, listRevision: current.listRevision, bootId: "previous" }, s.signal))
      .toMatchObject({ bootId: "watch-boot", changed: [], timedOut: false });
  });

  it("wakes within 200 ms of send, on batched stream saves, and on settlement", async () => {
    const s = setup();
    const id = s.create();
    const current = await s.initial();
    const params = { known: { [id]: 1 }, listRevision: current.listRevision };
    const waiting = s.engine.watch(params, s.signal);
    expect(s.engine.pendingWatchCount).toBe(1);
    const started = performance.now();
    s.engine.command({ type: "send", commandId: "send", sessionId: id, text: "Work" });
    const sent = await waiting;
    expect(performance.now() - started).toBeLessThan(200);
    expect(sent.changed).toEqual([{ id, revision: s.store.session(id).revision }]);
    expect(sent.listRevision).toBeGreaterThan(current.listRevision);
    await vi.waitFor(() => expect(s.turn()).toBeDefined());
    const streamed = s.engine.watch({ known: { [id]: s.store.session(id).revision }, listRevision: sent.listRevision }, s.signal);
    const streamStart = performance.now();
    s.turn().onEvent({ type: "message.delta", id: "answer", text: "Output" });
    const flush = await streamed;
    expect(performance.now() - streamStart).toBeLessThan(200);
    expect(flush.listRevision).toBe(sent.listRevision);
    expect(flush.changed).toEqual([{ id, revision: s.store.session(id).revision }]);
    const settled = s.engine.watch({ known: {}, listRevision: flush.listRevision }, s.signal);
    s.finish();
    expect((await settled).listRevision).toBeGreaterThan(flush.listRevision);
  });

  it("wakes on create and delete, returning -1 for the deleted known session", async () => {
    const s = setup();
    const first = await s.initial();
    const creating = s.engine.watch({ known: {}, listRevision: first.listRevision }, s.signal);
    const id = s.create();
    const created = await creating;
    expect(created.listRevision).toBe(first.listRevision + 1);
    const deleting = s.engine.watch({ known: { [id]: 1 }, listRevision: created.listRevision }, s.signal);
    s.engine.deleteSession(id);
    expect(await deleting).toMatchObject({ listRevision: created.listRevision + 1, changed: [{ id, revision: -1 }] });
  });

  it.each([{ archived: true }, { archived: false }, { pinned: true }, { title: "Renamed" }])(
    "bumps the list for metadata %j", async (patch) => {
      const s = setup();
      const id = s.create();
      s.engine.updateSession(id, { archived: true });
      if (patch.archived === true) {
        s.engine.updateSession(id, { archived: false });
      }
      const current = await s.initial();
      const waiting = s.engine.watch({ known: {}, listRevision: current.listRevision }, s.signal);
      s.engine.updateSession(id, patch);
      expect((await waiting).listRevision).toBe(current.listRevision + 1);
    },
  );

  it("bumps the list for generated titles", async () => {
    const s = setup();
    const id = s.create();
    let finishTitle: ((value: { title: string; workItem: null }) => void) | undefined;
    s.provider.generateTitle = () => new Promise((resolve) => { finishTitle = resolve; });
    s.engine.command({ type: "send", commandId: "send", sessionId: id, text: "Work" });
    // Naming starts only after the turn's policy checks.
    await vi.waitFor(() => expect(finishTitle).toBeDefined());
    const current = await s.initial();
    const waiting = s.engine.watch({ known: {}, listRevision: current.listRevision }, s.signal);
    finishTitle!({ title: "Generated title", workItem: null });
    expect((await waiting).listRevision).toBe(current.listRevision + 1);
  });

  it("times out with no changes and clamps timeout values", async () => {
    const s = setup();
    const current = await s.initial();
    vi.useFakeTimers();
    const params = { known: {}, listRevision: current.listRevision };
    for (const timeoutMs of [undefined, SESSION_WATCH_MAX_MS + 1_000, 10, -1]) {
      const waiting = s.engine.watch({ ...params, timeoutMs }, s.signal);
      await vi.advanceTimersByTimeAsync(timeoutMs === undefined || timeoutMs > SESSION_WATCH_MAX_MS ? SESSION_WATCH_MAX_MS : Math.max(0, timeoutMs));
      expect(await waiting).toMatchObject({ timedOut: true, changed: [] });
      expect(s.engine.pendingWatchCount).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("cleans every listener and timer on abort, including a pre-aborted signal", async () => {
    const s = setup();
    const current = await s.initial();
    vi.useFakeTimers();
    const controller = new AbortController();
    const params = { known: {}, listRevision: current.listRevision };
    const waiting = s.engine.watch(params, controller.signal);
    const rejected = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(s.engine.pendingWatchCount).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await rejected;
    expect(s.engine.pendingWatchCount).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(s.engine.watch(params, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("close ends all waiting watches and rejects new watches", async () => {
    const s = setup();
    const current = await s.initial();
    vi.useFakeTimers();
    const params = { known: {}, listRevision: current.listRevision };
    const waits = [s.engine.watch(params, s.signal), s.engine.watch(params, s.signal)];
    const rejected = waits.map((wait) => expect(wait).rejects.toThrow("Host is stopping"));
    await s.engine.close();
    await Promise.all(rejected);
    expect(s.engine.pendingWatchCount).toBe(0);
    expect(getEventListeners(s.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(s.engine.watch(params, s.signal)).rejects.toThrow("Host is stopping");
  });

  it("cleans listeners and timers after a change and keeps waiting on unrelated saves", async () => {
    const s = setup();
    const id = s.create();
    const current = await s.initial();
    vi.useFakeTimers();
    const waiting = s.engine.watch({ known: { [id]: 1 }, listRevision: current.listRevision }, s.signal);
    // A model change is shown in the list too, so it moves the list revision.
    s.engine.command({ type: "configure", commandId: "settings", sessionId: id,
      model: "codex:other", modelSettings: {}, runtimeMode: "supervised" });
    const configured = await waiting;
    expect(configured.changed).toEqual([{ id, revision: 2 }]);
    expect(configured.listRevision).toBeGreaterThan(current.listRevision);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(s.signal, "abort")).toHaveLength(0);
    const controller = new AbortController();
    const listOnly = s.engine.watch({ known: {}, listRevision: configured.listRevision }, controller.signal);
    const rejected = expect(listOnly).rejects.toMatchObject({ name: "AbortError" });
    s.engine.updateSession(id, { title: s.store.session(id).session.title });
    expect(s.engine.pendingWatchCount).toBe(1);
    controller.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains the graceful shutdown message without adding a restart interruption", async () => {
    const s = setup();
    const id = s.create();
    s.engine.command({ type: "send", commandId: "closing-send", sessionId: id, text: "Work" });
    await vi.waitFor(() => expect(s.turn()).toBeDefined());
    await s.engine.close("update");
    const recovered = new HostEngine(s.store, { codex: s.provider }, {
      bootId: "next", startedAt: 20_000, lastStop: { at: 15_000, reason: "update" },
    });
    expect(s.store.session(id).session.blocks.filter((block) => block.role === "system"))
      .toEqual([expect.objectContaining({ text: hostInterruptedMessage("update") })]);
    await recovered.close();
  });

  it.each([null, [], { known: null }, { known: [] }, { known: { id: 1.5 } },
    { known: { ["x".repeat(129)]: 1 } }, { known: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`id-${i}`, 1])) },
    { known: {}, listRevision: 1.1 }, { known: {}, timeoutMs: NaN },
  ])("rejects invalid watch params %#", async (params) => {
    const s = setup();
    await expect(s.engine.watch(params as SessionWatchParams, s.signal)).rejects.toThrow("Invalid");
    expect(s.engine.pendingWatchCount).toBe(0);
  });

  it.each(["stopped", "update", "crashed", "rebooted", undefined] as const)("recovers running turns with reason %s exactly once", async (reason) => {
    const s = setup();
    const id = s.create();
    const value = s.store.session(id);
    s.store.save({ ...value, status: "running", revision: value.revision + 1 }, { type: "test" });
    const boot: HostBoot = { bootId: "recovery", startedAt: 20_000,
      ...(reason ? { lastStop: { at: null, reason } } : {}) };
    const recovered = new HostEngine(s.store, { codex: s.provider }, boot);
    const next = new HostEngine(s.store, { codex: s.provider }, boot);
    expect(s.store.session(id).session.blocks.filter((block) => block.role === "system"))
      .toEqual([expect.objectContaining({ text: hostInterruptedMessage(reason ?? "crashed") })]);
    await recovered.close();
    await next.close();
  });
});
