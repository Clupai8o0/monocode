import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { redactSecrets, verificationTail } from "../../../shared/lib/redactSecrets";
import type { VerifyOutcome } from "../../orchestration/model/orchestrationVerify";
import { DEFAULT_ROUTING } from "../../orchestration/model/routingPolicy";
import {
  operatorProject,
  operatorReach,
  operatorWorkspaceClient,
  parseOperatorPolicy,
  withCanonicalPaths,
  type OperatorPolicy,
} from "../model/operatorPolicy";

/** Rust sends this to every window after the policy file is saved. */
export const OPERATOR_POLICY_CHANGED = "operator-policy-changed";

/** Rust obtains the shell command from policy; JS supplies only project identity. */
export async function runVerify(
  project: string,
  cwd: string,
  runId: string,
  signal: AbortSignal,
): Promise<VerifyOutcome> {
  signal.throwIfAborted();
  const cancel = () => {
    void invoke("operator_verify_cancel", { runId }).catch((error) => {
      console.error("Could not cancel verification:", error);
    });
  };
  // invoke sends the start before cancel, including an abort in this turn.
  const pending = invoke<VerifyOutcome>("operator_verify_run", { project, cwd, runId });
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const result = await pending;
    signal.throwIfAborted();
    return { ...result, output: verificationTail(result.output) };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

let cache: Promise<OperatorPolicy> | undefined;
let lastPolicy: OperatorPolicy | undefined;
let loadError: { path: string; message: string } | undefined;
const errorListeners = new Set<() => void>();

export function cachedOperatorPolicy() {
  return lastPolicy;
}

export function operatorPolicyError() {
  return loadError;
}

export function subscribeOperatorPolicyError(listener: () => void) {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}

function rememberError(error?: unknown) {
  const text = error == null ? "" : redactSecrets(error instanceof Error ? error.message : String(error));
  const match = /^(.*operator-policy\.json): (.*)$/.exec(text);
  const next = text ? { path: match?.[1] ?? "operator-policy.json", message: match?.[2] ?? text } : undefined;
  if (next?.message === loadError?.message && next?.path === loadError?.path) return;
  loadError = next;
  for (const listener of errorListeners) listener();
}

let routing = DEFAULT_ROUTING;
const routingListeners = new Set<() => void>();

/** Account picks and the quota writer never wait for a policy read. */
export function cachedRoutingSettings() {
  return routing;
}

export function subscribeRoutingSettings(listener: () => void) {
  routingListeners.add(listener);
  return () => routingListeners.delete(listener);
}

function rememberRouting(policy: OperatorPolicy) {
  lastPolicy = policy;
  rememberError();
  const next = policy.routing ?? DEFAULT_ROUTING;
  if (JSON.stringify(next) === JSON.stringify(routing)) return;
  routing = next;
  for (const listener of routingListeners) listener();
}
// Bumped by every save or outside change, so an older read never lands
// in the cache after a newer policy.
let generation = 0;
const listeners = new Set<() => void>();
let watching = false;

function read(): Promise<OperatorPolicy> {
  return invoke<string | null>("operator_policy_load").then((text) =>
    parseOperatorPolicy(text == null ? null : JSON.parse(text)),
  );
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * The policy file's contents, cached for this window's UI. `fresh` reads
 * the file now; the app CLI does so on every request, because another
 * window may have changed the policy a moment ago.
 */
export function loadOperatorPolicy(
  options: { fresh?: boolean } = {},
): Promise<OperatorPolicy> {
  if (options.fresh) {
    const seen = generation;
    const pending = read();
    void pending.then(
      (policy) => {
        if (generation === seen) {
          cache = Promise.resolve(policy);
          rememberRouting(policy);
        }
      },
      (error) => { if (generation === seen) rememberError(error); },
    );
    return pending;
  }
  if (!cache) {
    const pending = read();
    cache = pending;
    void pending.then(
      (policy) => { if (cache === pending) rememberRouting(policy); },
      (error) => {
        if (cache === pending) {
          cache = undefined;
          rememberError(error);
        }
      },
    );
  }
  return cache;
}

/** Recheck a deferred launch or delivery against both spellings of each path. */
export async function loadProjectAccess(cwd: string, from = cwd, checkout?: string) {
  const canonical = (path: string) =>
    invoke<string>("operator_path_canonical", { path });
  const [policy, real, source, worktree] = await Promise.all([
    loadOperatorPolicy({ fresh: true }).then((policy) =>
      withCanonicalPaths(policy, canonical),
    ),
    canonical(cwd),
    from === cwd ? undefined : canonical(from),
    checkout && checkout !== cwd ? canonical(checkout) : undefined,
  ]);
  const given = operatorProject(policy, cwd);
  const resolved = operatorProject(policy, real);
  return {
    client: operatorWorkspaceClient(policy, cwd, checkout) ||
      operatorWorkspaceClient(policy, real, worktree),
    operator: given.operator && resolved.operator,
    denial:
      operatorReach(policy, from, cwd) ??
      operatorReach(policy, source ?? real, real),
  };
}

export async function saveOperatorPolicy(
  policy: OperatorPolicy,
): Promise<void> {
  const checked = parseOperatorPolicy(policy);
  await invoke("operator_policy_save", { text: JSON.stringify(checked) });
  generation += 1;
  cache = Promise.resolve(checked);
  rememberRouting(checked);
  notify();
}

/** Another window saved: drop the cache and tell this window's listeners. */
function watchOtherWindows(): void {
  if (watching) {
    return;
  }
  watching = true;
  try {
    void listen(OPERATOR_POLICY_CHANGED, () => {
      generation += 1;
      cache = undefined;
      notify();
    }).catch(() => {
      watching = false;
    });
  } catch {
    watching = false;
  }
}

export function subscribeOperatorPolicy(listener: () => void): () => void {
  watchOtherWindows();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
