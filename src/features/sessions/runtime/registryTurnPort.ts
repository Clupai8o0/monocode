import type { HarnessId, RuntimeMode } from "../model/session";
import {
  cancelHarnessTurn,
  respondHarnessApproval,
  respondHarnessQuestion,
  sendHarnessTurn,
  steerHarnessTurn,
  stopHarnessJob,
  stopHarnessSession,
  watchHarnessSession,
} from "../../../integrations/harness/core/registry";
import type { PortTurnResult, TurnPort } from "./runtimeTypes";

export type RegistryTurnPortConfig = {
  harness: HarnessId;
  sessionId: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  runtimeMode: RuntimeMode;
  providerAccountId?: string;
};

/** Read settings at each operation, so a warm child gets the next turn's mode. */
export function createRegistryTurnPort(
  config: () => RegistryTurnPortConfig,
): TurnPort {
  let current:
    | { interrupted: boolean; accepted: boolean; controller: AbortController }
    | undefined;
  let providerTurns = 0;
  return {
    async start(request, sink) {
      const settings = config();
      const turn = {
        interrupted: false,
        accepted: false,
        controller: new AbortController(),
      };
      current = turn;
      let error: string | undefined;
      let limited = false;
      let terminal: PortTurnResult | undefined;
      try {
        await sendHarnessTurn({
          ...settings,
          signal: turn.controller.signal,
          text: request.text,
          attachments: request.attachments,
          intent: request.intent,
          onAccepted: () => {
            turn.accepted = true;
            sink.accepted();
          },
          onTurnResult: (result) => {
            terminal =
              result.status === "failed"
                ? {
                    status: "failed",
                    error: result.error ?? "Provider turn failed",
                  }
                : {
                    status:
                      result.status === "cancelled"
                        ? "interrupted"
                        : result.status,
                  };
          },
          onEvent: (event) => {
            if (event.type === "turn.ready" || event.type === "turn.started")
              turn.accepted = true;
            if (event.type === "session.error") error = event.message;
            if (event.type === "usage.limited") limited = true;
            sink.event(event);
          },
        });
        // The registry's send API returns void. Some adapters report terminal
        // failure as an event and resolve; preserve that failure for the owner.
        if (turn.interrupted) return { status: "interrupted" };
        if (terminal) return terminal;
        if (error !== undefined || limited)
          return { status: "failed", error: error ?? "Usage limit reached" };
        // Returning without ever taking the turn is not a completed turn.
        if (!turn.accepted)
          return {
            status: "failed",
            error: "The turn ended before the provider accepted it",
          };
        return { status: "completed" };
      } finally {
        if (current === turn) current = undefined;
      }
    },
    steer(message) {
      const settings = config();
      return steerHarnessTurn({
        ...settings,
        text: message.text,
        attachments: message.attachments,
      });
    },
    cancel() {
      const { harness, sessionId } = config();
      if (current) {
        current.interrupted = true;
        current.controller.abort();
      }
      return current?.accepted || providerTurns > 0
        ? cancelHarnessTurn(harness, sessionId)
        : Promise.resolve();
    },
    kill() {
      const { harness, sessionId } = config();
      if (current) {
        current.interrupted = true;
        current.controller.abort();
      }
      providerTurns = 0;
      return stopHarnessSession(harness, sessionId);
    },
    respondApproval(requestId, decision) {
      const { harness, sessionId } = config();
      respondHarnessApproval(harness, sessionId, requestId, decision);
    },
    respondQuestion(requestId, reply) {
      const { harness, sessionId } = config();
      return respondHarnessQuestion(harness, sessionId, requestId, reply);
    },
    watch(handler) {
      const { harness, sessionId } = config();
      return watchHarnessSession(harness, sessionId, {
        turnStarted(origin) {
          providerTurns += 1;
          const sink = handler.turnStarted(origin);
          return (event) => sink.event(event);
        },
        turnEnded(result) {
          providerTurns = Math.max(0, providerTurns - 1);
          handler.turnEnded(result);
        },
        jobs(jobs) {
          handler.jobs(jobs);
        },
      });
    },
    stopJob(id) {
      const { harness, sessionId } = config();
      return stopHarnessJob(harness, sessionId, id);
    },
  };
}
