/** Shared fakes for the SessionRuntime tests. */
import { expect, vi } from "vitest";
import type { ProviderTurnOrigin } from "../../../integrations/harness/core/types";
import type { AgentJob, QueuedMessage } from "../model/session";
import type {
  PortSessionHandler,
  PortTurnResult,
  RejectReason,
  RuntimeDeps,
  RuntimeReceipt,
  TurnSink,
} from "./runtimeTypes";
import { createSessionRuntime } from "./sessionRuntime";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export const message = (id: string): QueuedMessage => ({
  id,
  text: id,
  attachments: [],
});

export const job = (
  id: string,
  extra: Partial<AgentJob> = {},
): AgentJob => ({
  id,
  description: `job ${id}`,
  kind: "shell",
  startedAt: 100,
  ...extra,
});

export const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
export const refused = (receipt: RuntimeReceipt, reason: RejectReason) =>
  expect(receipt).toMatchObject({ accepted: false, reason });

export function setup(extra: Partial<RuntimeDeps> = {}) {
  let time = 100;
  const timers = new Map<unknown, { at: number; fn: () => void }>();
  const turns: Array<
    ReturnType<typeof deferred<PortTurnResult>> & {
      sink: TurnSink;
      request: QueuedMessage;
    }
  > = [];
  const steers: Array<
    ReturnType<typeof deferred<void>> & { message: QueuedMessage }
  > = [];
  let watcher: PortSessionHandler | undefined;
  const unwatch = vi.fn(() => {
    watcher = undefined;
  });
  const port = {
    start: vi.fn((request: QueuedMessage, sink: TurnSink) => {
      const turn = { ...deferred<PortTurnResult>(), sink, request };
      turns.push(turn);
      return turn.promise;
    }),
    steer: vi.fn((message: QueuedMessage) => {
      const steer = { ...deferred<void>(), message };
      steers.push(steer);
      return steer.promise;
    }),
    cancel: vi.fn(async () => {}),
    kill: vi.fn(async () => {}),
    respondApproval: vi.fn(),
    respondQuestion: vi.fn(),
    watch: vi.fn((handler: PortSessionHandler) => {
      watcher = handler;
      return unwatch;
    }),
    stopJob: vi.fn(async (_id: string) => {}),
  };
  const watch = {
    get active() {
      return watcher !== undefined;
    },
    unwatch,
    turnStarted(origin: ProviderTurnOrigin) {
      if (!watcher) throw new Error("port watcher is not subscribed");
      return watcher.turnStarted(origin);
    },
    turnEnded(result: PortTurnResult) {
      if (!watcher) throw new Error("port watcher is not subscribed");
      watcher.turnEnded(result);
    },
    jobs(jobs: readonly AgentJob[]) {
      if (!watcher) throw new Error("port watcher is not subscribed");
      watcher.jobs(jobs);
    },
  };
  const persist = vi.fn();
  const onEvent = vi.fn();
  const log = vi.fn();
  const runtime = createSessionRuntime({
    sessionId: "test",
    port,
    persist,
    onEvent,
    log,
    now: () => time,
    setTimer: (fn, ms) => {
      const handle = {};
      timers.set(handle, { fn, at: time + ms });
      return handle;
    },
    clearTimer: (handle) => {
      timers.delete(handle);
    },
    ...extra,
  });
  const send = (id: string, mode?: "steer" | "queue") =>
    runtime.dispatch({ type: "send", message: message(id), mode });
  const ids = () => runtime.snapshot().queue.map((m) => m.id);
  const advance = (ms: number) => {
    time += ms;
    for (const [handle, timer] of [...timers]) {
      if (timer.at <= time) {
        timers.delete(handle);
        timer.fn();
      }
    }
  };
  return {
    runtime,
    port,
    watch,
    turns,
    steers,
    send,
    ids,
    advance,
    timers,
    persist,
    onEvent,
    log,
  };
}
