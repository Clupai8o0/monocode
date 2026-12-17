#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { constants, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hubRpc } from "../tests/phone-hub/phone.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hostCli = join(repo, "build/host/monocode-host.mjs");
const signals = ["SIGINT", "SIGTERM", "SIGHUP"];

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");
  return port;
}

function startHub(data, port) {
  const fakeAgents = join(repo, "tests/fake-agent/bin");
  const child = spawn(process.execPath, [hostCli, "serve", "--data-dir", data, "--port", String(port)], {
    cwd: repo,
    stdio: ["ignore", "pipe", "inherit"],
    env: {
      ...process.env,
      PATH: [fakeAgents, process.env.PATH].filter(Boolean).join(delimiter),
      // The host also searches provider-specific install paths outside PATH.
      MONOCODE_SMOKE: "phone-hub",
      MONOCODE_FAKE_AGENTS: fakeAgents,
    },
  });
  // Never look up a PID by port, name or running.json. This child alone owns the temporary hub.
  const pid = child.pid;
  const exited = once(child, "exit");
  let stopping;
  function stop() {
    if (!pid || child.exitCode !== null || child.signalCode !== null) return;
    if (!stopping) {
      const fallback = setTimeout(() => child.kill("SIGKILL"), 5000);
      stopping = exited.finally(() => clearTimeout(fallback));
      child.kill("SIGTERM");
    }
    return stopping;
  }

  // The CLI prints this line after binding the port and writing its state.
  // Keep draining stdout after startup so a verbose host can never stall.
  let timer;
  const listening = new Promise((resolveReady, reject) => {
    let output = "";
    const onData = (chunk) => {
      output = (output + chunk).slice(-4096);
      if (output.includes(`listening on 127.0.0.1:${port}`)) {
        child.stdout.off("data", onData);
        resolveReady();
      }
    };
    child.stdout.on("data", onData);
    timer = setTimeout(() => reject(new Error(`Timed out starting hub (pid ${pid})`)), 30_000);
  });
  const ready = Promise.race([
    listening,
    exited.then(([code, signal]) => {
      throw new Error(`Hub exited during startup (${signal ?? code})`);
    }),
  ]).finally(() => clearTimeout(timer));
  return { ready, stop };
}

function pair(data, name) {
  const output = execFileSync(process.execPath, [hostCli, "pair", "--name", name, "--data-dir", data], {
    cwd: repo, encoding: "utf8", timeout: 10_000,
  });
  const { token } = JSON.parse(output.slice(output.indexOf("{")));
  if (!token) throw new Error(`Host did not issue a token for ${name}`);
  return token;
}

export async function runPhoneHubSmoke(args) {
  if (!args.length) throw new Error("usage: node scripts/phone-hub-smoke.mjs <script.json> [smoke options]");
  if (!existsSync(hostCli)) {
    execFileSync("npm", ["run", "host:build"], { cwd: repo, stdio: "inherit" });
  }
  const port = await freePort();
  const root = mkdtempSync(join(tmpdir(), "monocode-phone-hub-"));
  const data = join(root, "data");
  const project = join(root, "hub-project");
  let host;
  let runner;
  let interrupted;
  const onSignal = (signal) => {
    interrupted = signal;
    runner?.kill(signal);
    void host?.stop();
  };
  for (const signal of signals) process.on(signal, onSignal);
  try {
    host = startHub(data, port);
    await host.ready;
    const url = `http://127.0.0.1:${port}`;
    const macToken = pair(data, "mac");
    const phoneToken = pair(data, "phone");
    const { environmentId } = await hubRpc({ url, token: phoneToken }, "environment.describe");
    if (!environmentId) throw new Error("Hub did not return an environment id");
    // A fresh host needs a local row for the two-machine projects check.
    mkdirSync(project);
    await hubRpc({ url, token: phoneToken, environmentId }, "projects.open", { cwd: project });
    if (interrupted) return 128 + constants.signals[interrupted];
    runner = spawn(process.execPath, [join(repo, "scripts/smoke.mjs"), ...args], {
      cwd: repo,
      stdio: "inherit",
      env: { ...process.env, SMOKE_HUB_JSON: JSON.stringify({ url, phoneToken, macToken, environmentId }) },
    });
    const [code, signal] = await once(runner, "exit");
    return code ?? 128 + constants.signals[signal];
  } catch (error) {
    if (interrupted) return 128 + constants.signals[interrupted];
    throw error;
  } finally {
    await host?.stop();
    for (const signal of signals) process.off(signal, onSignal);
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runPhoneHubSmoke(process.argv.slice(2));
  } catch (error) {
    console.error(`phone hub smoke: ${error.message}`);
    process.exitCode = 1;
  }
}
