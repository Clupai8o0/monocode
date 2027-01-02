import type {
  AgentJob,
  AgentStepKind,
  Attachment,
  InterjectionMeta,
  RuntimeMode,
  TaskListItem,
  ToolPreview,
  TurnIntent,
  TurnMetrics,
} from "../../../features/sessions/model/session";
import type { ChecklistOp } from "../../../features/checklist/model/types";
import type { ProgressOp } from "../../../features/progress/model/types";
import type { ModelRunOp } from "../../../features/sessions/model/modelRuns";
import type { UserQuestion } from "../../../features/sessions/model/userQuestion";

export type HarnessEvent =
  | { type: "session.started" }
  | { type: "session.ended"; code?: number | null }
  | { type: "session.error"; message: string }
  | { type: "session.providerBound"; providerSessionId: string }
  | { type: "turn.started"; providerTurnId: string }
  | { type: "turn.ready" }
  | {
      type: "session.configChanged";
      model?: string;
      modelSettings?: Record<string, string>;
      /** The running turn uses this model instead of the one it was sent with. */
      runningTurnModel?: string;
    }
  | { type: "status"; text: string; key?: string }
  /** The provider refused the turn until its usage window resets (epoch ms). */
  | { type: "usage.limited"; resetsAt?: number }
  /**
   * The agent has yielded but the turn is not over: work it started is still
   * running and will wake it again. Empty once it is back at work.
   */
  | { type: "background.updated"; tasks: string[] }
  /**
   * Slot 2: the full list of background jobs the agent still runs. Jobs are
   * session state; they never keep a turn open. Sent whenever the list changes.
   */
  | { type: "jobs.updated"; jobs: AgentJob[] }
  | ({ type: "interjection"; text: string } & InterjectionMeta)
  | { type: "message.delta"; text: string }
  | { type: "message.completed" }
  | {
      type: "image.generated";
      itemId: string;
      data: string;
      name: string;
      alt?: string;
    }
  | {
      type: "image.generated";
      itemId: string;
      path: string;
      name: string;
      mimeType: string;
      size: number;
      alt?: string;
    }
  | { type: "reasoning.delta"; text: string }
  | { type: "reasoning.completed" }
  | {
      type: "tool.started";
      agentModel?: string;
      callId: string;
      title: string;
      kind?: string;
      status?: string;
      /** Work the agent left running when it yielded. */
      background?: boolean;
      preview?: ToolPreview;
      /** A shell tool call: the whole script, or absent when it is longer than 20,000 characters. */
      command?: string;
      /** Every path affected when one structured edit changes multiple files. */
      paths?: string[];
    }
  | {
      type: "tool.updated";
      agentModel?: string;
      callId: string;
      title?: string;
      kind?: string;
      status?: string;
      detail?: string;
      preview?: ToolPreview;
      /** A shell tool call: the whole script, or absent when it is longer than 20,000 characters. */
      command?: string;
      /** Every path affected when one structured edit changes multiple files. */
      paths?: string[];
    }
  /** Something a subagent did, mirrored onto its parent Agent tool call. */
  | {
      type: "agent.step";
      /** Tool call id of the parent Agent/Task call. */
      callId: string;
      /** Provider step identity; repeats merge onto the same row. */
      stepId: string;
      kind: AgentStepKind;
      text: string;
      /** Tool kind for a "tool" step, so it gets the right icon. */
      toolKind?: string;
      status?: string;
      detail?: string;
      preview?: ToolPreview;
      /** The subagent's own name, when the provider only reveals it here. */
      agentName?: string;
      agentType?: string;
    }
  | {
      type: "approval.requested";
      requestId: number;
      title: string;
      kind?: string;
      callId?: string;
      preview?: ToolPreview;
    }
  | {
      type: "approval.resolved";
      requestId: number;
      /** "cancelled" = a PermissionRequest hook decided before the user could. */
      decision: "allow" | "deny" | "cancelled";
    }
  | {
      type: "question.asked";
      requestId: number;
      title?: string;
      questions: UserQuestion[];
      callId?: string;
      autoResolveAt?: number;
    }
  | {
      type: "question.updated";
      requestId: number;
      autoResolveAt?: number;
    }
  | {
      type: "question.resolved";
      requestId: number;
      decision: "answered" | "skipped" | "cancelled";
    }
  | {
      type: "tasks.updated";
      key?: string;
      explanation?: string;
      /** Merge changed items into the existing list instead of replacing it. */
      merge?: boolean;
      /** This snapshot owns its labels, so a changed item text is a rename. */
      authoritative?: boolean;
      /** Provider conversation that owns these items. */
      providerSessionId?: string;
      items: TaskListItem[];
    }
  | {
      type: "plan";
      text: string;
      /** Merge identity for deltas and the authoritative completed item. */
      key?: string;
      /** Append a stream delta instead of replacing the current snapshot. */
      append?: boolean;
      /** False marks the plan ready for review. */
      streaming?: boolean;
    }
  /** Context-window level after the harness's latest request. */
  | { type: "context"; used?: number; window?: number }
  | { type: "checklist.op"; op: ChecklistOp }
  | { type: "progress.op"; op: ProgressOp }
  | { type: "modelRuns.op"; op: ModelRunOp }
  /** Provider token accounting for the active user turn. */
  | ({
      type: "turn.metrics";
      /** The turn's one complete report (counts toward session totals). */
      final?: boolean;
      /** Cost that arrived after the turn was already reported: added to that
       * turn's cost, never counted as a new turn. */
      lateCost?: boolean;
    } & TurnMetrics);

export type ApprovalDecision = "allow" | "deny";

/**
 * Why the provider began a turn nobody sent (slot 2):
 * - `job`: a background job finished and woke the agent;
 * - `follow-up`: a message written just after the last turn ended, which the
 *   CLI ran as its own turn.
 */
export type ProviderTurnOrigin = "job" | "follow-up";

/** How a turn ended, as an adapter reports it. */
export type ProviderTurnResult =
  | { status: "completed" }
  | { status: "interrupted" }
  | { status: "failed"; error: string };

/**
 * Session-level channel from an adapter (slot 2). One watcher per session; it
 * outlives turns and CLI restarts. Events of a turn the app started still go to
 * that turn's `onEvent`; only turns the provider starts by itself and job
 * changes come here.
 */
export type ProviderSessionWatcher = {
  /** The provider began a turn by itself. Return the callback for its events
   * (same events a sent turn emits). Called before any of its events. */
  turnStarted(origin: ProviderTurnOrigin): (event: HarnessEvent) => void;
  /** That provider turn ended. Exactly once per `turnStarted`. */
  turnEnded(result: ProviderTurnResult): void;
  /** The job list changed (full list). */
  jobs(jobs: AgentJob[]): void;
};

/** Result of applying new settings to a running provider. */
export type ApplySettingsResult =
  /** Applied to the running process (or nothing was running). */
  | { status: "applied" }
  /** Needs a restart (account, hooks, cwd); it happens at the next send with
   * no job running. `reason` is shown to the user. */
  | { status: "deferred"; reason: string };

/** The turn is connecting or has just ended; retain the follow-up for later. */
export class TurnNotReadyError extends Error {}

export type HarnessSessionInput = {
  sessionId: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  /** Keep provider context in memory; Clupiler owns the saved transcript. */
  ephemeral?: boolean;
  /** Persist Codex context in Clupiler's private Mono store. */
  codexStore?: "mono";
  intent?: TurnIntent;
  /**
   * This session drives Clupiler's control CLI, which reaches the app over
   * loopback. Sandboxes deny network by default, so a lead that cannot open
   * that socket cannot supervise its agents at all.
   */
  controlsAgents?: boolean;
  /** Grants this normal turn access to Clupiler's scoped app CLI. */
  appAccess?: boolean;
  onEvent: (event: HarnessEvent) => void;
};

export type SendTurnInput = HarnessSessionInput & {
  /** Exact shell prefix for a supervised habit's read-only app commands. */
  habitAppCli?: string;
  /** Cancel a queued start before the adapter submits it to the provider. */
  signal?: AbortSignal;
  text: string;
  attachments?: Attachment[];
  /** Called once the provider has accepted the user turn. */
  onAccepted?: () => void;
  /** Provider terminal status, distinct from recoverable diagnostic events.
   * The send promise still owns when all turn processing has finished. */
  onTurnResult?: (result: {
    status: "completed" | "interrupted" | "cancelled" | "failed";
    error?: string;
  }) => void;
};

export type CompactContextInput = HarnessSessionInput & {
  /** Stop can arrive while waiting for the registry or a warm child. */
  canStart?: () => boolean;
  /** The caller owns the kill fallback if an interrupt is only acknowledged. */
  waitForTerminal?: boolean;
};

export type SteerTurnInput = {
  sessionId: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  text: string;
  attachments?: Attachment[];
};

export type RewindLastTurnInput = CompactContextInput & {
  /** Provider turn boundary for the visible user message, when known. */
  providerTurnId?: string;
  /** When set, Cursor may resend via session/edit_prompt in one RPC. */
  text?: string;
  attachments?: Attachment[];
};

export type RewindLastTurnResult = {
  /** True when the harness already ran the replacement turn. */
  submitted: boolean;
};
