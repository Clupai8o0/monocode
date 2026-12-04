import { nativeModelId } from "../../../../features/sessions/model/models";
import { buildTurnStartParams } from "./codexProtocol";
import type { SendTurnInput } from "../../core/types";
import type { Live } from "./codexTurnState";
import { finishActiveTurn, settlePendingTurn } from "./codexNotifications";

export async function runTurn(
  live: Live,
  input: SendTurnInput,
  cancel: () => Promise<void>,
  interrupt: (turnId: string) => Promise<void>,
): Promise<void> {
  const model = nativeModelId(input.model);
  const effort = input.modelSettings?.reasoningEffort;
  const serviceTier = input.modelSettings?.serviceTier;

  const params = buildTurnStartParams({
    threadId: live.threadId,
    runtimeMode: input.runtimeMode,
    controlsAgents: input.controlsAgents,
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
    // RPC/permission failures also end ownership of the old provider turn id.
    finishActiveTurn(live);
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

export async function runCompaction(live: Live): Promise<void> {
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
    finishActiveTurn(live);
    throw error;
  } finally {
    live.turnDone = null;
    live.turnFailed = null;
  }
}
