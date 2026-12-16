import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveProvider } from "../../host/process";
import {
  eventsFromAcpUpdate as antigravityEventsFromAcpUpdate,
  modelsFromSessionNew as antigravityModelsFromSessionNew,
} from "../../src/integrations/harness/providers/antigravity/antigravityProtocol";
import {
  eventsFromAcpUpdate as grokEventsFromAcpUpdate,
  grokAuthMethodId,
  grokSpawnArgs,
  modelsFromGrokModelsOutput,
  modelsFromSessionNew as grokModelsFromSessionNew,
} from "../../src/integrations/harness/providers/grok/grokProtocol";

type Flavor = "agy" | "grok" | "cursor";
type Frame = Record<string, any>;

const BIN_AGY = fileURLToPath(new URL("./bin/agy", import.meta.url));
const BIN_GROK = fileURLToPath(new URL("./bin/grok", import.meta.url));
const BIN_CURSOR = fileURLToPath(new URL("./bin/cursor-agent", import.meta.url));
const FAKE_ACP = fileURLToPath(new URL("./fake-acp.mjs", import.meta.url));

const children: ChildProcessWithoutNullStreams[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, "close");
        child.kill();
        await closed;
      }
    }),
  );
  await Promise.all(
    directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeSandbox() {
  const cwd = await mkdtemp(join(tmpdir(), "monocode-fake-acp-"));
  directories.push(cwd);
  return {
    cwd,
    home: join(cwd, "home"),
    log: join(cwd, "wire.jsonl"),
  };
}

function binaryFor(flavor: Flavor): string {
  return { agy: BIN_AGY, grok: BIN_GROK, cursor: BIN_CURSOR }[flavor];
}

async function runCli(
  command: string,
  args: string[],
  env: Record<string, string | undefined> = {},
) {
  const box = await makeSandbox();
  const mergedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    FAKE_AGENT_HOME: box.home,
    FAKE_AGENT_LOG: box.log,
    ...env,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete mergedEnv[key];
    }
  }
  const done = spawnSync(command, args, {
    cwd: box.cwd,
    env: mergedEnv,
    encoding: "utf8",
    timeout: 5000,
  });
  return { ...done, box };
}

async function launchAcp(
  flavor: Flavor,
  options: {
    args?: string[];
    env?: Record<string, string>;
    home?: string;
  } = {},
) {
  const box = await makeSandbox();
  const home = options.home ?? box.home;
  const defaultArgs = {
    agy: ["acp"],
    grok: grokSpawnArgs({ model: "" }),
    cursor: ["acp"],
  }[flavor];
  const child = spawn(
    binaryFor(flavor),
    options.args ?? defaultArgs,
    {
      cwd: box.cwd,
      env: {
        ...process.env,
        FAKE_AGENT_HOME: home,
        FAKE_AGENT_LOG: box.log,
        FAKE_AGENT_SPEED: "0.05",
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  children.push(child);

  const frames: Frame[] = [];
  let stderr = "";
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      frames.push(JSON.parse(line));
    } catch {
      frames.push({ invalid: line });
    }
  });

  let nextId = 0;
  const send = (...messages: Frame[]) =>
    child.stdin.write(
      messages
        .map((frame) => `${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`)
        .join(""),
    );

  async function wait<T>(
    get: () => T | undefined | false,
    timeout = 2000,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      const found = get();
      if (found !== undefined && found !== false) return found;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(
      `Timed out (${flavor}): ${JSON.stringify(frames)}; stderr=${stderr}`,
    );
  }

  async function rpc(method: string, params: Frame = {}) {
    const id = ++nextId;
    send({ id, method, params });
    return wait(() => frames.find((f) => f.id === id && !f.method));
  }

  function notify(method: string, params: Frame = {}) {
    send({ method, params });
  }

  return {
    child,
    cwd: box.cwd,
    home,
    log: box.log,
    frames,
    send,
    rpc,
    notify,
    wait,
    get stderr() {
      return stderr;
    },
  };
}

describe("fake ACP CLI subcommands", () => {
  it("advertises Agent Client Protocol in agy help", async () => {
    const res = await runCli(BIN_AGY, ["--help"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Agent Client Protocol");
    expect(res.stdout).toContain("agy acp");
  });
  it.each([{ args: [] }, { args: ["--uid="] }, { args: ["unknown", "acp"] }])("requires acp as the first positional ($args)", async ({ args }) => {
    const res = await runCli(BIN_AGY, args);
    expect(res.status).toBe(1);
    expect(res.stdout).toBe("");
    expect(res.stderr).toContain("agy acp");
  });

  it.each<Flavor>(["agy", "grok", "cursor"])(
    "prints fake-%s version and records FAKE_AGENT_LOG",
    async (flavor) => {
      const res = await runCli(binaryFor(flavor), ["--version"]);
      expect(res.status).toBe(0);
      expect(res.stdout.trim()).toBe(`fake-${flavor} 0.0.1`);
      const log = (await readFile(res.box.log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(log[0]).toMatchObject({
        dir: "out",
        line: `fake-${flavor} 0.0.1`,
      });
    },
  );

  it.each<Flavor>(["agy", "grok", "cursor"])(
    "detects %s from the executable name without FAKE_ACP_FLAVOR",
    async (flavor) => {
      const box = await makeSandbox();
      const link = join(box.cwd, basename(binaryFor(flavor)));
      await symlink(FAKE_ACP, link);
      const res = await runCli(link, ["--version"], {
        FAKE_ACP_FLAVOR: undefined,
      });
      expect(res.status).toBe(0);
      expect(res.stdout.trim()).toBe(`fake-${flavor} 0.0.1`);
    },
  );


  it("resolves Cursor inside the smoke bin directory and provides its agent alias", async () => {
    const bin = fileURLToPath(new URL("./bin", import.meta.url));
    vi.stubEnv("MONOCODE_SMOKE", "test");
    vi.stubEnv("MONOCODE_FAKE_AGENTS", bin);
    try {
      expect(await resolveProvider("cursor")).toBe(BIN_CURSOR);
      expect(await readlink(join(bin, "agent"))).toBe("cursor-agent");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("prints Antigravity /quota JSON shape with defaults and env overrides", async () => {
    const before = Date.now();
    const defaults = await runCli(BIN_AGY, [
      "-p",
      "/quota",
      "--output-format",
      "json",
    ]);
    expect(defaults.status).toBe(0);
    const parsed = JSON.parse(defaults.stdout);
    expect(parsed).toMatchObject({
      conversation_id: "",
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  window: "weekly",
                  remaining_fraction: 0.6,
                },
                {
                  id: "gemini-5h",
                  window: "5h",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  window: "weekly",
                  remaining_fraction: 0,
                },
                {
                  id: "3p-5h",
                  window: "5h",
                  disabled: true,
                  remaining_fraction: 1,
                },
              ],
            },
          ],
        },
      },
    });

    const geminiBuckets = parsed.command.data.groups[0].buckets;
    const weeklyDelta = Date.parse(geminiBuckets[0].reset_time) - before;
    const fiveHourDelta = Date.parse(geminiBuckets[1].reset_time) - before;
    expect(weeklyDelta).toBeGreaterThan(2.9 * 86_400_000);
    expect(weeklyDelta).toBeLessThan(3.1 * 86_400_000);
    expect(fiveHourDelta).toBeGreaterThan(3.9 * 3_600_000);
    expect(fiveHourDelta).toBeLessThan(4.1 * 3_600_000);

    const custom = await runCli(
      BIN_AGY,
      ["-p", "/quota", "--output-format", "json"],
      {
        FAKE_AGY_GEMINI_LEFT: "0.25",
        FAKE_AGY_CLAUDE_LEFT: "0.75",
      },
    );
    expect(custom.status).toBe(0);
    const customGroups = JSON.parse(custom.stdout).command.data.groups;
    expect(customGroups[0].buckets[0].remaining_fraction).toBe(0.25);
    expect(customGroups[1].buckets[0].remaining_fraction).toBe(0.75);
  });

  it("prints Antigravity tab-separated models list with FAKE_AGENT_NEW_MODEL and $FAKE_AGENT_HOME/new-model", async () => {
    const withEnv = await runCli(BIN_AGY, ["models"], {
      FAKE_AGENT_NEW_MODEL: "gemini-9-fake",
    });
    expect(withEnv.status).toBe(0);
    expect(withEnv.stdout.trim().split("\n")).toEqual([
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-carbon-high\tGemini 4 Carbon (High)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
      "gemini-9-fake\tgemini-9-fake",
    ]);

    const box = await makeSandbox();
    await writeFile(join(box.cwd, "new-model"), "gemini-from-file\n", "utf8");
    const withFile = await runCli(BIN_AGY, ["models"], {
      FAKE_AGENT_HOME: box.cwd,
    });
    expect(withFile.status).toBe(0);
    expect(withFile.stdout.trim().split("\n")).toContain(
      "gemini-from-file\tgemini-from-file",
    );
  });

  it("prints Grok usage JSON and supports FAKE_GROK_USAGE=none", async () => {
    const before = Date.now();
    const ok = await runCli(BIN_GROK, ["usage", "--json"], {
      FAKE_GROK_USED: "42",
    });
    expect(ok.status).toBe(0);
    const parsed = JSON.parse(ok.stdout);
    expect(parsed.limits).toHaveLength(1);
    expect(parsed.limits[0]).toMatchObject({
      name: "Weekly",
      window: "weekly",
      used_percent: 42,
    });
    const resetDelta = Date.parse(parsed.limits[0].resets_at) - before;
    expect(resetDelta).toBeGreaterThan(1.9 * 86_400_000);
    expect(resetDelta).toBeLessThan(2.1 * 86_400_000);

    const none = await runCli(BIN_GROK, ["usage", "--json"], {
      FAKE_GROK_USAGE: "none",
    });
    expect(none.status).toBe(1);
    expect(none.stderr.trim()).toBe(
      "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead.",
    );
  });

  it("prints Grok models output and parses new model via modelsFromGrokModelsOutput", async () => {
    const res = await runCli(BIN_GROK, ["models"], {
      FAKE_AGENT_NEW_MODEL: "grok-9-fake",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe(
      [
        "Default model: grok-4.7",
        "",
        "Available models:",
        "  * grok-4.7 (default)",
        "  - grok-4.7-build-fast",
        "  - grok-9-fake",
        "",
      ].join("\n"),
    );

    const parsed = modelsFromGrokModelsOutput(res.stdout);
    expect(parsed.map((m) => m.nativeId)).toEqual([
      "grok-4.7",
      "grok-4.7-build-fast",
      "grok-9-fake",
    ]);
  });

  it("prints Cursor --list-models lines for catalog CLI fallback", async () => {
    const res = await runCli(BIN_CURSOR, ["--list-models"], {
      FAKE_AGENT_NEW_MODEL: "composer-9-fake",
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim().split("\n")).toEqual([
      "composer-2.5 - Composer 2.5 (default)",
      "auto - Auto",
      "gpt-6.3-astra - GPT-6.3 Astra",
      "composer-9-fake - composer-9-fake",
    ]);
  });
});

describe("fake ACP stdio protocol", () => {
  it("exposes FAKE_AGENT_NEW_MODEL and $FAKE_AGENT_HOME/new-model through initialize + session/new and both app protocol parsers", async () => {
    const agy = await launchAcp("agy", {
      env: { FAKE_AGENT_NEW_MODEL: "gemini-9-fake" },
    });
    const agyInit = await agy.rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: { session: { configOptions: { boolean: {} } } },
    });
    expect(agyInit.error).toBeUndefined();
    expect(grokAuthMethodId(agyInit.result)).toBeNull();

    const agyCreated = await agy.rpc("session/new", {
      cwd: agy.cwd,
      mcpServers: [],
    });
    expect(agyCreated.error).toBeUndefined();
    const agyModels = antigravityModelsFromSessionNew(agyCreated.result);
    expect(agyModels.map((m) => m.nativeId)).toEqual([
      "gemini-4-neon-high",
      "gemini-4-carbon-high",
      "claude-opus-5-5-high",
      "gemini-9-fake",
    ]);
    expect(agyModels[0].settings?.[0]).toMatchObject({
      id: "effort",
      value: "high",
    });
    // Both protocol parsers understand the session/new payload.
    expect(
      grokModelsFromSessionNew(agyCreated.result).map((m) => m.nativeId),
    ).toContain("gemini-9-fake");

    const grokBox = await makeSandbox();
    await writeFile(join(grokBox.cwd, "new-model"), "grok-9-fake\n", "utf8");
    const grok = await launchAcp("grok", { home: grokBox.cwd });
    const grokInit = await grok.rpc("initialize", { protocolVersion: 1 });
    expect(grokInit.error).toBeUndefined();
    expect(grokAuthMethodId(grokInit.result)).toBeNull();

    const grokCreated = await grok.rpc("session/new", {
      cwd: grok.cwd,
      mcpServers: [],
    });
    expect(grokCreated.error).toBeUndefined();
    const grokModels = grokModelsFromSessionNew(grokCreated.result);
    expect(grokModels.map((m) => m.nativeId)).toEqual([
      "grok-4.7",
      "grok-4.7-build-fast",
      "grok-9-fake",
    ]);
    expect(grokModels[0]).toMatchObject({
      contextWindow: 200000,
    });
    expect(
      antigravityModelsFromSessionNew(grokCreated.result).map(
        (m) => m.nativeId,
      ),
    ).toContain("grok-9-fake");
  });

  it("lists Cursor models over ACP without requiring a login", async () => {
    const c = await launchAcp("cursor");
    const init = await c.rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        _meta: { parameterizedModelPicker: true },
      },
    });
    expect(init.error).toBeUndefined();
    expect(init.result).toMatchObject({
      protocolVersion: 1,
      authMethods: [{ id: "cursor_login" }],
      agentCapabilities: { loadSession: true },
    });

    const listed = await c.rpc("cursor/list_available_models", {});
    expect(listed.error).toBeUndefined();
    expect(listed.result).toEqual({
      models: [
        { value: "composer-2.5", name: "Composer 2.5" },
        { value: "auto", name: "Auto" },
        { value: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
      ],
    });
  });

  it("streams Cursor text chunks for the new session before ending the turn", async () => {
    const c = await launchAcp("cursor");
    await c.rpc("initialize", { protocolVersion: 1 });
    const auth = await c.rpc("authenticate", { methodId: "cursor_login" });
    expect(auth.result).toEqual({});
    const created = await c.rpc("session/new", { cwd: c.cwd, mcpServers: [] });
    const { sessionId, models } = created.result;
    expect(sessionId).toEqual(expect.any(String));
    expect(models.currentModelId).toBe("composer-2.5");
    const switched = await c.rpc("session/set_config_option", {
      sessionId,
      configId: "model",
      value: "auto",
    });
    expect(switched.result.configOptions).toContainEqual(
      expect.objectContaining({ id: "model", currentValue: "auto" }),
    );

    const done = await c.rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "[[fake:reply]]" }],
    });
    expect(done.result).toMatchObject({ stopReason: "end_turn" });
    const updates = c.frames
      .slice(0, c.frames.indexOf(done))
      .filter(
        (f) => f.method === "session/update" && f.params.sessionId === sessionId,
      )
      .map((f) => f.params.update);
    const chunks = updates.filter(
      (u) => u.sessionUpdate === "agent_message_chunk" && u.content.type === "text",
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((u) => u.content.text).join("")).toBe("Fake cursor reply.");
    expect(updates).toContainEqual({
      sessionUpdate: "usage_update",
      used: 50000,
      size: 200000,
    });
  });

  it("accepts both Cursor steer notifications during a loaded session's long turn", async () => {
    const c = await launchAcp("cursor");
    await c.rpc("initialize", { protocolVersion: 1 });
    const sessionId = "cursor-resumed";
    const loaded = await c.rpc("session/load", {
      sessionId,
      cwd: c.cwd,
      mcpServers: [],
    });
    expect(loaded.result.sessionId).toBe(sessionId);
    const pending = c.rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "[[fake:long secs=1]]" }],
    });
    for (const method of ["session/steer", "_session/steer"]) {
      c.notify(method, { sessionId, prompt: [{ type: "text", text: method }] });
    }
    expect((await pending).result).toMatchObject({ stopReason: "end_turn" });
    const text = c.frames
      .filter((f) => f.method === "session/update")
      .map((f) => f.params.update.content?.text)
      .join("");
    expect(text).toContain("Streaming step 1.");
    expect(text).toContain("Steered message: session/steer");
    expect(text).toContain("Steered message: _session/steer");
  });

  it.each<Flavor>(["agy", "grok"])(
    "switches models, streams chunks + usage update, and completes with end_turn (%s)",
    async (flavor) => {
      const a = await launchAcp(flavor);
      await a.rpc("initialize", { protocolVersion: 1 });
      const created = await a.rpc("session/new", {
        cwd: a.cwd,
        mcpServers: [],
      });
      const sessionId = created.result.sessionId;
      expect(typeof sessionId).toBe("string");

      if (flavor === "agy") {
        const switched = await a.rpc("session/set_config_option", {
          sessionId,
          configId: "model",
          value: "gemini-4-carbon-high",
        });
        expect(switched.result.configOptions[0].currentValue).toBe(
          "gemini-4-carbon-high",
        );
        const modeRes = await a.rpc("session/set_mode", {
          sessionId,
          modeId: "yolo",
        });
        expect(modeRes.error).toBeUndefined();
      } else {
        const switched = await a.rpc("session/set_model", {
          sessionId,
          modelId: "grok-4.7-build-fast",
        });
        expect(switched.result.models.currentModelId).toBe(
          "grok-4.7-build-fast",
        );
        const modeRes = await a.rpc("session/set_mode", {
          sessionId,
          modeId: "low",
        });
        expect(modeRes.error).toBeUndefined();
      }

      const promptRes = await a.rpc("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "hello" }],
      });
      expect(promptRes.result).toEqual({
        stopReason: "end_turn",
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 170,
          cachedReadTokens: 40,
          cachedWriteTokens: 10,
        },
      });

      const parseUpdate =
        flavor === "agy"
          ? antigravityEventsFromAcpUpdate
          : grokEventsFromAcpUpdate;
      const updates = a.frames.filter((f) => f.method === "session/update");
      const events = updates.flatMap((f) => parseUpdate(f.params));
      const deltas = events.filter((e) => e.type === "message.delta");
      expect(deltas.length).toBeGreaterThan(1);
      expect(deltas.map((e) => e.text).join("")).toBe(`Fake ${flavor} reply.`);
      expect(events).toContainEqual({
        type: "context",
        used: 50000,
        window: 200000,
      });
    },
  );

  it("supports [[fake:reply context=N]], env context=N, and [[fake:say text=...]] scenarios", async () => {
    const a = await launchAcp("agy", {
      args: ["acp"],
      env: { FAKE_AGENT_SCENARIO: "reply context=77777" },
    });
    await a.rpc("initialize", { protocolVersion: 1 });
    const created = await a.rpc("session/new", { cwd: a.cwd, mcpServers: [] });
    const sessionId = created.result.sessionId;

    const envDefault = await a.rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "plain message" }],
    });
    expect(envDefault.result).toMatchObject({
      stopReason: "end_turn",
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 170,
        cachedReadTokens: 40,
        cachedWriteTokens: 10,
      },
    });

    let events = a.frames
      .filter((f) => f.method === "session/update")
      .flatMap((f) => antigravityEventsFromAcpUpdate(f.params));
    expect(events).toContainEqual({
      type: "context",
      used: 77777,
      window: 200000,
    });

    const beforeToken = a.frames.length;
    const first = await a.rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "[[fake:reply context=123456]] hi" }],
    });
    expect(first.result).toMatchObject({ stopReason: "end_turn" });

    events = a.frames
      .slice(beforeToken)
      .filter((f) => f.method === "session/update")
      .flatMap((f) => antigravityEventsFromAcpUpdate(f.params));
    expect(events).toContainEqual({
      type: "context",
      used: 123456,
      window: 200000,
    });

    const beforeSecond = a.frames.length;
    const second = await a.rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: '[[fake:say text="Exact ACP output"]]' }],
    });
    expect(second.result).toMatchObject({ stopReason: "end_turn" });
    events = a.frames
      .slice(beforeSecond)
      .filter((f) => f.method === "session/update")
      .flatMap((f) => antigravityEventsFromAcpUpdate(f.params));
    expect(
      events
        .filter((e) => e.type === "message.delta")
        .map((e) => e.text)
        .join(""),
    ).toBe("Exact ACP output");
  });

  it("cancels a Cursor prompt in the same write and accepts the next turn", async () => {
    const c = await launchAcp("cursor");
    await c.rpc("initialize", { protocolVersion: 1 });
    const created = await c.rpc("session/new", { cwd: c.cwd, mcpServers: [] });
    const { sessionId } = created.result;
    c.send(
      {
        id: 77,
        method: "session/prompt",
        params: {
          sessionId,
          prompt: [{ type: "text", text: "[[fake:long secs=1]]" }],
        },
      },
      { method: "session/cancel", params: { sessionId } },
    );
    const done = await c.wait(() => c.frames.find((f) => f.id === 77));
    expect(done.result).toEqual({ stopReason: "cancelled" });
    const next = await c.rpc("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "[[fake:reply]]" }],
    });
    expect(next.result).toMatchObject({ stopReason: "end_turn" });
  });

  it.each<Flavor>(["agy", "grok", "cursor"])(
    "ends an active prompt with stopReason cancelled on session/cancel (%s)",
    async (flavor) => {
      const a = await launchAcp(flavor);
      await a.rpc("initialize", { protocolVersion: 1 });
      const created = await a.rpc("session/new", {
        cwd: a.cwd,
        mcpServers: [],
      });
      const sessionId = created.result.sessionId;

      a.send({
        id: 77,
        method: "session/prompt",
        params: {
          sessionId,
          prompt: [{ type: "text", text: "[[fake:hang]]" }],
        },
      });
      await a.wait(() => a.frames.some((f) => f.method === "session/update"));
      a.notify("session/cancel", { sessionId });

      const done = await a.wait(() =>
        a.frames.find((f) => f.id === 77 && !f.method),
      );
      expect(done.result).toEqual({ stopReason: "cancelled" });
    },
  );
});
