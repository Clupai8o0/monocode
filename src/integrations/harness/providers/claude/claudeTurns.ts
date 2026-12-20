import type { Live } from "./claude";
import type {
  ProviderSessionWatcher,
  ProviderTurnResult,
} from "../../core/types";

export function resetClaudeTurn(live: Live): void {
  live.emittedAssistant = "";
  live.emittedReasoning = "";
  live.pendingAssistantBoundary = false;
  live.toolsByIndex.clear();
  live.toolsById.clear();
  live.agentTasks.clear();
  live.turnResultSeen = false;
  live.usageLimit = null;
  live.cancelled = false;
  // Only the habit's own turn may read the app unasked, never a follow-up.
  live.habitAppCli = undefined;
}

export function noteClaudeTurnStarted(
  live: Live,
  watcher?: ProviderSessionWatcher,
): void {
  if (!live.activeTurn) {
    if (!live.providerEligible) {
      return;
    }
    resetClaudeTurn(live);
    live.activeTurn = true;
    live.providerTurn = watcher;
    live.turnEvent = watcher?.turnStarted(
      live.jobEndedSinceResult ? "job" : "follow-up",
    );
    live.jobEndedSinceResult = false;
  } else if (live.turnResultSeen) {
    // Claude has moved on to the next queued message inside this pending send.
    live.turnResultSeen = false;
    live.emittedAssistant = "";
    live.emittedReasoning = "";
    live.pendingAssistantBoundary = false;
    live.onEvent({ type: "message.completed" });
    live.onEvent({ type: "reasoning.completed" });
  }
}

export function finishActiveTurn(
  live: Live,
  result: ProviderTurnResult = { status: "completed" },
): void {
  if (!live.activeTurn) {
    return;
  }
  live.onEvent({ type: "message.completed" });
  live.onEvent({ type: "reasoning.completed" });
  const provider = live.providerTurn;
  const done = live.turnDone;
  const onResult = live.onTurnResult;
  live.activeTurn = false;
  live.turnEvent = undefined;
  live.providerTurn = undefined;
  live.turnDone = null;
  live.turnFailed = null;
  live.onTurnResult = undefined;
  provider?.turnEnded(result);
  onResult?.(result);
  done?.();
}

export function failClaudeTurn(live: Live, error: Error): void {
  const reject = live.turnFailed;
  live.turnDone = null;
  finishActiveTurn(live, { status: "failed", error: error.message });
  reject?.(error);
}
