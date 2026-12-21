/**
 * One Learn call from an outside agent (`monocode mcp`). Learning has no
 * project and no session behind it, so it skips the made-up session the
 * other MCP calls run as: check the client's Learning setting again, refuse
 * a client that reaches a client project, then run the action. A save keeps
 * a receipt under `mcp-<client>:<request id>` so a retry never writes twice.
 */
import {
  MCP_SOURCE_PREFIX,
  mcpLearnWallDenial,
  resolveMcpLearnCall,
  type McpCaller,
} from "./mcpAccess";
import type { OperatorPolicy } from "./operatorPolicy";

type Fields = Record<string, unknown>;

export type McpReceipts = Map<string, { signature: string; promise: Promise<unknown> }>;

export type McpLearnRequest = {
  action: string;
  input: Fields;
  requestId: string;
  receiptOnly?: boolean;
};

export type McpLearnDeps = {
  /** The Operator policy, read fresh: another window may have just changed it. */
  policy(): Promise<OperatorPolicy>;
  canonical(path: string): Promise<string>;
  /** Shared with the other app calls, so its size limit must match theirs. */
  receipts: McpReceipts;
  receiptLimit: number;
  run(action: string, input: Fields): Promise<unknown>;
};

export async function runMcpLearnCall(
  caller: McpCaller,
  request: McpLearnRequest,
  deps: McpLearnDeps,
): Promise<unknown>
{
  const input = resolveMcpLearnCall(caller, request.action, request.input);
  const denial = await mcpLearnWallDenial(await deps.policy(), caller, deps.canonical);
  if (denial) {
    throw new Error(denial);
  }
  // Reads are cheap and must show what is true now, so they keep no receipt.
  if (request.action !== "learn.roadmap.save") {
    return deps.run(request.action, input);
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(request.requestId)) {
    throw new Error("Invalid request ID");
  }
  const key = `${MCP_SOURCE_PREFIX}${caller.id}:${request.requestId}`;
  const signature = JSON.stringify([request.action, input]);
  const previous = deps.receipts.get(key);
  if (previous) {
    if (previous.signature !== signature) {
      throw new Error("Request ID was already used with different input");
    }
    return previous.promise;
  }
  if (request.receiptOnly) {
    throw new Error("The request receipt is unavailable. Read the pack before retrying.");
  }
  const promise = deps.run(request.action, input);
  deps.receipts.set(key, { signature, promise });
  // A failed save wrote nothing, so the same request ID may try again.
  void promise.catch(() => {
    if (deps.receipts.get(key)?.promise === promise) {
      deps.receipts.delete(key);
    }
  });
  if (deps.receipts.size > deps.receiptLimit) {
    const first = deps.receipts.keys().next().value;
    if (first) {
      deps.receipts.delete(first);
    }
  }
  return promise;
}
