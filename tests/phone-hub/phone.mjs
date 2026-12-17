#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const flags = new Map([
  ["projects", ["--expect-machine"]],
  ["ask", ["--project-machine", "--save"]],
  ["approve", ["--load", "--decision"]],
]);

export function parsePhoneArgs([command, ...args]) {
  if (!flags.has(command)) throw new Error("Expected projects, ask or approve");
  const required = new Set(["--url", "--token", "--env", ...flags.get(command)]);
  const options = {};
  // A base64url token can itself start with a dash.
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!required.delete(flag)) throw new Error(`Unexpected or repeated option for ${command}`);
    if (!args[i + 1]?.trim()) throw new Error(`${flag} needs a value`);
    options[flag] = args[i + 1];
  }
  if (required.size) throw new Error(`${command} needs ${[...required].join(", ")}`);
  const decision = options["--decision"];
  if (command === "approve" && !["allow", "deny"].includes(decision)) {
    throw new Error("--decision must be allow or deny");
  }
  return {
    command, url: options["--url"], token: options["--token"], environmentId: options["--env"],
    machine: options["--expect-machine"] ?? options["--project-machine"],
    file: options["--save"] ?? options["--load"], decision,
  };
}

/** Same wire format as HostClient. Only environment.describe omits environmentId. */
export async function hubRpc({ url, token, environmentId }, method, params = {}) {
  const response = await fetch(`${url.replace(/\/+$/, "")}/rpc`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, environmentId, method, params }),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const reply = await response.json();
  if (!response.ok || reply.error != null || reply.result == null) {
    throw new Error(`${method}: ${reply.error ?? `invalid reply (HTTP ${response.status})`}`);
  }
  return reply.result;
}

async function syncSession(connection, sessionId) {
  // No revision: ask for a full snapshot, even if the summary has a revision.
  const sync = await hubRpc(connection, "sessions.sync", { sessionId });
  if (sync.kind !== "chunked") return sync;
  const { transfer, length } = sync;
  if (!Number.isSafeInteger(length) || length <= 0 || !transfer) {
    throw new Error("Invalid chunked session transfer");
  }
  // Both the host offset and JS string length count UTF-16 code units.
  let text = "";
  while (text.length < length) {
    const { data } = await hubRpc(connection, "sessions.syncChunk", {
      sessionId, transfer, offset: text.length,
    });
    if (typeof data !== "string" || !data.length || data.length > length - text.length) {
      throw new Error("Invalid session chunk");
    }
    text += data;
  }
  return JSON.parse(text);
}

function validRequestId(id) {
  return Number.isSafeInteger(id) && id >= 0;
}

export function pendingAsk(sessionId, sync) {
  if (sync.kind === "unchanged") return null;
  if (sync.kind !== "snapshot" && sync.kind !== "delta") {
    throw new Error(`Unexpected session sync kind: ${sync.kind}`);
  }
  const { runId, session } = sync.value;
  if (!runId) return null;
  const blocks = sync.kind === "snapshot" ? session.blocks : sync.blocks;
  const pending = blocks.find(({ role, approval }) =>
    role === "tool" && approval?.decided == null && validRequestId(approval?.requestId));
  return pending ? { sessionId, runId, requestId: pending.approval.requestId } : null;
}

async function approve(options) {
  const { sessionId, runId, requestId } = JSON.parse(await readFile(options.file, "utf8"));
  if (typeof sessionId !== "string" || !sessionId || typeof runId !== "string" || !runId || !validRequestId(requestId)) {
    throw new Error("Invalid saved approval request");
  }
  const commandId = randomUUID();
  const receipt = await hubRpc(options, "commands.dispatch", {
    type: "approve", commandId, sessionId, runId, requestId, decision: options.decision,
  });
  // HostClient's CommandReceipt has no accepted field. A matching revision
  // receipt means success unless the hub explicitly refused the command.
  const matches = receipt.commandId === commandId && receipt.sessionId === sessionId;
  const accepted = receipt.accepted ?? (matches && Number.isSafeInteger(receipt.revision));
  if (accepted !== true || receipt.error ||
      (receipt.commandId !== undefined && receipt.commandId !== commandId) ||
      (receipt.sessionId !== undefined && receipt.sessionId !== sessionId)) {
    throw new Error(receipt.error || "Approval was not accepted");
  }
  return { ...receipt, accepted: true };
}

export async function runPhone(options) {
  if (options.command === "approve") return approve(options);
  const projects = await hubRpc(options, "projects.list");
  // The throwaway hub can itself be running on a machine named "Mac".
  const mirrors = projects.filter((project) =>
    project.id.startsWith("node:") && project.machine?.name.includes(options.machine));
  if (options.command === "projects") {
    const hub = projects.find((project) => project.machine && !project.id.startsWith("node:"));
    if (!hub || !mirrors.length) throw new Error(`Expected projects on the hub and ${options.machine}`);
    return { hub, remote: mirrors[0] };
  }
  for (const project of mirrors) {
    const sessions = await hubRpc(options, "sessions.list", { projectId: project.id });
    for (const { id } of sessions) {
      const ask = pendingAsk(id, await syncSession(options, id));
      if (ask) {
        await writeFile(options.file, JSON.stringify(ask) + "\n");
        return ask;
      }
    }
  }
  throw new Error(`No pending tool approval on ${options.machine}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await runPhone(parsePhoneArgs(process.argv.slice(2)))));
  } catch (error) {
    console.log(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  }
}
