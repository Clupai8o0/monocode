import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../src/integrations/harness/core/types";
import type { HostProvider } from "./providers";
import { applySessionSync, movedMessage, type HostCommand } from "../src/features/connections/model/protocol";
import { HostEngine, parseCommand } from "./engine";
import { HostStore } from "./store";
import { addAccount } from "./accounts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});
function setup(harness: "claude" | "codex" = "claude") {
  const directory = mkdtempSync(join(tmpdir(), "monocode-account-command-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = store.addProject(directory, "Test");
  for (const id of ["work", "other"]) {
    addAccount(directory, { id, provider: harness, home: directory });
  }
  addAccount(directory, { id: "wrong", provider: harness === "claude" ? "codex" : "claude", home: directory });
  const turns: Array<{ input: SendTurnInput; finish: () => void }> = [];
  const provider: HostProvider = {
    send: vi.fn((input: SendTurnInput) => new Promise<void>((finish) => turns.push({ input, finish }))),
    stop: vi.fn(async () => { turns.at(-1)?.finish(); }),
    cancel: vi.fn(async () => { turns.at(-1)?.finish(); }),
    bind: vi.fn(), approve: vi.fn(), answer: vi.fn(),
  };
  const engine = new HostEngine(store, { [harness]: provider });
  const create: HostCommand = {
    type: "create", commandId: "create", projectId: project.id,
    harness, model: `${harness}:test`, runtimeMode: "supervised", accountId: "work",
  };
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, store, project, engine, provider, turns, create };
}
const movedTo = { machine: "This Mac", machineId: "local", sessionId: "destination", branch: "work", at: 123 };
const configure = (sessionId: string, accountId?: string): HostCommand => ({
  type: "configure", commandId: `configure-${accountId}`, sessionId,
  model: "test", modelSettings: {}, runtimeMode: "supervised", ...(accountId ? { accountId } : {}),
});

describe("named host account commands", () => {
  it("uses the selected account for first-turn title generation and compaction", async () => {
    const { engine, store, create, provider, turns } = setup();
    provider.generateTitle = vi.fn(async () => null);
    provider.compact = (input) => provider.send({ ...input, text: "/compact" });
    const { sessionId } = engine.command(create);
    engine.command({ type: "send", commandId: "title", sessionId, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(provider.generateTitle).toHaveBeenCalledWith(expect.objectContaining({ providerAccountId: "work" }));
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    engine.command({ type: "compact", commandId: "compact", sessionId });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.providerAccountId).toBe("work");
    turns[1].finish();
  });

  it.each(["claude", "codex"] as const)("persists %s accounts and sends them to the provider on every turn", async (harness) => {
    const { engine, store, project, turns, provider, create } = setup(harness);
    const { sessionId } = engine.command(create);
    expect(store.session(sessionId)).toMatchObject({ accountId: "work", session: { providerAccountId: "work" } });
    expect(store.summaries(project.id)[0].accountId).toBe("work");
    engine.command({ type: "send", commandId: "send", sessionId, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].input.providerAccountId).toBe("work");
    turns[0].input.onEvent({ type: "session.providerBound", providerSessionId: "native-thread" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    expect(provider.bind).toHaveBeenLastCalledWith(sessionId, "native-thread", expect.any(String), "work");
    if (harness === "codex") {
      // Codex history stays in the old account's home, so a started chat keeps its account.
      expect(() => engine.command(configure(sessionId, "other"))).toThrow(/new chat/);
      expect(store.session(sessionId).accountId).toBe("work");
      engine.command(configure(sessionId, "work"));
      return;
    }
    engine.command(configure(sessionId, "other"));
    expect(store.session(sessionId)).toMatchObject({ accountId: "other", session: { providerAccountId: "other" } });
    engine.command({ type: "send", commandId: "next", sessionId, text: "More work" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].input.providerAccountId).toBe("other");
    turns[1].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    engine.command(configure(sessionId));
    expect(store.session(sessionId).accountId).toBe("other");
    engine.command(configure(sessionId, "default"));
    expect(store.session(sessionId).accountId).toBe("default");
  });

  it("rejects unknown, wrong-provider and malformed accounts without persisting commands", () => {
    const { engine, store, project, create } = setup();
    for (const accountId of ["missing", "wrong", "../bad", "", 42, null]) {
      expect(() => engine.command({ ...create, accountId })).toThrow(/account|Account/);
    }
    expect(store.sessions(project.id)).toHaveLength(0);
    const { sessionId } = engine.command(create);
    for (const accountId of ["missing", "wrong", "../bad"]) {
      expect(() => engine.command(configure(sessionId, accountId))).toThrow(/account|Account/);
    }
    expect(store.session(sessionId).accountId).toBe("work");
  });

  it("includes accountId in create and configure receipt signatures", () => {
    const { engine, create } = setup();
    const receipt = engine.command(create);
    expect(engine.command(create)).toEqual(receipt);
    expect(() => engine.command({ ...create, accountId: "other" })).toThrow("different payload");
    const command = configure(receipt.sessionId, "work");
    const configured = engine.command(command);
    expect(engine.command(command)).toEqual(configured);
    expect(() => engine.command({ ...command, accountId: "other" })).toThrow("different payload");
  });

  it("restores the account with provider conversation identity after host restart", async () => {
    const { engine, store, create, provider } = setup();
    const { sessionId } = engine.command(create);
    const value = store.session(sessionId);
    store.save({ ...value, revision: value.revision + 1, session: { ...value.session, providerSessionId: "native" } }, {});
    await engine.close();
    const recovered = new HostEngine(store, { claude: provider });
    expect(provider.bind).toHaveBeenLastCalledWith(sessionId, "native", expect.any(String), "work");
    await recovered.close();
  });

  // Codex refuses the switch once bound (see above), so this is Claude only.
  it.each(["claude"] as const)("retains the native %s account through configure, restart and a failed switch", async (harness) => {
    const { engine, store, create, provider, turns } = setup(harness);
    const { sessionId } = engine.command(create);
    engine.command({ type: "send", commandId: "first", sessionId, text: "Work" });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].input.onEvent({ type: "session.providerBound", providerSessionId: "native" });
    turns[0].finish();
    await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
    engine.command(configure(sessionId, "other"));
    await engine.close();
    const recovered = new HostEngine(store, { [harness]: provider });
    try {
      expect(provider.bind).toHaveBeenLastCalledWith(sessionId, "native", expect.any(String), "work");
      vi.mocked(provider.send).mockRejectedValueOnce(new Error("Transfer failed"));
      recovered.command({ type: "send", commandId: "failed-switch", sessionId, text: "More" });
      await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
      expect(provider.bind).toHaveBeenLastCalledWith(sessionId, "native", expect.any(String), "work");
      recovered.command({ type: "send", commandId: "successful-switch", sessionId, text: "Retry" });
      await vi.waitFor(() => expect(turns).toHaveLength(2));
      turns[1].input.onEvent({ type: "session.providerBound", providerSessionId: "new-native" });
      turns[1].finish();
      await vi.waitFor(() => expect(store.session(sessionId).status).toBe("idle"));
      expect(provider.bind).toHaveBeenLastCalledWith(sessionId, "new-native", expect.any(String), "other");
    } finally {
      await recovered.close();
    }
  });
});

describe("retired host sessions", () => {
  it("refuses moving a running turn", async () => {
    const { engine, create, turns, store } = setup();
    const { sessionId } = engine.command(create);
    engine.command({ type: "send", commandId: "send", sessionId, text: "Work" });
    expect(() => engine.command({ type: "retire", commandId: "move", sessionId, movedTo }))
      .toThrow("Stop the turn before moving this session");
    expect(store.session(sessionId).movedTo).toBeUndefined();
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns[0].finish();
  });

  it("records one durable move, deduplicates it and still syncs, archives and deletes", () => {
    const { engine, store, project, create } = setup();
    const { sessionId } = engine.command(create);
    const before = store.session(sessionId);
    const command = { type: "retire", commandId: "move", sessionId, movedTo };
    const receipt = engine.command(command);
    expect(engine.command(command)).toEqual(receipt);
    expect(() => engine.command({ ...command, commandId: "move-again" })).toThrow(movedMessage(movedTo));
    expect(() => engine.command({ ...command, movedTo: { ...movedTo, machine: "Other" } })).toThrow("different payload");
    const after = store.session(sessionId);
    expect(after.movedTo).toEqual(movedTo);
    expect(after.session.blocks).toEqual([{ id: "move", role: "system", text: movedMessage(movedTo) }]);
    expect(applySessionSync(before, store.sync(sessionId, before.revision))).toMatchObject({ movedTo });
    expect(store.sync(sessionId).kind).toBe("snapshot");
    expect(store.summaries(project.id)[0].movedTo).toEqual(movedTo);
    engine.updateSession(sessionId, { archived: true });
    expect(store.session(sessionId).archived).toBe(true);
    engine.deleteSession(sessionId);
    expect(store.sessions(project.id)).toEqual([]);
  });

  it.each(["send", "draft", "compact", "configure"] as const)("refuses %s with the move message", (type) => {
    const { engine, store, create } = setup();
    const { sessionId } = engine.command(create);
    engine.command({ type: "retire", commandId: "move", sessionId, movedTo });
    expect(() => engine.command({ ...configure(sessionId), type, commandId: "after-move", text: "More" }))
      .toThrow(movedMessage(movedTo));
    expect(store.session(sessionId).session.blocks).toHaveLength(1);
  });

  it.each([
    null, [], {}, { machine: 42 }, { machine: "x".repeat(201) }, { machineId: "x".repeat(201) },
    { sessionId: "x".repeat(201) }, { at: 1.1 }, { at: Number.MAX_SAFE_INTEGER + 1 },
    { branch: "x".repeat(256) }, { branch: 42 },
  ])("validates move fields: %j", (invalid) => {
    expect(() => parseCommand({ type: "retire", commandId: "move", sessionId: "source",
      movedTo: invalid === null || Array.isArray(invalid) ? invalid : { ...movedTo, ...invalid, ...(Object.keys(invalid).length ? {} : { machine: undefined }) },
    })).toThrow(/Invalid/);
  });

  it("accepts boundary lengths and an optional branch", () => {
    const command = { type: "retire", commandId: "move", sessionId: "source",
      movedTo: { machine: "x".repeat(200), machineId: "x".repeat(200), sessionId: "x".repeat(200), at: Number.MAX_SAFE_INTEGER },
    };
    expect(parseCommand(command)).toEqual(command);
    expect(parseCommand({ ...command, movedTo: { ...command.movedTo, branch: "x".repeat(255) } }).type).toBe("retire");
  });
});
