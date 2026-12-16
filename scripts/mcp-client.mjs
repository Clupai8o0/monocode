#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

export function redactToken(value, token) {
  if (typeof value === "string") {
    return token ? value.replaceAll(token, "[redacted]") : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactToken(item, token));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      redactToken(key, token), redactToken(item, token),
    ]));
  }
  return value;
}

/** Sequential JSON-RPC exchanges with timing, including initialize and tools/list. */
export async function runClient({ bin, token, endpointFile, calls, onReply = () => {}, onStderr = () => {}, timeout = 45_000 }) {
  if (!bin || !token || !endpointFile || !Array.isArray(calls)) {
    throw new Error("MCP client needs a binary, token, endpoint file and calls array");
  }
  const child = spawn(bin, ["mcp"], {
    env: { ...process.env, MONOCODE_MCP_TOKEN: token, MONOCODE_MCP_ENDPOINT_FILE: endpointFile },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  const replies = [];
  let failure;
  let stderr = "";
  let nextId = 1;
  const fail = (error) => {
    failure = error;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  };
  child.on("error", () => fail(new Error("Could not start the MCP binary")));
  child.stdin.on("error", () => fail(new Error("MCP server input closed")));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => {
    child.on("close", (code) => {
      fail(new Error(`MCP server exited with code ${code}`));
      resolve(code);
    });
  });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let reply;
    try {
      reply = JSON.parse(line);
    } catch {
      fail(new Error("MCP server returned invalid JSON"));
      return;
    }
    const request = pending.get(reply?.id);
    if (!request) {
      return;
    }
    clearTimeout(request.timer);
    pending.delete(reply.id);
    const safe = redactToken({ ...reply, ms: Math.round((performance.now() - request.started) * 100) / 100 }, token);
    replies.push(safe);
    onReply(safe);
    request.resolve(safe);
  });
  function request(method, params = {}) {
    if (failure) {
      return Promise.reject(failure);
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error(`MCP ${method} timed out`)), timeout);
      pending.set(id, { started: performance.now(), resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
  try {
    await request("initialize", {
      protocolVersion: "2025-06-18", capabilities: {},
      clientInfo: { name: "monocode-smoke", version: "1" },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    await request("tools/list");
    for (const call of calls) {
      await request("tools/call", { name: call.tool, arguments: call.arguments ?? {} });
    }
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
    const code = await closed;
    clearTimeout(timer);
    if (code !== 0) {
      throw failure;
    }
    return replies;
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
    await closed;
    if (stderr) {
      onStderr(redactToken(stderr, token));
    }
  }
}

async function main() {
  const options = {};
  const token = process.env.MONOCODE_MCP_TOKEN;
  for (let i = 2; i < process.argv.length; i += 2) {
    const flag = process.argv[i];
    if (!["--bin", "--endpoint-file", "--calls"].includes(flag) || process.argv[i + 1] === undefined) {
      console.error("usage: mcp-client.mjs --bin PATH --endpoint-file PATH --calls JSON (set MONOCODE_MCP_TOKEN in the environment)");
      process.exitCode = 1;
      return;
    }
    options[flag] = process.argv[i + 1];
  }
  try {
    if (!token) {
      throw new Error("Set MONOCODE_MCP_TOKEN in the environment");
    }
    await runClient({
      bin: options["--bin"], token, endpointFile: options["--endpoint-file"],
      calls: JSON.parse(options["--calls"] ?? "[]"),
      onReply: (reply) => console.log(JSON.stringify(reply)),
      onStderr: (text) => process.stderr.write(text),
    });
  } catch (error) {
    // JSON parse errors can quote input, so only expose our own safe errors.
    const message = error instanceof SyntaxError ? "Invalid calls JSON" : error.message;
    console.error(redactToken(message, token));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("MCP client failed");
    process.exitCode = 1;
  });
}
