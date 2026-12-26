import type { Block, Session, RuntimeMode, HarnessId } from "../../sessions/model/session";
import type { UserQuestion, UserQuestionReply } from "../../sessions/model/userQuestion";
import type { AgentModel } from "../../sessions/model/models";
import type { LinkedWorkItem } from "../../sessions/model/session";

export const HOST_PROTOCOL_VERSION = 1;
export const REMOTE_PROVIDERS = [
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "devin",
] as const;
export type RemoteProvider = (typeof REMOTE_PROVIDERS)[number];
export type HostDescriptor = {
  protocolVersion: number;
  environmentId: string;
  name: string;
  providers: RemoteProvider[];
  capabilities: string[];
  platform?: "win32" | "darwin" | "linux";
  build?: { version: string; id?: string };
  /** Slot 7: identifies this run of the host. Older hosts omit it. */
  boot?: HostBoot;
};

/** Why the previous run of the host ended. */
export type HostStopReason = "stopped" | "update" | "crashed" | "rebooted";
export const HOST_STOP_REASONS: readonly HostStopReason[] = [
  "stopped",
  "update",
  "crashed",
  "rebooted",
];

/**
 * One run of the host process. `bootId` changes on every start; the app
 * compares it to notice a restart it did not see happen.
 */
export type HostBoot = {
  bootId: string;
  startedAt: number;
  /** The previous run's end. Missing on the first run in a data directory. */
  lastStop?: {
    /** When it stopped; null when it crashed or the machine went down. */
    at: number | null;
    reason: HostStopReason;
  };
};

/** Short phrase for a stop reason, e.g. "Host restarted (crashed)". */
export function hostStopPhrase(reason: HostStopReason): string {
  switch (reason) {
    case "stopped":
      return "was stopped";
    case "update":
      return "restarted for an update";
    case "crashed":
      return "crashed and restarted";
    case "rebooted":
      return "restarted after the machine rebooted";
  }
}

/** The system line written into a turn the host cut short. */
export function hostInterruptedMessage(reason: HostStopReason): string {
  return `Host ${hostStopPhrase(reason)}. This turn was interrupted; inspect its work before continuing.`;
}

/**
 * `sessions.watch`: one long-poll per machine. The host answers as soon as a
 * known session's revision differs from `known`, the session list changes, or
 * `timeoutMs` passes (max 25 s).
 */
export type SessionWatchParams = {
  /** Session id -> the revision the app holds. */
  known: Record<string, number>;
  /** The list revision the app holds; omit to get the current one at once. */
  listRevision?: number;
  /** The bootId the app last saw; a different one answers at once. */
  bootId?: string;
  timeoutMs?: number;
};
export type SessionWatchResult = {
  bootId: string;
  /** Bumped when a session is created, deleted, archived, renamed or its status changes. */
  listRevision: number;
  /** Known sessions whose revision differs, with the host's revision (-1 = deleted). */
  changed: { id: string; revision: number }[];
  timedOut: boolean;
};
export const SESSION_WATCH_MAX_MS = 25_000;
export type ProjectLook = { color: string; sprite: string; icon?: string };
/** `offRail`: only open chats still name this folder, so it doesn't keep a removed project. */
export type PublishedLook = ProjectLook & { cwd: string; name?: string; offRail?: true };
export type PublishReceipt = { need: string[]; needIcons?: string[]; clients?: true };
/** `origin: "cli"` marks a project the `monocode` CLI made (slot 10). */
export type HostProject = { id: string; cwd: string; name: string; origin?: "cli"; createdAt?: number; look?: ProjectLook };

/** What a phone connected through a relay may do besides reading. `full`: also add projects and use the terminal.
 * `clients`: also see this machine's client projects. Full control doesn't include it. */
export type HostPhoneRight = "chat" | "files" | "edit" | "full" | "clients";
/** A phone on another machine: that machine's room (relay/PROTOCOL.md) and the id the phone has there. `guess`: a code
 * led there, but the phone hasn't said it arrived. */
export type HostPhonePlace = { room: string; device: string; guess?: true };
/** What may lead to a phone on another machine: a code of that machine that was passed on, until it stops working, or
 * a place the phone named itself. Only that machine knows. */
export type HostPhoneClue = HostPhonePlace | { room: string; code: string; until: number };
/** Where a phone removed here still has to go, and since when (this machine's clock). `age`: the milliseconds since
 * then, because two computers' clocks differ. An older engine doesn't say. */
export type HostPhoneRemoval = HostPhoneClue & { at?: number; age?: number };
/** Answers `phones.get`, `phones.setup`, `phones.allow`, `phones.offer`, `phones.checked`, `phones.remove`, `phones.removed` and
 * `phones.hide`. */
export type HostPhones = {
  state: "off" | "connecting" | "connected";
  /** The relay's address, once one is set. */
  relay?: string;
  /** What phones call this machine. */
  name?: string;
  /** Where phones meet this machine. Missing from an engine that can't pass phones on. */
  room?: string;
  /** Its server only takes computers with a join key. */
  join?: true;
  /** Why it isn't connected, after a try that failed. */
  error?: string;
  phones: {
    id: string;
    name: string;
    rights: HostPhoneRight[];
    online: boolean;
    lastSeen?: number;
    /** Milliseconds since it last joined with a code: two computers' clocks differ, so not when. */
    age?: number;
    /** The other machines it was connected to from here, also after it left one. */
    machines?: HostPhonePlace[];
    /** What a window still has to check on the other machine. */
    unsure?: HostPhoneClue[];
  }[];
  /** Phones removed here that other machines still have to remove. */
  removals?: HostPhoneRemoval[];
  /** Folders no phone may see. */
  hidden: string[];
  /** It has client projects, which only a phone with `clients` sees. */
  clients?: true;
};
/** Answers `phones.code`: the link a QR holds. It works once, for `lasts` milliseconds. The time left is given too
 * because two computers' clocks differ. */
export type HostPhoneCode = { link: string; secret: string; expiresAt: number; lasts: number };
/** Answers `phones.used`: null while the code still waits for a phone. `phones.cancel`: null if no phone used it,
 * and a phone without a name if that one is gone again. */
export type HostPhoneUse = { id: string; name: string } | null;
export type HostDirectory = {
  path: string;
  parent: string | null;
  entries: { name: string; path: string }[];
};
/** Answers `projects.sources`: where a new project can come from on this machine. */
export type HostProjectSources = {
  /** Where the person's other projects are. */
  folder: string;
  /** Whether this machine can list the person's own repositories. */
  github: "ready" | "signedOut" | "missing" | "failed";
  /** Newest first. */
  repos: { name: string; description?: string; private: boolean; pushedAt?: string }[];
};
/** One copy of a repository on its way to this machine. Answers `projects.clone`. */
export type HostProjectClone = {
  id: string;
  /** The folder's name. */
  name: string;
  cwd: string;
  state: "running" | "done" | "failed";
  /** How much has arrived, once that is known. */
  percent?: number;
  error?: string;
  /** Once it is done. */
  projectId?: string;
};
/** Answers `git.patch`. */
export type HostGitPatch = { path: string; patch: string; binary?: true; tooLarge?: true };
/** Answers `terminal.open` and `terminal.list`. `length`: how much it has put out so far, as `terminal.read` counts. */
export type HostTerminal = {
  id: string; projectId: string; cwd: string; startedAt: number; ended: boolean; length: number;
};
/** Answers `terminal.read`. `skipped`: output was lost before this, so the screen has to start again. */
export type HostTerminalOutput = { data: string; next: number; ended: boolean; skipped?: true };
export type HostModelCatalog = {
  models: Partial<Record<RemoteProvider, AgentModel[]>>;
  errors: Partial<Record<RemoteProvider, string>>;
};
export type HostWorktree = {
  path: string;
  branch: string | null;
  head: string;
  isMain: boolean;
  missing: boolean;
};
export type HostSession = {
  session: Session;
  projectId: string;
  revision: number;
  /** Local host snapshots can omit this. Mac mirrors send null without a turn. */
  runId?: string | null;
  status: "idle" | "running" | "interrupted";
  /** Missing from snapshots written before creation time was stored. */
  createdAt?: number;
  updatedAt: number;
  archived?: boolean;
  pinned?: boolean;
  /** Temporary branch created by the composer for automatic first-turn naming. */
  autoWorktreeBranch?: string;
  /** Host-only: the revision at which each block last changed. */
  blockRevisions?: Record<string, number>;
  /** Slot 7: the named host account this session runs on; missing = default login. */
  accountId?: string;
  /** A background lead; configuration survives host restarts, credentials do not. */
  orchestrate?: { allowedHarnesses?: HarnessId[]; maxWorkers?: number };
  /** Slot 7: set once the session is retired by a move; sends are refused after it. */
  movedTo?: SessionMove;
};

/** Where a session's work went after a move (a handoff, not a copy). */
export type SessionMove = {
  /** Display name of the machine, e.g. "Vivobook" or "This Mac". */
  machine: string;
  /** Remote machine id, or "local" for the Mac. */
  machineId: string;
  sessionId: string;
  branch?: string;
  at: number;
};

/** A named login on the host, set up with `monocode-host accounts add`. */
export type HostAccount = {
  id: string;
  provider: "claude" | "codex";
  label: string;
};
export const HOST_ACCOUNT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const movedMessage = (move: SessionMove) =>
  `This session moved to ${move.machine}. Continue there.`;
export type HostSessionSummary = Omit<
  HostSession,
  "session" | "blockRevisions"
> & {
  id: string;
  title: string;
  harness: RemoteProvider;
  cwd?: string;
  model?: string;
  runtimeMode?: RuntimeMode;
  providerSessionId?: string | null;
  createdAt?: number;
  linkedWorkItem?: LinkedWorkItem;
  needsInput?: boolean;
  branch?: string;
  worktreeCwd?: string;
  repo?: string;
  draft?: boolean;
  /** What the agent is doing now, or the start of what it said last. One line, "" when there is nothing to say. */
  line?: string;
  /** What waits for the person's answer, when a card can show all of it. */
  request?: HostChatRequest;
};

/** One approval or question, small enough to answer from a list. `cut` means the card doesn't show everything, so
 * Allow must wait until the chat is open. Without a `question` it has to be answered in the chat. `count` is how many
 * approvals wait, or how many questions the prompt asks. */
export type HostChatRequest =
  | { kind: "approval"; runId: string; requestId: number; title: string; detail?: string; cut?: boolean; count: number }
  | { kind: "question"; runId: string; requestId: number; question?: UserQuestion; count: number };

/** One row of `chats.list`. */
export type HostChat = Pick<HostSessionSummary, "id" | "projectId" | "title" | "harness" | "model" | "status" |
  "revision" | "runId" | "updatedAt" | "pinned" | "needsInput" | "draft" | "runtimeMode" | "line" | "request">;

/** Answers `chats.list {known?}`: this machine's newest chats of every project, those that need the person first.
 * `known` maps chat ids to revisions the caller has; `chats` leaves those out. `ids` is the whole list, in order.
 * `bootId` and `listRevision` are what the next `sessions.watch` continues from. */
export type HostChats = {
  bootId: string;
  listRevision: number;
  projects: (HostProject & { machine: { id: string; name: string; online: boolean } })[];
  ids: string[];
  chats: HostChat[];
  /** Only for a phone: `phones.machines` has codes of other machines for it. */
  offers?: true;
  /** What this device may do now. */
  rights: HostPhoneRight[];
};

export type RemoteAttachment = {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "audio" | "file";
  size: number;
};

/** `sessions.sync` sends only the blocks that changed after the client's
 * revision, so a long transcript is not re-downloaded on every poll. */
export type SessionSync =
  | { kind: "unchanged"; revision: number }
  | { kind: "snapshot"; value: HostSession }
  | {
      kind: "delta";
      base: number;
      value: Omit<HostSession, "session" | "blockRevisions"> & {
        session: Omit<Session, "blocks">;
      };
      blockIds: string[];
      blocks: Block[];
    };

/** A sync too large for one response. Its serialized JSON is read in bounded
 * pieces with `sessions.syncChunk`, so every piece describes one revision. */
export type SessionSyncTransfer = {
  kind: "chunked";
  transfer: string;
  /** UTF-16 length of the serialized `SessionSync`. */
  length: number;
};
export type SessionSyncChunk = { data: string };
export type SessionSyncResponse = SessionSync | SessionSyncTransfer;

/** Throws when the delta does not apply to `known`; request a snapshot then. */
export function applySessionSync(
  known: HostSession | undefined,
  sync: SessionSync,
): HostSession {
  if (sync.kind === "snapshot") return sync.value;
  if (
    !known ||
    known.revision !== (sync.kind === "delta" ? sync.base : sync.revision)
  )
    throw new Error("Session sync base does not match");
  if (sync.kind === "unchanged") return known;
  const blocks = new Map(
    known.session.blocks.map((block) => [block.id, block]),
  );
  for (const block of sync.blocks) blocks.set(block.id, block);
  return {
    ...sync.value,
    session: {
      ...sync.value.session,
      blocks: sync.blockIds.map((id) => {
        const block = blocks.get(id);
        if (!block) throw new Error("Session sync is missing a block");
        return block;
      }),
    },
  };
}
export type HostCommand =
  | {
      type: "create";
      commandId: string;
      projectId: string;
      worktreeCwd?: string;
      autoWorktreeBranch?: string;
      harness: RemoteProvider;
      model: string;
      modelSettings?: Record<string, string>;
      runtimeMode: RuntimeMode;
      /** Slot 7: a named account on the host (`HostAccount.id`); omitted = the host's default login. */
      accountId?: string;
      orchestrate?: { allowedHarnesses?: HarnessId[]; maxWorkers?: number };
    }
  | {
      type: "configure";
      commandId: string;
      sessionId: string;
      model: string;
      modelSettings: Record<string, string>;
      runtimeMode: RuntimeMode;
      /** Slot 7: switch the session's account; applies from the next turn. */
      accountId?: string;
    }
  | {
      /** Slot 7: the work moved elsewhere; the session refuses sends from now on. */
      type: "retire";
      commandId: string;
      sessionId: string;
      movedTo: SessionMove;
    }
  | { type: "compact"; commandId: string; sessionId: string }
  | {
      type: "send";
      commandId: string;
      sessionId: string;
      text: string;
      attachments?: RemoteAttachment[];
      intent?: "default" | "plan" | "build";
      draftBlockId?: string;
      planBlockId?: string;
    }
  | {
      type: "draft";
      commandId: string;
      sessionId: string;
      text: string;
      attachments?: RemoteAttachment[];
    }
  | {
      type: "removeDraft";
      commandId: string;
      sessionId: string;
      draftBlockId: string;
    }
  | { type: "cancel"; commandId: string; sessionId: string; runId: string }
  | {
      type: "approve";
      commandId: string;
      sessionId: string;
      runId: string;
      requestId: number;
      decision: "allow" | "deny";
    }
  | {
      type: "answer";
      commandId: string;
      sessionId: string;
      runId: string;
      requestId: number;
      reply: UserQuestionReply;
    };
export type CommandReceipt = {
  commandId: string;
  sessionId: string;
  revision: number;
};

/** Credentials never leave the desktop's native connection store. */
export type RemoteMachine = {
  id: string;
  name: string;
  endpoint: string;
  environmentId: string;
  ssh?: {
    target: string;
    port?: number | null;
    remotePort: number;
    /** "next" once paired with this app's engine; missing on connections saved before it had one. */
    engine?: string | null;
    /** Cloud servers use a dedicated key and a pinned host key. */
    identity?: { keyFile: string; knownHostsFile: string } | null;
  } | null;
};

/** Saved before Next had its own engine: it still points at the old one until moved. */
export const onOldEngine = (machine: RemoteMachine) =>
  !!machine.ssh && machine.ssh.engine !== "next";

export type SshSetup = {
  id: string;
  message: string;
  prompt?: { id: string; message: string; confirm: boolean } | null;
  done: boolean;
  error?: string | null;
  machine?: RemoteMachine | null;
};

export function isRemoteProvider(value: unknown): value is RemoteProvider {
  return (
    typeof value === "string" &&
    REMOTE_PROVIDERS.some((provider) => provider === value)
  );
}

export function requireHostDescriptor(value: HostDescriptor): HostDescriptor {
  if (
    value?.protocolVersion !== HOST_PROTOCOL_VERSION ||
    typeof value.environmentId !== "string" ||
    !value.environmentId ||
    !Array.isArray(value.providers) ||
    !value.providers.every(isRemoteProvider)
  ) {
    throw new Error("This machine is running an incompatible MonoCode Host");
  }
  return value;
}
