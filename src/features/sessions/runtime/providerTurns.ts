import { report } from "../../../platform/errors/report";
import type {
  HarnessEvent,
  ProviderTurnOrigin,
} from "../../../integrations/harness/core/types";
import type { AgentJob, QueuedMessage } from "../model/session";
import type {
  PortTurnResult,
  RejectReason,
  RuntimeFailure,
  RuntimeSnapshot,
  RuntimeTurn,
  TurnPort,
  TurnSink,
} from "./runtimeTypes";

export type LiveTurn = {
  seq: number;
  accepted: boolean;
  stopping: boolean;
  limited: boolean;
  /** The port's `start()` or `turnEnded()` has settled (set even after dispose). */
  ended: boolean;
  /** The turn ended in a failure: its late missed steers are held too. */
  failed: boolean;
  /** The provider sent its end-of-turn frame (`TurnSink.providerEnded`). */
  providerEnded?: boolean;
  resetsAt?: number;
  timer?: unknown;
};

export function sameJobs(
  a: readonly AgentJob[] | undefined,
  b: readonly AgentJob[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return (
    left.length === right.length &&
    left.every(
      (job, index) =>
        job.id === right[index].id &&
        job.description === right[index].description &&
        job.kind === right[index].kind &&
        job.startedAt === right[index].startedAt,
    )
  );
}

export function isProviderTurn(turn: RuntimeTurn | undefined): boolean {
  return turn?.origin !== undefined;
}

export function buildFailure(
  turn: LiveTurn,
  request: QueuedMessage,
  providerLabel: string | undefined,
  error: string,
): RuntimeFailure {
  const kind = !turn.accepted ? "start" : turn.limited ? "limit" : "crash";
  const label = providerLabel ?? "Codex";
  let message =
    kind === "start"
      ? `${label} couldn't start: ${error}`
      : kind === "crash"
        ? `${label} stopped unexpectedly: ${error}`
        : `${label} hit its usage limit.`;
  if (kind === "limit" && turn.resetsAt !== undefined) {
    const reset = new Date(turn.resetsAt);
    const hh = String(reset.getHours()).padStart(2, "0");
    const mm = String(reset.getMinutes()).padStart(2, "0");
    message += ` It resets at ${hh}:${mm}.`;
  }
  return {
    kind,
    message,
    detail: error,
    ...(kind === "limit" && turn.resetsAt !== undefined
      ? { resetsAt: turn.resetsAt }
      : {}),
    request,
  };
}

export function placeholderRequest(seq: number): QueuedMessage {
  return { id: `provider:${seq}`, text: "", attachments: [] };
}

export function providerTurnReason(origin: ProviderTurnOrigin): string {
  return origin === "job"
    ? "provider turn: woken by a finished job"
    : "provider turn: late follow-up";
}

export function stopProviderJob(
  jobs: readonly AgentJob[],
  port: TurnPort,
  id: string,
): RejectReason | undefined {
  if (!jobs.some((job) => job.id === id)) return "unknown-job";
  try {
    void port.stopJob?.(id).catch((error: unknown) => {
      report(error, "sessionRuntime.jobStop");
    });
  } catch (error) {
    report(error, "sessionRuntime.jobStop");
  }
  return undefined;
}

const DEAD_SINK: TurnSink = {
  accepted: () => undefined,
  event: () => undefined,
};

export type ProviderTurnHost = {
  port: TurnPort;
  isDisposed: () => boolean;
  now: () => number;
  nextSeq: () => number;
  snapshot: () => RuntimeSnapshot;
  active: () => LiveTurn | undefined;
  activate: (turn: LiveTurn) => void;
  onEvent: (turn: LiveTurn, event: HarnessEvent) => void;
  settle: (turn: LiveTurn, result: PortTurnResult) => void;
  change: (patch: Partial<RuntimeSnapshot>, reason: string) => void;
  logIgnored: (reason: string) => void;
};

export function watchProviderSession(
  host: ProviderTurnHost,
): (() => void) | undefined {
  if (!host.port.watch) return undefined;
  let current: LiveTurn | undefined;
  let joined = 0;
  return host.port.watch({
    turnStarted(origin) {
      if (host.isDisposed()) return DEAD_SINK;
      const existing = host.active();
      if (existing) {
        if (current && existing === current) joined += 1;
        host.change({}, `provider turn (${origin}) joined active turn`);
        return {
          accepted: () => undefined,
          event: (event) => host.onEvent(existing, event),
        };
      }
      const at = host.now();
      const seq = host.nextSeq();
      const turn: LiveTurn = {
        seq,
        accepted: true,
        stopping: false,
        limited: false,
        ended: false,
        failed: false,
      };
      current = turn;
      joined = 0;
      host.activate(turn);
      host.change(
        {
          phase: "running",
          turn: {
            seq,
            request: placeholderRequest(seq),
            origin,
            startedAt: at,
            acceptedAt: at,
          },
          failure: undefined,
          requests: [],
        },
        providerTurnReason(origin),
      );
      return {
        accepted: () => undefined,
        event: (event) => host.onEvent(turn, event),
      };
    },
    turnEnded(result) {
      if (host.isDisposed()) return;
      if (!current || host.active() !== current) {
        current = undefined;
        joined = 0;
        host.logIgnored("provider turn ended after settle");
        return;
      }
      if (joined > 0) {
        joined -= 1;
        host.logIgnored("joined provider turn ended");
        return;
      }
      const turn = current;
      current = undefined;
      turn.ended = true;
      host.settle(turn, result);
    },
    jobs(list) {
      if (host.isDisposed()) return;
      if (sameJobs(host.snapshot().jobs, list)) return;
      host.change({ jobs: [...list] }, "jobs updated");
    },
  });
}
