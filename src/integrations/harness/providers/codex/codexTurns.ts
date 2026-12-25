import { nativeModelId } from "../../../../features/sessions/model/models";
import { buildTurnStartParams } from "./codexProtocol";
import { reportModelFallback, type ModelFallback } from "./accountModels";
import type { SendTurnInput } from "../../core/types";
import type { Live } from "./codexTurnState";
import { finishActiveTurn, settlePendingTurn } from "./codexNotifications";

export async function runTurn(
  live: Live,
  input: SendTurnInput,
  fallback: ModelFallback | null,
  cancel: () => Promise<void>,
  interrupt: (turnId: string) => Promise<void>,
): Promise<void> {
  const model = fallback?.model ?? nativeModelId(input.model);
  const effort = fallback?.effort ?? input.modelSettings?.reasoningEffort;
  const serviceTier = input.modelSettings?.serviceTier;

  const params = buildTurnStartParams({
    threadId: live.threadId,
    runtimeMode: input.runtimeMode,
    controlsAgents: input.controlsAgents,
    dangerGuard: live.dangerGuard,
    prompt: input.text.trim() || undefined,
    attachments: input.attachments,
    model,
    effort,
    serviceTier,
    intent: input.intent,
  });

  if (Array.isArray(params.input) && params.input.length === 0) {
    return;
  }

  if (fallback) reportModelFallback(fallback, live.onEvent);
  live.onTurnResult = input.onTurnResult;
  live.interruptRequestedFor = undefined;
  live.emittedAssistantByItem.clear();
  live.emittedReasoningByItem.clear();
  live.emittedGeneratedImages.clear();
  live.emittedAsyncQuestions.clear();
  live.turnUsage.turn = {};
  live.turnGeneration += 1;

  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  settlePendingTurn(live);

  try {
    const response = await live.rpc.request<{ turn?: { id?: string } }>(
      "turn/start",
      params,
    );
    const turnId = response.turn?.id ?? live.activeTurnId;
    // turn/completed can arrive before turn/start returns; don't resurrect a
    // finished turn's id after finishActiveTurn cleared activeTurnId.
    if (turnId && live.turnDone) {
      live.activeTurnId = live.activeTurnId ?? turnId;
      live.onEvent({ type: "turn.started", providerTurnId: turnId });
    }
    input.onAccepted?.();
    if (input.signal?.aborted && !live.cancelled && live.turnDone) {
      void cancel().catch((error: unknown) => {
        console.debug(
          "[monocode] Codex pending-start cancellation failed",
          error,
        );
      });
    } else if (live.cancelled && turnId && live.turnDone) {
      void interrupt(turnId);
    }
    settlePendingTurn(live);
    await turnPromise;
  } catch (error) {
    if (live.cancelled) return;
    endFailedTurn(live, interrupt);
    live.onEvent({
      type: "session.error",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    live.onTurnResult = undefined;
    live.turnDone = null;
    live.turnFailed = null;
  }
}

/**
 * An RPC or permission-reply failure ends our ownership of the provider turn.
 * Codex may still be running it, so ask it to stop; and an early end this turn
 * recorded must not settle the next one.
 */
function endFailedTurn(
  live: Live,
  interrupt: (turnId: string) => Promise<void>,
): void {
  const running = live.activeTurnId;
  if (running && !live.rpc.isClosed) {
    void interrupt(running);
  }
  finishActiveTurn(live);
  live.turnEndPending = false;
}

export async function runCompaction(
  live: Live,
  interrupt: (turnId: string) => Promise<void>,
): Promise<void> {
  live.emittedAssistantByItem.clear();
  live.emittedReasoningByItem.clear();
  live.emittedGeneratedImages.clear();
  live.turnUsage.turn = {};
  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  settlePendingTurn(live);

  try {
    await live.rpc.request("thread/compact/start", {
      threadId: live.threadId,
    });
    settlePendingTurn(live);
    await turnPromise;
  } catch (error) {
    endFailedTurn(live, interrupt);
    throw error;
  } finally {
    live.turnDone = null;
    live.turnFailed = null;
  }
}
