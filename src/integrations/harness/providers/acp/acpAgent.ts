import { interruptedStart } from "../../core/turnStart";
import { StartCancelled } from "../../core/startGate";
import { addedAgent, addedAgentName, agentStart } from "../../../../features/sessions/model/addedAgents";
import { applyHarnessModels, modelsFor } from "../../../../features/sessions/model/models";
import type { AddedHarness, ToolPreview } from "../../../../features/sessions/model/session";
import { homeDir } from "../../../../platform/tauri/fs";
import { AcpClient, type AcpHandlers } from "../../core/acp";
import { AcpSubagents } from "../../core/acpSubagents";
import { hasHeadlessChildBackend, killChild, spawnAddedAgent, unwatchChild, watchChild } from "../../core/child";
import { habitReadOption } from "../../core/habitAppRead";
import { extractShellCommand } from "../../core/preview";
import { shellEventFields } from "../../core/shellCommand";
import { shellCommandOf } from "../../core/shellIntent";
import type { ApprovalDecision, SendTurnInput } from "../../core/types";
import {
  asRecord, eventsFromAcpUpdate, permissionOptionId, permissionRequestFromAcp, pickAutoOption, sessionIdFromResult,
} from "../grok/grokProtocol";
import {
  acpPrompt, AgentError, agentSaid, askMode, InputError, capabilities, configChange, initializeParams, isSignedOut,
  missingSession, readOptions, safeDetail, signInMethods, type Selector, type SessionOptions, type SignInMethod,
} from "./acpProtocol";

const CONTROL_MS = 20_000;
export const SESSION_MS = 45_000;
const START_MS = 45_000;
// These fetch the agent before its first start.
const FETCHES = /(?:^|[/\\])(?:npx|npm|pnpx|pnpm|yarn|bunx|uvx|uv|pipx|docker)(?:\.\w+)?$/i;
const FETCH_START_MS = 4 * 60_000;
const SLOW_START_MS = 10_000;
/** The modes each approved command offered a new chat, or none. Some leave them out when they resume one, and the chat
 * would then stay in a mode that acts without asking. */
const offered = new Map<string, SessionOptions>();
/** Chats that already said their agent acts without asking. */
const warned = new Set<string>();
// Wire request ids can repeat after a restart or a switch to another agent.
// Never the number of an earlier run's request, and small enough for the phones' 32 bits.
let nextApproval = 1 + (Date.now() % 2 ** 30);

function failure(name: string, error: unknown, problem: string, advice = "Try again."): Error {
  if (error instanceof AgentError) {
    return error;
  }
  if (isSignedOut(error)) {
    // Signing in opens a browser, so it only works at the computer that runs the agent.
    const where = hasHeadlessChildBackend() ? "to it on the computer it runs on" : "under Settings → More agents";
    return new AgentError(name + " is signed out. Sign in " + where + " and try again.");
  }
  const said = agentSaid(error);
  return new AgentError(name + " " + problem + " " + (said ? "It said: " + said : advice));
}

/** The app's own words for why it didn't start the program, which say what to do. */
function refusedStart(error: unknown): AgentError | undefined {
  const said = error instanceof Error ? error.message : String(error);
  return /^(?:This agent|The working folder) /.test(said) ? new AgentError(said) : undefined;
}

class AgentProcess {
  readonly client: AcpClient;
  readonly name: string;
  readonly fetches: boolean;
  /** What the person had approved when this started. */
  readonly approved: string | undefined;
  private outdated = false;
  closed = false;
  private lastLine = "";
  /** Why the program ended by itself. Unset while it runs and after the app closed it. */
  stopped?: Error;
  private readonly key: string;
  private finish!: () => void;
  readonly ended = new Promise<void>((resolve) => { this.finish = resolve; });

  constructor(readonly id: AddedHarness, readonly cwd: string, thread?: string,
    handlers: AcpHandlers = {}, private readonly onExit?: (error: Error, code: number | null) => void) {
    // Stdout has no pid. A delayed batch from a killed process must never reach its replacement.
    this.key = (thread === undefined ? "monocode-agent-probe-" : thread + "#") + crypto.randomUUID();
    this.name = addedAgentName(id);
    this.approved = agentStart(id);
    this.fetches = FETCHES.test(addedAgent(id)?.command ?? "");
    this.client = new AcpClient(this.key, handlers);
  }

  async start(): Promise<unknown> {
    watchChild(this.key, (line) => this.client.pushLine(line), (code) => {
      this.closed = true;
      this.finish();
      unwatchChild(this.key);
      const advice = this.lastLine || "Send your message again.";
      const error = failure(this.name, this.lastLine, "stopped unexpectedly.", advice);
      this.stopped = error;
      this.client.close(error);
      this.onExit?.(error, code);
    }, (line) => {
      const clean = safeDetail(line);
      if (clean && !/^(?:at |Traceback |\[?(?:info|debug)\b)/i.test(clean)) {
        this.lastLine = clean;
      }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Time in the queue says nothing about how long this agent takes to start.
      let startTimer!: () => void;
      const deadline = new Promise<never>((_, reject) => {
        startTimer = () => {
          timer = setTimeout(() => reject(new Error("Start timed out")),
            this.fetches ? FETCH_START_MS : START_MS);
        };
      });
      const started = spawnAddedAgent(this.key, this.id, this.cwd, startTimer).catch((error) => {
        throw refusedStart(error) ?? error;
      }).then(async () => {
        if (this.closed) {
          await killChild(this.key).catch(() => undefined);
          return;
        }
        return this.client.request("initialize", initializeParams);
      });
      const hello = await Promise.race([started, this.ended, deadline]);
      if (this.stopped && this.lastLine) {
        throw new AgentError(this.stopped.message);
      }
      const version = asRecord(hello)?.protocolVersion;
      if (typeof version !== "number") {
        throw new Error("Missing version");
      }
      if (version !== 1) {
        const message = version < 1
          ? "an older language than this app. Update " + this.name + "."
          : "a newer language than this app. Update the app, or use an older version of " + this.name + ".";
        throw new AgentError(this.name + " speaks " + message);
      }
      return hello;
    } catch (error) {
      if (error instanceof StartCancelled) {
        this.closed = true;
        this.finish();
        this.client.close(error);
        throw error;
      }
      throw failure(this.name, error, "did not start.", "Check the command in Settings → More agents and try again.");
    } finally {
      clearTimeout(timer);
    }
  }

  /** False once the person removed this agent or approved another command for it, also when they put it back. */
  stillApproved(): boolean {
    this.outdated ||= this.approved !== agentStart(this.id);
    return !this.outdated;
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.finish();
    this.client.close();
    await killChild(this.key).catch(() => undefined);
  }
}

async function probeFolder(): Promise<string> {
  if (hasHeadlessChildBackend() && typeof process !== "undefined") {
    return process.env.HOME || process.env.USERPROFILE || process.cwd();
  }
  return homeDir();
}

export async function withAcpProbe<T>(
  id: AddedHarness, cwd: string | undefined,
  run: (client: AcpClient, hello: unknown, folder: string) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const probe = new AgentProcess(id, cwd ?? await probeFolder());
  const cancel = () => void probe.close();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const hello = await probe.start();
    return await run(probe.client, hello, probe.cwd);
  } catch (error) {
    throw failure(probe.name, error, "could not open a chat.");
  } finally {
    signal?.removeEventListener("abort", cancel);
    await probe.close();
  }
}

export function acpSignInMethods(id: AddedHarness): Promise<SignInMethod[]> {
  return withAcpProbe(id, undefined, async (_, hello) => signInMethods(hello));
}

export function signInAcpAgent(id: AddedHarness, methodId?: string): Promise<void> {
  return withAcpProbe(id, undefined, async (client, hello) => {
    const name = addedAgentName(id);
    const methods = signInMethods(hello);
    const method = methodId === undefined
      ? methods.find((item) => item.kind === "agent") ?? methods[0]
      : methods.find((item) => item.id === methodId);
    if (!method) {
      throw new AgentError(name + " does not offer this sign-in method. Check its sign-in instructions.");
    }
    if (method.kind !== "agent") {
      const how = method.kind === "env" ? "an environment variable" : "a terminal";
      throw new AgentError((name + " needs " + how + " to sign in. " + (method.description ?? "")).trim());
    }
    try {
      await client.request("authenticate", { methodId: method.id }, 5 * 60_000);
    } catch (error) {
      throw failure(name, error, "could not sign in.");
    }
  });
}

type Binding = {
  sessionId: string;
  cwd: string;
  /** The approved command that had this chat, when this app started it. */
  start?: string;
  restoreMode?: Selector;
  options?: SessionOptions;
  omitted?: { config: boolean; models: boolean; modes: boolean };
};
type Live = {
  process: AgentProcess;
  binding: Binding;
  options: SessionOptions;
  images: boolean;
  onEvent: SendTurnInput["onEvent"];
  prompt?: SendTurnInput;
  subagents: AcpSubagents;
  approvals: Map<number, (decision: ApprovalDecision | "cancelled") => void>;
  /** This turn's tool calls. */
  calls: Map<string, Call>;
  /** The exit already told the chat what went wrong. */
  errorSent?: boolean;
};

/** What an agent has said about one tool call so far. Later messages leave out what did not change. */
type Call = { said: Record<string, unknown>; asked?: boolean };

/** A copy, because a chat keeps its current mode in it. */
function modesOf({ mode, plan, legacyMode }: SessionOptions): SessionOptions {
  return { mode: mode && { ...mode }, plan, legacyMode: legacyMode && { ...legacyMode }, settings: new Map() };
}

export function noteModes(start: string | undefined, options: SessionOptions) {
  if (start) {
    offered.set(start, modesOf(options));
  }
}

async function openSession(process: AgentProcess, saved?: Binding) {
  const hello = capabilities(await process.start());
  const { client, cwd } = process;
  const method = hello.resume ? "session/resume" : hello.load ? "session/load" : undefined;
  const params = { cwd, mcpServers: [] };
  if (saved?.cwd === cwd && method) {
    try {
      const result = await client.request(method, { ...params, sessionId: saved.sessionId }, SESSION_MS);
      return { result, sessionId: sessionIdFromResult(result) ?? saved.sessionId, hello, restored: true };
    } catch (error) {
      // Another command may not know this chat, and each says so in its own way.
      const replaced = saved.start !== undefined && saved.start !== process.approved &&
        typeof asRecord(error)?.code === "number";
      if (isSignedOut(error) || !(replaced || missingSession(error))) {
        throw error;
      }
    }
  }
  const result = await client.request("session/new", params, SESSION_MS);
  const sessionId = sessionIdFromResult(result);
  if (!sessionId) {
    throw new AgentError(process.name + " could not start a chat. Try again.");
  }
  return { result, sessionId, hello, restored: false };
}

function update(live: Live, method: string, params: unknown) {
  if (method !== "session/update" || !live.binding.sessionId) {
    return;
  }
  const frame = asRecord(params);
  const child = live.subagents.isChild(params);
  if (!child && frame?.sessionId != null && frame.sessionId !== live.binding.sessionId) {
    return;
  }
  const change = asRecord(frame?.update);
  if (!child && Array.isArray(change?.configOptions)) {
    replaceOptions(live, change);
  }
  if (!child && live.options.mode && typeof change?.currentModeId === "string") {
    live.options.mode.current = change.currentModeId;
    live.options.mode.unconfirmed = false;
  }
  if (live.prompt && change) {
    const call = noteCall(live, change);
    const whole = call ? { ...frame, update: { ...change, kind: call.said.kind, title: call.said.title } } : params;
    const events = eventsFromAcpUpdate(whole).map((event) =>
      call && (event.type === "tool.started" || event.type === "tool.updated") ? ownWords(event, call.said) : event);
    for (const event of live.subagents.route(whole, events)) {
      live.onEvent(event);
    }
    warnUnasked(live, live.prompt, change);
  }
}

function noteCall(live: Live, change: Record<string, unknown> | null) {
  const id = change?.toolCallId;
  if (typeof id !== "string") {
    return;
  }
  const call = live.calls.get(id) ?? { said: {} };
  for (const field of ["kind", "title", "rawInput", "content", "locations"]) {
    if (change?.[field] != null) {
      call.said[field] = change[field];
    }
  }
  live.calls.set(id, call);
  return call;
}

/** The shared labels take any call with a path for a read, and any with a query for a search. "Read notes.txt"
 * on a write would mislead whoever approves it, so only the agent itself can call something a read. */
function ownWords<T extends { title?: string; preview?: ToolPreview }>(shown: T, said: Record<string, unknown>): T {
  const looks = /^(?:[Rr]ead|[Ss]earch|[Ff]ind|[Gg]rep|[Gg]lob|[Ll]ist|[Vv]iew|[Ff]etch)(?![a-z])/;
  const own = typeof said.title === "string" && said.title.trim() ? said.title.trim() : "Tool call";
  const { kind = "", path, query } = shown.preview ?? {};
  if (!/^(?:read|search)$/.test(kind) || looks.test(String(said.kind)) || looks.test(own)) {
    return shown;
  }
  const subject = path ?? query;
  return { ...shown, title: subject && !own.includes(subject) ? own + ": " + subject : own, preview: undefined };
}

/** Some agents act without asking, whatever the chat is set to. The person hears it once. */
function warnUnasked(live: Live, input: SendTurnInput, change: Record<string, unknown>) {
  const { said, asked } = live.calls.get(String(change.toolCallId)) ?? {};
  const kind = String(said?.kind);
  const chat = live.process.id + "#" + input.sessionId;
  // An agent that can ask may still run a harmless command on its own. One that can't often calls a write "other".
  const acts = askMode(live.options.mode) ? /^(?:edit|delete|move)$/ : /^(?:edit|delete|move|execute|other)$/;
  if (change.status === "completed" && !asked && acts.test(kind) && !warned.has(chat) &&
      !pickAutoOption(input.runtimeMode, kind, ["allow_once"])) {
    warned.add(chat);
    live.onEvent({ type: "status", text: live.process.name + " did this without asking. It decides for itself when to ask." });
  }
}

function cancelApprovals(live: Live) {
  for (const answer of live.approvals.values()) {
    answer("cancelled");
  }
}

function request(live: Live, id: number, method: string, params: unknown) {
  const client = live.process.client;
  if (method !== "session/request_permission") {
    void client.respondError(id, { code: -32601, message: "Method not found" }).catch(() => undefined);
    return;
  }
  const answer = (optionId?: string) => {
    if (live.process.closed) {
      return;
    }
    const outcome = optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" };
    void client.respond(id, { outcome }).catch(() => {
      if (input && live.prompt === input) {
        client.rejectPending(new AgentError(live.process.name + " did not receive the decision. Try again."));
      }
    });
  };
  const input = live.prompt;
  const frame = asRecord(params);
  // Parent tool attribution is suitable for display, never for granting permissions.
  if (!input || frame?.sessionId !== live.binding.sessionId) {
    answer();
    return;
  }

  const tool = asRecord(frame?.toolCall ?? frame?.tool_call);
  const call = noteCall(live, tool);
  const said = { ...tool, ...call?.said };
  const { callId, optionIds, ...shown } = permissionRequestFromAcp({ ...frame, toolCall: said });
  const { title = "Permission", preview } = ownWords(shown, said);
  // What was said earlier may explain a request, but only the request itself may grant it.
  const { kind: inferred } = permissionRequestFromAcp(params);
  const explicit = tool?.kind;
  const kind = typeof explicit === "string" && explicit === inferred ? explicit : "other";
  // ACP defines the meaning in kind. IDs may be opaque or even look like the opposite decision.
  const ids = new Map<string, string>();
  for (const item of Array.isArray(frame?.options) ? frame.options : []) {
    const option = asRecord(item);
    const value = option?.optionId ?? option?.option_id;
    if (typeof value === "string" && optionIds.includes(value)) {
      ids.set(typeof option?.kind === "string" ? option.kind : value, value);
    }
  }
  const choices = [...ids.keys()];
  // Only full access may agree to later requests too, unless the person is told that is what they allow.
  const once = choices.filter((choice) => !/always/i.test(choice));
  const standing = !once.some((choice) => /allow/i.test(choice)) && choices.some((choice) => /allow/i.test(choice));
  const select = (decision: ApprovalDecision) => answer(ids.get(permissionOptionId(decision, choices)));
  if (call) {
    call.asked = true;
  }
  if (callId) {
    live.onEvent({
      type: "tool.updated",
      callId,
      title,
      kind,
      preview,
      ...shellEventFields(
        callId,
        kind,
        typeof said.title === "string" ? said.title : title,
        shellCommandOf(extractShellCommand(said)),
      ),
    });
  }
  if (!live.prompt || !ids.size) {
    answer();
    return;
  }
  if (input.intent === "plan" && kind !== "read" && kind !== "search") {
    select("deny");
    return;
  }
  if (input.runtimeMode !== "supervised") {
    const auto = habitReadOption(input.habitAppCli, params)
      ?? ids.get(pickAutoOption(input.runtimeMode, kind, input.runtimeMode === "full-access" ? choices : once) ?? "");
    if (auto) {
      answer(auto);
      return;
    }
  }
  const requestId = nextApproval++;
  live.approvals.set(requestId, (decision) => {
    live.approvals.delete(requestId);
    if (decision === "cancelled") {
      answer();
    } else {
      select(decision);
    }
    input.onEvent({ type: "approval.resolved", requestId, decision });
  });
  live.onEvent({
    type: "approval.requested", requestId, title: standing ? title + " (and later ones like it)" : title, kind, callId, preview,
  });
}

async function setConfig(live: Live, change: object) {
  const result = await live.process.client.request("session/set_config_option",
    { sessionId: live.binding.sessionId, ...change }, CONTROL_MS);
  if (Array.isArray(asRecord(result)?.configOptions)) {
    replaceOptions(live, result);
  }
}

function replaceOptions(live: Live, result: unknown) {
  live.options = readOptions(result, live.options);
  live.binding.options = live.options;
  if (live.binding.omitted && Array.isArray(asRecord(result)?.configOptions)) {
    live.binding.omitted.config = false;
  }
  refreshSettings(live);
}

/** Discovery sees only the initial model's options. Learn the others as they are selected. */
function refreshSettings(live: Live) {
  const { id } = live.process;
  const native = live.options.model?.current;
  const models = modelsFor(id);
  const index = models.findIndex((model) => model.nativeId === native);
  if (index < 0) {
    return;
  }
  const entries = Array.from(live.options.settings.values());
  if (live.binding.omitted?.config || entries.some((entry) => entry.unconfirmed)) {
    return;
  }
  const settings = entries.map((entry) => entry.setting);
  const existing = models[index].settings ?? [];
  if (JSON.stringify(existing) === JSON.stringify(settings)) {
    return;
  }
  const next = models.slice();
  next[index] = { ...models[index], settings };
  applyHarnessModels(id, next);
}

async function selectModel(live: Live, input: SendTurnInput, signal: AbortSignal) {
  const { id, name, client } = live.process;
  const native = input.model.startsWith(id + ":") ? input.model.slice(id.length + 1) : input.model;
  const model = live.options.model;
  if (native && (native !== "default" || model?.choices.some((v) => v.value === native))) {
    if (!model?.choices.some((v) => v.value === native)) {
      throw new InputError(name + ' no longer offers "' + safeDetail(native) + '". Pick another model.');
    }
    if (native !== model.current) {
      if (model.configId) {
        await setConfig(live, { configId: model.configId, value: native });
        model.current = native;
      } else {
        const reply = await client.request("session/set_model", { sessionId: live.binding.sessionId, modelId: native }, CONTROL_MS);
        model.current = native;
        if (Array.isArray(asRecord(reply)?.configOptions)) {
          replaceOptions(live, reply);
        }
      }
    }
  }
  if (!signal.aborted) {
    refreshSettings(live);
  }
  for (const [key, value] of Object.entries(input.modelSettings ?? {})) {
    const change = configChange(live.options, key, value);
    if (!signal.aborted && change) {
      await setConfig(live, change);
    }
  }
}

async function switchMode(live: Live, mode: Selector, modeId: string) {
  if (mode.configId) {
    await setConfig(live, { configId: mode.configId, value: modeId });
  } else {
    await live.process.client.request("session/set_mode", { sessionId: live.binding.sessionId, modeId }, CONTROL_MS);
  }
  mode.current = modeId;
  mode.unconfirmed = false;
}

async function restoreMode(live: Live) {
  const { mode } = live.options;
  const previous = live.binding.restoreMode;
  if (!previous || live.process.closed) {
    return;
  }
  try {
    if (!mode || ((mode.current !== previous.current || mode.unconfirmed) && mode.choices.some((v) => v.value === previous.current))) {
      await switchMode(live, mode ?? previous, previous.current);
    }
  } finally {
    // Retry on reconnect if the process died mid-switch, but don't loop on a removed mode.
    if (!live.process.closed) {
      live.binding.restoreMode = undefined;
    }
  }
}

async function runPrompt(live: Live, input: SendTurnInput, signal: AbortSignal) {
  const { client, name } = live.process;
  const prompt = acpPrompt(name, live.images, input.text, input.attachments);
  if (!prompt.length) {
    return;
  }
  await discoverMissingOptions(live, input, signal);
  if (signal.aborted) {
    return;
  }
  await selectModel(live, input, signal);
  if (signal.aborted) {
    return;
  }
  const { mode, plan } = live.options;
  if (input.intent === "plan") {
    if (!mode || !plan) {
      throw new InputError(name + " has no plan mode.");
    }
    if (mode.current !== plan) {
      live.binding.restoreMode = mode.current ? { ...mode } : undefined;
    }
    if (mode.current !== plan || mode.unconfirmed) {
      await switchMode(live, mode, plan);
    }
  } else if (input.runtimeMode !== "full-access") {
    // Many agents start in a mode that edits files freely. The chat's own setting decides instead.
    const ask = askMode(mode);
    if (mode && ask && (mode.current !== ask || mode.unconfirmed)) {
      await switchMode(live, mode, ask);
    }
  }
  try {
    if (signal.aborted) {
      return;
    }
    live.prompt = input;
    live.calls.clear();
    // No limit: a long task is normal, and Stop or a dead process ends it.
    const pending = client.request("session/prompt", { sessionId: live.binding.sessionId, prompt });
    // A program that died during the set-up above never got the message.
    if (!live.process.closed) {
      input.onAccepted?.();
    }
    const result = asRecord(await pending);
    if (!signal.aborted && result?.stopReason !== "cancelled") {
      live.onEvent({ type: "message.completed" });
      live.onEvent({ type: "reasoning.completed" });
    }
  } finally {
    live.prompt = undefined;
    cancelApprovals(live);
    await restoreMode(live);
  }
}

function reuseOptions(live: Live, known: SessionOptions, omitted: NonNullable<Binding["omitted"]>) {
  if (!live.options.model && known.model && (known.model.configId ? omitted.config : omitted.models)) {
    live.options.model = known.model;
    if (!known.model.configId) {
      live.options.legacyModel = known.model;
    }
  }
  if (omitted.config) {
    live.options.settings = known.settings;
  }
  if (!live.options.mode && known.mode && (known.mode.configId ? omitted.config : omitted.modes)) {
    live.options.mode = { ...known.mode, unconfirmed: true };
    live.options.plan = known.plan;
    live.options.legacyMode = known.mode.configId ? known.legacyMode : live.options.mode;
  }
}

/** Cold resumes can omit selectors. Ordinary messages don't need a second process. */
async function discoverMissingOptions(live: Live, input: SendTurnInput, signal: AbortSignal) {
  const omitted = live.binding.omitted;
  if (!omitted) {
    return;
  }
  const model = !live.options.model && (omitted.models || omitted.config) && input.model &&
    input.model !== live.process.id + ":default" && input.model !== "default";
  // Without its modes, an agent that starts out editing freely would never be told to ask.
  const mode = !live.options.mode && (omitted.modes || omitted.config) && !offered.has(live.process.approved ?? "") &&
    (input.intent === "plan" || input.runtimeMode !== "full-access");
  const settings = omitted.config && Object.keys(input.modelSettings ?? {}).length > 0;
  if (!model && !mode && !settings) {
    return;
  }
  const fresh = await withAcpProbe(live.process.id, input.cwd, async (client, _, cwd) =>
    readOptions(await client.request("session/new", { cwd, mcpServers: [] }, SESSION_MS)), signal);
  noteModes(live.process.approved, fresh);
  // A probe supplies choices. Only use its default mode as a fallback for restoration.
  if (fresh.model) {
    fresh.model.current = "";
  }
  if (fresh.mode && fresh.mode.current === fresh.plan) {
    fresh.mode.current = "";
  }
  for (const entry of fresh.settings.values()) {
    entry.unconfirmed = true;
  }
  reuseOptions(live, fresh, omitted);
  live.binding.omitted = undefined;
}

export class AcpChat {
  private live?: Live;
  private saved?: Binding;
  private tail = Promise.resolve();
  private pending = new Set<AbortController>();

  constructor(private readonly id: AddedHarness) {}

  bind(sessionId: string, cwd: string) {
    if (sessionId.trim() && cwd.trim() && (this.saved?.sessionId !== sessionId || this.saved.cwd !== cwd)) {
      this.saved = { sessionId, cwd };
    }
  }

  respond(requestId: number, decision: ApprovalDecision) {
    this.live?.approvals.get(requestId)?.(decision);
  }

  cancel() {
    for (const controller of this.pending) {
      controller.abort();
    }
  }

  async stop() {
    this.cancel();
    const live = this.live;
    this.live = undefined;
    await live?.process.close();
  }

  /** Never let a command the person removed or replaced answer the next message. A turn that is
   * under way finishes first. */
  followApproval() {
    this.live?.process.stillApproved();
    this.tail = this.tail.then(() => this.retireOutdated());
  }

  private async retireOutdated() {
    const live = this.live;
    if (live && !live.process.stillApproved()) {
      this.live = undefined;
      await live.process.close();
    }
  }

  send(input: SendTurnInput): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort();
    if (input.signal?.aborted) {
      return Promise.resolve();
    }
    input.signal?.addEventListener("abort", abort, { once: true });
    this.pending.add(controller);
    const stopped = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    // The caller can leave immediately. Keep the wire serialized until the
    // old prompt and its mode restoration finish, or its child is retired.
    const run = this.tail.then(async () => {
      if (!signal.aborted) {
        await this.turn(input, signal);
      }
    }).finally(() => {
      input.signal?.removeEventListener("abort", abort);
      this.pending.delete(controller);
    });
    this.tail = run.catch(() => undefined);
    return Promise.race([run, stopped]);
  }

  private create(input: SendTurnInput): Live {
    const handlers: AcpHandlers = {};
    const process = new AgentProcess(this.id, input.cwd, input.sessionId, handlers, (error, code) => {
      if (this.live !== live) {
        return;
      }
      this.live = undefined;
      cancelApprovals(live);
      if (live.prompt) {
        live.errorSent = true;
        live.onEvent({ type: "session.error", message: error.message });
      }
      live.onEvent({ type: "session.ended", code });
    });
    const live: Live = {
      process, binding: { sessionId: "", cwd: input.cwd }, options: readOptions({}), images: false, onEvent: input.onEvent,
      subagents: new AcpSubagents(), approvals: new Map(), calls: new Map(),
    };
    handlers.onNotification = (method, params) => update(live, method, params);
    handlers.onRequest = (id, method, params) => request(live, id, method, params);
    this.live = live;
    return live;
  }

  private async run(live: Live, input: SendTurnInput, signal: AbortSignal) {
    if (!live.binding.sessionId) {
      const saved = this.saved;
      const slow = setTimeout(() => {
        if (!signal.aborted) {
          input.onEvent({ type: "status", text: live.process.name + " is still starting." +
            (live.process.fetches ? " The first start can take a few minutes while it downloads." : "") });
        }
      }, SLOW_START_MS);
      const setup = await openSession(live.process, saved).finally(() => clearTimeout(slow));
      if (signal.aborted) {
        return;
      }
      if (live.process.closed) {
        // It answered and then died: the message was never sent, so say so.
        if (live.process.stopped) {
          throw live.process.stopped;
        }
        return;
      }
      live.images = setup.hello.images;
      live.options = readOptions(setup.result);
      if (!setup.restored) {
        noteModes(live.process.approved, readOptions(setup.result));
      }
      if (setup.restored && saved) {
        // What another command offered says nothing about this one.
        const sameCommand = saved.start === undefined || saved.start === live.process.approved;
        const before: Partial<Binding> = sameCommand ? saved : {};
        live.binding.restoreMode = before.restoreMode;
        const frame = asRecord(setup.result);
        const omitted = { config: frame?.configOptions == null, models: frame?.models == null, modes: frame?.modes == null };
        if (before.options) {
          reuseOptions(live, before.options, omitted);
        }
        const known = offered.get(live.process.approved ?? "");
        if (known) {
          reuseOptions(live, { ...modesOf(known), settings: live.options.settings }, omitted);
        }
        if (!before.options) {
          live.binding.omitted = omitted;
        } else if (before.omitted) {
          live.binding.omitted = {
            config: omitted.config && before.omitted.config,
            models: omitted.models && before.omitted.models,
            modes: omitted.modes && before.omitted.modes,
          };
        }
      }
      live.binding.sessionId = setup.sessionId;
      live.binding.options = live.options;
      live.binding.start = live.process.approved;
      this.saved = live.binding;
      input.onEvent({ type: "session.providerBound", providerSessionId: setup.sessionId });
      input.onEvent({ type: "session.started" });
      if (saved && !setup.restored) {
        input.onEvent({ type: "status", text: live.process.name + " is starting without the earlier messages." });
      }
      await restoreMode(live);
    }
    if (!signal.aborted) {
      await runPrompt(live, input, signal);
    }
  }

  private async turn(input: SendTurnInput, signal: AbortSignal) {
    if (this.live && this.live.process.cwd !== input.cwd) {
      await this.live.process.close();
      this.live = undefined;
    }
    await this.retireOutdated();
    if (signal.aborted) {
      return;
    }
    const live = this.live ?? this.create(input);
    const process = live.process;
    live.onEvent = input.onEvent;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let release!: () => void;
    const forcedStop = new Promise<void>((resolve) => { release = resolve; });
    const retire = () => {
      if (this.live === live) {
        this.live = undefined;
      }
      return process.close();
    };
    const cancel = () => {
      if (!live.binding.sessionId) {
        void retire();
        release();
        input.onTurnResult?.({ status: "interrupted" });
        return;
      }
      live.prompt = undefined;
      void process.client.notify("session/cancel", { sessionId: live.binding.sessionId }).catch(() => undefined);
      cancelApprovals(live);
      deadline = setTimeout(() => {
        void retire();
        // A blocked stdin write can outlive the prompt even after the client closes.
        release();
      }, 5_000);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await Promise.race([this.run(live, input, signal), forcedStop]);
    } catch (error) {
      if (!(error instanceof InputError)) {
        await retire();
      }
      if (!signal.aborted && interruptedStart(input, error)) {
        return;
      }
      if (!signal.aborted) {
        const failed = failure(process.name, error, "could not finish the request.");
        // The event is what the chat's owner reads, e.g. to see a usage limit as one.
        if (!live.errorSent) {
          live.onEvent({ type: "session.error", message: failed.message });
        }
        throw failed;
      }
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
    }
  }
}
