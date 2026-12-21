/**
 * One Learn call from an outside agent (`monocode mcp`). Learning has no
 * project and no session behind it, so it skips the made-up session the
 * other MCP calls run as: check the client's Learning setting again, refuse
 * a client that reaches a client project, then run the action. A save keeps
 * a receipt under `mcp-<client>:<request id>` so a retry never writes twice.
 * The host sends every retry of a save here marked `receiptOnly`.
 */
import {
  MCP_SOURCE_PREFIX,
  mcpLearnWallDenial,
  resolveMcpLearnCall,
  type McpCaller,
} from "./mcpAccess";
import type { OperatorPolicy } from "./operatorPolicy";

type Fields = Record<string, unknown>;

export type McpReceipts = Map<string, {
  signature: string;
  promise: Promise<unknown>;
  /** The save failed. The same request may run again: a merge is safe to repeat. */
  failed?: true;
}>;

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

function parts(path: unknown): string[]
{
  return typeof path === "string" ? path.split(/[\\/]+/).filter(Boolean) : [];
}

/** `path` as seen from inside the Courses folder. */
function inside(folder: unknown, path: unknown): string | null
{
  const root = parts(folder);
  const full = parts(path);
  if (!full.length) {
    return null;
  }
  const within = root.length > 0 && root.every((part, index) => full[index] === part);
  return within ? full.slice(root.length).join("/") || "." : full.slice(-2).join("/");
}

/**
 * What an outside agent gets back. It may run on someone else's servers, so
 * it never learns where the Courses folder sits on this Mac, the hub
 * machine's name, or a file error that could quote a broken pack.
 */
export function outsideLearnResult(action: string, result: unknown): unknown
{
  if (typeof result !== "object" || result === null) {
    return result;
  }
  const row = result as Fields;
  if (action === "learn.roadmap.save") {
    return {
      ...row,
      file: parts(row.file).slice(-2).join("/"),
      backup: row.backup ? parts(row.backup).slice(-3).join("/") : null,
    };
  }
  if (action === "learn.status") {
    const problems = Array.isArray(row.problems) ? row.problems as Fields[] : [];
    return {
      ...row,
      folder: parts(row.folder).pop() ?? null,
      hub: !!row.hub,
      problems: problems.map(problem => ({
        file: inside(row.folder, problem?.file),
        message: "This pack could not be read. Open Learn in MonoCode to see why.",
      })),
    };
  }
  return result;
}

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
    return outsideLearnResult(request.action, await deps.run(request.action, input));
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
    if (!previous.failed) {
      return previous.promise;
    }
  } else if (request.receiptOnly) {
    throw new Error("The request receipt is unavailable. Read the pack before retrying.");
  }
  const promise = deps.run(request.action, input).then(result => outsideLearnResult(request.action, result));
  // Set again so a retried save moves to the newest end of the bounded history.
  deps.receipts.delete(key);
  deps.receipts.set(key, { signature, promise });
  // The host pins this request ID to a receipt, so a failed save keeps a
  // marker that lets the same input try again instead of forgetting it.
  void promise.catch(() => {
    if (deps.receipts.get(key)?.promise === promise) {
      deps.receipts.set(key, { signature, promise: Promise.resolve(), failed: true });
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
