import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addAccount } from "./accounts";
import { orchestrationFixture, git } from "./orchestration.testkit";
import { APP_TURN_INACTIVE, CONTROL_ENV } from "./control-grants";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("background Operator", () => {
  async function setup() {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const otherCwd = join(f.directory, "other");
    const clientCwd = join(f.directory, "clients", "client");
    mkdirSync(otherCwd);
    mkdirSync(clientCwd, { recursive: true });
    const otherProject = f.store.addProject(otherCwd, "other");
    const clientProject = f.store.addProject(clientCwd, "client");
    writeFileSync(f.policyPath, JSON.stringify({ clientFolders: [join(f.directory, "clients")] }));
    const source = f.create();
    const same = f.create();
    const personal = f.create(false, otherProject.id);
    const client = f.create(false, clientProject.id);
    f.send(source, "[[fake:hang]]");
    await f.running(source);
    return { f, source, same, personal, client };
  }

  it("reads and sends personal sessions by ID without exposing client sessions", async () => {
    const { f, source, personal, client } = await setup();
    expect(await f.call(source, "sessions.read", { sessionId: personal }, "app")).toBeDefined();
    expect(await f.call(source, "sessions.send", { sessionId: personal, prompt: "[[fake:reply]] hello" }, "app")).toMatchObject({ submitted: true });
    await expect(f.call(source, "sessions.read", { sessionId: client }, "app")).rejects.toThrow("Session was not found");
    await expect(f.call(source, "sessions.send", { sessionId: client, prompt: "hello" }, "app")).rejects.toThrow("Session was not found");
    await vi.waitFor(() => expect(f.store.session(personal).status).toBe("idle"));
  });

  it("applies client folders and project rules written through a symlink", async () => {
    const { f, source, personal, client } = await setup();
    const clientsLink = join(f.directory, "clients-link");
    const sourceLink = join(f.directory, "source-link");
    symlinkSync(join(f.directory, "clients"), clientsLink);
    symlinkSync(f.cwd, sourceLink);
    writeFileSync(f.policyPath, JSON.stringify({ clientFolders: [clientsLink] }));
    expect(await f.call(source, "sessions.read", { sessionId: personal }, "app")).toBeDefined();
    await expect(f.call(source, "sessions.read", { sessionId: client }, "app")).rejects.toThrow("Session was not found");
    writeFileSync(f.policyPath, JSON.stringify({ projects: { [sourceLink]: { operator: false } } }));
    await expect(f.call(source, "sessions.read", { sessionId: personal }, "app")).rejects.toThrow("Operator is off");
  });

  it("reloads a malformed policy fail-closed across projects while retaining same-project calls", async () => {
    const { f, source, same, personal } = await setup();
    writeFileSync(f.policyPath, "{");
    await expect(f.call(source, "sessions.read", { sessionId: personal }, "app")).rejects.toThrow("Could not read Operator policy");
    expect(await f.call(source, "sessions.read", { sessionId: same }, "app")).toBeDefined();
    expect(await f.call(source, "sessions.list", {}, "app")).toMatchObject({ projects: [{ path: f.cwd }] });
    writeFileSync(f.policyPath, JSON.stringify({ version: 1 }));
    expect(await f.call(source, "sessions.read", { sessionId: personal }, "app")).toBeDefined();
    writeFileSync(f.policyPath, JSON.stringify({ version: 99 }));
    await expect(f.call(source, "sessions.send", { sessionId: personal, prompt: "hello" }, "app")).rejects.toThrow("version must be 1");
  });

  it("supports start, draft, list, stop, archive and host models", async () => {
    const { f, source, same } = await setup();
    const models = await f.call(source, "models.list", {}, "app") as any;
    expect(models.harnesses.map((value: any) => value.id)).toEqual(["claude"]);
    expect(await f.call(source, "sessions.draft", { sessionId: same, prompt: "later" }, "app")).toMatchObject({ saved: true });
    const started = await f.call(source, "sessions.start", { prompt: "[[fake:hang]] child" }, "app") as { id: string };
    await f.running(started.id);
    const list = await f.call(source, "sessions.list", {}, "app") as any;
    expect(list.sessions.find((value: any) => value.id === same)).toMatchObject({ hasDraft: true });
    expect(await f.call(source, "sessions.stop", { sessionId: started.id }, "app")).toMatchObject({ stopped: true });
    expect(await f.call(source, "sessions.archive", { sessionId: started.id }, "app")).toMatchObject({ archived: true });
    expect(f.store.session(started.id).archived).toBe(true);
  });

  it("bounds internal IDs for long request IDs and nested session launches", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    let source = f.create();
    for (let i = 0; i < 4; i++) {
      const call = { sessionId: source, namespace: "app" as const, action: "sessions.start", input: { prompt: "later", draft: true }, requestId: "r".repeat(128) };
      const result = await f.engine.control.handle(call) as { id: string };
      expect(result.id.length).toBeLessThanOrEqual(128);
      expect(await f.engine.control.handle(call)).toEqual(result);
      source = result.id;
    }
  });

  it("does not launch in a separately registered client worktree through a personal project", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const clientCwd = join(f.directory, "client-worktree");
    git(f.cwd, "worktree", "add", "--detach", clientCwd, "HEAD");
    f.store.addProject(clientCwd, "client");
    writeFileSync(f.policyPath, JSON.stringify({ projects: { [clientCwd]: { client: true } } }));
    const source = f.create();
    await expect(f.call(source, "sessions.start", { prompt: "hello", worktreeCwd: clientCwd }, "app")).rejects.toThrow("client project");
  });

  it("walls existing unregistered client checkouts off in both directions", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const clientRoot = join(f.directory, "clients");
    const clientCwd = join(clientRoot, "worker");
    git(f.cwd, "worktree", "add", "--detach", clientCwd, "HEAD");
    writeFileSync(f.policyPath, JSON.stringify({ clientFolders: [clientRoot] }));
    const source = f.create();
    const target = f.engine.command({ type: "create", commandId: "restricted-checkout", projectId: f.store.session(source).projectId,
      harness: "claude", model: "claude:sonnet-5", runtimeMode: "supervised", worktreeCwd: clientCwd }).sessionId;
    await expect(f.call(source, "sessions.read", { sessionId: target }, "app")).rejects.toThrow("Session was not found");
    await expect(f.call(target, "sessions.send", { sessionId: source, prompt: "hello" }, "app")).rejects.toThrow("client project");
    await expect(f.call(target, "sessions.start", { prompt: "hello", worktreeCwd: f.cwd }, "app")).rejects.toThrow("client project");
    writeFileSync(f.policyPath, "{");
    await expect(f.call(source, "sessions.read", { sessionId: target }, "app")).rejects.toThrow("Could not read Operator policy");
    await expect(f.call(target, "sessions.read", { sessionId: source }, "app")).rejects.toThrow("Could not read Operator policy");
    await expect(f.call(source, "sessions.start", { prompt: "hello", worktreeCwd: clientCwd }, "app")).rejects.toThrow("Could not read Operator policy");
    expect(await f.call(source, "sessions.read", { sessionId: f.create() }, "app")).toBeDefined();
  });

  it("does not list another project's private orchestration workers", async () => {
    const { f, source, personal } = await setup();
    const worker = f.engine.command({ type: "create", commandId: "private-worker", projectId: f.store.session(personal).projectId,
      harness: "claude", model: "claude:sonnet-5", runtimeMode: "supervised" }, { orchestrationLeadId: personal }).sessionId;
    const list = await f.call(source, "sessions.list", { project: "other" }, "app") as any;
    expect(list.sessions.map((session: any) => session.id)).toEqual([personal]);
    expect(list.sessions.map((session: any) => session.id)).not.toContain(worker);
  });

  it.each(["notes.list", "memory.read", "habits.list", "artifacts.list", "folders.list", "worktrees.list", "soul.read", "chat.card", "sessions.delete"])("rejects unavailable action %s explicitly", async (action) => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    await expect(f.call(f.create(), action, {}, "app")).rejects.toThrow(`${action} is not available in background sessions yet`);
  });

  it("injects only the child's credentials, keeps them out of snapshots and SQLite, and expires access", async () => {
    for (const key of CONTROL_ENV) {
      vi.stubEnv(key, "another-session-secret");
    }
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    const otherCwd = join(f.directory, "independent");
    mkdirSync(otherCwd);
    const other = f.create(false, f.store.addProject(otherCwd, "independent").id);
    f.send(lead, "[[fake:hang]]");
    await f.running(lead);
    f.send(other, "[[fake:hang]]");
    await f.running(other);
    const [leadEnv, otherEnv] = f.envs().map((entry) => entry.env);
    expect(leadEnv.MONOCODE_CONTROL_TOKEN).toHaveLength(64);
    expect(leadEnv.MONOCODE_APP_TOKEN).toHaveLength(64);
    expect(otherEnv.MONOCODE_CONTROL_TOKEN).toBeUndefined();
    expect(otherEnv.MONOCODE_APP_TOKEN).not.toBe(leadEnv.MONOCODE_APP_TOKEN);
    expect(otherEnv.MONOCODE_APP_ENDPOINT).toBe(f.endpoint);
    expect(f.engine.control.grants.resolve("app", otherEnv.MONOCODE_APP_TOKEN)).toBe(other);
    writeFileSync(f.policyPath, JSON.stringify({ projects: { [otherCwd]: { operator: false } } }));
    expect(() => f.engine.control.grants.resolve("app", otherEnv.MONOCODE_APP_TOKEN)).toThrow(APP_TURN_INACTIVE);
    writeFileSync(f.policyPath, "{}");
    await f.engine.stopSession(other);
    expect(() => f.engine.control.grants.resolve("app", otherEnv.MONOCODE_APP_TOKEN)).toThrow(APP_TURN_INACTIVE);
    const tokens = [leadEnv.MONOCODE_APP_TOKEN, leadEnv.MONOCODE_CONTROL_TOKEN, otherEnv.MONOCODE_APP_TOKEN, "another-session-secret"];
    for (const token of tokens) {
      expect(JSON.stringify(f.store.sessions())).not.toContain(token);
      for (const file of ["host.db", "host.db-wal"]) {
        if (existsSync(join(f.directory, file))) {
          expect(readFileSync(join(f.directory, file)).includes(Buffer.from(token))).toBe(false);
        }
      }
    }
  });

  describe("role-only sessions.start accounts", () => {
    it("uses the same snapshot for models.list and a role launch", async () => {
      const f = await orchestrationFixture(false, true);
      cleanups.push(() => f.close());
      const source = f.create();
      const now = Date.now();
      const resetsAt = now + 14 * 3_600_000;
      writeFileSync(f.policyPath, JSON.stringify({ version: 1, models: { frontend: [
        { harness: "codex", model: "codex:gpt-fake", weight: 90 },
        { harness: "claude", model: "claude:sonnet-5", weight: 50 },
      ] } }));
      writeFileSync(join(f.directory, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now, meters: {
          claude: [{ id: "default", usedPercent: 57, windowMinutes: 10_080, resetsAt, headroom: 43, updatedAt: now }],
        },
      }));
      const listed = await f.call(source, "models.list", {}, "app") as any;
      expect(listed.harnesses[0].routing.state).toBe("burn");
      expect(listed.harnesses[0].accounts[0]).toMatchObject({ resetsAt, burn: true });
      const result = await f.call(source, "sessions.start", { prompt: "piece", role: "frontend", draft: true }, "app");
      expect(result).toMatchObject({ harness: "claude", note: "Claude first: 43% left, resets in 14h" });
    });

    async function roleSetup(withCodex = false) {
      const f = await orchestrationFixture(false, withCodex);
      cleanups.push(() => f.close());
      for (const [id, provider] of [["work", "claude"], ["other", "codex"]] as const) {
        mkdirSync(join(f.directory, `home-${id}`));
        addAccount(f.directory, { id, provider, home: join(f.directory, `home-${id}`) });
      }
      writeFileSync(f.policyPath, JSON.stringify({ version: 1, models: { frontend: [{ harness: "claude", model: "claude:sonnet-5", weight: 50 }] } }));
      const source = f.engine.command({ type: "create", commandId: "src", projectId: f.store.projects()[0].id,
        harness: "claude", model: "claude:sonnet-5", runtimeMode: "full-access", accountId: "work" }).sessionId;
      return { f, source };
    }

    it("ranks a pinned login instead of the source login for a role launch", async () => {
      const { f, source } = await roleSetup(true);
      const now = Date.now();
      const meter = { updatedAt: now, usedPercent: 57, headroom: 43, windowMinutes: 10_080, resetsAt: now + 3_600_000 };
      writeFileSync(f.policyPath, JSON.stringify({ version: 1, models: { frontend: [
        { harness: "codex", model: "codex:gpt-fake", weight: 90 },
        { harness: "claude", model: "claude:sonnet-5", weight: 30 },
      ] } }));
      writeFileSync(join(f.directory, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now, auto: { claude: false }, meters: { claude: [
          { ...meter, id: "work" }, { ...meter, id: "default", resetsAt: null },
        ] },
      }));
      const input = { prompt: "piece", draft: true, role: "frontend" };
      expect(await f.call(source, "sessions.start", input, "app")).toMatchObject({ harness: "claude", account: "work" });
      expect(await f.call(source, "sessions.start", { ...input, account: "default" }, "app")).toMatchObject({ harness: "codex" });
    });

    it.each([undefined, false])("keeps the inherited login and ignores another login's burn with Auto %s", async (auto) => {
      const { f, source } = await roleSetup();
      const now = Date.now();
      const meter = { updatedAt: now, usedPercent: 57, headroom: 43, windowMinutes: 10_080, resetsAt: now + 3_600_000 };
      const input = { prompt: "piece", draft: true, role: "frontend" };
      for (const burning of ["default", "work"]) {
        writeFileSync(join(f.directory, "harness-quota.json"), JSON.stringify({
          v: 1, savedAt: now, auto: { claude: auto, codex: true },
          meters: { claude: ["default", "work"].map((id) => ({
            ...meter, id, resetsAt: id === burning ? meter.resetsAt : null,
          })) },
        }));
        const result = await f.call(source, "sessions.start", input, "app");
        expect(result).toMatchObject({ account: "work" });
        const listed = await f.call(source, "models.list", {}, "app") as any;
        expect(listed.harnesses[0].routing.state).toBe(burning === "work" ? "burn" : "normal");
      }
    });

    it("uses the registered burning login for an automatic role but respects explicit picks", async () => {
      const { f, source } = await roleSetup();
      const now = Date.now();
      const meter = { updatedAt: now, usedPercent: 57, headroom: 43, windowMinutes: 10_080, resetsAt: now + 3_600_000 };
      writeFileSync(join(f.directory, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now, auto: { claude: true }, meters: { claude: [
          { ...meter, id: "only-in-window", resetsAt: now + 60_000 },
          { ...meter, id: "default" }, { ...meter, id: "work", resetsAt: now + 4 * 3_600_000 },
        ] },
      }));
      const input = { prompt: "piece", draft: true, role: "frontend" };
      expect(await f.call(source, "sessions.start", input, "app")).toMatchObject({ account: "default" });
      expect(await f.call(source, "sessions.start", { ...input, account: "work" }, "app")).toMatchObject({ account: "work" });
      const listed = await f.call(source, "models.list", {}, "app") as any;
      expect(listed.harnesses[0].routing.resetsAt).toBe(meter.resetsAt);
    });

    it("accepts an account models.list returned", async () => {
      const { f, source } = await roleSetup();
      const listed = await f.call(source, "models.list", {}, "app") as any;
      expect(listed.harnesses[0].accounts.map((a: any) => a.id)).toContain("work");
      const result = await f.call(source, "sessions.start", { prompt: "[[fake:hang]]", role: "frontend", account: "work" }, "app") as any;
      expect(result.account).toBe("work");
      expect(f.store.session(result.id).accountId).toBe("work");
    });

    it("inherits the source account when the role picks the same harness", async () => {
      const { f, source } = await roleSetup();
      const result = await f.call(source, "sessions.start", { prompt: "[[fake:hang]]", role: "frontend" }, "app") as any;
      expect(result.account).toBe("work");
      expect(f.store.session(result.id).accountId).toBe("work");
    });

    it("refuses an account of another harness", async () => {
      const { f, source } = await roleSetup();
      await expect(f.call(source, "sessions.start", { prompt: "x", role: "frontend", account: "other" }, "app"))
        .rejects.toThrow("does not belong to claude");
    });
  });
});
