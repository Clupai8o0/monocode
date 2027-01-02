import { cancelWaitingStart, spawnForTurn, startForTurn } from "../../core/turnStart";
import { habitReadOption } from "../../core/habitAppRead";
import { nativeModelId } from "../../../../features/sessions/model/models";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import { AcpClient, type AcpHandlers } from "../../core/acp";
import { AcpSubagents } from "../../core/acpSubagents";
import { extractShellCommand } from "../../core/preview";
import { shellEventFields } from "../../core/shellCommand";
import { shellCommandOf } from "../../core/shellIntent";
import {
  killChild,
  resolveDeepSeekBinary,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  DEEPSEEK_ACP_ARGS,
  DEEPSEEK_AUTH_HELP,
  asRecord,
  deepseekConfigOptions,
  deepseekModelValue,
  deepseekPromptBlocks,
  deepseekSessionId,
  deepseekStartupError,
  withDeepSeekPermissionKind,
  withDeepSeekToolKind,
  type DeepSeekConfigOption,
} from "./deepseekProtocol";
import {
  eventsFromAcpUpdate,
  permissionOptionId,
  permissionRequestFromAcp,
  pickAutoOption,
} from "../grok/grokProtocol";
import type {
  ApprovalDecision,
  HarnessEvent,
  HarnessSessionInput,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";

type Live = {
  habitAppCli?: string;
  subagents: AcpSubagents;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  configOptions: DeepSeekConfigOption[];
  cancelled: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, (decision: ApprovalDecision) => void>;
  turns: Promise<void>;
  /** Settles when dsh has answered the prompt in flight. */
  answered: Promise<unknown>;
  /** Tool calls seen so far: a permission request may name only the call id. */
  tools: Map<string, Record<string, unknown>>;
};

type Resume = { acpSessionId: string; cwd: string };

const INIT_TIMEOUT_MS = 20_000;
const SESSION_TIMEOUT_MS = 45_000;
const CONTROL_TIMEOUT_MS = 20_000;
const CANCEL_TIMEOUT_MS = 5_000;
// No limit on session/prompt: a long task is normal, and Stop or a dead process ends it.

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();

type Start = {
  stopped: boolean;
  cancelled: boolean;
  spawned: boolean;
  acp?: AcpClient;
};

const startingByThread = new Map<string, Start>();

function beginStart(sessionId: string): Start {
  const start: Start = { stopped: false, cancelled: false, spawned: false };
  startingByThread.set(sessionId, start);
  return start;
}

function endStart(sessionId: string, start: Start): void {
  if (startingByThread.get(sessionId) === start) {
    startingByThread.delete(sessionId);
  }
}

/** Live DeepSeek Harness adapter. Spawns `dsh --profile acp` over standard ACP. */
export async function sendDeepSeekTurn(input: SendTurnInput): Promise<void> {
  const start = beginStart(input.sessionId);
  let live: Live | null;
  try {
    live = await startForTurn(input, ensureLive(input, start));
  } catch (error) {
    endStart(input.sessionId, start);
    if (start.stopped) return;
    throw error;
  }
  endStart(input.sessionId, start);
  if (start.cancelled || start.stopped || !live) return;

  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      if (input.signal?.aborted) return;
      // Set with its own turn: a queued one must not change what the running
      // one is allowed to do.
      live.onEvent = input.onEvent;
      live.runtimeMode = input.runtimeMode;
      live.planning = input.intent === "plan";
      live.habitAppCli = input.habitAppCli;
      live.cancelled = false;
      try {
        await applyModelSelection(live, input);
        if (live.cancelled || input.signal?.aborted) return;
        await prompt(live, input);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      } finally {
        live.habitAppCli = undefined;
      }
    });

  try {
    await live.turns;
  } catch (error) {
    if (liveByThread.get(input.sessionId) === live) {
      await stopDeepSeekSession(input.sessionId);
    }
    throw error;
  }
}

/** dsh runs one prompt at a time per session and rejects a second one. */
export async function steerDeepSeekTurn(_input: SteerTurnInput): Promise<void> {
  throw new Error("DeepSeek Harness does not support steering an in-flight turn");
}

export function respondDeepSeekApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  liveByThread.get(sessionId)?.approvals.get(requestId)?.(decision);
}

export async function cancelDeepSeekTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelWaitingStart(sessionId);
    const start = startingByThread.get(sessionId);
    if (start) start.cancelled = true;
    return;
  }
  live.cancelled = true;
  resolveApprovals(live);
  await live.acp
    .notify("session/cancel", { sessionId: live.acpSessionId })
    .catch(() => undefined);
  // dsh refuses a new prompt until it has answered the cancelled one, so the
  // turn ends on that answer. If none comes, restart it; the chat resumes.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = await Promise.race([
    live.answered.then(() => true),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), CANCEL_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!answered && liveByThread.get(sessionId) === live) await stopDeepSeekSession(sessionId);
}

export async function stopDeepSeekSession(sessionId: string): Promise<void> {
  const start = startingByThread.get(sessionId);
  if (start) {
    start.stopped = true;
    start.acp?.close(new Error("DeepSeek start stopped"));
  }
  await teardownDeepSeekSession(sessionId, start);
}

async function teardownDeepSeekSession(sessionId: string, start?: Start): Promise<void> {
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.cancelled = true;
    resolveApprovals(live);
  }
  live?.acp.close();
  if (start?.acp && !start.spawned) {
    cancelWaitingStart(sessionId);
    return;
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetDeepSeekSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopDeepSeekSession(sessionId);
}

export function bindDeepSeekSession(
  threadId: string,
  acpSessionId: string,
  cwd: string,
): void {
  const sessionId = acpSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { acpSessionId: sessionId, cwd });
}

async function ensureLive(input: HarnessSessionInput, start: Start): Promise<Live | null> {
  const stopped = () => start.stopped;
  const existing = liveByThread.get(input.sessionId);
  if (existing && existing.cwd === input.cwd) return existing;
  if (existing) {
    resumeByThread.delete(input.sessionId);
    await teardownDeepSeekSession(input.sessionId);
    if (stopped()) return null;
  }

  const resume = resumeByThread.get(input.sessionId);
  const canResume = resume != null && resume.cwd === input.cwd;
  if (resume && resume.cwd !== input.cwd)
    resumeByThread.delete(input.sessionId);

  const { path } = await resolveDeepSeekBinary();
  if (stopped() || start.cancelled) {
    return null;
  }
  const handlers: AcpHandlers = {};
  const acp = new AcpClient(input.sessionId, handlers);
  const abortStart = async (): Promise<null> => {
    acp.close(new Error("DeepSeek start stopped"));
    if (startingByThread.get(input.sessionId) === start) {
      unwatchChild(input.sessionId);
      await killChild(input.sessionId).catch(() => undefined);
    }
    return null;
  };
  const liveRef: { current: Live | null } = { current: null };

  handlers.onNotification = (method, params) => {
    const live = liveRef.current;
    if (!live || live.cancelled) return;
    handleNotification(live, method, params);
  };
  handlers.onRequest = (id, method, params) => {
    const live = liveRef.current;
    if (!live) {
      void acp
        .respondError(id, {
          code: -32601,
          message: `Method not found: ${method}`,
        })
        .catch(() => undefined);
      return;
    }
    // A stop can kill dsh while an approval is open; the late answer has nowhere to go.
    void handleRequest(live, id, method, params).catch((error) => {
      console.debug("[monocode] deepseek request", error);
    });
  };

  const emit = (event: HarnessEvent) => {
    (liveRef.current?.onEvent ?? input.onEvent)(event);
  };
  watchChild(
    input.sessionId,
    (line) => acp.pushLine(line),
    (code) => {
      acp.close(new Error("DeepSeek Harness exited"));
      liveByThread.delete(input.sessionId);
      emit({ type: "session.ended", code });
    },
    (line) => {
      console.debug("[monocode] deepseek stderr", line);
    },
  );

  start.acp = acp;
  try {
    await spawnForTurn(
      input,
      input.sessionId,
      path,
      DEEPSEEK_ACP_ARGS,
      input.cwd,
      undefined,
      "deepseek",
    );
  } finally {
    start.spawned = true;
  }
  if (stopped()) return abortStart();

  try {
    try {
      await acp.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: CLIENT_CAPABILITIES,
          clientInfo: { name: "monocode", version: "0.1.0" },
        },
        INIT_TIMEOUT_MS,
      );
    } catch (error) {
      throw deepseekStartupError(error);
    }
    if (stopped()) return abortStart();

    let setup: unknown;
    let acpSessionId: string | undefined;
    if (canResume && resume) {
      // Resume restores dsh's own log without replaying old updates.
      try {
        setup = await acp.request(
          "session/resume",
          { sessionId: resume.acpSessionId, cwd: input.cwd, mcpServers: [] },
          SESSION_TIMEOUT_MS,
        );
        acpSessionId = deepseekSessionId(setup) ?? resume.acpSessionId;
      } catch (error) {
        // Start over only when dsh says the conversation is gone. Anything else
        // may pass, so keep the binding for a retry.
        const detail = error instanceof Error ? error.message : String(error);
        if (!/not resumable/i.test(detail)) throw deepseekStartupError(error);
        setup = undefined;
        acpSessionId = undefined;
      }
      if (stopped()) return abortStart();
    }

    if (!acpSessionId) {
      try {
        setup = await acp.request(
          "session/new",
          { cwd: input.cwd, mcpServers: [] },
          SESSION_TIMEOUT_MS,
        );
      } catch (error) {
        throw deepseekStartupError(error);
      }
      acpSessionId = deepseekSessionId(setup);
    }
    if (!acpSessionId)
      throw new Error("DeepSeek Harness did not return a session id");
    if (stopped()) return abortStart();

    const live: Live = {
      subagents: new AcpSubagents(),
      acp,
      acpSessionId,
      cwd: input.cwd,
      configOptions: deepseekConfigOptions(setup),
      cancelled: false,
      runtimeMode: input.runtimeMode,
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
      turns: Promise.resolve(),
      answered: Promise.resolve(),
      tools: new Map(),
    };
    liveRef.current = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, { acpSessionId, cwd: input.cwd });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: acpSessionId,
    });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    acp.close(error instanceof Error ? error : new Error(String(error)));
    if (startingByThread.get(input.sessionId) === start) {
      await teardownDeepSeekSession(input.sessionId);
    }
    if (stopped()) return null;
    throw error;
  }
}

async function applyModelSelection(
  live: Live,
  input: HarnessSessionInput,
): Promise<void> {
  const nativeId = nativeModelId(input.model).trim();
  if (nativeId && nativeId !== "default") {
    const model = live.configOptions.find((option) => option.id === "model");
    const value = model ? deepseekModelValue(nativeId, model.choices) : undefined;
    if (model && model.choices.length > 0 && !value) {
      throw new Error(`DeepSeek Harness does not offer the model "${nativeId}". Pick another one.`);
    }
    if (value) await setConfigOption(live, "model", value);
  }
  // Effort choices depend on the model, so set it after the model.
  const effort = input.modelSettings?.effort?.trim();
  if (effort) {
    const option = live.configOptions.find(
      (entry) => entry.id === "reasoning_effort",
    );
    if (option?.choices.some((choice) => choice.value === effort)) {
      await setConfigOption(live, "reasoning_effort", effort);
    }
  }
}

async function setConfigOption(
  live: Live,
  configId: string,
  value: string,
): Promise<void> {
  const current = live.configOptions.find((option) => option.id === configId);
  if (!current || current.currentValue === value) return;
  const result = await live.acp.request(
    "session/set_config_option",
    { sessionId: live.acpSessionId, configId, value },
    CONTROL_TIMEOUT_MS,
  );
  const next = deepseekConfigOptions(result);
  if (next.length > 0) live.configOptions = next;
}

async function prompt(live: Live, input: SendTurnInput): Promise<void> {
  try {
    const blocks = deepseekPromptBlocks(input.text, input.attachments);
    if (blocks.length === 0) return;
    const pending = live.acp.request(
      "session/prompt",
      { sessionId: live.acpSessionId, prompt: blocks },
    );
    live.answered = pending.catch(() => undefined);
    input.onAccepted?.();
    const stopReason = asRecord(await pending)?.stopReason;
    if (live.cancelled || stopReason === "cancelled") return;
    if (stopReason != null && stopReason !== "end_turn") {
      live.onEvent({
        type: "session.error",
        message: `DeepSeek ended the turn early (${String(stopReason)}).`,
      });
    }
    live.onEvent({ type: "message.completed" });
    live.onEvent({ type: "reasoning.completed" });
  } catch (error) {
    if (live.cancelled) return;
    const detail = error instanceof Error ? error.message : String(error);
    live.onEvent({
      type: "session.error",
      message: /auth|credential|api key|unauthori[sz]ed|401/i.test(detail)
        ? `${detail.trim()}\n\n${DEEPSEEK_AUTH_HELP}`
        : detail,
    });
    throw error;
  }
}

function handleNotification(live: Live, method: string, params: unknown): void {
  if (method !== "session/update") return;
  const update = withDeepSeekToolKind(params);
  const options = deepseekConfigOptions(
    (update as { update?: unknown } | null)?.update,
  );
  if (options.length > 0) live.configOptions = options;
  rememberTool(live, update);
  const events = eventsFromAcpUpdate(update);
  for (const event of live.subagents.route(update, events)) {
    live.onEvent(event);
  }
}

function rememberTool(live: Live, params: unknown): void {
  const update = asRecord(asRecord(params)?.update);
  const id = update?.toolCallId;
  if (!update || typeof id !== "string") return;
  if (update.status === "completed" || update.status === "failed") live.tools.delete(id);
  else live.tools.set(id, { ...live.tools.get(id), ...update });
}

async function handleRequest(
  live: Live,
  id: number,
  method: string,
  params: unknown,
): Promise<void> {
  if (method === "session/request_permission") {
    await handlePermission(live, id, params);
    return;
  }
  await live.acp
    .respondError(id, { code: -32601, message: `Method not found: ${method}` })
    .catch(() => undefined);
}

async function handlePermission(
  live: Live,
  id: number,
  params: unknown,
): Promise<void> {
  if (live.cancelled) {
    await live.acp.respond(id, { outcome: { outcome: "cancelled" } });
    return;
  }
  const request = permissionRequestFromAcp(
    withDeepSeekPermissionKind(params, live.tools),
  );
  if (request.callId) {
    live.onEvent({
      type: "tool.updated",
      callId: request.callId,
      title: request.title,
      kind: request.kind,
      preview: request.preview,
      ...shellEventFields(
        request.callId,
        request.kind,
        request.title,
        shellCommandOf(extractShellCommand(params)),
      ),
    });
  }

  if (live.planning) {
    const readOnly = request.kind === "read" || request.kind === "search";
    await respondPermission(
      live,
      id,
      permissionOptionId(readOnly ? "allow" : "deny", request.optionIds),
    );
    return;
  }

  const automatic = habitReadOption(live.habitAppCli, params) ?? pickAutoOption(
    live.runtimeMode,
    // An unnamed tool could be anything, so it is never auto-approved as an edit.
    request.kind ?? "other",
    request.optionIds,
  );
  if (automatic) {
    await respondPermission(live, id, automatic);
    return;
  }

  live.onEvent({
    type: "approval.requested",
    requestId: id,
    title: request.title,
    kind: request.kind,
    callId: request.callId,
    preview: request.preview,
  });
  const decision = await new Promise<ApprovalDecision>((resolve) => {
    live.approvals.set(id, resolve);
  });
  live.approvals.delete(id);
  live.onEvent({ type: "approval.resolved", requestId: id, decision });
  await respondPermission(
    live,
    id,
    permissionOptionId(decision, request.optionIds),
  );
}

async function respondPermission(
  live: Live,
  id: number,
  optionId: string,
): Promise<void> {
  await live.acp.respond(id, {
    outcome: { outcome: "selected", optionId },
  });
}

function resolveApprovals(live: Live): void {
  for (const resolve of live.approvals.values()) resolve("deny");
  live.approvals.clear();
}
