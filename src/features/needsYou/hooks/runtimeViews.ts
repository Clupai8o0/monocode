import {
  listRuntimes,
  subscribeRuntimeRegistry,
} from "../../sessions/runtime/appRuntimes";
import type { RuntimeSnapshot } from "../../sessions/runtime/runtimeTypes";
import type { RuntimeView } from "../model/needsYou";

/**
 * Slot 5: what every runtime says about needing the user, as one external
 * store. The map keeps its identity until a field the model reads changes,
 * so streamed text (a new revision every batch) re-renders nothing.
 */

const EMPTY: ReadonlyMap<string, RuntimeView> = new Map();

let views: ReadonlyMap<string, RuntimeView> = EMPTY;
const listeners = new Set<() => void>();
const runtimeUnsubs = new Map<string, () => void>();
let registryUnsub: (() => void) | undefined;

export function toRuntimeView(snapshot: RuntimeSnapshot): RuntimeView {
  return {
    phase: snapshot.phase,
    failure: snapshot.failure
      ? { kind: snapshot.failure.kind, resetsAt: snapshot.failure.resetsAt }
      : undefined,
    lastEnding: snapshot.lastEnding,
    queuePaused: snapshot.queuePaused,
    holdReason: snapshot.holdReason,
    heldCount: snapshot.heldIds.length,
  };
}

export function sameRuntimeView(a: RuntimeView, b: RuntimeView): boolean {
  return (
    a.phase === b.phase &&
    a.failure?.kind === b.failure?.kind &&
    a.failure?.resetsAt === b.failure?.resetsAt &&
    a.lastEnding?.status === b.lastEnding?.status &&
    a.lastEnding?.at === b.lastEnding?.at &&
    a.queuePaused === b.queuePaused &&
    a.holdReason === b.holdReason &&
    a.heldCount === b.heldCount
  );
}

function recompute(): void {
  const next = new Map<string, RuntimeView>();
  let changed = false;
  for (const [id, runtime] of listRuntimes()) {
    const view = toRuntimeView(runtime.snapshot());
    const before = views.get(id);
    if (before && sameRuntimeView(before, view)) {
      next.set(id, before);
    } else {
      next.set(id, view);
      changed = true;
    }
  }
  if (!changed && next.size === views.size) return;
  views = next;
  for (const listener of [...listeners]) listener();
}

function resubscribe(): void {
  const live = listRuntimes();
  for (const [id, unsub] of runtimeUnsubs) {
    if (!live.has(id)) {
      unsub();
      runtimeUnsubs.delete(id);
    }
  }
  for (const [id, runtime] of live) {
    if (!runtimeUnsubs.has(id)) {
      runtimeUnsubs.set(id, runtime.subscribe(recompute));
    }
  }
  recompute();
}

export function subscribeRuntimeViews(listener: () => void): () => void {
  listeners.add(listener);
  if (!registryUnsub) {
    registryUnsub = subscribeRuntimeRegistry(resubscribe);
    resubscribe();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    registryUnsub?.();
    registryUnsub = undefined;
    for (const unsub of runtimeUnsubs.values()) unsub();
    runtimeUnsubs.clear();
  };
}

export function runtimeViews(): ReadonlyMap<string, RuntimeView> {
  // Read fresh when nobody listens (first render), cached otherwise.
  if (!registryUnsub) {
    const fresh = new Map<string, RuntimeView>();
    for (const [id, runtime] of listRuntimes()) {
      const view = toRuntimeView(runtime.snapshot());
      const before = views.get(id);
      fresh.set(id, before && sameRuntimeView(before, view) ? before : view);
    }
    if (
      fresh.size !== views.size ||
      [...fresh].some(([id, view]) => views.get(id) !== view)
    ) {
      views = fresh;
    }
  }
  return views;
}
