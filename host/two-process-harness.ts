import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  HOST_PROTOCOL_VERSION,
  type CommandReceipt,
  type HostCommand,
  type HostDescriptor,
  type HostProject,
} from "../src/features/connections/model/protocol";

const exec = promisify(execFile);
type Agent = { pid: number; guardPid: number; provider: string };

async function poll(
  check: () => boolean,
  description: string,
  timeout = 5_000,
) {
  const deadline = performance.now() + timeout;
  while (!check()) {
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await delay(25);
  }
}

export class TwoProcessHarness {
  readonly directory = mkdtempSync(join(tmpdir(), "monocode-two-process-"));
  private readonly data = join(this.directory, "data");
  private readonly project = join(this.directory, "project");
  private readonly bin = join(this.directory, "bin");
  private readonly registry = join(this.directory, "agents.jsonl");
  private readonly cli = resolve("build/host/monocode-host.mjs");
  private readonly hosts: ChildProcessWithoutNullStreams[] = [];
  private readonly env = {
    ...process.env,
    PATH: [this.bin, process.env.PATH ?? ""].join(delimiter),
    FAKE_AGENT_HOME: join(this.directory, "fake-home"),
    FAKE_AGENT_SPEED: "0.2",
    FAKE_AGENT_SCENARIO: "reply",
  };
  private credential!: { token: string; environmentId: string };
  private port = 0;
  private host?: ChildProcessWithoutNullStreams;

  async prepare() {
    for (const path of [
      this.data,
      this.project,
      this.bin,
      this.env.FAKE_AGENT_HOME,
    ]) {
      mkdirSync(path);
    }
    for (const provider of ["codex", "claude"]) {
      const source = pathToFileURL(
        resolve(`tests/fake-agent/fake-${provider}.mjs`),
      ).href;
      // Import in the launcher process itself, so this PID is the fake agent.
      const launcher = `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(this.registry)}, JSON.stringify({pid: process.pid, guardPid: process.ppid, provider: ${JSON.stringify(provider)}}) + "\\n");
process.env.FAKE_AGENT_LOG = ${JSON.stringify(join(this.directory, `${provider}.wire.jsonl`))};
import(${JSON.stringify(source)}).catch((error) => { console.error(error); process.exitCode = 1; });
`;
      if (process.platform === "win32") {
        // Match the standard npm layout accepted by the host's Windows resolver.
        const entry =
          provider === "codex"
            ? "node_modules/@openai/codex/bin/codex.js"
            : "node_modules/@anthropic-ai/claude-code/cli.js";
        const target = join(this.bin, entry);
        mkdirSync(resolve(target, ".."), { recursive: true });
        writeFileSync(target, launcher);
        writeFileSync(join(this.bin, `${provider}.cmd`), "@echo off\r\n");
      } else {
        writeFileSync(join(this.bin, provider), launcher, { mode: 0o700 });
      }
    }
    await exec("git", ["init", "--quiet", this.project], { timeout: 5_000 });
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", resolve);
    });
    this.port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => {
      probe.close((error) => (error ? reject(error) : resolve()));
    });
    this.credential = JSON.parse(
      await this.run("pair", "--name", "Two-process test", "--json"),
    );
  }

  private async run(...args: string[]) {
    const { stdout } = await exec(
      process.execPath,
      [this.cli, ...args, "--data-dir", this.data, "--port", String(this.port)],
      { env: this.env, timeout: 5_000 },
    );
    return stdout;
  }

  async start() {
    const child = spawn(
      process.execPath,
      [this.cli, "serve", "--data-dir", this.data, "--port", String(this.port)],
      { env: this.env, stdio: "pipe" },
    );
    this.host = child;
    this.hosts.push(child);
    let output = "";
    let error: Error | undefined;
    child.once("error", (reason) => {
      error = reason;
    });
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    await poll(() => {
      if (error) {
        throw error;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Host exited during startup: ${output}`);
      }
      return output.includes("Providers:");
    }, "built host startup");
    const descriptor = await this.rpc<HostDescriptor>(
      "environment.describe",
      {},
    );
    if (
      descriptor.environmentId !== this.credential.environmentId ||
      !["codex", "claude"].every((provider) =>
        descriptor.providers.includes(provider as "codex" | "claude"),
      )
    ) {
      throw new Error(
        `Unexpected host descriptor: ${JSON.stringify(descriptor)}`,
      );
    }
  }

  private body(method: string, params: unknown) {
    return JSON.stringify({
      version: HOST_PROTOCOL_VERSION,
      environmentId: this.credential.environmentId,
      method,
      params,
    });
  }

  async rpc<T>(method: string, params: unknown): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${this.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.credential.token}`,
        "Content-Type": "application/json",
      },
      body: this.body(method, params),
      signal: AbortSignal.timeout(2_000),
    });
    const body = (await response.json()) as { result: T; error?: string };
    if (!response.ok || body.error) {
      throw new Error(`${method}: HTTP ${response.status}: ${body.error}`);
    }
    return body.result;
  }

  private dispatch(command: HostCommand) {
    return this.rpc<CommandReceipt>("commands.dispatch", command);
  }

  async createSession(provider: "codex" | "claude") {
    const project = await this.rpc<HostProject>("projects.open", {
      cwd: this.project,
    });
    const receipt = await this.dispatch({
      type: "create",
      commandId: randomUUID(),
      projectId: project.id,
      harness: provider,
      model: `${provider}:test`,
      runtimeMode: "full-access",
    });
    return receipt.sessionId;
  }

  send(sessionId: string, text: string) {
    return this.dispatch({
      type: "send",
      commandId: randomUUID(),
      sessionId,
      text,
    });
  }

  cutSync(sessionId: string, revision: number): Promise<Error> {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const body = this.body("sessions.sync", { sessionId, revision });
      const req = request(
        `http://127.0.0.1:${this.port}/rpc`,
        {
          method: "POST",
          agent: false,
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.credential.token}`,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (response) => {
          response.resume();
          reject(
            new Error("Sync response arrived before the connection was cut"),
          );
        },
      );
      req.once("error", resolve);
      req.setTimeout(2_000, () =>
        req.destroy(new Error("Sync request never flushed")),
      );
      // finish means the connected socket has flushed the complete request;
      // abort before reading/applying its response, without a timing race.
      req.once("finish", () => controller.abort());
      req.end(body);
    });
  }

  async stop(mode: "SIGKILL" | "stop" | "update") {
    const child = this.host;
    if (!child) {
      throw new Error("No host to stop");
    }
    if (mode !== "SIGKILL") {
      await this.run("stop", ...(mode === "update" ? ["--reason", "update"] : []));
      await poll(
        () => !existsSync(join(this.data, "running.json")),
        "lifecycle stop to release the data directory",
      );
    } else {
      child.kill("SIGKILL");
      await this.waitForHostExit(child);
    }
    this.host = undefined;
    return child;
  }

  async waitForHostExit(child: ChildProcessWithoutNullStreams) {
    await poll(
      () => child.exitCode !== null || child.signalCode !== null,
      "host exit",
    );
  }

  agents(): Agent[] {
    if (!existsSync(this.registry)) {
      return [];
    }
    return readFileSync(this.registry, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Agent);
  }

  isAlive(pid: number) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return false;
      }
      throw error;
    }
  }

  async waitForAgentsToExit(agents: Agent[] = []) {
    await poll(
      () =>
        [...agents, ...this.agents()].every(
          ({ pid, guardPid }) => !this.isAlive(pid) && !this.isAlive(guardPid),
        ),
      "all registered fake agents and watchdogs to exit",
    );
  }

  async cleanup() {
    try {
      for (const child of this.hosts) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await poll(
            () => child.exitCode !== null || child.signalCode !== null,
            "cleanup host exit",
          );
        }
      }
      const agents = this.agents();
      for (const pid of new Set(
        agents.flatMap((agent) => [agent.pid, agent.guardPid]),
      )) {
        try {
          process.kill(pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
            throw error;
          }
        }
      }
      await this.waitForAgentsToExit(agents);
    } finally {
      rmSync(this.directory, { recursive: true, force: true });
    }
  }
}
