import { afterEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { Readable } from "node:stream";
import { HostEngine } from "./engine";
import { HostStore } from "./store";
import { createHostRpc, createHostServer } from "./server";
import { HostChildBackend } from "./child-backend";
import { configureChildBackend } from "../src/integrations/harness/core/child";
import type { SendTurnInput } from "../src/integrations/harness/core/types";
import type { RemoteProvider } from "../src/features/connections/model/protocol";
import { addAccount } from "./accounts";

const modelProbe = vi.hoisted(() => vi.fn());
vi.mock("../src/integrations/harness/providers/codex/codexCatalog", () => ({
  discoverCodexModels: modelProbe,
}));
// Catalog tests point the host at a stand-in provider CLI.
const binaries: { codex?: string } = {};
configureChildBackend(new HostChildBackend(binaries));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup(providers: RemoteProvider[] = ["codex"], cliPath?: string, serverOptions?: { prewarmModels?: boolean; unavailableProviders?: Partial<Record<RemoteProvider, string>> }) {
  const directory = mkdtempSync(join(tmpdir(), "monocode-server-test-"));
  const store = new HostStore(join(directory, "host.db"));
  let turn: SendTurnInput | undefined;
  let finish = () => {};
  const send = vi.fn((input: SendTurnInput) => {
    turn = input;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  const engine = new HostEngine(store, {
    codex: {
      send,
      stop: async () => finish(),
      cancel: async () => finish(),
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  }, undefined, { cliPath });
  // Follow production's canonicalization, including Windows 8.3 paths such
  // as RUNNER~1 in the CI runner's temporary directory.
  const project = await engine.openProject(directory);
  const server = createHostServer(engine, providers, undefined, serverOptions);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    store.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  const first = store.issueDevice("Laptop");
  const second = store.issueDevice("Other computer");
  const call = async (
    method: string,
    params: unknown = {},
    token = first.token,
    overrides: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify({
        version: 1,
        environmentId: store.environmentId,
        method,
        params,
        ...overrides,
      }),
    });
    return {
      status: response.status,
      value: (await response.json()) as { result?: any; error?: string },
    };
  };
  cleanups.push(async () => {
    await engine.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    url,
    server,
    directory,
    engine,
    store,
    project,
    call,
    first,
    second,
    send,
    turn: () => turn!,
    finish: () => finish(),
  };
}

function syncFixture() {
  const store = new HostStore(":memory:");
  const engine = new HostEngine(store, {});
  const server = createHostServer(engine, []);
  cleanups.push(async () => {
    await engine.close();
    store.close();
  });
  const first = store.issueDevice("Laptop");
  const second = store.issueDevice("Desktop");
  const call = (method: string, params: unknown, token = first.token) =>
    new Promise<{ status: number; value: any }>((resolve) => {
      const request = JSON.stringify({ version: 1, environmentId: store.environmentId, method, params });
      const input = Object.assign(Readable.from([Buffer.from(request)]), {
        method: "POST", url: "/rpc", headers: { authorization: `Bearer ${token}` },
      });
      server.emit("request", input, {
        status: 200,
        once() {},
        setHeader() {},
        writeHead(status: number) { this.status = status; return this; },
        end(body: string) { resolve({ status: this.status, value: JSON.parse(body) }); },
      });
    });
  return { call, second };
}

describe("remote host API", () => {
  it("authenticates all secrets methods and rejects unsafe names and references", async () => {
    const { call } = syncFixture();
    const ref = "op://Agents/deploy/token";
    expect((await call("environment.describe", {})).value.result.capabilities).toContain("secrets");
    for (const method of ["list", "set", "remove", "check"]) {
      expect((await call(`secrets.${method}`, { name: "KEY", ref }, "invalid")).status).toBe(401);
    }
    for (const name of [
      null, ["KEY"], "", "1KEY", "bad", "BAD-KEY", "X".repeat(65), "PATH", "HOME", "USER",
      "SHELL", "PWD", "TMPDIR", "NODE_OPTIONS", "NODE_PATH", "NODE_DEBUG", "LD_PRELOAD", "LD_LIBRARY_PATH",
      "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE", "NODE_REDIRECT_WARNINGS",
      "DYLD_LIBRARY_PATH", "MONOCODE_HOST", "OP_SERVICE_ACCOUNT_TOKEN", "CLAUDE_CONFIG_DIR",
      "CLAUDE_SECURESTORAGE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME", "OPENAI_API_KEY", "CODEX_API_KEY",
      "CODEX_ACCESS_TOKEN", "OPENROUTER_API_KEY",
    ]) {
      expect((await call("secrets.set", { name, ref })).status).toBe(400);
    }
    for (const invalid of [
      [ref], "private-value", "op://Other/deploy/token", "op://agents/deploy/token", "op://Agents/foo",
      "op://Agents//key", "op://Agents/a/b/c/d", "op://Agents/a/ b", "op://Agents/a/b\0c",
    ]) {
      const reply = await call("secrets.set", { name: "KEY", ref: invalid });
      expect(reply.status).toBe(400);
      expect(reply.value.error).not.toContain("private-value");
    }
    expect((await call("secrets.list", {})).value.result).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("checks local references without returning values or syncing them", async () => {
    const { call } = syncFixture();
    const directory = mkdtempSync(join(tmpdir(), "monocode-secret-rpc-"));
    const token = join(directory, "token");
    const binary = join(directory, "op");
    writeFileSync(binary, `#!${process.execPath}
      process.stdout.write("private-value");
      if (process.argv[4].endsWith("/missing")) {
        process.stderr.write("not found: " + process.env.OP_SERVICE_ACCOUNT_TOKEN);
        process.exitCode = 1;
      }
    `, { mode: 0o700 });
    vi.stubEnv("MONOCODE_OP_TOKEN_FILE", token);
    vi.stubEnv("MONOCODE_OP_BIN", binary);
    try {
      const entry = { name: "_KEY_1", ref: "op://Agents/item/section/password" };
      const missing = { name: "OTHER", ref: "op://Agents/item/missing" };
      expect((await call("secrets.set", entry)).status).toBe(200);
      expect((await call("secrets.check", {})).value.result).toEqual({
        tokenPresent: false, results: { _KEY_1: expect.stringMatching(/token/i) },
      });
      writeFileSync(token, "private-token", { mode: 0o600 });
      await call("secrets.set", missing);
      expect((await call("secrets.check", {})).value.result).toEqual({
        tokenPresent: true, results: { _KEY_1: "ok", OTHER: "not found" },
      });
      expect((await call("secrets.set", { ...missing, name: entry.name })).status).toBe(200);
      expect((await call("secrets.remove", { name: missing.name })).status).toBe(200);
      expect((await call("secrets.list", {})).value.result).toEqual([{ ...missing, name: entry.name }]);
      expect((await call("sync.get", { name: "secrets" })).value.result).toEqual({ body: null, rev: 0 });
      vi.stubEnv("MONOCODE_OP_BIN", join(directory, "absent"));
      await call("secrets.set", entry);
      expect((await call("secrets.check", {})).value.result).toEqual({
        tokenPresent: true, results: { _KEY_1: "op is not installed" },
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("shares versioned sync documents only with authenticated devices", async () => {
    const { call, second } = syncFixture();
    const name = "profile";
    const body = '{"schema":1}';
    const put = { name, body, baseRev: 0 };
    expect((await call("sync.get", { name }, "invalid")).status).toBe(401);
    expect((await call("sync.put", put, "invalid")).status).toBe(401);
    expect((await call("sync.get", { name })).value.result).toEqual({ body: null, rev: 0 });
    expect((await call("sync.put", put)).value.result).toEqual({ ok: true, rev: 1 });
    expect((await call("sync.put", { ...put, body: "{}" }, second.token)).value.result)
      .toEqual({ ok: false, conflict: true, body, rev: 1 });
    expect((await call("sync.get", { name }, second.token)).value.result).toEqual({ body, rev: 1 });
    expect((await call("sync.put", { ...put, body: "[]", baseRev: 1 })).value.result)
      .toEqual({ ok: true, rev: 2 });
    expect((await call("sync.get", { name })).value.result).toEqual({ body: "[]", rev: 2 });
  });

  it("rejects invalid document names, revisions, malformed JSON and over 2 MiB of UTF-8", async () => {
    const { call } = syncFixture();
    const put = { name: "profile", baseRev: 0, body: "{}" };
    for (const name of ["", "UPPER", "a/b", "a".repeat(41), 1]) {
      expect((await call("sync.get", { name })).status).toBe(400);
      expect((await call("sync.put", { ...put, name })).status).toBe(400);
    }
    const body = JSON.stringify("é".repeat(1024 * 1024 - 1));
    for (const invalid of [{ baseRev: -1 }, { baseRev: "0" }, { body: {} }, { body: "{" }, { body: body + " " }]) {
      expect((await call("sync.put", { ...put, ...invalid })).status).toBe(400);
    }
    expect((await call("sync.put", { ...put, body })).value.result).toEqual({ ok: true, rev: 1 });
  });

  it("refuses a new chat on a harness the host did not find at startup", async () => {
    // The engine has a codex provider, but discovery only found claude.
    const s = await setup(["claude"]);
    const refused = await s.call("commands.dispatch", { type: "create", commandId: "unoffered",
      projectId: s.project.id, harness: "codex", model: "codex:test", runtimeMode: "supervised" });
    expect(refused.value.error).toMatch(/codex is not available on this host; choose claude/);
    expect(s.store.summaries(s.project.id)).toEqual([]);
  });

  it("advertises accounts and returns their public fields without homes", async () => {
    const s = await setup();
    expect((await s.call("accounts.list")).value.result).toEqual([]);
    addAccount(s.directory, { id: "work", provider: "codex", label: "Work", home: s.directory });
    expect((await s.call("environment.describe")).value.result.capabilities).toContain("accounts");
    expect(await s.call("accounts.list")).toEqual({ status: 200, value: {
      result: [{ id: "work", provider: "codex", label: "Work" }],
    } });
    expect((await s.call("accounts.list", {}, "invalid")).status).toBe(401);
  });

  it("reports broken account registries without exposing host paths", async () => {
    const s = await setup();
    writeFileSync(join(s.directory, "accounts.json"), JSON.stringify([
      { id: "work", provider: "codex", label: "Work", home: "private-relative-path" },
    ]));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await s.call("accounts.list");
      expect(response.status).toBe(400);
      expect(response.value.error).toContain("accounts.json");
      expect(response.value.error).not.toContain("private-relative-path");
      expect(response.value.error).not.toContain(s.directory);
    } finally {
      logged.mockRestore();
    }
  });
  it("offers background orchestration only when started with the app's CLI path", async () => {
    const s = await setup(["codex"], "/test/MonoCode");
    const descriptor = (await s.call("environment.describe")).value.result;
    expect(descriptor.capabilities).toContain("sessions.orchestrate");
  });
  it("describes its boot and supports watches through create, send, and delete", async () => {
    const s = await setup();
    const descriptor = (await s.call("environment.describe")).value.result;
    expect(descriptor.boot).toEqual(s.engine.boot);
    expect(descriptor.capabilities).toContain("sessions.watch");
    // Without the app's CLI path, leads could not call back, so none are offered.
    expect(descriptor.capabilities).not.toContain("sessions.orchestrate");
    expect(s.server.requestTimeout).toBeGreaterThan(25_000);
    expect(s.server.headersTimeout).toBeLessThanOrEqual(s.server.requestTimeout);
    expect(s.server.timeout).toBe(0);
    const current = (await s.call("sessions.watch", { known: {} })).value.result;
    expect(current).toMatchObject({ bootId: descriptor.boot.bootId, timedOut: false });
    const creating = s.call("sessions.watch", { known: {}, listRevision: current.listRevision });
    await vi.waitFor(() => expect(s.engine.pendingWatchCount).toBe(1));
    const create = await s.call("commands.dispatch", { type: "create", commandId: "watch-create",
      projectId: s.project.id, harness: "codex", model: "codex:test", runtimeMode: "supervised" });
    const id = create.value.result.sessionId;
    const created = (await creating).value.result;
    expect(created.listRevision).toBe(current.listRevision + 1);
    const sending = s.call("sessions.watch", { known: { [id]: 1 }, listRevision: created.listRevision });
    await vi.waitFor(() => expect(s.engine.pendingWatchCount).toBe(1));
    const start = performance.now();
    await s.call("commands.dispatch", { type: "send", commandId: "watch-send", sessionId: id, text: "Work" });
    expect((await sending).value.result.changed).toEqual([{ id, revision: 2 }]);
    expect(performance.now() - start).toBeLessThan(200);
    s.finish();
    await vi.waitFor(() => expect(s.store.session(id).status).toBe("idle"));
    const revision = s.store.session(id).revision;
    const settled = (await s.call("sessions.watch", { known: {} })).value.result;
    const deleting = s.call("sessions.watch", { known: { [id]: revision }, listRevision: settled.listRevision });
    await vi.waitFor(() => expect(s.engine.pendingWatchCount).toBe(1));
    await s.call("sessions.delete", { sessionId: id, projectId: s.project.id });
    expect((await deleting).value.result).toMatchObject({
      listRevision: settled.listRevision + 1, changed: [{ id, revision: -1 }], timedOut: false,
    });
  });

  it("answers watch mismatches and timeouts and rejects invalid known revisions", async () => {
    const s = await setup();
    const current = (await s.call("sessions.watch", { known: {} })).value.result;
    expect((await s.call("sessions.watch", { known: {}, listRevision: current.listRevision, bootId: "old" })).value.result)
      .toMatchObject({ timedOut: false, changed: [] });
    expect((await s.call("sessions.watch", { known: { missing: 1 }, listRevision: current.listRevision })).value.result)
      .toMatchObject({ changed: [{ id: "missing", revision: -1 }] });
    expect((await s.call("sessions.watch", { known: {}, listRevision: current.listRevision, timeoutMs: 10 })).value.result)
      .toMatchObject({ timedOut: true, changed: [] });
    expect((await s.call("sessions.watch", { known: { bad: 1.1 } })).status).toBe(400);
  });

  it("aborts a disconnected watch and clears its timer", async () => {
    const s = await setup();
    const current = (await s.call("sessions.watch", { known: {} })).value.result;
    const timer = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    try {
      const req = request(s.url, { method: "POST", agent: false,
        headers: { Authorization: `Bearer ${s.first.token}` } });
      req.on("error", () => { /* expected when this client disconnects */ });
      req.end(JSON.stringify({ version: 1, environmentId: s.store.environmentId,
        method: "sessions.watch", params: { known: {}, listRevision: current.listRevision } }));
      await vi.waitFor(() => expect(s.engine.pendingWatchCount).toBe(1));
      const index = timer.mock.calls.findIndex((call) => call[1] === 25_000);
      expect(index).toBeGreaterThanOrEqual(0);
      const handle = timer.mock.results[index].value;
      req.destroy();
      await vi.waitFor(() => expect(s.engine.pendingWatchCount).toBe(0));
      expect(cleared).toHaveBeenCalledWith(handle);
    } finally {
      timer.mockRestore();
      cleared.mockRestore();
    }
  });

  it("rejects a credential revoked while its request body is arriving", async () => {
    const s = await setup();
    const looked = vi.spyOn(s.store, "deviceOf");
    const body = JSON.stringify({ version: 1, environmentId: s.store.environmentId,
      method: "commands.dispatch", params: { type: "create", commandId: "revoked-create",
        projectId: s.project.id, harness: "codex", model: "codex:test", runtimeMode: "supervised" } });
    let req: ReturnType<typeof request>;
    const response = new Promise<number | undefined>((resolve, reject) => {
      req = request(s.url, { method: "POST", headers: {
        Authorization: `Bearer ${s.first.token}`, "Content-Length": Buffer.byteLength(body),
      } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      req.on("error", reject);
      req.write(body.slice(0, 1));
    });
    await vi.waitFor(() => expect(looked).toHaveBeenCalledTimes(1));
    s.store.revokeDevice(s.first.id);
    req!.end(body.slice(1));
    expect(await response).toBe(401);
    expect(s.store.summaries(s.project.id)).toEqual([]);
  });

  it("uploads an authenticated attachment and sends its host path to the provider", async () => {
    const s = await setup();
    const id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const upload = { id, offset: 0, size: 5, data: Buffer.from("hello").toString("base64") };
    expect((await s.call("attachments.upload", upload, "invalid")).status).toBe(401);
    expect((await s.call("attachments.upload", upload)).value.result).toEqual({ offset: 5 });
    const created = await s.call("commands.dispatch", { type: "create", commandId: "upload-create",
      projectId: s.project.id, harness: "codex", model: "codex:test", runtimeMode: "supervised" });
    const sessionId = created.value.result.sessionId;
    const sent = await s.call("commands.dispatch", { type: "send", commandId: "upload-send",
      sessionId, text: "Read this", attachments: [{ id, name: "notes.txt",
        mimeType: "text/plain", kind: "file", size: 5 }] });
    expect(sent.status).toBe(200);
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(1));
    expect(s.turn().attachments?.[0].path).toContain(id);
    s.finish();
  });
  it("applies card actions to the owning project and lists their saved state", async () => {
    const s = await setup();
    const create = await s.call("commands.dispatch", {
      type: "create",
      commandId: "card-session",
      projectId: s.project.id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const sessionId = create.value.result.sessionId;
    const changed = await s.call("sessions.update", {
      projectId: s.project.id,
      sessionId,
      title: "Codex · Card title",
      pinned: true,
    });
    expect(changed.status).toBe(200);
    expect((await s.call("sessions.list", { projectId: s.project.id })).value.result[0])
      .toMatchObject({ id: sessionId, title: "Codex · Card title", pinned: true, model: "codex:test" });
    expect((await s.call("sessions.update", {
      projectId: "wrong-project", sessionId, archived: true,
    })).status).not.toBe(200);
    expect((await s.call("sessions.delete", {
      projectId: "wrong-project", sessionId,
    })).status).not.toBe(200);
    expect((await s.call("sessions.delete", {
      projectId: s.project.id, sessionId,
    })).status).toBe(200);
    expect((await s.call("sessions.list", { projectId: s.project.id })).value.result).toEqual([]);
  });

  it("lists, creates, and selects registered remote worktrees through RPC", async () => {
    const s = await setup();
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: s.project.cwd });
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    git("checkout", "-q", "-b", "main");
    writeFileSync(join(s.project.cwd, ".gitignore"), "host.db*\n");
    writeFileSync(join(s.project.cwd, "file.txt"), "initial\n");
    git("add", ".gitignore", "file.txt");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "-m",
      "initial",
    );

    const branch = await s.call("git.createBranch", {
      projectId: s.project.id,
      branch: "feature",
    });
    expect(branch.value.result.current).toBe("feature");
    expect(
      (await s.call("git.switch", { projectId: s.project.id, branch: "main" }))
        .value.result.current,
    ).toBe("main");
    // Prime the allowed-root cache before creating a checkout.
    expect((await s.call("workspace.run", { command: "list_dir", args: { path: s.project.cwd } })).status).toBe(200);
    const created = await s.call("git.worktreeCreate", {
      projectId: s.project.id,
      branch: "feature",
      base: "HEAD",
      existing: true,
    });
    expect(created.status).toBe(200);
    const tree = created.value.result;
    cleanups.push(async () =>
      rmSync(join(s.project.cwd, "..", `${s.project.name}-worktrees`), {
        recursive: true,
        force: true,
      }),
    );
    expect(tree.branch).toBe("feature");
    expect((await s.call("workspace.run", { command: "read_text_file", args: {
      path: join(tree.path, "file.txt"),
    } })).value.result).toBe("initial\n");
    expect(
      (await s.call("git.worktrees", { projectId: s.project.id })).value.result
        .worktrees,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: tree.path, branch: "feature" }),
      ]),
    );

    const opened = await s.call("commands.dispatch", {
      type: "create",
      commandId: "in-worktree",
      projectId: s.project.id,
      worktreeCwd: tree.path,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    expect(opened.status).toBe(200);
    expect(s.store.session(opened.value.result.sessionId).session.cwd).toBe(
      tree.path,
    );
    expect((await s.call("sessions.list", { projectId: s.project.id })).value.result[0])
      .toMatchObject({
        id: opened.value.result.sessionId,
        branch: "feature",
        worktreeCwd: tree.path,
        repo: s.project.name,
      });
    expect(
      (
        await s.call("commands.dispatch", {
          type: "create",
          commandId: "outside-worktree",
          projectId: s.project.id,
          worktreeCwd: tmpdir(),
          harness: "codex",
          model: "codex:test",
          runtimeMode: "supervised",
        })
      ).value.error,
    ).toContain("available worktree");

    writeFileSync(join(tree.path, "file.txt"), "changed\n");
    expect(
      (await s.call("git.diff", { projectId: s.project.id, cwd: tree.path }))
        .value.result,
    ).toContain("changed");
  });
  it("reports startup resolution failures without advertising unavailable providers", async () => {
    const reason = "Antigravity CLI (agy) not found. Install Antigravity, or set its path in Settings.";
    const directory = mkdtempSync(join(tmpdir(), "monocode-unavailable-"));
    const store = new HostStore(join(directory, "host.db"));
    const engine = new HostEngine(store, {});
    const server = createHostServer(engine, ["codex"], undefined, { unavailableProviders: { antigravity: reason } });
    const { token } = store.issueDevice("test");
    const call = (method: string, params = {}) => new Promise<{ status: number; value: any }>((resolve) => {
      const input = Object.assign(Readable.from([Buffer.from(JSON.stringify({ version: 1, environmentId: store.environmentId, method, params }))]), {
        method: "POST", url: "/rpc", headers: { authorization: `Bearer ${token}` },
      });
      const output = {
        status: 200,
        once() {},
        setHeader() {},
        writeHead(status: number) { this.status = status; return this; },
        end(body: string) { resolve({ status: this.status, value: JSON.parse(body) }); },
      };
      server.emit("request", input, output);
    });
    modelProbe.mockResolvedValue([]);
    try {
      const probes = modelProbe.mock.calls.length;
      const all = await call("models.list");
      expect(all.value.result.errors.antigravity).toBe(reason);
      await call("models.list");
      expect(modelProbe).toHaveBeenCalledTimes(probes + 1);
      const one = await call("models.list", { harness: "antigravity" });
      expect(one.status).toBe(200);
      expect(one.value.result).toEqual({ models: {}, errors: { antigravity: reason } });
      const descriptor = await call("environment.describe");
      expect(descriptor.value.result.providers).toEqual(["codex"]);
      const bad = await call("models.list", { harness: "unknown" });
      expect(bad.status).toBe(400);
    } finally {
      modelProbe.mockReset();
      await engine.close();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("retries model discovery after a provider becomes available", async () => {
    const s = await setup();
    modelProbe.mockRejectedValueOnce(new Error("Login required"));
    modelProbe.mockResolvedValueOnce([{ id: "codex:test", name: "Test" }]);
    const first = await s.call("models.list", { projectId: s.project.id });
    expect(first.value.result.errors.codex).toBe("Login required");
    const second = await s.call("models.list", { projectId: s.project.id });
    expect(second.value.result.models.codex).toEqual([
      { id: "codex:test", name: "Test" },
    ]);
    expect(modelProbe).toHaveBeenCalledTimes(2);
  });
  it("probes one harness when models.list names it", async () => {
    const s = await setup();
    modelProbe.mockResolvedValueOnce([{ id: "codex:one", name: "One" }]);
    const one = await s.call("models.list", { projectId: s.project.id, harness: "codex" });
    expect(Object.keys(one.value.result.models)).toEqual(["codex"]);
    expect(one.value.result.models.codex).toEqual([{ id: "codex:one", name: "One" }]);
    const bad = await s.call("models.list", { projectId: s.project.id, harness: "nope" });
    expect(bad.status).toBe(400);
  });
  it("answers a one-harness models.list from the stored list and refreshes an old one in the background", async () => {
    const s = await setup();
    const base = modelProbe.mock.calls.length;
    modelProbe.mockResolvedValueOnce([{ id: "codex:one", name: "One" }]);
    await s.call("models.list", { projectId: s.project.id, harness: "codex" });
    expect(modelProbe).toHaveBeenCalledTimes(base + 1);
    const again = await s.call("models.list", { projectId: s.project.id, harness: "codex" });
    expect(again.value.result.models.codex).toEqual([{ id: "codex:one", name: "One" }]);
    expect(modelProbe).toHaveBeenCalledTimes(base + 1);
    // An old entry is still served at once; the probe runs behind it.
    s.engine.store.db.prepare("UPDATE metadata SET value=? WHERE key LIKE 'modelcache:codex:%'")
      .run(JSON.stringify({ at: 1, models: [{ id: "codex:old", name: "Old" }] }));
    modelProbe.mockResolvedValueOnce([{ id: "codex:new", name: "New" }]);
    const stale = await s.call("models.list", { projectId: s.project.id, harness: "codex" });
    expect(stale.value.result.models.codex).toEqual([{ id: "codex:old", name: "Old" }]);
    await vi.waitFor(() => expect(modelProbe).toHaveBeenCalledTimes(base + 2));
  });
  it("keeps a stored model list per project folder", async () => {
    const s = await setup();
    const other = await s.engine.openProject(mkdtempSync(join(tmpdir(), "monocode-other-")));
    const base = modelProbe.mock.calls.length;
    modelProbe.mockResolvedValueOnce([{ id: "codex:a", name: "A" }]);
    modelProbe.mockResolvedValueOnce([{ id: "codex:b", name: "B" }]);
    await s.call("models.list", { projectId: s.project.id, harness: "codex" });
    const second = await s.call("models.list", { projectId: other.id, harness: "codex" });
    expect(second.value.result.models.codex).toEqual([{ id: "codex:b", name: "B" }]);
    expect(modelProbe.mock.calls.length).toBe(base + 2);
  });
  it("looks up models once in the background when asked to prewarm", async () => {
    const before = modelProbe.mock.calls.length;
    modelProbe.mockResolvedValueOnce([{ id: "codex:warm", name: "Warm" }]);
    const s = await setup(["codex"], undefined, { prewarmModels: true });
    await vi.waitFor(() => expect(modelProbe.mock.calls.length).toBe(before + 1));
    const later = await s.call("models.list", { projectId: s.project.id, harness: "codex" });
    expect(later.value.result.models.codex).toEqual([{ id: "codex:warm", name: "Warm" }]);
    expect(modelProbe.mock.calls.length).toBe(before + 1);
  });
  it("prewarms only projects whose folder is still there", async () => {
    const s = await setup(["codex"]);
    const gone = join(s.directory, "gone");
    mkdirSync(gone);
    await s.engine.openProject(gone);
    rmSync(gone, { recursive: true });
    const file = join(s.directory, "now-a-file");
    mkdirSync(file);
    await s.engine.openProject(file);
    rmSync(file, { recursive: true });
    writeFileSync(file, "");
    modelProbe.mockClear();
    modelProbe.mockResolvedValueOnce([{ id: "codex:warm", name: "Warm" }]);
    createHostRpc(s.engine, ["codex"], { prewarmModels: true });
    await vi.waitFor(() => expect(modelProbe).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(modelProbe.mock.calls).toEqual([[s.project.cwd]]);
  });
  it("advertises newer providers only to desktops that request them", async () => {
    const s = await setup(["codex", "cursor"]);
    expect((await s.call("environment.describe")).value.result.providers)
      .toEqual(["codex"]);
    expect((await s.call("environment.describe", {
      supportedProviders: ["codex", "cursor"],
    })).value.result.providers).toEqual(["codex", "cursor"]);
  });
  it("re-probes models after the provider CLI is updated", async () => {
    const s = await setup();
    cleanups.push(async () => {
      delete binaries.codex;
    });
    writeFileSync(join(s.directory, "codex-1"), "");
    writeFileSync(join(s.directory, "codex-2"), "");
    binaries.codex = join(s.directory, "codex-1");
    modelProbe.mockClear();
    modelProbe.mockResolvedValueOnce([{ id: "codex:old", name: "Old" }]);
    modelProbe.mockResolvedValueOnce([{ id: "codex:new", name: "New" }]);
    const list = async () =>
      (await s.call("models.list", { projectId: s.project.id })).value.result
        .models.codex;
    expect(await list()).toEqual([{ id: "codex:old", name: "Old" }]);
    expect(await list()).toEqual([{ id: "codex:old", name: "Old" }]);
    binaries.codex = join(s.directory, "codex-2");
    expect(await list()).toEqual([{ id: "codex:new", name: "New" }]);
    expect(modelProbe).toHaveBeenCalledTimes(2);
  });
  it("re-probes models once the catalog is five minutes old", async () => {
    const s = await setup();
    modelProbe.mockClear();
    modelProbe.mockResolvedValueOnce([{ id: "codex:old", name: "Old" }]);
    modelProbe.mockResolvedValueOnce([{ id: "codex:new", name: "New" }]);
    const list = async () =>
      (await s.call("models.list", { projectId: s.project.id })).value.result
        .models.codex;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      expect(await list()).toEqual([{ id: "codex:old", name: "Old" }]);
      vi.setSystemTime(Date.now() + 4 * 60_000);
      expect(await list()).toEqual([{ id: "codex:old", name: "Old" }]);
      vi.setSystemTime(Date.now() + 60_000);
      expect(await list()).toEqual([{ id: "codex:new", name: "New" }]);
    } finally {
      vi.useRealTimers();
    }
    expect(modelProbe).toHaveBeenCalledTimes(2);
  });
  it("lets an authenticated desktop browse host folders without reading files", async () => {
    const s = await setup();
    mkdirSync(join(s.directory, "checkout"));
    writeFileSync(join(s.directory, "private.txt"), "secret");
    const listed = await s.call("projects.browse", { path: s.directory });
    expect(listed.status).toBe(200);
    expect(listed.value.result.entries).toEqual([
      { name: "checkout", path: join(s.directory, "checkout") },
    ]);
    expect(
      (await s.call("projects.browse", { path: s.directory }, "invalid"))
        .status,
    ).toBe(401);
  });
  it("allows a different client to recover work completed while the laptop was disconnected", async () => {
    const s = await setup();
    const create = await s.call("commands.dispatch", {
      type: "create",
      commandId: "create",
      projectId: s.project.id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const id = create.value.result.sessionId;
    const command = {
      type: "send",
      commandId: "send",
      sessionId: id,
      text: "Work without this client",
    };
    await s.call("commands.dispatch", command);
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(1));
    s.turn().onEvent({ type: "message.delta", text: "Finished on the host" });
    s.finish();
    await vi.waitFor(() => expect(s.store.session(id).status).toBe("idle"));
    const recovered = await s.call(
      "sessions.get",
      { sessionId: id },
      s.second.token,
    );
    expect(recovered.value.result.session.blocks.at(-1).text).toBe(
      "Finished on the host",
    );
    await s.call("commands.dispatch", command, s.second.token);
    expect(s.send).toHaveBeenCalledTimes(1);
  });

  it("rejects revoked devices, browser origins, and changed host identities", async () => {
    const s = await setup();
    expect((await s.call("environment.describe", {}, "invalid")).status).toBe(
      401,
    );
    expect(
      (
        await s.call(
          "environment.describe",
          {},
          s.first.token,
          {},
          { Origin: "https://untrusted.example" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await s.call("projects.list", {}, s.first.token, {
          environmentId: "different-host",
        })
      ).value.error,
    ).toContain("identity changed");
    s.store.db.prepare("DELETE FROM devices WHERE id=?").run(s.first.id);
    expect((await s.call("environment.describe")).status).toBe(401);
    expect(
      (await s.call("environment.describe", {}, s.second.token)).status,
    ).toBe(200);
  });

  it("lets a desktop revoke only its own credential, keeping sessions", async () => {
    const s = await setup();
    const create = await s.call("commands.dispatch", {
      type: "create",
      commandId: "create",
      projectId: s.project.id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const id = create.value.result.sessionId;
    expect((await s.call("devices.revokeSelf")).value.result).toEqual({
      revoked: true,
    });
    expect((await s.call("environment.describe")).status).toBe(401);
    const other = await s.call(
      "sessions.sync",
      { sessionId: id },
      s.second.token,
    );
    expect(other.value.result.value.session.id).toBe(id);
  });

  it("still lets one look once it has closed for an update, and changes nothing more", async () => {
    const s = await setup();
    writeFileSync(join(s.directory, "hello.txt"), "from host");
    const root = s.project.cwd.replace(/\\/g, "/");
    const run = (command: string, args: Record<string, unknown>) => s.call("workspace.run", { command, args });
    expect((await run("write_text_file", { path: `${root}/made.txt`, content: "before" })).status).toBe(200);
    expect(s.engine.busyCount).toBe(0);
    expect(s.engine.closeIfIdle()).toBe(true);
    expect((await run("read_text_file", { path: `${root}/hello.txt` })).value.result).toBe("from host");
    for (const refused of [
      await run("write_text_file", { path: `${root}/made.txt`, content: "after" }),
      await run("git_push", { cwd: root }),
      await s.call("files.write", { projectId: s.project.id, path: "hello.txt", expected: "from host", content: "edited" }),
      await s.call("files.create", { projectId: s.project.id, parent: "", name: "late.txt", isDir: false }),
    ]) {
      expect(refused.status).not.toBe(200);
      expect(JSON.stringify(refused.value)).toContain("Host is stopping");
    }
    expect(readFileSync(join(s.directory, "made.txt"), "utf8")).toBe("before");
    expect(readFileSync(join(s.directory, "hello.txt"), "utf8")).toBe("from host");
    expect(existsSync(join(s.directory, "late.txt"))).toBe(false);
  });

  it("reads host files while rejecting traversal and symlink escapes", async () => {
    const s = await setup();
    writeFileSync(join(s.directory, "hello.txt"), "from host");
    expect(
      await s.call("files.read", {
        projectId: s.project.id,
        cwd: s.project.cwd,
        path: "hello.txt",
      }),
    ).toEqual({ status: 200, value: { result: "from host" } });
    expect(
      await s.call("files.write", {
        projectId: s.project.id,
        path: "hello.txt",
        expected: "from host",
        content: "edited",
      }),
    ).toEqual({ status: 200, value: { result: null } });
    expect(
      (
        await s.call("files.read", {
          projectId: s.project.id,
          path: "hello.txt",
        })
      ).value.result,
    ).toBe("edited");
    symlinkSync(
      tmpdir(),
      join(s.directory, "outside"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(
      (await s.call("files.read", { projectId: s.project.id, path: "outside" }))
        .value.error,
    ).toContain("outside");
    const sibling = `${s.directory}-outside.txt`;
    writeFileSync(sibling, "must not be exposed");
    try {
      expect(
        (await s.call("files.read", { projectId: s.project.id, path: sibling }))
          .value.error,
      ).toContain("outside");
    } finally {
      rmSync(sibling);
    }
    expect(
      (await s.call("files.read", { projectId: s.project.id, path: ".." }))
        .value.error,
    ).toContain("outside");
  });

  it("answers this app's file commands inside host projects only", async () => {
    const s = await setup();
    const outside = mkdtempSync(join(tmpdir(), "monocode-outside-"));
    cleanups.push(async () => rmSync(outside, { recursive: true, force: true }));
    const checkout = join(s.directory, "checkout");
    mkdirSync(join(checkout, "src"), { recursive: true });
    writeFileSync(join(checkout, "src", "app.ts"), "before\n");
    const project = await s.engine.openProject(checkout);
    const root = project.cwd.replace(/\\/g, "/");
    const run = async (command: string, args: Record<string, unknown>) =>
      (await s.call("workspace.run", { command, args })).value;

    expect((await run("list_dir", { path: root })).result).toEqual([
      { name: "src", path: `${root}/src`, isDir: true, ignored: false },
    ]);
    expect(
      (await run("read_text_file", { path: `${root}/src/app.ts` })).result,
    ).toBe("before\n");
    expect(
      (await run("read_binary_file", { path: `${root}/src/app.ts` })).result,
    ).toBe(Buffer.from("before\n").toString("base64"));
    await run("write_text_file", { path: `${root}/src/app.ts`, content: "after\n" });
    expect(
      (await run("read_text_file", { path: `${root}/src/app.ts` })).result,
    ).toBe("after\n");
    const [stat] = (
      await run("stat_files", { paths: [`${root}/src/app.ts`, `${root}/nope`] })
    ).result;
    expect(stat).toMatchObject({ path: `${root}/src/app.ts` });
    expect(typeof stat.mtimeMs).toBe("number");

    expect(
      (await run("create_path", { parent: root, name: "docs/a.md", isDir: false }))
        .result,
    ).toBe(`${root}/docs/a.md`);
    expect(
      (await run("create_path", { parent: root, name: "docs/a.md", isDir: false }))
        .error,
    ).toContain("already exists");
    expect(
      (await run("rename_path", { path: `${root}/docs/a.md`, name: "b.md" }))
        .result,
    ).toBe(`${root}/docs/b.md`);
    expect(
      (await run("copy_path", { from: `${root}/docs/b.md`, destParent: `${root}/docs` }))
        .result,
    ).toBe(`${root}/docs/b copy.md`);
    expect(
      (await run("move_path", { from: `${root}/docs/b.md`, destParent: `${root}/src` }))
        .result,
    ).toBe(`${root}/src/b.md`);
    await run("delete_path", { path: `${root}/docs` });
    expect(
      (await run("list_project_files", { cwd: root })).result
        .map((file: { relative: string }) => file.relative)
        .sort(),
    ).toEqual(["src/app.ts", "src/b.md"]);
    expect(
      (await s.call("files.index", { projectId: project.id, cwd: root }))
        .value.result,
    ).toEqual(["src/app.ts", "src/b.md"]);

    const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
    git("init", "-q");
    git("config", "user.name", "Host Test");
    git("config", "user.email", "host@example.test");
    git("add", "src");
    git("commit", "-qm", "initial");
    writeFileSync(join(root, "src", "app.ts"), "changed\n");
    expect((await run("search_project", { options: { cwd: root, query: "changed" } })).result.matches)
      .toContainEqual(expect.objectContaining({
        path: `${root}/src/app.ts`, relative: "src/app.ts", line: 1,
      }));
    const gitIndex = (await run("git_diff_index", { cwd: root })).result;
    expect(gitIndex.files).toContainEqual(expect.objectContaining({
      path: "src/app.ts", relative: "src/app.ts", unstaged: true,
    }));
    expect((await run("git_file_diff", { cwd: root, relative: "src/app.ts", staged: false })).result)
      .toMatchObject({ original: "after\n", current: "changed\n" });
    await run("git_stage_file", { cwd: root, relative: "src/app.ts" });
    expect((await run("git_diff_index", { cwd: root })).result.files)
      .toContainEqual(expect.objectContaining({ relative: "src/app.ts", staged: true }));
    const history = (await run("git_history", { cwd: root, limit: 10 })).result;
    expect(history.commits[0])
      .toMatchObject({ subject: "initial", head: true });
    expect(history.commits[0].timestamp).toBeLessThan(10_000_000_000);
    expect((await run("git_commit_files", { cwd: root, sha: history.head })).result)
      .toContainEqual(expect.objectContaining({ relative: "src/app.ts", additions: 1 }));
    expect((await run("git_commit_file_diff", {
      cwd: root, sha: history.head, relative: "src/app.ts",
    })).result).toMatchObject({ original: "", current: "after\n", status: "added" });
    expect((await run("git_worktrees", { cwd: root })).result.worktrees)
      .toContainEqual(expect.objectContaining({ path: project.cwd, isMain: true }));

    for (const path of [outside, `${root}/../outside`, `${root}/.git/config`])
      expect((await run("read_text_file", { path })).error).toBeTruthy();
    expect(
      (await run("write_text_file", { path: join(outside, "x"), content: "x" }))
        .error,
    ).toContain("outside");
    expect((await run("delete_path", { path: root })).error).toBeTruthy();
    expect((await run("rm_rf", { path: root })).error).toContain("Unsupported");
  });

  it("browses and commits changes in the host checkout", async () => {
    const s = await setup();
    const checkout = join(s.directory, "checkout");
    mkdirSync(checkout);
    const project = await s.engine.openProject(checkout);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: checkout });
    git("init", "-q");
    git("config", "user.name", "Host Test");
    git("config", "user.email", "host@example.test");
    mkdirSync(join(checkout, "src"));
    writeFileSync(join(checkout, "src", "app.ts"), "before\n");
    git("add", "--", ".");
    git("commit", "-qm", "initial");
    writeFileSync(join(checkout, "src", "app.ts"), "after\n");
    writeFileSync(join(checkout, "new.ts"), "new\n");

    const root = await s.call("files.list", {
      projectId: project.id,
      path: "",
    });
    expect(root.status).toBe(200);
    expect(root.value.result).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "src", isDir: true }),
        expect.objectContaining({ name: "new.ts", isDir: false }),
      ]),
    );
    expect(
      (
        await s.call("files.search", {
          projectId: project.id,
          query: "app",
        })
      ).value.result,
    ).toEqual([expect.objectContaining({ path: "src/app.ts" })]);
    expect(
      (
        await s.call("files.searchContent", {
          projectId: project.id,
          query: "after",
        })
      ).value.result,
    ).toMatchObject({
      matches: [expect.objectContaining({ relative: "src/app.ts", line: 1 })],
      truncated: false,
    });
    expect(
      (await s.call("files.list", { projectId: project.id, path: "src" })).value
        .result[0].name,
    ).toBe("app.ts");
    expect(
      (await s.call("files.list", { projectId: project.id, path: ".." })).value
        .error,
    ).toContain("outside");
    expect(
      (
        await s.call("files.list", {
          projectId: project.id,
          cwd: s.directory,
          path: "",
        })
      ).value.error,
    ).toContain("worktree");

    const index = await s.call("git.index", { projectId: project.id });
    expect(index.value.result.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relative: "src/app.ts",
          status: "modified",
          unstaged: true,
        }),
        expect.objectContaining({
          relative: "new.ts",
          status: "untracked",
          unstaged: true,
        }),
      ]),
    );
    const diff = await s.call("git.fileDiff", {
      projectId: project.id,
      path: "src/app.ts",
      staged: false,
    });
    expect(diff.value.result).toMatchObject({
      original: "before\n",
      current: "after\n",
    });
    expect(
      (await s.call("git.patch", { projectId: project.id, path: "src/app.ts" })).value.result.patch,
    ).toContain("-before\n+after\n");
    expect(
      (
        await s.call("git.action", {
          projectId: project.id,
          action: "stage",
          path: "../escape",
        })
      ).value.error,
    ).toContain("outside");
    expect(
      (
        await s.call("git.action", {
          projectId: project.id,
          action: "stageContents",
          path: "src/app.ts",
          content: "selected\n",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await s.call("git.fileDiff", {
          projectId: project.id,
          path: "src/app.ts",
          staged: true,
        })
      ).value.result.current,
    ).toBe("selected\n");
    expect(
      (
        await s.call("git.action", {
          projectId: project.id,
          action: "stageAll",
        })
      ).status,
    ).toBe(200);
    const staged = await s.call("git.index", { projectId: project.id });
    expect(
      staged.value.result.files.every(
        (file: { staged: boolean }) => file.staged,
      ),
    ).toBe(true);
    expect(
      (
        await s.call("git.action", {
          projectId: project.id,
          action: "commit",
          message: "remote commit",
        })
      ).status,
    ).toBe(200);
    expect(
      (await s.call("git.index", { projectId: project.id })).value.result.files,
    ).toEqual([]);

    // An answer that got lost is asked for again.
    writeFileSync(join(project.cwd, "src/app.ts"), "from a phone\n");
    const { stamp } = (await s.call("git.index", { projectId: project.id })).value.result;
    const step = { projectId: project.id, action: "commitAll", message: "phone commit", stamp, commandId: "tap-1" };
    const answers = await Promise.all([s.call("git.action", step), s.call("git.action", step)]);
    answers.push(await s.call("git.action", step));
    expect(answers.map((answer) => [answer.status, answer.value.result])).toEqual([[200, null], [200, null], [200, null]]);
    expect(execFileSync("git", ["log", "-2", "--format=%s"], { cwd: project.cwd, encoding: "utf8" }))
      .toBe("phone commit\nremote commit\n");
    // Asked for anew, it is a new step.
    expect((await s.call("git.action", { ...step, commandId: "tap-2" })).value.error).toBe("There is nothing to commit");
    expect((await s.call("git.action", { ...step, commandId: 5 })).value.error).toBe("Invalid request");
  });
});
