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

type McpReceipt = {
  signature: string;
  promise: Promise<unknown>;
  /** The save failed or was refused. The same request may run again: a merge is safe to repeat. */
  failed?: true;
};

export type McpReceipts = Map<string, McpReceipt>;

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

const HIDDEN_ERROR = "MonoCode could not finish this Learn call. Open Learn in MonoCode to see why.";

/**
 * An error as an outside agent may see it. A message that names a place on
 * this Mac (a file error usually does) is swapped for a plain one. Web
 * links, and ids such as `unit-1/step-2`, are not local paths.
 */
function outsideError(error: unknown): Error
{
  const message = error instanceof Error ? error.message : String(error);
  // A `file:` link is a local path too, so it stays in for the check.
  const local = /(^|[^\w.\\/])[\\/]+[^\s\\/]/.test(message.replace(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/\S*/gi, ""));
  return new Error(local ? HIDDEN_ERROR : message);
}

/** Put a receipt at the newest end of the bounded history. */
function remember(deps: McpLearnDeps, key: string, receipt: McpReceipt)
{
  deps.receipts.delete(key);
  deps.receipts.set(key, receipt);
  if (deps.receipts.size > deps.receiptLimit) {
    const first = deps.receipts.keys().next().value;
    if (first) {
      deps.receipts.delete(first);
    }
  }
}

async function learnCall(caller: McpCaller, request: McpLearnRequest, deps: McpLearnDeps): Promise<unknown>
{
  const save = request.action === "learn.roadmap.save";
  if (save && !/^[A-Za-z0-9_-]{1,128}$/.test(request.requestId)) {
    throw new Error("Invalid request ID");
  }
  const key = `${MCP_SOURCE_PREFIX}${caller.id}:${request.requestId}`;
  // Made from the input as sent, so a call refused before it ran matches its retry.
  const signature = JSON.stringify([request.action, request.input]);
  let input: Fields;
  try {
    input = resolveMcpLearnCall(caller, request.action, request.input);
    const denial = await mcpLearnWallDenial(await deps.policy(), caller, deps.canonical);
    if (denial) {
      throw new Error(denial);
    }
  } catch (error) {
    // The host has pinned this request ID already. The marker lets the same
    // save run once access is fixed; every retry is still checked again here.
    // Only a first delivery gets one: a retry with no receipt may be a save
    // that finished long ago, and must never be made runnable again.
    if (save && !request.receiptOnly && !deps.receipts.has(key)) {
      remember(deps, key, { signature, promise: Promise.resolve(), failed: true });
    }
    throw error;
  }
  // Reads are cheap and must show what is true now, so they keep no receipt.
  if (!save) {
    return outsideLearnResult(request.action, await deps.run(request.action, input));
  }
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
  const promise = deps.run(request.action, input).then(
    result => outsideLearnResult(request.action, result),
    error => {
      throw outsideError(error);
    },
  );
  remember(deps, key, { signature, promise });
  // A failed save keeps a marker too, so the same input can try again
  // instead of being told its receipt is gone.
  void promise.catch(() => {
    if (deps.receipts.get(key)?.promise === promise) {
      deps.receipts.set(key, { signature, promise: Promise.resolve(), failed: true });
    }
  });
  return promise;
}

export async function runMcpLearnCall(
  caller: McpCaller,
  request: McpLearnRequest,
  deps: McpLearnDeps,
): Promise<unknown>
{
  try {
    return await learnCall(caller, request, deps);
  } catch (error) {
    throw outsideError(error);
  }
}
