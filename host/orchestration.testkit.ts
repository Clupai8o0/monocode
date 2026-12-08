import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { configureChildBackend, acquireHarnessBridge } from "../src/integrations/harness/core/child";
import { HostChildBackend } from "./child-backend";
import { HostEngine } from "./engine";
import { HostStore } from "./store";
import { hostProviders } from "./providers";
import { startControlServer } from "./control-server";
import type { ControlCall } from "./control-server";
import { request } from "./control-client.testkit";
import { resetHarnessModelOverlays, setHarnessModels } from "../src/features/sessions/model/models";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

export async function orchestrationFixture(tcp = false, withCodex = false) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "monocode-orchestration-")));
  const cwd = join(directory, "project");
  mkdirSync(cwd);
  git(cwd, "init", "--quiet");
  writeFileSync(join(cwd, "base.txt"), "base\n");
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
  const policyPath = join(directory, "operator-policy.json");
  const registry = join(directory, "env.jsonl");
  const binary = join(directory, "claude");
  writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs');
process.env.FAKE_AGENT_HOME = ${JSON.stringify(join(directory, "fake-home"))};
process.env.FAKE_AGENT_SPEED = '0.02';
fs.appendFileSync(${JSON.stringify(registry)}, JSON.stringify({cwd:process.cwd(), env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key.startsWith('MONOCODE_') || ['TMP','TEMP','TMPDIR'].includes(key)))})+'\\n');
import(${JSON.stringify(pathToFileURL(resolve("tests/fake-agent/fake-claude.mjs")).href)});
`, { mode: 0o700 });
  const codexBinary = join(directory, "codex");
  writeFileSync(codexBinary, `#!/usr/bin/env node
process.env.FAKE_AGENT_HOME = ${JSON.stringify(join(directory, "fake-home"))};
process.env.FAKE_AGENT_SPEED = '0.02';
import(${JSON.stringify(pathToFileURL(resolve("tests/fake-agent/fake-codex.mjs")).href)});
`, { mode: 0o700 });
  let store!: HostStore;
  let engine!: HostEngine;
  let backend!: HostChildBackend;
  let release: (() => void) | undefined;
  let server: Awaited<ReturnType<typeof startControlServer>> | undefined;
  async function boot() {
    if (withCodex) setHarnessModels("codex", [{ id: "codex:gpt-fake", nativeId: "gpt-fake", name: "Fake GPT", harness: "codex" }]);
    store = new HostStore(join(directory, "host.db"));
    engine = new HostEngine(store, {
      claude: { ...hostProviders.claude, generateTitle: undefined, generateBranchName: undefined },
      ...(withCodex ? { codex: { ...hostProviders.codex, generateTitle: undefined, generateBranchName: undefined } } : {}),
    }, undefined, {
      cliPath: "/test/MonoCode", operatorPolicyPath: policyPath,
    });
    backend = new HostChildBackend({ claude: binary, codex: codexBinary }, directory, (id) => engine.control.childEnv(id));
    configureChildBackend(backend);
    release = await acquireHarnessBridge();
    if (tcp) {
      server = await startControlServer(engine.control.grants, (call, signal) => engine.control.handle(call, signal));
      engine.control.endpoint = server.endpoint;
    } else {
      engine.control.endpoint = "127.0.0.1:12345";
    }
    await engine.control.ready;
  }
  async function stop() {
    await server?.close();
    server = undefined;
    await engine.close();
    await backend.close();
    release?.();
    release = undefined;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    store.close();
    if (withCodex) resetHarnessModelOverlays();
  }
  try {
    await boot();
  } catch (error) {
    await stop();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const project = store.addProject(cwd, "project");
  return {
    directory, cwd, policyPath, registry,
    get store() { return store; },
    get engine() { return engine; },
    get endpoint() { return engine.control.endpoint; },
    create(orchestrate = false, projectId = project.id) {
      return engine.command({ type: "create", commandId: randomUUID(), projectId,
        harness: "claude", model: "claude:sonnet-5", runtimeMode: "full-access",
        ...(orchestrate ? { orchestrate: {} } : {}),
      }).sessionId;
    },
    send(id: string, text: string) {
      return engine.command({ type: "send", commandId: randomUUID(), sessionId: id, text });
    },
    async running(id: string) {
      await vi.waitFor(() => expectRunning());
      function expectRunning() {
        if (!engine.session(id)?.session.blocks.some((block) => block.role === "assistant")) {
          throw new Error("Waiting for fake agent output");
        }
      }
    },
    async call(id: string, action: string, input: Record<string, unknown> = {}, namespace: "app" | "control" = "control") {
      const call = { sessionId: id, action, input, namespace, requestId: randomUUID() } satisfies ControlCall;
      if (!tcp) {
        return engine.control.handle(call);
      }
      const env = engine.control.childEnv(id);
      const token = env[namespace === "control" ? "MONOCODE_CONTROL_TOKEN" : "MONOCODE_APP_TOKEN"];
      const reply = await request(engine.control.endpoint, { ...call, token });
      if (!reply.ok) {
        throw new Error(reply.error);
      }
      return reply.result;
    },
    envs() { return readFileSync(registry, "utf8").trim().split("\n").map((line) => JSON.parse(line)); },
    async restart() { await stop(); await boot(); },
    async close() { await stop(); rmSync(directory, { recursive: true, force: true }); },
  };
}
