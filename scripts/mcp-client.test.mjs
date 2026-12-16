import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runClient } from "./mcp-client.mjs";
import { mergeMcpResults, routeMcpSteps, runHostStep, serveHostSteps } from "./smoke-host.mjs";

const execute = promisify(execFile);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "monocode-mcp-client-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "monocode");
  writeFileSync(bin, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
if (process.argv[2] !== 'mcp') process.exit(2);
const lines = createInterface({input:process.stdin});
lines.on('line', (line) => {
  const msg = JSON.parse(line);
  appendFileSync(process.env.MONOCODE_MCP_ENDPOINT_FILE + '.requests', line + '\\n');
  if (msg.id === undefined) return;
  if (msg.params?.name === 'invalid_json') {
    console.log(process.env.MONOCODE_MCP_TOKEN + ' invalid JSON');
    return;
  }
  const result = msg.method === 'initialize' ? {protocolVersion:'2025-06-18'}
    : msg.method === 'tools/list' ? {tools:[]}
    : {isError:msg.params.name === 'fail', content:[{type:'text', text:msg.params.arguments.text ?? 'hello'}]};
  console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));
});
process.stderr.write(process.env.MONOCODE_MCP_TOKEN.slice(0, 5));
setTimeout(() => process.stderr.write(process.env.MONOCODE_MCP_TOKEN.slice(5)), 1);
`);
  chmodSync(bin, 0o700);
  return { dir, bin, token: "mcm_test_secret", endpointFile: join(dir, "mcp-endpoint") };
}

test("MCP host steps explain missing binary configuration", async () => {
  const result = await runHostStep({ do: "mcp", token: "secret", calls: [], name: "mcp" }, {});
  assert.equal(result.ok, false);
  assert.match(result.error, /MCP.*binary/);
});

test("client exchanges initialize, notification, list and calls with timing and redaction", async (t) => {
  const f = fixture(t);
  let stderr = "";
  const replies = await runClient({ ...f, calls: [{ tool: "echo", arguments: { text: f.token } }, { tool: "fail" }], onStderr: (text) => { stderr += text; } });
  assert.equal(replies.length, 4);
  assert.ok(replies.every((reply) => Number.isFinite(reply.ms) && reply.ms >= 0));
  assert.equal(replies[2].result.content[0].text, "[redacted]");
  assert.equal(replies[3].result.isError, true);
  assert.equal(stderr, "[redacted]");
  const requests = readFileSync(`${f.endpointFile}.requests`, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(requests.map((request) => request.method), ["initialize", "notifications/initialized", "tools/list", "tools/call", "tools/call"]);
});

test("CLI prints one JSON line per reply and exits zero on a tool error", async (t) => {
  const f = fixture(t);
  const { stdout, stderr } = await execute(process.execPath, [
    "scripts/mcp-client.mjs", "--bin", f.bin,
    "--endpoint-file", f.endpointFile, "--calls", JSON.stringify([{ tool: "fail" }]),
  ], { env: { ...process.env, MONOCODE_MCP_TOKEN: f.token } });
  const replies = stdout.trim().split("\n").map(JSON.parse);
  assert.equal(replies.length, 3);
  assert.equal(replies[2].result.isError, true);
  assert.ok(!stdout.includes(f.token));
  assert.ok(!stderr.includes(f.token));
});

test("client rejects broken protocol output without exposing it", async (t) => {
  const f = fixture(t);
  await assert.rejects(runClient({ ...f, calls: [{ tool: "invalid_json" }], timeout: 2000 }), /invalid JSON/);
});

test("MCP host checks text and expected tool errors, and records call timings", async (t) => {
  const f = fixture(t);
  const step = { do: "mcp", token: f.token, name: "timing", calls: [
    { tool: "echo", arguments: { text: "hello world" }, expect: "world", expectError: false },
    { tool: "fail", expect: "hello", expectError: true },
  ] };
  const result = await runHostStep(step, { executable: f.bin, appData: f.dir });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.marks), ["timing.0", "timing.1"]);
  assert.ok(Object.values(result.marks).every((ms) => ms >= 0));
  for (const call of [{ tool: "echo", expect: "missing" }, { tool: "fail" }]) {
    const failed = await runHostStep({ ...step, calls: [call] }, { executable: f.bin, appData: f.dir });
    assert.equal(failed.ok, false);
    assert.ok(failed.marks["timing.0"] >= 0);
    assert.ok(!failed.error.includes(f.token));
  }
});

test("MCP routing hides the token from the page and merges marks into its result", () => {
  const step = { do: "mcp", token: "secret", name: "mcp", calls: [] };
  const routed = routeMcpSteps({ steps: [{ do: "wait", ms: 1 }, step] });
  assert.equal(routed.script.steps[1].do, "file");
  assert.equal(routed.script.steps[1].missing, true);
  assert.ok(!JSON.stringify(routed.script).includes("secret"));
  assert.equal(routed.mcpSteps.get(routed.script.steps[1].path), step);
  const result = mergeMcpResults({ steps: [{ i: 0, do: "wait" }, { i: 1, do: "file" }], marks: { launch: 1 } }, routed.mcpSteps, { "mcp.0": 10 });
  assert.equal(result.steps[1].do, "mcp");
  assert.deepEqual(result.marks, { launch: 1, "mcp.0": 10 });
});

test("MCP file handshake executes at its place in the smoke sequence", async (t) => {
  const f = fixture(t);
  const routed = routeMcpSteps({ steps: [{ do: "mcp", token: f.token, name: "mcp", calls: [{ tool: "echo", expect: "hello" }] }] });
  const server = serveHostSteps(f.dir, { executable: f.bin, appData: f.dir, mcpSteps: routed.mcpSteps });
  try {
    writeFileSync(join(f.dir, "host-0.req.json"), JSON.stringify(routed.script.steps[0]));
    let reply;
    const deadline = Date.now() + 5000;
    while (!reply && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      try {
        reply = JSON.parse(readFileSync(join(f.dir, "host-0.res.json"), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") {
          throw error;
        }
      }
    }
    assert.equal(reply?.ok, true);
    assert.ok(server.marks["mcp.0"] >= 0);
  } finally {
    server.stop();
  }
});
