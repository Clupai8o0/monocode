import { recordMessage, type MessageParty } from "../../messages/model/messageLog";
import { prWatchClear, prWatchSet } from "../../prWatch/data/prWatchApi";
import { isMcpSource, mcpCeiling } from "./mcpAccess";
import { isPictureAction, RUNPOD_FIELDS } from "../../runpod/model/runpodActions";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { dangerGuarded } from "../../../integrations/harness/core/dangerGuard";
import { IS_WIN } from "../../../platform/tauri/platform";
import { looksLikeProject } from "../../projects/model/recents";
import type { AccountRole } from "../../providers/model/accountPick";
import { windowRouting } from "../../providers/model/routingMeters";
import { snapshotHealth, type MeterRouting } from "../../providers/model/harnessQuotaSnapshot";
import { accountSignIn, currentHealth, lastHealthCheck } from "../../accountHealth/model/healthStore";
import { publicAccountLabel } from "../../accountHealth/model/accountHealth";
import { DEFAULT_ROUTING, firstText, meterState } from "../../orchestration/model/routingPolicy";
import {
  briefText,
  parseBrief,
} from "../../sessions/model/sessionHandback";
import {
  accountCandidates,
  resolveRequestedAccount,
} from "../../providers/model/autoAccount";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  mergeModelSettings,
  modelEffortSetting,
  modelsFor,
  preferredModelId,
  resolveModel,
  needsModelPick,
} from "../../sessions/model/models";
import {
  isKnownHarness,
  sessionWorkCwd,
  everyHarness,
  habitDelegation,
  harnessTitle,
  RUNTIME_MODE_HINT,
  RUNTIME_MODE_LABEL,
  RUNTIME_MODES,
  type HarnessId,
  type ModelRun,
  type Session,
} from "../../sessions/model/session";
import type { ModelRunOp } from "../../sessions/model/modelRuns";
import {
  addSessionToFolder,
  createFolderWithSessions,
  loadSessionFolders,
  placeSessionInFolder,
  saveSessionFolders,
  setFolderCustomColor,
} from "../../sessions/model/sessionFolders";
import {
  normalizeNoteTags,
  noteTitle,
  type Note,
  type NoteUpsert,
} from "../../notes";
import {
  ARTIFACT_KINDS,
  type Artifact,
  type ArtifactCard,
  type ArtifactKind,
  type ArtifactUpsert,
} from "../../artifacts/artifacts";
import type { QuickLaunch } from "../../quick-composer/model/quickComposer";
import type { Worktree, Worktrees } from "../../source-control/model/worktrees";
import { pathKey, projectName } from "../../../shared/lib/paths";
import type { SplitDir } from "../../workspace/model/layout";
import { consumeOperatorCommand } from "../../sessions/model/operatorCommand";
import { sessionConversationPage, type SessionReadOptions } from "./sessionConversation";
import {
  CLIENT_HARNESSES,
  clientHarnessNames,
  pickForRole,
  rolePickNote,
  WORKER_ROLES,
  type WorkerRole,
} from "../../orchestration/model/modelRoles";
import { leadError } from "../../orchestration/model/orchestration";
import { buildRunModelRoles } from "../../orchestration/model/runModelRoles";
import {
  CARD_FIELDS,
  parseCard,
  type MonoCard,
} from "../../monos/model/monoCards";
import {
  coachSuggestionProject,
  handleAgentAppChats,
  hiddenAcrossProjects,
  isChatAction,
  isCoach,
  type ChatSummary,
} from "./agentAppChats";
import {
  HABITS_MAX,
  checkHabitsNow,
  habitRunningSince,
  habitSchedule,
  isHabitRun,
  newHabit,
  nextHabitRunAt,
  type Habit,
} from "../../monos/model/monoHabits";
import { removeHabit } from "../../monos/model/habitPrecheck";
import {
  memoryWithinBudget,
  MonoFileConflict,
  type AgentFilePath,
  type MonoFiles,
} from "../../monos/model/monoFiles";
import {
  addMemoryEntry,
  archiveMemoryEntries,
  fitMemoryBudget,
  memoryDate,
  memoryEntry,
  removeMemoryEntry,
  searchMemory,
  sinceDate,
  supersedeMemoryEntry,
  topicName,
} from "../../monos/model/monoMemory";
import {
  EMPTY_OPERATOR_POLICY,
  operatorProject,
  operatorReach,
  reachableProjects,
  withCanonicalPaths,
  type OperatorDenial,
  type OperatorPolicy,
  operatorProjectClient,
} from "./operatorPolicy";
import type { ReadyItem } from "../../projectHome/model/types";
import type { Checklist, ChecklistOp } from "../../checklist/model/types";
import { sanitizeChecklistOp } from "../../checklist/model/checklist";
import type { ProgressOp, SessionProgress } from "../../progress/model/types";
import {
  goalSpentMs,
  sanitizeProgressOp,
} from "../../progress/model/progress";
import {
  handleAgentMonos,
  habitRuntimeMode,
  habitSummary,
} from "./agentAppMonos";
import { handleAgentBugs, type BugReportHost } from "./agentAppBugs";
import {
  handleAgentAppStarters,
  isStarterAppAction,
} from "./agentAppStarters";

export type AppSessionListing = {
  id: string;
  title: string;
  harness: HarnessId;
  model: string;
  busy: boolean;
  /** Includes background work even when the chat can take a new turn. */
  working?: boolean;
  hasDraft: boolean;
  archived: boolean;
  /** A side conversation from the inbox; never listed to other projects. */
  inboxAsk?: boolean;
  /** Set by `sessions.list` on the caller's own session. */
  self?: boolean;
};

export type AppSessionPlacement = {
  direction: SplitDir;
  besideSessionId: string;
};

export type AgentAppHost = {
  start(
    launch: QuickLaunch,
    id: string,
    placement?: AppSessionPlacement,
    notifyMonoId?: string,
  ): Promise<void>;
  sessions(cwd: string): Promise<AppSessionListing[]>;
  session(id: string): Promise<Session | null>;
  chatSummaries?(since: number, sessionId?: string): Promise<ChatSummary[]>;
  /** Read only after checking the saved project and checkout against Operator. */
  chatSession?(id: string): Promise<Session | null>;
  /**
   * The Operator policy. Read fresh for each request (another window may
   * have changed it); a rejection blocks normal sessions' app access.
   */
  policy?(): Promise<OperatorPolicy>;
  /** Why the engine must restrict launches to CLIENT_HARNESSES. */
  clientOnlyReason?: string;
  /** Slot 8b: when every account of a harness is out of quota (see harnessQuotaUntil). */
  quotaUntil?(harness: HarnessId, cwd: string, model?: string): number | null | undefined;
  /** Background sessions use one snapshot for both quota and usage. */
  modelUsage?(cwd: string): {
    routing: MeterRouting;
    quotaUntil?: (harness: HarnessId, model?: string) => number | null | undefined;
  };
  modelCatalog?(): {
    id: HarnessId;
    available: boolean;
    models: readonly unknown[];
    accounts?: { id: string; label: string; isDefault: boolean }[];
  }[];
  /** Slot 8b: reads the model lists a role table names before a role pick. */
  loadModelCatalogs?(policy: OperatorPolicy, cwd: string): Promise<void>;
  projects?(): Promise<string[]>;
  /**
   * The real path on disk (symlinks resolved, true letter case), or the
   * path unchanged when it does not exist. Policy checks use it so a
   * symlink or a retyped path cannot slip past a client wall.
   */
  canonical?(path: string): Promise<string>;
  readConversation?(
    session: Session,
    options: SessionReadOptions,
  ): Promise<ReturnType<typeof sessionConversationPage>>;
  send(
    id: string,
    prompt: string,
    requestId: string,
    notifyMonoId?: string,
  ): Promise<{ alreadySubmitted: boolean }>;
  draft(
    id: string,
    prompt: string,
    requestId: string,
  ): Promise<{ alreadySaved: boolean; draft: boolean }>;
  stop(id: string): Promise<void>;
  remove(id: string, mode: "archive" | "delete"): Promise<void>;
  worktrees(cwd: string): Promise<Worktrees>;
  createWorktree(
    cwd: string,
    branch: string,
    base: string,
    existing: boolean,
  ): Promise<Worktree>;
  notes(): Promise<Note[]>;
  note(id: string): Promise<Note | null>;
  saveNote(note: NoteUpsert): Promise<Note>;
  artifacts?(): Promise<Artifact[]>;
  artifact?(id: string): Promise<Artifact | null>;
  saveArtifact?(artifact: ArtifactUpsert): Promise<Artifact>;
  postArtifact?(sourceSessionId: string, card: ArtifactCard): void | Promise<void>;
  /** Whether the session is a Mono's own conversation, which owns memory. */
  isMono(sessionId: string): boolean;
  /**
   * The Mono a session works for: its own conversation or one of its habit
   * runs. Its projects are the ones it may name with "project".
   */
  monoOf?(sessionId: string): {
    id: string;
    projects: readonly string[];
    showStartedSessionsInSidebar?: boolean;
    /** Files the sessions it starts into a folder named after it. */
    folder?: { name: string; color: string };
  } | undefined;
  /** A hidden run of one of a Mono's habits: it may remember, not schedule. */
  isHabitRun?(sessionId: string): boolean;
  monos?: {
    enabled(): boolean;
    /** Save a quiet conversation without submitting a turn or opening a tab. */
    prepare(monoId: string): Promise<Pick<Session, "harness">>;
  };
  /** Puts a card in the Mono's chat, or holds it for a habit run's report. */
  postCard?(sourceSessionId: string, card: MonoCard): void;
  habits?: {
    load(monoId: string): Promise<Habit[]>;
    update<T>(
      monoId: string,
      change: (habits: Habit[]) => { habits: Habit[]; result: T },
    ): Promise<T>;
  };
  agentFiles(monoId: string): Promise<MonoFiles>;
  readAgentFile(
    monoId: string,
    path: AgentFilePath,
  ): Promise<{ text: string | null; hash: string }>;
  /** Throws `MonoFileConflict` when the file moved past `hash`. */
  writeAgentFile(
    monoId: string,
    path: AgentFilePath,
    text: string,
    hash: string,
  ): Promise<string>;
  /** Creates a new empty folder on disk; rejects when the path already exists. */
  createFolder?(path: string): Promise<void>;
  /** Registers a newly created project folder with the window's project rail. */
  addProject?(path: string): void;
  /** The clock entries are dated by; tests pin it. */
  now?(): Date;
  /**
   * Slot 13: puts a launch on the project's Ready to start list. False when
   * an item with this id is already there.
   */
  suggest?(item: ReadyItem): boolean;
  /** Reports of bugs in Clupiler itself; absent in the background engine. */
  bugs?: BugReportHost;
  /** Slot 13: applies a checklist call to the session's steps; returns them. */
  checklist?(sessionId: string, op: ChecklistOp): Checklist;
  /** Applies a progress call to the session's goals; returns them. */
  progress?(sessionId: string, op: ProgressOp): SessionProgress | undefined;
  reportRun?(sessionId: string, op: ModelRunOp): readonly ModelRun[];
};

/** Slot 13: sessions.start runs at most this many sessions per turn; the rest go to the Ready list. */
export const STARTS_PER_TURN = 4;

const CHECKLIST_ACTIONS = [
  "set",
  "add",
  "check",
  "uncheck",
  "remove",
  "move",
  "group",
  "clear",
];

/** Per source session: the turn being counted and the request IDs started or parked in it. */
const turnStarts = new Map<
  string,
  { turn: number; started: Set<string>; parked: Map<string, string> }
>();

/** A turn's number: how many sent user messages the session has. */
function turnNumber(source: Session): number {
  return source.blocks.filter((block) => block.role === "user" && !block.draft)
    .length;
}

function turnEntry(source: Session) {
  const turn = turnNumber(source);
  let entry = turnStarts.get(source.id);
  if (!entry || entry.turn !== turn) {
    entry = { turn, started: new Set(), parked: new Map() };
    turnStarts.set(source.id, entry);
  }
  return entry;
}

/** Test hook: forget per-turn start counts. */
export function __resetTurnStarts(): void {
  turnStarts.clear();
}

function readyItemFor(
  source: Session,
  requestId: string,
  launch: QuickLaunch,
  reason: ReadyItem["reason"],
  title: string | undefined,
  at: number,
  notifyMonoId?: string,
): ReadyItem {
  const name =
    title ??
    launch.sessionPatch?.title ??
    launch.sessionPatch?.brief?.goal ??
    launch.prompt.trim().split("\n")[0];
  return {
    id: `ready-${source.id}-${requestId}`,
    project: launch.cwd,
    title: name.trim().slice(0, 200) || "Untitled",
    launch,
    from: source.id,
    ...(notifyMonoId ? { notifyMonoId } : {}),
    reason,
    addedAt: at,
  };
}

const FIELDS = new Map<string, readonly string[]>([
  ["models.list", []],
  ["monos.list", []],
  ["learn.status", []],
  ["learn.pack.read", ["pack", "cards"]],
  ["learn.roadmap.save", ["pack", "mode"]],
  ...RUNPOD_FIELDS,
  [
    "monos.configure",
    ["id", "name", "job", "asks", "instructions", "expectedSoulHash", "habit"],
  ],
  ["monos.all", ["id"]],
  ["chats.recent", ["days", "limit", "project"]],
  ["chats.read", ["sessionId", "before", "limit", "maxChars", "only"]],
  [
    "monos.make",
    [
      "id",
      "name",
      "job",
      "asks",
      "mascot",
      "color",
      "projects",
      "instructions",
      "expectedSoulHash",
      "habit",
    ],
  ],
  ["projects.look", ["project"]],
  ["projects.look.set", ["label", "color", "mascot", "project"]],
  ["projects.create", ["name", "parent"]],
  ["sessions.list", ["project", "workingOnly"]],
  ["sessions.read", ["sessionId", "before", "limit", "maxChars", "project"]],
  ["sessions.send", ["sessionId", "prompt", "project", "notifyOnComplete"]],
  ["sessions.draft", ["sessionId", "prompt", "project"]],
  ["sessions.stop", ["sessionId", "project"]],
  ["sessions.archive", ["sessionId", "project"]],
  ["sessions.delete", ["sessionId", "project"]],
  [
    "sessions.start",
    [
      "prompt",
      "title",
      "draft",
      "harness",
      "model",
      "modelSettings",
      "effort",
      "account",
      "role",
      "brief",
      "runtimeMode",
      "reveal",
      "workspaceMode",
      "worktreeBase",
      "worktreeCwd",
      "placement",
      "besideSessionId",
      "project",
      "notifyOnComplete",
    ],
  ],
  [
    "sessions.suggest",
    [
      "prompt",
      "title",
      "harness",
      "model",
      "modelSettings",
      "effort",
      "account",
      "role",
      "brief",
      "runtimeMode",
      "workspaceMode",
      "worktreeBase",
      "project",
    ],
  ],
  [
    "checklist",
    ["action", "title", "items", "numbers", "number", "to", "group"],
  ],
  ["progress", ["action", "goals", "to"]],
  ["runs.report", ["action", "id", "route", "task", "ttlSec"]],
  ["prs.watch", []],
  ["prs.unwatch", []],
  ["bugs.report", ["title", "happened", "expected", "steps"]],
  ["bugs.list", ["id"]],
  ["bugs.take", ["id"]],
  ["worktrees.list", ["project"]],
  ["worktrees.create", ["branch", "base", "existing", "project"]],
  ["folders.list", ["project"]],
  ["folders.move", ["sessionId", "folderId", "newFolderName", "project"]],
  ["notes.list", ["limit", "offset"]],
  ["notes.read", ["id"]],
  ["notes.write", ["id", "title", "body", "tags"]],
  ["artifacts.list", ["kind", "limit", "offset"]],
  ["artifacts.read", ["id"]],
  ["artifacts.write", ["id", "kind", "title", "body", "summary"]],
  ["soul.read", []],
  ["soul.update", ["text", "expectedHash"]],
  ["memory.read", ["topic"]],
  ["memory.search", ["query", "since"]],
  ["memory.add", ["fact", "topic", "until"]],
  ["memory.replace", ["find", "fact", "topic", "until"]],
  ["memory.remove", ["find", "topic"]],
  ["habits.list", []],
  ["habits.add", ["name", "instructions", "schedule"]],
  ["habits.update", ["id", "name", "instructions", "schedule", "enabled"]],
  ["habits.run", ["id"]],
  ["habits.remove", ["id"]],
  ["chat.card", [...CARD_FIELDS]],
]);

function fields(action: string, input: Record<string, unknown>) {
  const allowed = FIELDS.get(action);
  if (!allowed) throw new Error(`Unknown app action: ${action}`);
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length)
    throw new Error(`Unknown ${action} fields: ${unknown.join(", ")}`);
}

function requiredString(value: unknown, name: string, max = 30_000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(
      `${name} must be a non-empty string under ${max} characters`,
    );
  return value.trim();
}

function agentPrompt(value: unknown): string {
  const prompt = requiredString(value, "prompt", 240_000);
  if (consumeOperatorCommand(prompt).matched)
    throw new Error("App calls cannot enable /operator in another session");
  return prompt;
}

/** The recipient can change while the app opens the chat or syncs its project. */
export function habitTargetDenial(
  limits: NonNullable<Session["habitDelegation"]>,
  target: Pick<Session, "runtimeMode" | "harness">,
): string | undefined {
  if (limits.clientOnly && !CLIENT_HARNESSES.includes(target.harness))
    return `This client habit can only delegate to ${clientHarnessNames("or")}.`;
  if (!RUNTIME_MODES.includes(limits.runtimeMode) || !RUNTIME_MODES.includes(target.runtimeMode))
    return "Habit delegation requires valid permission modes";
  if (RUNTIME_MODES.indexOf(target.runtimeMode) > RUNTIME_MODES.indexOf(limits.runtimeMode))
    return `That session runs at ${target.runtimeMode}, above this habit's ${limits.runtimeMode} permissions`;
}

/** A habit and its descendants must not hand off work above the original ceiling. */
export function requireDelegationMode(
  source: Session,
  target: Pick<Session, "runtimeMode" | "harness">,
  habitRun: boolean,
): Session["habitDelegation"] {
  mcpCeiling(source, target.runtimeMode);
  const limits = habitDelegation(source, habitRun);
  if (!limits) return;
  const denial = habitTargetDenial(limits, target);
  if (denial) throw new Error(denial);
  return limits;
}

/** A fresh handoff starts a new child at the source's current permission level. */
export function habitHandoffPatch(source: Session, harness: HarnessId): Pick<Session, "habitDelegation"> {
  const limits = requireDelegationMode(source, { harness, runtimeMode: source.runtimeMode }, isHabitRun(source.id));
  return limits ? { habitDelegation: limits } : {};
}

function completionRecipient(
  source: Session,
  input: Record<string, unknown>,
  host: AgentAppHost,
  defaultForMono = false,
): string | undefined {
  const requested = input.notifyOnComplete;
  if (requested !== undefined && typeof requested !== "boolean")
    throw new Error("notifyOnComplete must be a boolean");
  const isMono = host.isMono(source.id);
  if (!(requested ?? (defaultForMono && isMono && !input.draft)))
    return undefined;
  if (!isMono)
    throw new Error(
      "Completion notifications are only available in a Mono's chat",
    );
  if (input.draft === true)
    throw new Error("An unsent draft cannot send a completion notification");
  return source.id;
}

function optionalString(
  value: unknown,
  name: string,
  max = 512,
): string | undefined {
  return value === undefined ? undefined : requiredString(value, name, max);
}

function noteBody(value: unknown): string {
  if (typeof value !== "string" || value.length > 240_000)
    throw new Error("body must be a string under 240000 characters");
  return value.replace(/\r\n?/g, "\n");
}

function noteTags(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 20 ||
    value.some((tag) => typeof tag !== "string" || tag.length > 48)
  )
    throw new Error(
      "tags must be an array of at most 20 strings under 48 characters each",
    );
  return normalizeNoteTags(value as string[]);
}

/**
 * Normal sessions follow Operator policy; Monos and habits keep their roster.
 * Management actions pass their name to stay in a normal caller's own project.
 */
async function requireProject(
  source: Session,
  input: Record<string, unknown>,
  host: AgentAppHost,
  ownOnlyAction?: string,
): Promise<string> {
  const mono = host.monoOf?.(source.id);
  const named = optionalString(input.project, "project", 4096);
  if (!mono) {
    if (named && !normalSession(source, host))
      throw new Error("project is only for a Mono");
    if (!looksLikeProject(source.cwd))
      throw new Error("Choose a project folder in this session first");
    if (!named) return source.cwd;
    const isPath = named.includes("/") || named.includes("\\");
    const parts = named
      .replace(/^remote:\/\/[^/]+\//, "/")
      .replace(/\\/g, "/")
      .split("/");
    const windowsUnc =
      IS_WIN &&
      /^(?:\/\/|\\\\)[^/\\]/.test(named) &&
      !/^[/\\]{2}[?.][/\\]/.test(named);
    if (
      isPath &&
      (!/^(?:\/|[a-z]:[\\/]|\\\\|remote:\/\/)/i.test(named) ||
        parts.some(
          (part, index) =>
            part === "." ||
            part === ".." ||
            (part === "" &&
              index > 0 &&
              index < parts.length - 1 &&
              !(windowsUnc && index === 1)),
        ))
    ) {
      throw new Error(
        "project must be an absolute path without empty, . or .. segments",
      );
    }
    const known = await (host.projects?.() ?? []);
    const byPath = known.find((path) => pathKey(path) === pathKey(named));
    const byName = [
      ...new Set(
        known.filter((path) => projectName(path) === named).map(pathKey),
      ),
    ];
    // A path no project list knows is used as it is on disk, so a symlink
    // or a retyped letter case lands on the folder the wall is about.
    const target =
      byPath ??
      (isPath
        ? await (host.canonical?.(named) ?? named)
        : byName.length === 1
          ? known.find((path) => pathKey(path) === byName[0])
          : undefined);
    if (!target) {
      const choices = (await reachableAppProjects(host, source.cwd, known))
        .map(({ name }) => name)
        .join(", ");
      throw new Error(
        `Unknown or ambiguous project "${named}". Reachable projects: ${choices}`,
      );
    }
    if (ownOnlyAction && pathKey(target) !== pathKey(source.cwd)) {
      throw new Error(
        `${ownOnlyAction} only works in this session's own project`,
      );
    }
    const denial = await reachDenial(host, source.cwd, target);
    if (denial) throw new Error(denial.message);
    return target;
  }
  const choices = () =>
    mono.projects.length
      ? mono.projects.map((path) => `${projectName(path)} (${path})`).join(", ")
      : "none yet; the user adds them from your details panel";
  if (named) {
    const byPath = mono.projects.find(
      (path) => pathKey(path) === pathKey(named),
    );
    const byName = mono.projects.filter((path) => projectName(path) === named);
    const match = byPath ?? (byName.length === 1 ? byName[0] : undefined);
    if (!match)
      throw new Error(`Not one of your projects. Yours: ${choices()}`);
    return match;
  }
  const own = mono.projects.find(
    (path) => pathKey(path) === pathKey(source.cwd),
  );
  if (own) return own;
  if (mono.projects.length === 1) return mono.projects[0];
  throw new Error(`Pass "project" to choose one. Yours: ${choices()}`);
}

export function normalSession(source: Session, host: AgentAppHost): boolean {
  return !(
    isMcpSource(source.id) ||
    host.monoOf?.(source.id) ||
    host.isMono(source.id) ||
    host.isHabitRun?.(source.id)
  );
}

export function operatorPolicy(host: AgentAppHost): Promise<OperatorPolicy> {
  return host.policy?.() ?? Promise.resolve(EMPTY_OPERATOR_POLICY);
}

/** Listings and error hints must respect the same real-path walls as reads. */
async function reachableAppProjects(
  host: AgentAppHost,
  sourcePath: string,
  known: readonly string[],
) {
  const policy = await operatorPolicy(host);
  const projects = reachableProjects(policy, sourcePath, known);
  const canonical = host.canonical?.bind(host);
  if (!canonical) return projects;
  const source = await canonical(sourcePath);
  const checked = await Promise.all(projects.map(async (project) => {
    const real = project.path === sourcePath ? source : await canonical(project.path);
    if (operatorReach(policy, source, real)) return [];
    return [{ ...project, client: project.client || operatorProject(policy, real).client }];
  }));
  return checked.flat();
}

/** A new or explicitly chosen checkout still receives the source's prompt. */
export async function clientProject(
  host: AgentAppHost,
  policy: OperatorPolicy,
  cwd: string,
  checkout?: string,
  sourceCheckout?: string,
): Promise<boolean> {
  const canonical = host.canonical?.bind(host) ?? (async (path: string) => path);
  if (checkout && sourceCheckout && checkout !== sourceCheckout) {
    if (await operatorProjectClient(policy, cwd, canonical, sourceCheckout)) return true;
  }
  return operatorProjectClient(policy, cwd, canonical, checkout ?? sourceCheckout);
}

/** The wall between two paths, checked as given and as they are on disk. */
export async function reachDenial(
  host: AgentAppHost,
  sourcePath: string,
  targetPath: string,
  fromClient = false,
): Promise<OperatorDenial | null> {
  const policy = await operatorPolicy(host);
  const given = operatorReach(policy, sourcePath, targetPath, fromClient);
  if (given || !host.canonical) return given;
  const [source, target] = await Promise.all([
    host.canonical(sourcePath),
    host.canonical(targetPath),
  ]);
  return operatorReach(policy, source, target, fromClient);
}

/**
 * A normal session's app access follows its own project's Operator switch,
 * read fresh on every call: switching it off mid-turn stops the next call,
 * and a policy that cannot be read blocks the call instead of opening it.
 */
async function requireOperatorOn(
  source: Session,
  host: AgentAppHost,
): Promise<void> {
  if (!host.policy || !normalSession(source, host)) return;
  const policy = await host.policy();
  const paths = [source.cwd];
  if (host.canonical) paths.push(await host.canonical(source.cwd));
  for (const path of paths) {
    const project = operatorProject(policy, path);
    if (!project.operator)
      throw new Error(`Operator is off in ${project.name}.`);
  }
}

/** One policy read per request, however many checks it runs. */
function withRequestPolicy(host: AgentAppHost): AgentAppHost {
  const load = host.policy;
  if (!load) return host;
  const canonical = host.canonical?.bind(host);
  let pending: Promise<OperatorPolicy> | undefined;
  const scoped: AgentAppHost = Object.create(host);
  scoped.policy = () =>
    (pending ??= load
      .call(host)
      .then((policy) =>
        canonical ? withCanonicalPaths(policy, canonical) : policy,
      ));
  return scoped;
}

/** A Mono's chat lives outside its projects; project access follows its roster. */
export function canAccessAgentAppProject(
  source: Session,
  cwd: string,
  monoProjects?: readonly string[],
): boolean {
  return (monoProjects ?? [source.cwd]).some(
    (project) => pathKey(project) === pathKey(cwd),
  );
}

async function projectSession(
  source: Session,
  id: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
  ownOnlyAction?: string,
): Promise<Session> {
  const cwd = await requireProject(source, input, host, ownOnlyAction);
  const normal = normalSession(source, host);
  const byIdOnly = normal && input.project === undefined && !ownOnlyAction;
  let scope = cwd;
  if (byIdOnly) {
    // An id alone may point into another project: find it, then check the
    // wall. Walled targets read as missing, so their existence stays hidden.
    const found = await host.session(id);
    if (!found) throw new Error("Session was not found");
    if (pathKey(found.cwd) !== pathKey(source.cwd)) {
      const denial = await reachDenial(host, source.cwd, found.cwd);
      if (denial) {
        throw new Error(
          denial.code === "target-client" || denial.code === "target-off"
            ? "Session was not found"
            : denial.message,
        );
      }
      scope = found.cwd;
    }
  }
  const missing = byIdOnly
    ? "Session was not found"
    : "Session was not found in this project";
  if (!(await host.sessions(scope)).some((session) => session.id === id))
    throw new Error(missing);
  const target = await host.session(id);
  if (!target || pathKey(target.cwd) !== pathKey(scope)) throw new Error(missing);
  // An outside agent sees only plain project sessions.
  if (isMcpSource(source.id) && hiddenAcrossProjects(target, host))
    throw new Error(missing);
  // Monos, habit runs, inbox asks and leads stay out of reach from another
  // project, whether the caller named the project or not.
  if (
    normal &&
    pathKey(scope) !== pathKey(source.cwd) &&
    hiddenAcrossProjects(target, host)
  )
    throw new Error(missing);
  return target;
}

/** Two short body paragraphs, with a hard cap independent of Markdown length. */
export function notePreview(body: string): string {
  return body
    .trim()
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 2)
    .join("\n\n")
    .slice(0, 400);
}

/**
 * Puts a session a Mono started into the sidebar folder named after it,
 * making that folder in its color the first time.
 */
function fileInMonoFolder(
  cwd: string,
  sessionId: string,
  folder: { name: string; color: string },
): void {
  const folders = loadSessionFolders(cwd);
  const own = folders.find((entry) => entry.name === folder.name);
  if (own) {
    saveSessionFolders(cwd, addSessionToFolder(folders, own.id, sessionId));
    return;
  }
  const created = createFolderWithSessions(folders, [sessionId], folder.name);
  saveSessionFolders(
    cwd,
    setFolderCustomColor(created.folders, created.id, folder.color),
  );
}

/** Slot 8b: the worker for a builder role in `cwd`, or a clear error. */
async function pickLaunchRole(
  host: AgentAppHost,
  cwd: string,
  role: WorkerRole,
  source: Session,
  checkout?: string,
  account?: string,
): Promise<{ harness: HarnessId; model: string; note?: string }> {
  const policy = await operatorPolicy(host);
  await host.loadModelCatalogs?.(policy, cwd).catch(() => undefined);
  const installed = everyHarness().filter(isHarnessAvailable).map((harness) => ({
    harness,
    models: modelsFor(harness).map(({ id }) => ({ id })),
  }));
  const client = !!host.clientOnlyReason || await clientProject(host, policy, cwd, checkout, source.worktreeCwd);
  const usage = host.modelUsage?.(cwd);
  const live = usage ? undefined : windowRouting(
    cwd, Date.now(), policy.routing ?? DEFAULT_ROUTING, host.quotaUntil?.bind(host), { account, source },
  );
  const roles = buildRunModelRoles(
    policy,
    cwd,
    client,
    installed,
    usage?.quotaUntil ?? live?.quotaUntil,
    usage?.routing ?? live,
  );
  const result = pickForRole(roles.list(role), roles.availability);
  const { pick } = result;
  const note = rolePickNote(result);
  if (!pick) {
    throw new Error(
      host.clientOnlyReason ??
        `No model in the ${role} list can run in ${projectName(cwd)}${note ? ` (${note})` : ""}; change Settings → Models and roles, or pass harness and model`,
    );
  }
  return { harness: pick.harness, model: pick.model, ...(note ? { note } : {}) };
}

async function startLaunch(
  source: Session,
  input: Record<string, unknown>,
  host: AgentAppHost,
  suggestion = false,
): Promise<QuickLaunch> {
  const cwd = suggestion && isCoach(source, host)
    ? await coachSuggestionProject(
        host,
        optionalString(input.project, "project", 4096) ?? await requireProject(source, input, host),
        source.worktreeCwd,
      )
    : await requireProject(source, input, host);
  const prompt = agentPrompt(input.prompt);
  const draft = input.draft ?? false;
  if (typeof draft !== "boolean") throw new Error("draft must be a boolean");
  const workspaceMode = input.workspaceMode ?? "current";
  if (workspaceMode !== "current" && workspaceMode !== "worktree")
    throw new Error("workspaceMode must be current or worktree");
  const worktreeCwd = optionalString(input.worktreeCwd, "worktreeCwd");
  if (worktreeCwd && workspaceMode !== "current")
    throw new Error("worktreeCwd requires workspaceMode current");
  const currentWorktree = workspaceMode === "current"
    ? worktreeCwd || (pathKey(cwd) === pathKey(source.cwd) ? source.worktreeCwd : undefined)
    : undefined;
  const requestedRole = optionalString(input.role, "role", 16);
  if (
    requestedRole !== undefined &&
    requestedRole !== "lead" &&
    requestedRole !== "worker" &&
    !WORKER_ROLES.includes(requestedRole as WorkerRole)
  ) {
    throw new Error(
      `role must be lead or worker, or a builder role: ${WORKER_ROLES.join(", ")}`,
    );
  }
  // Slot 8b: a builder role with no harness and model takes its worker from
  // Settings → Models and roles, skipping what cannot run here.
  const requestedAccount = optionalString(input.account, "account", 128);
  const rolePick =
    requestedRole !== undefined &&
    WORKER_ROLES.includes(requestedRole as WorkerRole) &&
    input.harness === undefined &&
    input.model === undefined
      ? await pickLaunchRole(host, cwd, requestedRole as WorkerRole, source, currentWorktree, requestedAccount)
      : undefined;
  const harness = rolePick?.harness ?? input.harness ?? source.harness;
  if (!isKnownHarness(harness))
    throw new Error("Unknown harness; run models.list for available providers");
  const chosenHarness = harness as HarnessId;
  if (host.clientOnlyReason && !CLIENT_HARNESSES.includes(chosenHarness)) {
    throw new Error(host.clientOnlyReason);
  }
  if (!isHarnessAvailable(chosenHarness))
    throw new Error(`${chosenHarness} is not available in Clupiler`);
  // A client project's work stays with the agents allowed there.
  if (
    !CLIENT_HARNESSES.includes(chosenHarness) &&
    (await clientProject(host, await operatorPolicy(host), cwd, currentWorktree, source.worktreeCwd))
  )
    throw new Error(
      `${projectName(cwd)} is a client project; start a ${clientHarnessNames("or", (id) => id)} session there`,
    );
  const requestedModel = rolePick?.model ?? optionalString(input.model, "model");
  const model = requestedModel
    ? modelsFor(chosenHarness).find((entry) => entry.id === requestedModel)
    : resolveModel(
        chosenHarness,
        chosenHarness === source.harness
          ? source.model
          : preferredModelId(chosenHarness),
      );
  if (!model || model.harness !== chosenHarness)
    throw new Error("Unknown model; run models.list for exact model IDs");
  if (needsModelPick(chosenHarness, model.id))
    throw new Error("The user hasn't picked an OpenCode model that is still offered; ask which one to use, then pass it as model");
  const rawSettings = input.modelSettings;
  if (
    rawSettings !== undefined &&
    (!rawSettings ||
      typeof rawSettings !== "object" ||
      Array.isArray(rawSettings))
  )
    throw new Error(
      "modelSettings must be an object of setting IDs and values",
    );
  const requestedSettings = {
    ...((rawSettings ?? {}) as Record<string, unknown>),
  };
  if (input.effort !== undefined) {
    const effort = modelEffortSetting(model);
    if (!effort)
      throw new Error(`${model.id} does not expose an effort setting`);
    requestedSettings[effort.id] = requiredString(input.effort, "effort", 128);
  }
  for (const [key, value] of Object.entries(requestedSettings)) {
    const setting = model.settings?.find((entry) => entry.id === key);
    if (
      !setting ||
      typeof value !== "string" ||
      !setting.options.some((option) => option.value === value)
    )
      throw new Error(
        `Invalid model setting ${key}; run models.list for allowed values`,
      );
  }
  // A Mono or habit run on full access has its own check on commands that
  // cannot be undone. A session it starts has none, so it runs at Auto.
  const guardedSource =
    dangerGuarded(source.id) && source.runtimeMode === "full-access";
  const askedMode = input.runtimeMode ?? source.runtimeMode;
  const runtimeMode =
    guardedSource && askedMode === "full-access" ? "auto" : askedMode;
  if (!RUNTIME_MODES.includes(runtimeMode as Session["runtimeMode"]))
    throw new Error(`runtimeMode must be one of: ${RUNTIME_MODES.join(", ")}`);
  const limits = requireDelegationMode(
    source,
    { runtimeMode: runtimeMode as Session["runtimeMode"], harness: chosenHarness },
    !!host.isHabitRun?.(source.id),
  );
  // The account side only knows lead and worker; a builder role is a worker.
  const accountRole: AccountRole | undefined =
    requestedRole === "lead" ? "lead" : requestedRole === undefined ? undefined : "worker";
  const accountProvider = supportsProviderAccounts(chosenHarness)
    ? chosenHarness
    : undefined;
  const unfit = requestedRole === "lead" ? leadError(chosenHarness) : null;
  if (unfit) {
    throw new Error(unfit);
  }
  // A worker takes whatever login its agent has. Only a lead and a named login need more than one.
  if (!accountProvider && (requestedAccount !== undefined || requestedRole === "lead")) {
    throw new Error(`${chosenHarness} does not support provider accounts`);
  }
  const resolvedAccount = accountProvider
    ? resolveRequestedAccount({
        provider: accountProvider,
        requested: requestedAccount,
        role: accountRole ?? "worker",
        sourceAccountId:
          source.harness === accountProvider
            ? (source.providerAccountId ?? selectedProviderAccountId(accountProvider, cwd))
            : selectedProviderAccountId(accountProvider, cwd),
        cwd,
      })
    : null;
  const brief = input.brief === undefined ? undefined : parseBrief(input.brief);
  // A regular session's launches report back to it when their turn ends;
  // a Mono has its own completion notices.
  const startedBy = normalSession(source, host) ? source.id : undefined;
  const reveal = input.reveal ?? false;
  if (typeof reveal !== "boolean") throw new Error("reveal must be a boolean");
  const worktreeBase = optionalString(input.worktreeBase, "worktreeBase");
  if (worktreeBase && workspaceMode !== "worktree")
    throw new Error("worktreeBase requires workspaceMode worktree");
  // A title names a draft before its first turn (New Project's "0.1 Repo setup").
  const title = optionalString(input.title, "title", 200);
  const startingMono = host.monoOf?.(source.id);
  const patch = {
    ...(resolvedAccount
      ? {
          providerAccountId: resolvedAccount.id,
          ...(resolvedAccount.pick ? { accountPick: resolvedAccount.pick } : {}),
        }
      : {}),
    ...(startedBy ? { startedBy } : {}),
    ...(limits ? { habitDelegation: limits } : {}),
    ...(title ? { title } : {}),
    ...(brief ? { brief } : {}),
    ...(requestedRole === "lead" ? { lead: { since: Date.now() } } : {}),
    ...(rolePick?.note ? { rolePickNote: rolePick.note } : {}),
  };
  return {
    cwd,
    prompt: brief ? briefText(brief, prompt) : prompt,
    // Only a Mono's own preference hides what it starts. A regular session
    // has no Mono, and its launches belong in the sidebar.
    ...(startingMono && startingMono.showStartedSessionsInSidebar !== true
      ? { sidebarHidden: true }
      : {}),
    ...(draft ? { draft: true } : {}),
    harness: chosenHarness,
    model: model.id,
    modelSettings: mergeModelSettings(model, {
      ...(chosenHarness === source.harness && model.id === source.model
        ? source.modelSettings
        : {}),
      ...(requestedSettings as Record<string, string>),
    }),
    runtimeMode: runtimeMode as Session["runtimeMode"],
    // A Mono delegates work without navigating the user out of their chat.
    reveal: host.isMono(source.id) ? false : reveal,
    workspaceMode,
    ...(currentWorktree ? { worktreeCwd: currentWorktree } : {}),
    ...(worktreeBase ? { worktreeBase } : {}),
    ...(Object.keys(patch).length ? { sessionPatch: patch } : {}),
  };
}

function memoryPath(topic: unknown): AgentFilePath {
  return topic === undefined
    ? "MEMORY.md"
    : `memory/${topicName(requiredString(topic, "topic", 80))}.md`;
}

async function handleSoul(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  const monoId = host.isMono(source.id)
    ? host.monoOf?.(source.id)?.id
    : undefined;
  if (!monoId)
    throw new Error("Only a Mono's own conversation can manage its soul");
  if (action === "soul.read") {
    const files = await host.agentFiles(monoId);
    return { file: "SOUL.md", text: files.soul, hash: files.soulHash };
  }
  if (typeof input.text !== "string" || input.text.length > 240_000)
    throw new Error("text must be a string under 240000 characters");
  const expectedHash = requiredString(input.expectedHash, "expectedHash", 128);
  try {
    const hash = await host.writeAgentFile(
      monoId,
      "SOUL.md",
      input.text,
      expectedHash,
    );
    return { file: "SOUL.md", updated: true, hash };
  } catch (error) {
    if (error instanceof MonoFileConflict)
      throw new Error(
        "SOUL.md changed since you read it. Run soul.read and reapply the user's requested changes to the current text before calling soul.update again.",
      );
    throw error;
  }
}

/**
 * Read, change and write one memory file over the version it read, again
 * from the top when the user saved the same file in between.
 */
async function editAgentFile<T>(
  host: AgentAppHost,
  monoId: string,
  path: AgentFilePath,
  edit: (text: string) => { text: string; result: T },
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const current = await host.readAgentFile(monoId, path);
    const fallback =
      current.text == null && path !== "MEMORY.md"
        ? `# ${path.slice("memory/".length, -".md".length)}\n\n`
        : "";
    const next = edit(current.text ?? fallback);
    try {
      if (next.text !== (current.text ?? ""))
        await host.writeAgentFile(monoId, path, next.text, current.hash);
      return next.result;
    } catch (error) {
      if (!(error instanceof MonoFileConflict) || attempt >= 2)
        throw error;
    }
  }
}

/**
 * Keeps MEMORY.md within what loads. The archive is written first, so a line
 * is never out of one file without already being in the other. If the user
 * saved MEMORY.md in between, the trim waits for the next write.
 */
async function keepMemoryInBudget(
  host: AgentAppHost,
  monoId: string,
  keep: string,
  date: string,
): Promise<string[]> {
  const memory = await host.readAgentFile(monoId, "MEMORY.md");
  const fitted = fitMemoryBudget(memory.text ?? "", keep, date);
  if (!fitted.moved.length) return [];
  await editAgentFile(host, monoId, "memory/archive.md", (archive) => ({
    text: archiveMemoryEntries(archive, fitted.moved, date),
    result: undefined,
  }));
  try {
    await host.writeAgentFile(monoId, "MEMORY.md", fitted.text, memory.hash);
  } catch (error) {
    if (!(error instanceof MonoFileConflict)) throw error;
    return [];
  }
  return fitted.moved;
}

async function handleMemory(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  const monoId = host.monoOf?.(source.id)?.id;
  if (!monoId) throw new Error("Memory belongs to the Mono's conversation");
  const path = memoryPath(input.topic);
  const date = memoryDate(host.now?.() ?? new Date());
  const until = optionalString(input.until, "until", 10);
  const report = async (result: Record<string, unknown>, keep?: string) => {
    const moved =
      path === "MEMORY.md" && keep
        ? await keepMemoryInBudget(host, monoId, keep, date)
        : [];
    return {
      file: path,
      ...result,
      ...(moved.length
        ? { movedToArchive: moved.length, moved: moved.slice(0, 5) }
        : {}),
    };
  };
  switch (action) {
    case "memory.search": {
      const query =
        input.query === undefined
          ? ""
          : requiredString(input.query, "query", 500);
      const since =
        input.since === undefined
          ? undefined
          : sinceDate(
              requiredString(input.since, "since", 20),
              host.now?.() ?? new Date(),
            );
      const files = await host.agentFiles(monoId);
      const paths: AgentFilePath[] = [
        "MEMORY.md",
        ...files.topics.map((topic) => `memory/${topic}.md` as const),
        "memory/archive.md",
      ];
      const texts = await Promise.all(
        paths.map(async (file) => ({
          file,
          text:
            file === "MEMORY.md"
              ? files.memory
              : ((await host.readAgentFile(monoId, file)).text ?? ""),
        })),
      );
      const hits = searchMemory(texts, query, { since });
      return hits.length
        ? { hits }
        : { hits, note: "Nothing in memory matches. It may never have been saved." };
    }
    case "memory.read": {
      if (path !== "MEMORY.md") {
        const topic = await host.readAgentFile(monoId, path);
        if (topic.text == null) throw new Error("No such memory topic");
        return { file: path, text: topic.text };
      }
      const files = await host.agentFiles(monoId);
      const budget = memoryWithinBudget(files.memory);
      return {
        file: path,
        text: files.memory,
        lines: budget.lines,
        notLoaded: budget.droppedLines,
        topics: files.topics,
      };
    }
    case "memory.add": {
      const entry = memoryEntry(requiredString(input.fact, "fact"), date, until);
      const added = await editAgentFile(host, monoId, path, (text) => {
        const next = addMemoryEntry(text, entry);
        return { text: next.text, result: next.added };
      });
      return added
        ? report({ added: entry }, entry)
        : { file: path, alreadyRemembered: true };
    }
    case "memory.replace": {
      const find = requiredString(input.find, "find", 2000);
      const entry = memoryEntry(requiredString(input.fact, "fact"), date, until);
      await editAgentFile(host, monoId, path, (text) => ({
        text: supersedeMemoryEntry(text, find, entry, date),
        result: undefined,
      }));
      return report({ superseded: find, added: entry }, entry);
    }
    case "memory.remove": {
      const find = requiredString(input.find, "find", 2000);
      const removed = await editAgentFile(host, monoId, path, (text) => {
        const next = removeMemoryEntry(text, find);
        return { text: next.text, result: next.removed };
      });
      return { file: path, removed };
    }
  }
  throw new Error(`Unknown app action: ${action}`);
}

export function habitView(habit: Habit, monoId: string) {
  return {
    ...habitSummary(habit),
    nextRun: habit.enabled ? new Date(habit.nextRunAt).toLocaleString() : null,
    ...(habitRunningSince(habit.id, monoId) != null ? { running: true } : {}),
    ...(habit.lastRunAt
      ? {
          lastRun: new Date(habit.lastRunAt).toLocaleString(),
          lastOutcome: habit.lastOutcome,
          ...(habit.lastError ? { lastError: habit.lastError } : {}),
        }
      : {}),
  };
}

async function handleHabits(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  const habits = host.habits;
  // A habit's own run cannot schedule more runs.
  const monoId = host.isMono(source.id)
    ? host.monoOf?.(source.id)?.id
    : undefined;
  if (!habits || !monoId)
    throw new Error("Only a Mono's own conversation can manage its habits");
  const now = host.now?.() ?? new Date();
  const find = (list: Habit[]) => {
    const id = requiredString(input.id, "id", 128);
    const habit = list.find((entry) => entry.id === id);
    if (!habit) throw new Error("No habit with that id; run habits.list");
    return habit;
  };
  switch (action) {
    case "habits.list":
      return { habits: (await habits.load(monoId)).map((habit) => habitView(habit, monoId)) };
    case "habits.add": {
      const name = requiredString(input.name, "name", 80);
      const instructions = requiredString(input.instructions, "instructions", 4_000);
      const schedule = habitSchedule(input.schedule);
      const habit = await habits.update(monoId, (list) => {
        if (list.length >= HABITS_MAX)
          throw new Error(`A Mono can have at most ${HABITS_MAX} habits`);
        const created = {
          ...newHabit({ name, instructions, schedule }, now.getTime()),
          runtimeMode: habitRuntimeMode(source.runtimeMode),
        };
        return { habits: [...list, created], result: created };
      });
      return { habit: habitView(habit, monoId) };
    }
    case "habits.update": {
      const patch = {
        ...(input.name === undefined
          ? {}
          : { name: requiredString(input.name, "name", 80) }),
        ...(input.instructions === undefined
          ? {}
          : {
              instructions: requiredString(
                input.instructions,
                "instructions",
                4_000,
              ),
            }),
        ...(input.schedule === undefined
          ? {}
          : { schedule: habitSchedule(input.schedule) }),
      };
      if (input.enabled !== undefined && typeof input.enabled !== "boolean")
        throw new Error("enabled must be true or false");
      const habit = await habits.update(monoId, (list) => {
        const current = find(list);
        const next: Habit = {
          ...current,
          ...patch,
          runtimeMode: habitRuntimeMode(source.runtimeMode, current),
          ...(input.enabled === undefined
            ? {}
            : { enabled: input.enabled as boolean }),
        };
        // A new schedule, or turning it back on, counts from now.
        if (patch.schedule || (next.enabled && !current.enabled))
          next.nextRunAt = nextHabitRunAt(next.schedule, now.getTime());
        return {
          habits: list.map((entry) => (entry.id === next.id ? next : entry)),
          result: next,
        };
      });
      return { habit: habitView(habit, monoId) };
    }
    case "habits.run": {
      const running = habitRunningSince(requiredString(input.id, "id", 128), monoId);
      if (running != null)
        throw new Error(
          `That habit is already running (started ${new Date(running).toLocaleTimeString()}); its result will be posted here when it ends`,
        );
      const habit = await habits.update(monoId, (list) => {
        const current = find(list);
        const next = {
          ...current,
          runtimeMode: habitRuntimeMode(source.runtimeMode, current),
          runRequested: true,
        };
        return {
          habits: list.map((entry) => (entry.id === next.id ? next : entry)),
          result: next,
        };
      });
      checkHabitsNow();
      return {
        habit: habitView(habit, monoId),
        note: "It starts now, on its own. Whatever it finds is posted to this chat, or nothing if there is nothing to say.",
      };
    }
    case "habits.remove": {
      const removed = await removeHabit(monoId, requiredString(input.id, "id", 128), habits.update);
      return { removed: removed.name };
    }
  }
  throw new Error(`Unknown app action: ${action}`);
}

function artifactKind(value: unknown): ArtifactKind {
  if (value === undefined) return "document";
  if (ARTIFACT_KINDS.includes(value as ArtifactKind))
    return value as ArtifactKind;
  throw new Error('Unsupported artifact kind; use "document" or "html"');
}

async function handleArtifacts(
  source: Session,
  requestId: string,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  if (!(host.isMono(source.id) || host.isHabitRun?.(source.id)))
    throw new Error("Only a Mono can create or read artifacts");
  if (!host.artifact) throw new Error("Artifacts are unavailable");
  if (action === "artifacts.list") {
    if (!host.artifacts) throw new Error("Artifacts are unavailable");
    const kind =
      input.kind === undefined ? undefined : artifactKind(input.kind);
    const limit = input.limit ?? 30;
    const offset = input.offset ?? 0;
    if (
      !Number.isInteger(limit) ||
      (limit as number) < 1 ||
      (limit as number) > 100
    )
      throw new Error("limit must be an integer from 1 to 100");
    if (!Number.isInteger(offset) || (offset as number) < 0)
      throw new Error("offset must be a non-negative integer");
    const artifacts = (await host.artifacts()).filter(
      (artifact) => kind === undefined || artifact.kind === kind,
    );
    return {
      total: artifacts.length,
      offset,
      artifacts: artifacts
        .slice(offset as number, (offset as number) + (limit as number))
        .map(({ id, kind, title, updatedAt }) => ({
          id,
          kind,
          title,
          updatedAt,
        })),
    };
  }
  if (action === "artifacts.read") {
    const artifact = await host.artifact(requiredString(input.id, "id", 256));
    if (!artifact) throw new Error("Artifact was not found");
    return artifact;
  }
  if (!host.saveArtifact || !host.postArtifact)
    throw new Error("Artifacts are unavailable");
  const kind = artifactKind(input.kind);
  const id = optionalString(input.id, "id", 256);
  if (id && !/^[A-Za-z0-9_-]+$/.test(id))
    throw new Error("Invalid artifact ID");
  const title =
    input.title === undefined
      ? undefined
      : requiredString(input.title, "title", 200);
  const body = input.body === undefined ? undefined : noteBody(input.body);
  const summary =
    input.summary === undefined
      ? undefined
      : requiredString(input.summary, "summary", 280);
  let artifact: Artifact;
  if (id) {
    if (title === undefined && body === undefined)
      throw new Error("Supply title or body to update an artifact");
    const current = await host.artifact(id);
    if (!current) throw new Error("Artifact was not found");
    if (current.kind !== kind)
      throw new Error("An artifact's kind cannot be changed");
    artifact = await host.saveArtifact({
      id,
      kind,
      title: title ?? current.title,
      body: body ?? current.body,
    });
  } else {
    if (body === undefined)
      throw new Error("body is required to create an artifact");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
      throw new Error("Invalid request ID");
    const createdId = `artifact-${source.id}-${requestId}`;
    const existing = await host.artifact(createdId);
    if (
      existing &&
      (existing.kind !== kind ||
        existing.title !== (title ?? noteTitle(body)) ||
        existing.body !== body)
    )
      throw new Error("Request ID was already used for another artifact");
    artifact =
      existing ??
      (await host.saveArtifact({
        id: createdId,
        kind,
        title: title ?? noteTitle(body),
        body,
        sourceSessionId: source.id,
        ...(looksLikeProject(source.cwd) ? { sourceCwd: source.cwd } : {}),
      }));
  }
  const card: ArtifactCard = {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    ...(summary ? { summary } : {}),
  };
  await host.postArtifact(source.id, card);
  return { ...card, saved: true, attached: true };
}

function progressMinutes(ms: number): number {
  return Math.round((ms / 60_000) * 10) / 10;
}

function modelRunOp(input: Record<string, unknown>): ModelRunOp {
  const { action, task, ttlSec } = input;
  if (action !== "start" && action !== "end")
    throw new Error("action must be start or end");
  const id = requiredString(input.id, "id", 128);
  const route = optionalString(input.route, "route", 120);
  if (task !== undefined && task !== "review" && task !== "build" && task !== "ask")
    throw new Error("task must be review, build or ask");
  if (ttlSec !== undefined && (
    typeof ttlSec !== "number" || !Number.isFinite(ttlSec) || ttlSec < 30 || ttlSec > 14_400
  ))
    throw new Error("ttlSec must be a number from 30 to 14400");
  if (action === "end") return { action, id };
  if (!route) throw new Error("route is required for start");
  return { action, id, route, task, ttlSec };
}

function windowCatalog(cwd: string, routing: MeterRouting) {
  return everyHarness().map((id) => {
    const accounts = supportsProviderAccounts(id)
      ? accountCandidates(id, routing.now, cwd, routing.settings).map((candidate) => {
          return {
            id: candidate.id, label: candidate.label, isDefault: candidate.id === DEFAULT_PROVIDER_ACCOUNT_ID,
            ...(candidate.plan ? { plan: candidate.plan } : {}),
            ...(candidate.headroom !== null ? { headroom: candidate.headroom } : {}),
          };
        })
      : undefined;
    return {
      id, available: isHarnessAvailable(id), accounts,
      models: modelsFor(id).map((model) => ({
        id: model.id, name: model.name, settings: model.settings ?? [],
      })),
    };
  });
}

function listRouting(
  catalog: ReturnType<NonNullable<AgentAppHost["modelCatalog"]>>, routing: MeterRouting, background: boolean,
) {
  const { stateOf, meters, now, settings } = routing;
  // An old or missing snapshot says nothing, and neither does a window that has not checked yet:
  // leave the list out, never report "no issues".
  const health = background || !lastHealthCheck() ? routing.health : snapshotHealth(currentHealth());
  const notes: string[] = [];
  const harnesses = catalog.map(({ accounts, ...harness }) => {
    const { id } = harness;
    const state = stateOf(id);
    const note = state.burn ? firstText(id, state, now) : state.reserve
      ? `${harnessTitle(id)} kept in reserve (${Math.round(100 - state.left!)}% used, keeps ${state.keep}%)`
      : undefined;
    if (note) notes.push(note);
    return {
      ...harness,
      routing: state.unknown ? { state: "unknown" } : {
        state: state.burn ? "burn" : state.reserve ? "reserve" : "normal",
        left: state.left, resetsAt: state.resetsAt, pace: state.pace, note,
      },
      ...(accounts ? { accounts: accounts.map((account) => {
        const saved = routing.signIns?.find((row) => row.harness === id && row.accountId === account.id);
        const signInEndsAt = saved?.signInEndsAt;
        const login = background ? {
          signIn: signInEndsAt != null && signInEndsAt <= now ? "out" : saved?.signIn ?? "unknown",
          ...(signInEndsAt != null ? { signInEndsAt } : {}),
        } : accountSignIn(id, account.id, now);
        const reading = meters[id]?.find((m) => m.id === account.id);
        const usage = meterState(reading, settings.reserve[id]?.keep, settings, now);
        const info = { ...account, label: publicAccountLabel(account.label), ...login };
        if (usage.unknown) return info;
        const reset = reading?.resetsAt;
        return { ...info, burn: usage.burn, ...(reset != null && reset > now ? { resetsAt: reset } : {}) };
      }) } : {}),
    };
  });
  return { harnesses, ...(health ? { health } : {}), routing: { settings, notes } };
}

// A Learn read runs again too: the project may now be a client's.
const FRESH_READS = new Set([
  "learn.status", "learn.pack.read", "bugs.list",
  "runpod.guide", "runpod.status", "runpod.gpus", "runpod.bill", "runpod.image.result",
]);

/** A repeated request gets today's answer, not the one saved for its request ID. */
export const isFreshRead = (action: string, habitRun: boolean) =>
  FRESH_READS.has(action) || (habitRun && action === "projects.look");

/** Rust rejects with a sentence. Keep that sentence, with nothing added. */
function watchRejection(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : String(error));
}

export async function handleAgentApp(
  source: Session,
  requestId: string,
  action: string,
  input: Record<string, unknown>,
  appHost: AgentAppHost,
): Promise<unknown> {
  fields(action, input);
  const host = withRequestPolicy(appHost);
  if (isChatAction(action)) return handleAgentAppChats(source, action, input, host);
  // A process may report its own session's status after its turn ends.
  // Watching a pull request only changes the calling chat.
  if (
    action !== "runs.report" &&
    action !== "prs.watch" &&
    action !== "prs.unwatch"
  ) {
    await requireOperatorOn(source, host);
  }
  if (action.startsWith("learn.")) {
    if (await clientProject(host, await operatorPolicy(host), source.cwd, source.worktreeCwd))
      throw new Error("Learn is unavailable in a client project.");
    // The app listener keeps a receipt per source and request ID for retries.
    if (action === "learn.roadmap.save" && !/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
      throw new Error("Invalid request ID");
    const { handleLearnAction, appLearnDeps } = await import("../../learning/model/learnAgent");
    return handleLearnAction(action, input, appLearnDeps);
  }
  if (action.startsWith("runpod.")) {
    if (host.clientOnlyReason || await clientProject(host, await operatorPolicy(host), source.cwd, source.worktreeCwd))
      throw new Error("Runpod is unavailable in a client project.");
    const { handleRunpodAction, appRunpodDeps } = await import("../../runpod/model/runpodAgent");
    const chat = isMcpSource(source.id) ? undefined : source.id;
    if (isPictureAction(action)) {
      const root = source.worktreeRemoved ? undefined : sessionWorkCwd(source);
      return handleRunpodAction(action, input, appRunpodDeps, chat, root);
    }
    return handleRunpodAction(action, input, appRunpodDeps, chat);
  }
  if (action === "monos.list" || action === "monos.configure") {
    if (!normalSession(source, host) || hiddenAcrossProjects(source, host)) {
      throw new Error(`${action} is only for ordinary project sessions`);
    }
    const client =
      action === "monos.configure" &&
      (await clientProject(
        host,
        await operatorPolicy(host),
        source.cwd,
        source.worktreeCwd,
      ));
    return handleAgentMonos(source, action, input, host, client);
  }
  if (isStarterAppAction(action))
    return handleAgentAppStarters(source, action, input, host);
  if (action.startsWith("bugs."))
    return handleAgentBugs(source, requestId, action, input, host);
  if (action.startsWith("artifacts."))
    return handleArtifacts(source, requestId, action, input, host);
  if (action.startsWith("soul."))
    return handleSoul(source, action, input, host);
  if (action.startsWith("memory."))
    return handleMemory(source, action, input, host);
  if (action.startsWith("habits."))
    return handleHabits(source, action, input, host);
  if (action === "chat.card") {
    if (
      !host.postCard ||
      !(host.isMono(source.id) || host.isHabitRun?.(source.id))
    )
      throw new Error("Only a Mono can put cards in its chat");
    const card = parseCard(input);
    host.postCard(source.id, card);
    return {
      posted: card.type,
      note: host.isMono(source.id)
        ? "It shows in the chat where you are in your reply."
        : "It goes out with your report, after its text; if you stay quiet, it is dropped.",
    };
  }
  switch (action) {
    case "models.list": {
      const routing = host.modelUsage?.(source.cwd).routing ??
        // Scored on the asking session's login, like the pick `sessions.start` makes next.
        windowRouting(
          source.cwd, Date.now(), (await operatorPolicy(host)).routing ?? DEFAULT_ROUTING, undefined, { source },
        );
      const catalog = host.modelCatalog?.() ?? windowCatalog(source.cwd, routing);
      const limits = habitDelegation(source, !!host.isHabitRun?.(source.id));
      const modes = limits
        ? RUNTIME_MODES.slice(0, RUNTIME_MODES.indexOf(limits.runtimeMode) + 1)
        : RUNTIME_MODES;
      return {
        runtimeModes: modes.map((id) => ({
          id,
          label: RUNTIME_MODE_LABEL[id],
          description: RUNTIME_MODE_HINT[id],
        })),
        ...listRouting(catalog, routing, !!host.modelUsage),
      };
    }
    case "sessions.list": {
      const cwd = await requireProject(source, input, host);
      if (input.workingOnly !== undefined && typeof input.workingOnly !== "boolean")
        throw new Error("workingOnly must be a boolean");
      const listed = (await host.sessions(cwd))
        .map((session) => ({
          ...session,
          working: session.busy || !!session.working,
          ...(session.id === source.id ? { self: true } : {}),
        }))
        .filter((session) => !input.workingOnly || session.working);
      if (isMcpSource(source.id))
        return {
          cwd,
          sessions: listed.filter(
            (session) => !hiddenAcrossProjects(session, host),
          ),
        };
      if (!normalSession(source, host)) return { cwd, sessions: listed };
      const sessions =
        pathKey(cwd) === pathKey(source.cwd)
          ? listed
          : listed.filter((session) => !hiddenAcrossProjects(session, host));
      const projects = (await reachableAppProjects(
        host,
        source.cwd,
        await (host.projects?.() ?? []),
      )).map(({ name, path, client }) => ({ name, path, client }));
      return { cwd, sessions, projects };
    }
    case "sessions.read": {
      const id = requiredString(input.sessionId, "sessionId", 256);
      const target = id === source.id && host.isMono?.(id)
        ? source : await projectSession(source, id, input, host);
      const options = {
        before: optionalString(input.before, "before", 256),
        limit: input.limit as number | undefined,
        maxChars: input.maxChars as number | undefined,
      };
      return host.readConversation ? host.readConversation(target, options) : sessionConversationPage(target, options);
    }
    case "sessions.send": {
      const id = requiredString(input.sessionId, "sessionId", 256);
      const prompt = agentPrompt(input.prompt);
      const notifyMonoId = completionRecipient(source, input, host);
      if (id === source.id)
        throw new Error(
          "Use the current conversation to continue this session",
        );
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
        throw new Error("Invalid request ID");
      const sendTarget = await projectSession(source, id, input, host);
      const limits = requireDelegationMode(
        source,
        sendTarget,
        !!host.isHabitRun?.(source.id),
      );
      if (limits && host.isMono(id) && sendTarget.queuedMessages?.length)
        throw new Error("Wait for the Mono's queue to clear before delegating a habit turn");
      const parties = {
        from: { sessionId: source.id, name: source.title, cwd: source.cwd },
        to: { sessionId: id, name: sendTarget.title, cwd: sendTarget.cwd },
      };
      let result: Awaited<ReturnType<AgentAppHost["send"]>>;
      try {
        result = await host.send(
          id,
          prompt,
          `app-${source.id}-${requestId}`,
          ...(notifyMonoId ? [notifyMonoId] : []),
        );
      } catch (error) {
        noteAppMessage(parties, prompt, error);
        throw error;
      }
      if (!result.alreadySubmitted) {
        noteAppMessage(parties, prompt);
      }
      return {
        sessionId: id,
        submitted: true,
        ...result,
        ...(notifyMonoId ? { notifyOnComplete: true } : {}),
      };
    }
    case "sessions.draft": {
      const id = requiredString(input.sessionId, "sessionId", 256);
      const prompt = agentPrompt(input.prompt);
      if (id === source.id)
        throw new Error("Use the composer to save a draft in this session");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
        throw new Error("Invalid request ID");
      await projectSession(source, id, input, host);
      const result = await host.draft(
        id,
        prompt,
        `app-${source.id}-${requestId}`,
      );
      return { sessionId: id, saved: true, ...result };
    }
    case "sessions.stop":
    case "sessions.archive":
    case "sessions.delete": {
      const id = requiredString(input.sessionId, "sessionId", 256);
      if (id === source.id)
        throw new Error("Cannot stop, archive or delete the calling session");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
        throw new Error("Invalid request ID");
      const target = await projectSession(source, id, input, host, action);
      if (
        target.orchestrationLeadId ||
        host.isMono(id) ||
        host.isHabitRun?.(id)
      )
        throw new Error("Only regular project sessions can be managed here");
      mcpCeiling(source, target.runtimeMode);
      if (action === "sessions.stop") {
        await host.stop(id);
        return { sessionId: id, stopped: true };
      }
      const mode = action === "sessions.archive" ? "archive" : "delete";
      await host.remove(id, mode);
      return {
        sessionId: id,
        [mode === "archive" ? "archived" : "deleted"]: true,
      };
    }
    case "sessions.start": {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
        throw new Error(
          "request ID must use letters, digits, underscores or hyphens",
        );
      const launch = await startLaunch(source, input, host);
      const notifyMonoId = completionRecipient(source, input, host, true);
      if (input.worktreeCwd !== undefined) {
        const chosen = (await host.worktrees(launch.cwd)).worktrees.find(
          (tree) =>
            !tree.missing &&
            pathKey(tree.path) === pathKey(launch.worktreeCwd!),
        );
        if (!chosen)
          throw new Error(
            "Worktree is unavailable in this project; run worktrees.list",
          );
        launch.worktreeCwd =
          pathKey(chosen.path) === pathKey(launch.cwd)
            ? undefined
            : chosen.path;
      }
      const placement = input.placement ?? "tab";
      if (placement !== "tab" && placement !== "right" && placement !== "down")
        throw new Error("placement must be tab, right or down");
      if (input.besideSessionId !== undefined && placement === "tab")
        throw new Error("besideSessionId requires placement right or down");
      const besideSessionId =
        placement === "tab"
          ? undefined
          : (optionalString(input.besideSessionId, "besideSessionId", 256) ??
            source.id);
      const id = `app-${source.id}-${requestId}`;
      // Callers with no turns (external MCP clients) have no turn to cap.
      const capped = !launch.draft && turnNumber(source) > 0;
      const turnCap = capped ? turnEntry(source) : undefined;
      if (turnCap) {
        const turn = turnCap;
        const parkedId = turn.parked.get(requestId);
        if (parkedId)
          return { ready: true, id: parkedId, alreadyListed: true };
        if (
          !turn.started.has(requestId) &&
          turn.started.size >= STARTS_PER_TURN
        ) {
          // Without a Ready list (the background engine) the extra start is
          // refused rather than run, so one turn never launches more than the cap.
          if (!host.suggest)
            throw new Error(
              `Only ${STARTS_PER_TURN} sessions start per turn; start the rest in a later turn.`,
            );
          const item = readyItemFor(
            source,
            requestId,
            launch,
            "over-limit",
            optionalString(input.title, "title", 200),
            (host.now?.() ?? new Date()).getTime(),
            notifyMonoId,
          );
          const added = host.suggest!(item);
          turn.parked.set(requestId, item.id);
          return {
            ready: true,
            id: item.id,
            title: item.title,
            ...(added ? {} : { alreadyListed: true }),
            note: `Only ${STARTS_PER_TURN} sessions start per turn; this one is on the project's Ready to start list for the user to start.`,
          };
        }
        turn.started.add(requestId);
      }
      try {
        if (besideSessionId)
          await host.start(
            launch,
            id,
            { direction: placement as SplitDir, besideSessionId },
            ...(notifyMonoId ? [notifyMonoId] : []),
          );
        else if (notifyMonoId)
          await host.start(launch, id, undefined, notifyMonoId);
        else await host.start(launch, id);
      } catch (error) {
        // A launch that failed does not use up one of the turn's starts.
        turnCap?.started.delete(requestId);
        throw error;
      }
      const folder = host.monoOf?.(source.id)?.folder;
      if (folder && !launch.sidebarHidden)
        fileInMonoFolder(launch.cwd, id, folder);
      return {
        id,
        cwd: launch.cwd,
        harness: launch.harness,
        model: launch.model,
        ...(launch.sessionPatch?.providerAccountId
          ? { account: launch.sessionPatch.providerAccountId }
          : {}),
        ...(launch.sessionPatch?.accountPick
          ? { accountPick: launch.sessionPatch.accountPick }
          : {}),
        submitted: !launch.draft,
        draft: !!launch.draft,
        ...(launch.sessionPatch?.brief ? { brief: true } : {}),
        ...(launch.sessionPatch?.rolePickNote
          ? { note: launch.sessionPatch.rolePickNote }
          : {}),
        ...(launch.sessionPatch?.startedBy ? { handback: true } : {}),
        ...(notifyMonoId ? { notifyOnComplete: true } : {}),
      };
    }
    case "sessions.suggest": {
      if (!host.suggest)
        throw new Error("sessions.suggest is not available here");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
        throw new Error(
          "request ID must use letters, digits, underscores or hyphens",
        );
      const launch = await startLaunch(source, input, host, true);
      const item = readyItemFor(
        source,
        requestId,
        launch,
        "suggested",
        optionalString(input.title, "title", 200),
        (host.now?.() ?? new Date()).getTime(),
      );
      const added = host.suggest(item);
      return {
        ready: true,
        id: item.id,
        title: item.title,
        project: item.project,
        ...(added ? {} : { alreadyListed: true }),
      };
    }
    case "runs.report": {
      if (!host.reportRun || isMcpSource(source.id))
        throw new Error("runs.report is not available here");
      const runs = host.reportRun(source.id, modelRunOp(input));
      return {
        runs: runs.map(({ id, route, task, startedAt }) => ({ id, route, task, startedAt })),
      };
    }
    case "prs.watch": {
      try {
        const card = await prWatchSet(source.id, "agent");
        const pr = `${card.repo}#${card.number}`;
        if (!card.watching) {
          // The person's Stop, or another clear, came while GitHub was read.
          return {
            watching: false,
            pr,
            note: "The watch was turned off. Do not wait for a message.",
          };
        }
        if (card.news) {
          return {
            watching: true,
            pr,
            news: card.news,
            note: "Deal with the news first: it will not be sent again. Then end your turn. The app will message this chat when a check fails or a review arrives. Do not poll.",
          };
        }
        return {
          watching: true,
          pr,
          note: "End your turn now. The app will message this chat when a check fails or a review arrives. Do not poll.",
        };
      } catch (error) {
        throw watchRejection(error);
      }
    }
    case "prs.unwatch": {
      try {
        await prWatchClear(source.id);
      } catch (error) {
        throw watchRejection(error);
      }
      return { watching: false };
    }
    case "checklist": {
      if (!host.checklist)
        throw new Error("checklist is not available here");
      if (
        input.action === "group" &&
        input.group !== undefined &&
        typeof input.group !== "string"
      )
        throw new Error('group must be a string; "" removes the heading');
      const op = sanitizeChecklistOp(input);
      if (!op || !CHECKLIST_ACTIONS.includes(String(op.action)))
        throw new Error(
          "action must be set, add, check, uncheck, remove, move, group or clear",
        );
      const list = host.checklist(source.id, op);
      return {
        title: list.title,
        items: list.items.map((item, index) => ({
          number: index + 1,
          text: item.text,
          done: item.done,
          ...(item.who ? { who: item.who } : {}),
          ...(item.group ? { group: item.group } : {}),
        })),
      };
    }
    case "progress": {
      if (!host.progress || isMcpSource(source.id))
        throw new Error("progress is not available here");
      const op = sanitizeProgressOp(input);
      const progress = host.progress(source.id, op);
      const now = (host.now?.() ?? new Date()).getTime();
      const goals = progress?.goals ?? [];
      const current = progress?.current ?? 0;
      return {
        goals: goals.map((goal, index) => ({
          number: index + 1,
          text: goal.text,
          minutes: progressMinutes(goal.estMs),
          spentMinutes: progressMinutes(goalSpentMs(progress, index, now)),
          state: index < current ? "done" : index === current ? "current" : "next",
        })),
        finished: !!progress && current >= goals.length,
      };
    }
    case "worktrees.list":
      return host.worktrees(await requireProject(source, input, host, action));
    case "worktrees.create": {
      const cwd = await requireProject(source, input, host, action);
      const branch = requiredString(input.branch, "branch", 400);
      const existing = input.existing ?? false;
      if (typeof existing !== "boolean")
        throw new Error("existing must be a boolean");
      const base = optionalString(input.base, "base", 400);
      if (existing && base)
        throw new Error("base cannot be set for an existing branch");
      return host.createWorktree(cwd, branch, base ?? "HEAD", existing);
    }
    case "folders.list": {
      const cwd = await requireProject(source, input, host, action);
      return {
        cwd,
        folders: loadSessionFolders(cwd).map(({ id, name, sessionIds }) => ({
          id,
          name,
          sessionIds,
        })),
      };
    }
    case "folders.move": {
      const cwd = await requireProject(source, input, host, action);
      const sessionId = requiredString(input.sessionId, "sessionId", 256);
      const folderId = optionalString(input.folderId, "folderId", 256);
      const newFolderName = optionalString(
        input.newFolderName,
        "newFolderName",
        100,
      );
      if (!!folderId === !!newFolderName)
        throw new Error("Supply exactly one of folderId or newFolderName");
      if (
        !(await host.sessions(cwd)).some((session) => session.id === sessionId)
      )
        throw new Error("Session was not found in this project");
      const folders = loadSessionFolders(cwd);
      if (folderId && !folders.some((folder) => folder.id === folderId))
        throw new Error("Folder was not found in this project");
      const next = placeSessionInFolder(
        folders,
        sessionId,
        folderId
          ? { kind: "existing", folderId }
          : { kind: "new", name: newFolderName! },
      );
      saveSessionFolders(cwd, next);
      const folder = next.find((entry) => entry.sessionIds.includes(sessionId));
      return { sessionId, folderId: folder?.id, folderName: folder?.name };
    }
    case "notes.list": {
      const limit = input.limit ?? 30;
      const offset = input.offset ?? 0;
      if (
        !Number.isInteger(limit) ||
        (limit as number) < 1 ||
        (limit as number) > 100
      )
        throw new Error("limit must be an integer from 1 to 100");
      if (!Number.isInteger(offset) || (offset as number) < 0)
        throw new Error("offset must be a non-negative integer");
      const notes = await host.notes();
      return {
        total: notes.length,
        offset,
        notes: notes
          .slice(offset as number, (offset as number) + (limit as number))
          .map((note) => ({
            id: note.id,
            title: note.title,
            preview: notePreview(note.body),
            tags: note.tags,
            sourceCwd: note.sourceCwd,
          })),
      };
    }
    case "notes.read": {
      const id = requiredString(input.id, "id", 256);
      const note = await host.note(id);
      if (!note) throw new Error("Note was not found");
      return note;
    }
    case "notes.write": {
      const id = optionalString(input.id, "id", 256);
      if (id && !/^[A-Za-z0-9_-]+$/.test(id))
        throw new Error("Invalid note ID");
      const title =
        input.title === undefined
          ? undefined
          : requiredString(input.title, "title", 200);
      const body = input.body === undefined ? undefined : noteBody(input.body);
      const tags = input.tags === undefined ? undefined : noteTags(input.tags);
      if (id) {
        if (title === undefined && body === undefined && tags === undefined)
          throw new Error("Supply title, body or tags to update a note");
        const current = await host.note(id);
        if (!current) throw new Error("Note was not found");
        return host.saveNote({
          id,
          title: title ?? current.title,
          body: body ?? current.body,
          tags: tags ?? current.tags,
        });
      }
      if (body === undefined)
        throw new Error("body is required to create a note");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))
        throw new Error("Invalid request ID");
      const createdId = `app-${source.id}-${requestId}`;
      const existing = await host.note(createdId);
      if (existing) {
        if (
          existing.title !== (title ?? noteTitle(body)) ||
          existing.body !== body ||
          JSON.stringify(existing.tags) !== JSON.stringify(tags ?? [])
        )
          throw new Error("Request ID was already used for another note");
        return existing;
      }
      return host.saveNote({
        id: createdId,
        title: title ?? noteTitle(body),
        body,
        tags: tags ?? [],
        sourceSessionId: source.id,
        ...(looksLikeProject(source.cwd) ? { sourceCwd: source.cwd } : {}),
      });
    }
  }
}

/** Logs a `sessions.send` in the Messages view; never fails the send. */
function noteAppMessage(
  parties: { from: MessageParty; to: MessageParty },
  prompt: string,
  error?: unknown,
): void
{
  try {
    recordMessage({
      kind: "app",
      ...parties,
      text: prompt,
      ...(error === undefined
        ? {}
        : {
            status: "failed" as const,
            error: error instanceof Error ? error.message : String(error),
          }),
    });
  } catch {
    // The log is a convenience.
  }
}
