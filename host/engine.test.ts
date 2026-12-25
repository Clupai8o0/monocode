import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../src/integrations/harness/core/types";
import type { HostProvider } from "./providers";
import { HostEngine, parseCommand } from "./engine";
import { EngineOrchestrationHost } from "./orchestration";
import { HostStore } from "./store";
import { readAttachmentChunk, writeAttachmentChunk } from "./attachments";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setup(harness: "codex" | "claude" | "grok" = "codex", orchestrate = false) {
  const directory = mkdtempSync(join(tmpdir(), "monocode-engine-test-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = store.addProject(directory, "Test");
  const turns: Array<{ input: SendTurnInput; finish: () => void }> = [];
  const provider: HostProvider = {
    send: vi.fn(
      (input) =>
        new Promise<void>((resolve) => {
          turns.push({ input, finish: resolve });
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
    operatorPolicyPath: policyPath, cliPath: "/test/MonoCode",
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
    expect(run.allowedHarnesses).toEqual(["codex", "claude"]);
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
