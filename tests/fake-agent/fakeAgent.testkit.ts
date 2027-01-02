import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, expect } from "vitest";
import {
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  buildControlRequest,
  parseControlResponse,
  parseJsonLine,
  streamDeltaFromEvent,
  turnStatusFromResult,
} from "../../src/integrations/harness/providers/claude/claudeProtocol";
import {
  buildThreadStartParams,
  buildTurnStartParams,
  mapCodexNotification,
} from "../../src/integrations/harness/providers/codex/codexProtocol";
type Frame = Record<string, any>;
export type Provider = "claude" | "codex";
const children: ChildProcessWithoutNullStreams[] = [];
const directories: string[] = [];

export function residentMb(child: ChildProcessWithoutNullStreams) {
  const rss = execFileSync("/bin/ps", ["-o", "rss=", "-p", String(child.pid)], {
    encoding: "utf8",
  });
  return Number(rss.trim()) / 1024;
}

function agentEnv(
  cwd: string,
  log: string,
  options: { home?: string; env?: Record<string, string>; unset?: string[] },
) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAKE_AGENT_HOME: options.home ?? join(cwd, "home"),
    FAKE_AGENT_PEER_DIR: join(cwd, "peers"),
    FAKE_AGENT_LOG: log,
    FAKE_AGENT_SCENARIO: "reply",
    FAKE_AGENT_SPEED: "0.05",
    ...options.env,
  };
  for (const key of options.unset ?? []) delete env[key];
  return env;
}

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
    directories.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});

export async function launch(
  provider: Provider,
  options: {
    home?: string;
    resume?: string;
    fullAccess?: boolean;
    args?: string[];
    env?: Record<string, string>;
    unset?: string[];
    initialize?: boolean;
  } = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "monocode-fake-test-"));
  directories.push(cwd);
  const log = join(cwd, "wire.jsonl");
  const args =
    provider === "claude"
      ? buildClaudeSpawnArgs({
          model: "fake-model",
          effort: "high",
          permissionMode: options.fullAccess ? "bypassPermissions" : "default",
          resume: options.resume,
        })
      : ["app-server"];
  const child = spawn(
    fileURLToPath(new URL(`./fake-${provider}.mjs`, import.meta.url)),
    [...args, ...(options.args ?? [])],
    {
      cwd,
      env: agentEnv(cwd, log, options),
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
      frames.push(parseJsonLine(line) ?? { invalid: line });
    } catch (error) {
      failure = error as Error;
    }
  });
  let requestId = 0;
  const send = (frame: Frame) =>
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  async function wait<T>(
    get: () => T | undefined | false,
    timeout = 2000,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (failure) {
        throw failure;
      }
      const found = get();
      if (found !== undefined && found !== false) {
        return found;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(
      `Timed out (${provider}): ${JSON.stringify(frames)}; stderr=${stderr}`,
    );
  }
  async function rpc(method: string, params: Frame = {}) {
    const id = ++requestId;
    send({ id, method, params });
    return wait(() => frames.find((f) => f.id === id && !f.method));
  }
  let threadId = "";
  const mapped = () =>
    frames.map((f) => mapCodexNotification(f.method, f.params));
  const ends = () =>
    provider === "claude"
      ? frames.filter((f) => f.type === "result").map(turnStatusFromResult)
      : mapped().flatMap((f) => (f.turnCompleted ? [f.turnCompleted] : []));
  const text = () =>
    provider === "claude"
      ? frames.map((f) => streamDeltaFromEvent(f)?.text ?? "").join("")
      : frames
          .filter((f) => f.method === "item/agentMessage/delta")
          .map((f) => mapCodexNotification(f.method, f.params))
          .flatMap((f) => f.events)
          .flatMap((e) => (e.type === "message.delta" ? [e.text] : []))
          .join("");
  const events = () => mapped().flatMap((f) => f.events);
  async function start(prompt: string) {
    if (provider === "claude") {
      send(buildClaudeUserMessage({ text: prompt }));
    } else {
      return rpc("turn/start", {
        ...buildTurnStartParams({
          threadId,
          prompt,
          runtimeMode: options.fullAccess ? "full-access" : "supervised",
          model: "fake-model",
          effort: "high",
        }),
      });
    }
  }
  const ready = async () => {
    if (provider === "claude") {
      send(buildControlRequest("init", { subtype: "initialize" }));
      await wait(() =>
        frames.find((f) => parseControlResponse(f)?.requestId === "init"),
      );
      threadId = (
        await wait(() =>
          frames.find((f) => f.type === "system" && f.subtype === "init"),
        )
      ).session_id;
    } else {
      await rpc("initialize", {
        clientInfo: { name: "monocode", title: "Clupiler", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      send({ method: "initialized" });
      const opened = await rpc(
        options.resume ? "thread/resume" : "thread/start",
        {
          ...buildThreadStartParams({
            cwd,
            runtimeMode: options.fullAccess ? "full-access" : "supervised",
            model: "fake-model",
          }),
          ...(options.resume ? { threadId: options.resume } : {}),
        },
      );
      expect(opened.error).toBeUndefined();
      threadId = opened.result.thread.id;
    }
  };
  if (options.initialize !== false) {
    await ready();
  }
  return {
    child,
    cwd,
    log,
    frames,
    send,
    rpc,
    wait,
    start,
    ends,
    text,
    events,
    ready,
    get threadId() {
      return threadId;
    },
    get stderr() {
      return stderr;
    },
  };
}
