import { GripVertical, X } from "../../../shared/ui/icons";
import { ChecklistPane } from "../../checklist/ui/ChecklistPane";
import { ReadyCard } from "../../projectHome/ui/ReadyCard";
import { RunpodStripSlot } from "../../runpod/ui/RunpodStripSlot";
import { openProjectHome } from "../../projectHome/model/homeOpen";
import { useSessionSnapshot } from "../model/sessionStateStore";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ReviewChatProvider } from "../../reviewNotes/ui/ReviewChat";
import { Composer } from "./Composer";
import {
  AddToTerminalContext,
  type AddToTerminal,
} from "../../terminal/ui/AddToTerminalButton";
import type { Worktree } from "../../source-control/model/worktrees";
import {
  orchestrationCheckoutCwd,
  orchestrator,
  sameCheckout,
} from "../../orchestration/model/orchestration";
import { DiscussionEmpty } from "./DiscussionEmpty";
import { LinkedWorkItemUpdateNotice } from "../../inbox/ui/LinkedWorkItemUpdateNotice";
import { PrCard } from "../../prWatch/ui/PrCard";
import { SessionReview } from "./SessionReview";
import { sessionEditPaths } from "../model/checkpointEdits";
import { PromptOutline } from "./PromptOutline";
import {
  canCompactHarnessContext,
  type ApprovalDecision,
  type UserQuestionReply,
} from "../../../integrations/harness";
import {
  looksLikeProject,
  type RecentProject,
} from "../../projects/model/recents";
import {
  sessionDisplayTitle,
  sessionDraftBlock,
  sessionWorkCwd,
  type Attachment,
  type Block,
  type HarnessId,
  type LinkedWorkItem,
  type ModelTarget,
  type PlanBuildTarget,
  type RuntimeMode,
  type WorkspaceMode,
  type ComposerTurnOptions,
  sessionNeedsInput,
} from "../model/session";
import { sessionHasBtwThreads, supportsBtwHarness } from "../model/btw";
import { BtwSheet, useBtwConversation } from "./BtwSheet";
import { AgentTranscript } from "./AgentTranscript";
import { PooledTranscript, type TranscriptPool } from "./TranscriptPool";
import { TranscriptFind } from "./TranscriptFind";
import {
  TranscriptJumpToBottom,
  useTranscriptJumpVisibility,
} from "./TranscriptJumpToBottom";
import {
  clearTranscriptJump,
  peekTranscriptJump,
  subscribeTranscriptJump,
} from "../model/transcriptJump";
import { EmptySession } from "./EmptySession";
import {
  monoDisplayState,
  monoForSession,
  monoLook,
  monosSnapshot,
  subscribeMonos,
} from "../../monos/model/mono";
import { MonoHeader } from "../../monos/ui/MonoHeader";
import { MonoComposer } from "../../monos/ui/MonoComposer";
import { monoAsks } from "../../monos/suggest/monoAsks";
import { useMonoRested } from "../../monos/suggest/useMonoRested";
import { MonoSuggestionChip } from "../../monos/suggest/MonoSuggestionChip";
import {
  useMonoSuggestion,
  type OpenSuggestedMono,
} from "../../monos/suggest/useMonoSuggestion";
import type { LaunchedSessionView } from "../../monos/model/monoSpawnedSessions";
import { ModelControlPills, ModelPicker } from "./ModelPicker";
import { ContextMeter } from "./ContextMeter";
import { CacheTimer } from "./CacheTimer";
import { JobsStrip } from "./JobsStrip";
import { ProgressBar } from "../../progress/ui/ProgressBar";
import { progressVisible } from "../../progress/model/view";
import { RewindCodeBar } from "./RewindCodeBar";
import {
  TurnToolsContext,
  useSessionTurns,
  type TurnTools,
} from "./useSessionTurns";
import { MergeBackButton } from "../../source-control/ui/MergeBackButton";
import type { MergeResult } from "../../source-control/model/worktreeMerge";
import { UsageChips } from "../../../app/shell/UsageFooter";
import type { RateLimitProvider } from "../../providers/model/rateLimits";
import { MonoUsageLimitNotice } from "../../monos/ui/MonoUsageLimitNotice";
import {
  freshHandoffStrips,
  limitHandOffProps,
  type FreshHandoffControls,
} from "./freshHandoffControls";
import { QuestionForm } from "./QuestionForm";
import {
  monoMessageDeliveries,
  monoPendingTranscriptBlocks,
  visibleMonoCompletionMessages,
} from "../../monos/model/monoMessaging";
import { MessageQueue } from "./MessageQueue";
import { useMonoTranscript } from "../../monos/hooks/useMonoTranscript";
import { MONO_PAGE_TURNS } from "../data/sessionStore";
import { useComposerDockMotion } from "./useComposerDockMotion";
import { MOD } from "../../../platform/tauri/platform";
import {
  acknowledgeQuoteRequest,
  ADD_TO_CHAT_EVENT,
  type AddToChatRequest,
  type QuoteRequest,
} from "../model/quoteDraft";
import { createNote, noteTitle } from "../../notes";
import {
  loadNotesEnabled,
  subscribeNotesEnabled,
} from "../../settings/model/settings";
import {
  getComposerAttachments,
  getComposerDraft,
  setComposerAttachments,
  setComposerDraft,
} from "../model/draftCache";
import { savedDraftRevision } from "../data/chatStateStore";
import { resolveModel } from "../model/models";
import { isAstraModel } from "../model/astraWelcome";
import { isOpus55Model } from "../model/opusWelcome";
import { AstraWelcome } from "./AstraWelcome";
import { OpusWelcome } from "./OpusWelcome";
import { projectKey } from "../../../shared/lib/paths";
import { canEditLastTurn, lastTurnRecall } from "../model/editLastTurn";
import {
  loadProjectChatBackgroundSettings,
  projectChatBackgroundImageRevision,
  projectChatBackgroundRevision,
  subscribeProjectChatBackground,
} from "../../projects/model/projectChatBackground";
import { useProjectBackgroundEffect } from "../../projects/ui/useProjectBackgroundEffect";
import { monoChatBackground } from "../../monos/model/monoBackground";
import { GradientBlurBackground } from "../../settings/ui/GradientBlurBackground";
import {
  loadChatBackgroundPath,
  loadNewThreadBackgroundEffect,
  subscribeChatBackgroundPath,
} from "../../settings/model/appearance";
import type { SessionFolderTarget } from "../model/sessionFolders";
import { markLinkedSessionUpdateSeen } from "../../inbox/model/linkedSessionSeen";
import { RemoteSession } from "../../connections/ui/RemoteSession";
import { useViewsChat, ViewedChat } from "../owner/ViewedChatPane";
import { showsOwnersCopy } from "../owner/viewedChat";
import { isRemoteProjectPath } from "../../projects/model/recents";
import type { HostSession } from "../../connections/model/protocol";

export type SessionPaneProps = {
  session: HostSession["session"];
  workspaceSwitchingSessionId?: string;
  reviewUndoLocked?: boolean;
  /** The last message cannot be recalled and sent again from this pane. */
  editLastTurnLocked?: boolean;
  visible: boolean;
  focused: boolean;
  addToChatTarget?: boolean;
  inSplit: boolean;
  composerFocused: boolean;
  composerFocusToken?: number;
  onShowMonoActivity?: (
    sessionId: string,
    turnId: string,
    blocks: Block[],
  ) => void;
  monoActivityTurnId?: string;
  onOpenMono?: OpenSuggestedMono;
  /** Open a session a Mono's turn launched, in the Mono's sidebar. */
  onOpenMonoSession?: (
    sessionId: string,
    turnId: string,
    blocks: Block[],
    launchedId: string,
  ) => void;
  /** Live status of the sessions this Mono launched, by id. */
  monoLaunchedSessions?: ReadonlyMap<string, LaunchedSessionView>;
  /** The launched session open in the Mono's sidebar. */
  openMonoSessionId?: string;
  /** Shows plan usage by a Mono's composer; off where a footer shows it. */
  monoComposerUsage?: boolean;
  recents: RecentProject[];
  hideProjectPicker?: boolean;
  onFocus: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onCwdChange: (sessionId: string, cwd: string) => void;
  onBranchChange: (sessionId: string) => void;
  onWorktreeChange?: (sessionId: string, tree: Worktree) => Promise<void>;
  onRemoteSnapshot?: (shellId: string, snapshot?: HostSession) => void;
  onWorkspaceModeChange: (
    sessionId: string,
    mode: WorkspaceMode,
    base?: string,
  ) => void;
  onWorktreeBaseChange: (sessionId: string, base: string) => void;
  onManageWorktrees?: () => void;
  onModelChange: (sessionId: string, harness: HarnessId, model: string) => void;
  onModelSettingsChange: (
    sessionId: string,
    settings: Record<string, string>,
  ) => void;
  onRuntimeModeChange: (sessionId: string, mode: RuntimeMode) => void;
  onSubmit: (
    sessionId: string,
    text: string,
    attachments: Attachment[],
    options?: ComposerTurnOptions,
  ) => boolean | void;
  onSaveDraft: (
    sessionId: string,
    text: string,
    attachments: Attachment[],
  ) => boolean | void;
  onRemoveDraft: (sessionId: string, draftBlockId: string) => boolean | void;
  onStop: (sessionId: string) => void;
  onCompactContext: (sessionId: string) => boolean;
  onPlaceSessionInFolder: (
    sessionId: string,
    target: SessionFolderTarget,
  ) => void;
  onDeleteQueuedMessage: (sessionId: string, messageId: string) => void;
  onEditQueuedMessage: (
    sessionId: string,
    messageId: string,
    text: string,
  ) => void | Promise<boolean>;
  onQueuedMessageEditingChange: (sessionId: string, messageId?: string) => void;
  onSteerQueuedMessage: (sessionId: string, messageId: string) => void;
  /** The conversation the queue belongs to, when the tab can switch between several. */
  queueKey?: string;
  onMoveQueuedMessage?: (
    sessionId: string,
    messageId: string,
    index: number,
  ) => void;
  onResumeQueue: (sessionId: string) => void;
  /** Stop one background job (slot 2 jobs strip). */
  onStopJob?: (sessionId: string, jobId: string) => void;
  /** Slot 3: put the code back to before this user message. Rejects with a reason. */
  onRewindCode?: (sessionId: string, blockId: string) => Promise<void>;
  /** Undo a message's rewind, or the one in the bar when no id is passed. */
  onUndoRewind?: (sessionId: string, undoId?: string) => Promise<void>;
  /** Slot 3: hide the rewind bar, keeping the files as they are. */
  onDismissRewind?: (sessionId: string) => void;
  onDismissProgress?: (sessionId: string) => void;
  /** Slot 3: merge the chat's own worktree branch into its target. */
  /** `waitForTurn`: the button may be pressed mid-turn; merge when it ends. */
  onMergeBack?: (
    sessionId: string,
    options?: { waitForTurn?: boolean },
  ) => Promise<MergeResult>;
  /** Slot 3: ask the agent to resolve a merge-back conflict. */
  onAskAgentToFixMerge?: (sessionId: string, conflicts: string[]) => void;
  getChatsToAsk?: TurnTools["getChatsToAsk"];
  /** Returns how many chats took the request. */
  onAskChatsToCommit?: (
    action: "merge" | "rewind",
    chatIds: string[],
  ) => number | Promise<number>;
  /** Slot 6: Hand off to a fresh session. */
  freshHandoff?: FreshHandoffControls;
  onUsageLimitResume: (sessionId: string) => void;
  onUsageLimitResumeAtReset: (sessionId: string, enabled: boolean) => void;
  onUsageLimitDismiss: (sessionId: string) => void;
  onUsageLimitAccountChange?: (sessionId: string, accountId: string) => void;
  onInboxCardDismiss?: (sessionId: string) => void;
  onLinkedWorkItemUpdateCardDismiss?: (sessionId: string) => void;
  onNoteCardDismiss?: (sessionId: string) => void;
  onOpenArtifact?: (sessionId: string, id: string) => void;
  onHandoffCardDismiss?: (sessionId: string) => void;
  /** Slot 13: the user ticks step `index` (0-based) of the session's checklist. */
  onChecklistToggle?: (sessionId: string, index: number) => void;
  /**
   * The user dragged the steps under one heading into `order` (0-based places
   * in the checklist, first to last).
   */
  onChecklistReorder?: (sessionId: string, order: number[]) => void;
  onOpenLinkedWorkItem?: (item: LinkedWorkItem, sessionId: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean) => Promise<boolean>;
  onDeleteSession?: (sessionId: string) => Promise<boolean>;
  onApproval: (
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ) => void;
  onQuestionReply: (
    sessionId: string,
    requestId: number,
    reply: UserQuestionReply,
  ) => void;
  onQuestionInteraction?: (sessionId: string, requestId: number) => void;
  onOpenFile: (path: string) => void;
  onOpenDiff: (
    path?: string,
    session?: { sessionId: string; cwd: string },
  ) => void;
  /** Offer committing a settled turn's changes from its review card. */
  onCommitChanges?: (session: { sessionId: string; cwd: string }) => void;
  onOpenPlan: (sessionId: string, blockId: string) => void;
  onBuildPlan: (
    sessionId: string,
    blockId: string,
    target?: PlanBuildTarget,
  ) => void;
  onSecondOpinion?: (
    sessionId: string,
    target: ModelTarget,
    turn: Block[],
  ) => void;
  onHandoff?: (sessionId: string, target: ModelTarget, turn: Block[]) => void;
  onBtwSubmit?: (
    sessionId: string,
    turn: Block[],
    threadId: string,
    messageId: string,
    text: string,
    model?: string,
    modelSettings?: Record<string, string>,
  ) => boolean | void;
  onBtwRetry?: (sessionId: string, turn: Block[], threadId: string) => void;
  onBtwDelete?: (sessionId: string, turn: Block[], threadId: string) => void;
  onBtwStop?: (sessionId: string, turn: Block[], threadId: string) => void;
  onBtwModelChange?: (
    sessionId: string,
    turn: Block[],
    threadId: string,
    model: string,
    modelSettings: Record<string, string>,
  ) => void;
  onNewTerminal: (sessionId: string) => void;
  /** Type a command from this chat into the project's terminal. */
  onAddToTerminal?: (sessionId: string, command: string) => Promise<boolean>;

  onPaneDragStart?: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Keeps this transcript mounted after the pane closes. */
  transcriptPool?: TranscriptPool;
};

type Props = SessionPaneProps & {
  /** The session runtime is on another machine. */
  remoteSession?: boolean;
  remoteFeatures?: {
    attachments: boolean;
    plan: boolean;
    draft: boolean;
    orchestrate: boolean;
  };
  /** An opened host conversation whose transcript has not arrived yet. */
  remoteSessionLoading?: boolean;
  remoteSessionStarted?: boolean;
  allowedModelHarnesses?: readonly HarnessId[];
};

export const SessionPane = memo(function SessionPane(input: SessionPaneProps) {
  const session = useSessionSnapshot(input.session, input.visible);
  const props = session === input.session ? input : { ...input, session };
  const viewed = showsOwnersCopy(useViewsChat(props.session.id), props.session.cwd);
  // A chat another window runs renders this same pane too, backed by that
  // window: it shows what the owner sends and passes its buttons there.
  if (viewed)
    return (
      <ViewedChat
        shell={props.session}
        render={(owner) => <LocalSessionPane {...props} {...owner} />}
      />
    );
  // Sessions in a project on another machine render this same pane, backed by
  // the host instead of this computer's session runtime.
  if (isRemoteProjectPath(props.session.cwd))
    return (
      <RemoteSession
        shell={props.session}
        visible={props.visible}
        onSnapshot={props.onRemoteSnapshot}
        onOpenFile={props.onOpenFile}
        onOpenDiff={props.onOpenDiff}
        onOpenPlan={props.onOpenPlan}
        render={(remote) => <LocalSessionPane {...props} {...remote} />}
      />
    );
  return <LocalSessionPane {...props} />;
});

const LocalSessionPane = memo(function LocalSessionPane({
  remoteSession = false,
  remoteFeatures,
  remoteSessionLoading = false,
  remoteSessionStarted = false,
  allowedModelHarnesses,
  session,
  workspaceSwitchingSessionId,
  reviewUndoLocked = false,
  editLastTurnLocked = false,
  visible,
  focused,
  addToChatTarget = focused,
  inSplit,
  composerFocused,
  composerFocusToken,
  recents,
  hideProjectPicker,
  onFocus,
  onClose,
  onCwdChange,
  onBranchChange,
  onWorktreeChange,
  onWorkspaceModeChange,
  onWorktreeBaseChange,
  onManageWorktrees,
  onModelChange,
  onModelSettingsChange,
  onRuntimeModeChange,
  onSaveDraft,
  onRemoveDraft,
  onSubmit,
  onStop,
  onCompactContext,
  onPlaceSessionInFolder,
  onDeleteQueuedMessage,
  onEditQueuedMessage,
  onQueuedMessageEditingChange,
  onSteerQueuedMessage,
  queueKey,
  onMoveQueuedMessage,
  onResumeQueue,
  onStopJob,
  onRewindCode,
  onUndoRewind,
  onDismissRewind,
  onDismissProgress,
  onMergeBack,
  onAskAgentToFixMerge,
  getChatsToAsk,
  onAskChatsToCommit,
  freshHandoff,
  onUsageLimitResume,
  onUsageLimitResumeAtReset,
  onUsageLimitDismiss,
  onUsageLimitAccountChange,
  onInboxCardDismiss,
  onLinkedWorkItemUpdateCardDismiss,
  onNoteCardDismiss,
  onOpenArtifact,
  onHandoffCardDismiss,
  onChecklistToggle,
  onChecklistReorder,
  onOpenLinkedWorkItem,
  onArchiveSession,
  onDeleteSession,
  onApproval,
  onQuestionReply,
  onQuestionInteraction,
  onOpenFile,
  onOpenDiff,
  onCommitChanges,
  onShowMonoActivity,
  monoActivityTurnId,
  onOpenMonoSession,
  onOpenMono,
  monoLaunchedSessions,
  openMonoSessionId,
  monoComposerUsage = true,
  onOpenPlan,
  onBuildPlan,
  onSecondOpinion,
  onHandoff,
  onBtwSubmit,
  onBtwRetry,
  onBtwDelete,
  onBtwStop,
  onBtwModelChange,
  onNewTerminal,
  onAddToTerminal,
  onPaneDragStart,
  transcriptPool,
}: Props) {
  const orchestrationRuns = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const managed = orchestrationRuns.some(
    (run) =>
      (run.status === "active" || run.status === "paused") &&
      sameCheckout(orchestrationCheckoutCwd(run), sessionWorkCwd(session)),
  );
  const title = sessionDisplayTitle(session.title, session.harness);
  const isEmpty = session.blocks.length === 0;
  const editedPaths = useMemo(
    () => (session.busy ? undefined : sessionEditPaths(session.blocks)),
    [session.blocks, session.busy],
  );
  const messageDeliveries = useMemo(
    () => monoMessageDeliveries(session),
    [session.queuedMessages, session.queueStatus],
  );
  const recallLastTurnRef = useRef<(() => void) | null>(null);
  const remote = remoteSession;
  // A Mono's chat is a running conversation; what was said stays said.
  const editLastTurnSupported =
    !remote &&
    !editLastTurnLocked &&
    !monoForSession(session.id) &&
    canEditLastTurn(session);
  const turnRecall = editLastTurnSupported ? lastTurnRecall(session) : null;
  const draftBlock = sessionDraftBlock(session);
  useSyncExternalStore(
    subscribeProjectChatBackground,
    projectChatBackgroundRevision,
    projectChatBackgroundRevision,
  );
  const globalBackgroundPath = useSyncExternalStore(
    subscribeChatBackgroundPath,
    loadChatBackgroundPath,
    loadChatBackgroundPath,
  );
  const globalBackgroundEffect = useSyncExternalStore(
    subscribeChatBackgroundPath,
    loadNewThreadBackgroundEffect,
    loadNewThreadBackgroundEffect,
  );
  // Renames, instructions and mascot picks re-render the agent's look.
  useSyncExternalStore(subscribeMonos, monosSnapshot);
  const mono = monoForSession(session.id);
  const monoRested = useMonoRested(mono ? session.blocks : undefined);
  const agent = mono ? monoLook(mono) : undefined;
  // Slot 3: turn chips and code rewind, for this computer's own chats.
  const turnToolsEnabled =
    !remote && !agent && !session.inboxAsk && !session.ephemeral;
  const workCwd = sessionWorkCwd(session);
  const sessionTurns = useSessionTurns(
    turnToolsEnabled ? session.id : "",
    !!session.busy,
    session.worktreeRemoved ? "" : workCwd,
  );
  const rewindCode = useMemo(
    () =>
      onRewindCode
        ? (blockId: string) => onRewindCode(session.id, blockId)
        : undefined,
    [onRewindCode, session.id],
  );
  // A Mono and an Inbox chat cover the terminal, so nobody would see it land.
  const canAddToTerminal =
    !remote && !agent && !session.worktreeRemoved && !session.inboxAsk;
  const addToTerminal = useMemo<AddToTerminal | null>(
    () =>
      onAddToTerminal && canAddToTerminal
        ? (command) => onAddToTerminal(session.id, command)
        : null,
    [onAddToTerminal, canAddToTerminal, session.id],
  );
  const turnTools = useMemo<TurnTools | null>(
    () =>
      turnToolsEnabled
        ? {
            sessionId: session.id,
            busy: !!session.busy,
            turns: sessionTurns.turns,
            rewinds: sessionTurns.rewinds,
            onRewindCode: session.worktreeRemoved ? undefined : rewindCode,
            onUndoRewind:
              onUndoRewind && !session.worktreeRemoved
                ? (undoId) => onUndoRewind(session.id, undoId)
                : undefined,
            getChatsToAsk,
            onAskChatsToCommit: onAskChatsToCommit
              ? (ids) => onAskChatsToCommit("rewind", ids)
              : undefined,
          }
        : null,
    [
      turnToolsEnabled,
      session.id,
      session.busy,
      session.worktreeRemoved,
      sessionTurns.turns,
      sessionTurns.rewinds,
      rewindCode,
      onUndoRewind,
      getChatsToAsk,
      onAskChatsToCommit,
    ],
  );
  // A Mono shows only its own background, never the project's or the app's.
  const projectBackground = mono
    ? monoChatBackground(mono.id)
    : loadProjectChatBackgroundSettings(projectKey(session.cwd));
  const projectBackgroundUrl = useProjectBackgroundEffect(
    projectBackground?.path ?? null,
    projectBackground?.effect ?? "none",
    projectChatBackgroundImageRevision(),
  );
  const projectBackgroundStyle = projectBackground
    ? ({
        "--chat-background-image": projectBackgroundUrl
          ? `url(${JSON.stringify(projectBackgroundUrl)})`
          : "none",
        "--chat-background-empty-opacity": String(
          projectBackground.emptyOpacity,
        ),
        "--chat-background-session-opacity": String(
          projectBackground.sessionOpacity,
        ),
      } as CSSProperties)
    : undefined;
  const approve = useCallback(
    (requestId: number, decision: ApprovalDecision) =>
      onApproval(session.id, requestId, decision),
    [onApproval, session.id],
  );
  const replyQuestion = useCallback(
    (requestId: number, reply: UserQuestionReply) =>
      onQuestionReply(session.id, requestId, reply),
    [onQuestionReply, session.id],
  );
  const openPlan = useCallback(
    (blockId: string) => onOpenPlan(session.id, blockId),
    [onOpenPlan, session.id],
  );
  const buildPlan = useCallback(
    (blockId: string, target?: PlanBuildTarget) =>
      onBuildPlan(session.id, blockId, target),
    [onBuildPlan, session.id],
  );
  const jumpToBottomRef = useRef<(() => void) | null>(null);
  const transcriptScope = useRef<HTMLDivElement>(null);
  const [transcriptScroller, setTranscriptScroller] =
    useState<HTMLDivElement | null>(null);
  const focusPane = useCallback(
    () => onFocus(session.id),
    [onFocus, session.id],
  );
  const quoteRequestId = useRef(0);
  const jumpVisibility = useTranscriptJumpVisibility();
  const [editingLastTurn, setEditingLastTurn] = useState(false);
  useEffect(() => {
    setEditingLastTurn(false);
  }, [session.id, editLastTurnSupported]);
  const modelWelcomeSequence = useRef(0);
  const [modelWelcome, setModelWelcome] = useState<{
    kind: "astra" | "opus";
    run: number;
  } | null>(null);
  const dismissModelWelcome = useCallback(() => setModelWelcome(null), []);
  useEffect(() => {
    if (!visible) setModelWelcome(null);
  }, [visible]);
  // Restore a saved run for this lead; its agents render on the sidebar card.
  useEffect(() => {
    if (!remote && !session.inboxAsk && !session.worktreeRemoved)
      void orchestrator.hydrate(session.id).catch(console.error);
  }, [remote, session.id, session.inboxAsk, session.worktreeRemoved]);
  const [quoteRequest, setQuoteRequest] = useState<QuoteRequest>();
  const btw = useBtwConversation({
    available:
      !remote &&
      !isEmpty &&
      !managed &&
      !session.inboxAsk &&
      !session.worktreeRemoved &&
      !!onBtwSubmit &&
      !!onBtwRetry &&
      (supportsBtwHarness(session.harness) ||
        sessionHasBtwThreads(session.blocks)),
    blocks: session.blocks,
    harness: session.harness,
    managed,
    model: session.model,
    modelSettings: session.modelSettings,
    onSubmit: (turn, threadId, messageId, text, model, modelSettings) =>
      onBtwSubmit?.(
        session.id,
        turn,
        threadId,
        messageId,
        text,
        model,
        modelSettings,
      ),
    onRetry: (turn, threadId) => onBtwRetry?.(session.id, turn, threadId),
    onDelete: (turn, threadId) => onBtwDelete?.(session.id, turn, threadId),
    onStop: (turn, threadId) => onBtwStop?.(session.id, turn, threadId),
    onModelChange: (turn, threadId, model, modelSettings) =>
      onBtwModelChange?.(session.id, turn, threadId, model, modelSettings),
  });
  const onJumpToBottomReady = useCallback((jump: () => void) => {
    jumpToBottomRef.current = jump;
  }, []);
  // A Mono's chat, current or set aside under Past conversations, pages its transcript.
  const monoPaged = !!monoForSession(session.id) || !!session.monoTranscript;
  const monoTranscript = useMonoTranscript(session, monoPaged);
  const revealBlockRef = useRef<((blockId: string) => boolean) | null>(null);
  const onRevealReady = useCallback((reveal: (blockId: string) => boolean) => {
    revealBlockRef.current = reveal;
  }, []);
  const revealBlock = useCallback(
    (blockId: string) => revealBlockRef.current?.(blockId) ?? false,
    [],
  );
  const navigateBlockRef = useRef<
    ((blockId: string | null, query?: string) => boolean) | null
  >(null);
  const [navigatorReady, setNavigatorReady] = useState(false);
  const onNavigateReady = useCallback(
    (navigate: (blockId: string | null, query?: string) => boolean) => {
      navigateBlockRef.current = navigate;
      setNavigatorReady(true);
    },
    [],
  );
  const navigateBlock = useCallback(
    async (blockId: string | null, query?: string) => {
      if (navigateBlockRef.current?.(blockId, query)) return true;
      if (!blockId) return false;
      if (!(await monoTranscript.reveal(blockId))) return false;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      return navigateBlockRef.current?.(blockId, query) ?? false;
    },
    [monoTranscript.reveal],
  );
  const jumpRequest = useSyncExternalStore(
    subscribeTranscriptJump,
    () => peekTranscriptJump(session.id),
    () => null,
  );
  useEffect(() => {
    if (!visible || !navigatorReady || !jumpRequest) return;
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      void navigateBlock(jumpRequest.blockId, jumpRequest.query)
        .then((found) => {
          if (found && !cancelled)
            clearTranscriptJump(session.id, jumpRequest.token);
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [visible, navigatorReady, jumpRequest, navigateBlock, session.id]);
  const addSelectionToChat = useCallback(
    (text: string, mode?: QuoteRequest["mode"]) => {
      quoteRequestId.current += 1;
      setQuoteRequest({ id: quoteRequestId.current, text, mode });
    },
    [],
  );
  const acknowledgeQuote = useCallback((handledId: number) => {
    setQuoteRequest((current) => acknowledgeQuoteRequest(current, handledId));
  }, []);
  const notesEnabled = useSyncExternalStore(
    subscribeNotesEnabled,
    loadNotesEnabled,
    () => true,
  );
  const saveNote = useCallback(
    async (text: string) => {
      const sessionTitle = sessionDisplayTitle(session.title, session.harness);
      await createNote({
        title:
          sessionTitle && sessionTitle !== "New session"
            ? sessionTitle
            : noteTitle(text),
        body: text,
        sourceSessionId: session.id,
        sourceCwd: session.cwd,
      });
    },
    [session.cwd, session.harness, session.id, session.title],
  );
  const saveSelectionNote = useCallback(
    async (text: string) => {
      await createNote({
        title: noteTitle(text),
        body: text,
        sourceSessionId: session.id,
        sourceCwd: session.cwd,
      });
    },
    [session.cwd, session.id],
  );

  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<AddToChatRequest>).detail;
      if (!detail?.text) return;
      if (detail.sessionId) {
        if (detail.sessionId !== session.id) return;
      } else if (!addToChatTarget) {
        return;
      }
      addSelectionToChat(detail.text, detail.mode);
    };
    window.addEventListener(ADD_TO_CHAT_EVENT, onAdd);
    return () => window.removeEventListener(ADD_TO_CHAT_EVENT, onAdd);
  }, [addSelectionToChat, addToChatTarget, session.id]);
  const reviewHidden =
    remote ||
    !!session.inboxAsk ||
    !!session.worktreeRemoved ||
    monoTranscript.viewingOlderPage ||
    !!draftBlock;
  const showDeckProjectPicker = isEmpty && !looksLikeProject(session.cwd);
  // The agent's input always sits at the bottom, like a chat.
  const dockComposer =
    remoteSessionLoading ||
    (!draftBlock && (!isEmpty || inSplit || !!session.inboxAsk || !!agent));
  const composerDockMotion = useComposerDockMotion(dockComposer);
  const draftRef = useRef<string | undefined>(getComposerDraft(session.id));
  const draftSavedForRef = useRef(session.id);
  // A cleared draft has no saved text, but the seed was already used.
  const unusedSeed = session.composerSeed && savedDraftRevision(session.id) === 0
    ? session.composerSeed
    : undefined;
  const suggestion = useMonoSuggestion({
    place: "chat",
    session,
    visible: visible && !draftBlock && !btw.open,
    remote,
    onOpenMono,
  });
  const suggestionChip = suggestion.chip ? (
    <div className="mb-2">
      <MonoSuggestionChip {...suggestion.chip} />
    </div>
  ) : null;
  // Slot 2: jobs belong to the session. A host session's jobs show without
  // Stop, since this computer's runtime cannot reach them.
  const jobsStrip = (
    <JobsStrip
      jobs={remoteSession ? session.running ?? session.jobs : session.jobs}
      runs={session.modelRuns}
      onStopJob={
        onStopJob && !remoteSession
          ? (jobId) => onStopJob(session.id, jobId)
          : undefined
      }
    />
  );
  const runpodStrip = visible && !remoteSession ? <RunpodStripSlot chat={session.id} /> : null;
  const progressBar = progressVisible(session.progress, session.blocks) ? (
    <ProgressBar
      progress={session.progress}
      needsInput={sessionNeedsInput(session)}
      // A long task is one turn, so the turn alone is not close enough.
      onJump={(blockId) => void navigateBlock(blockId)}
      onDismiss={onDismissProgress ? () => onDismissProgress(session.id) : undefined}
    />
  ) : null;
  const composer = (
    <Composer
      key={session.id}
      disabled={workspaceSwitchingSessionId === session.id}
      remoteSession={remoteSession}
      remoteFeatures={remoteFeatures}
      remoteSessionStarted={remoteSessionStarted}
      allowedModelHarnesses={allowedModelHarnesses}
      enabled={visible}
      focused={focused && composerFocused && !btw.open}
      focusToken={composerFocusToken}
      hotkeys={focused && !btw.open}
      shell={!dockComposer}
      harness={session.harness}
      model={session.model}
      modelSettings={session.modelSettings}
      runtimeMode={session.runtimeMode}
      cwd={session.cwd}
      executionCwd={workCwd}
      sessionId={session.id}
      compactSupported={canCompactHarnessContext(session.harness)}
      recents={recents}
      hideProjectPicker={
        !!session.inboxAsk ||
        (hideProjectPicker ? !showDeckProjectPicker : false)
      }
      hideBranchPicker={!!session.inboxAsk || managed}
      hideTopBar={!!session.inboxAsk}
      context={session.context}
      usageTotals={session.usageTotals}
      statusSession={session}
      quoteRequest={quoteRequest}
      initialDraft={
        draftRef.current ??
        (session.inboxCard || session.noteCard || session.handoffCard
          ? undefined
          : unusedSeed)
      }
      initialAttachments={getComposerAttachments(session.id)}
      onAttachmentsChange={(files) => setComposerAttachments(session.id, files)}
      onDraftChange={(text) => {
        const edited = draftRef.current !== text;
        if (edited) suggestion.onDraftChange();
        draftRef.current = text;
        // The composer reports its text on every render. Only an edit (or the
        // chat getting another id) is saved, so a render cannot write back a
        // draft that another window has sent since.
        if (edited || draftSavedForRef.current !== session.id) {
          draftSavedForRef.current = session.id;
          setComposerDraft(session.id, text);
        }
      }}
      inboxCard={session.inboxCard}
      noteCard={session.noteCard}
      handoffCard={session.handoffCard}
      question={session.pendingQuestion}
      onQuoteRequestConsumed={acknowledgeQuote}
      onInboxCardDismiss={() => onInboxCardDismiss?.(session.id)}
      onNoteCardDismiss={() => onNoteCardDismiss?.(session.id)}
      onHandoffCardDismiss={() => onHandoffCardDismiss?.(session.id)}
      onQuestionReply={replyQuestion}
      onQuestionInteraction={(id) => onQuestionInteraction?.(session.id, id)}
      onFocus={() => onFocus(session.id)}
      onCwdChange={(cwd) => onCwdChange(session.id, cwd)}
      onBranchChange={() => onBranchChange(session.id)}
      onWorktreeChange={
        onWorktreeChange
          ? (tree) => onWorktreeChange(session.id, tree)
          : undefined
      }
      draftWorkspace={
        !session.inboxAsk &&
        !session.worktreeRemoved &&
        !managed &&
        (remote
          ? !remoteSessionStarted
          : (isEmpty || !!session.workspaceMode) && !session.worktreeCwd)
      }
      workspaceMode={session.workspaceMode}
      worktreeBase={session.worktreeBase}
      onWorkspaceModeChange={(mode, base) =>
        onWorkspaceModeChange(session.id, mode, base)
      }
      onWorktreeBaseChange={(base) => onWorktreeBaseChange(session.id, base)}
      worktreeRemoved={session.worktreeRemoved}
      onManageWorktrees={onManageWorktrees}
      onNewTerminal={() => onNewTerminal(session.id)}
      onModelChange={(harness, model) => {
        onModelChange(session.id, harness, model);
        const selected = resolveModel(harness, model);
        // A new key restarts the animation and its cleanup timer on every pick.
        const kind = isAstraModel(selected)
          ? "astra"
          : isOpus55Model(selected)
            ? "opus"
            : null;
        setModelWelcome(kind && { kind, run: ++modelWelcomeSequence.current });
      }}
      onModelSettingsChange={(settings) =>
        onModelSettingsChange(session.id, settings)
      }
      onRuntimeModeChange={(mode) => onRuntimeModeChange(session.id, mode)}
      canSaveDraft={
        (!remote || !!remoteFeatures?.draft) &&
        !session.busy &&
        !draftBlock &&
        !session.inboxAsk &&
        !session.inboxCard &&
        !session.noteCard &&
        !session.handoffCard
      }
      onSaveDraft={(text, attachments) =>
        onSaveDraft(session.id, text, attachments)
      }
      onSubmit={(text, attachments, options) => {
        if (!dockComposer) composerDockMotion.captureLaunch();
        return onSubmit(session.id, text, attachments, options);
      }}
      onBtwCommand={btw.openWith}
      onStop={() => onStop(session.id)}
      onCompactContext={() => onCompactContext(session.id)}
      onPlaceInFolder={(target) => onPlaceSessionInFolder(session.id, target)}
      queuedMessages={session.queuedMessages}
      queueStatus={session.queueStatus}
      sendingQueuedMessageId={session.sendingQueuedMessageId}
      queueKey={queueKey}
      onDeleteQueuedMessage={(messageId) =>
        onDeleteQueuedMessage(session.id, messageId)
      }
      onEditQueuedMessage={(messageId, text) =>
        onEditQueuedMessage(session.id, messageId, text)
      }
      onQueuedMessageEditingChange={(messageId) =>
        onQueuedMessageEditingChange(session.id, messageId)
      }
      onMoveQueuedMessage={
        onMoveQueuedMessage
          ? (messageId, index) =>
              onMoveQueuedMessage(session.id, messageId, index)
          : undefined
      }
      onSteerQueuedMessage={(messageId) =>
        onSteerQueuedMessage(session.id, messageId)
      }
      onResumeQueue={() => onResumeQueue(session.id)}
      usageLimit={session.usageLimit}
      onUsageLimitResume={() => onUsageLimitResume(session.id)}
      // The host has no timer for this and keeps the notice, so a chat it
      // runs shows neither button.
      onUsageLimitResumeAtReset={
        remoteSession
          ? undefined
          : (enabled) => onUsageLimitResumeAtReset(session.id, enabled)
      }
      onUsageLimitDismiss={
        remoteSession ? undefined : () => onUsageLimitDismiss(session.id)
      }
      usageLimitHandOff={limitHandOffProps(session, freshHandoff)}
      accountPick={session.accountPick}
      providerAccountId={session.providerAccountId}
      onUsageLimitAccountChange={
        onUsageLimitAccountChange
          ? (accountId) => onUsageLimitAccountChange(session.id, accountId)
          : undefined
      }
      onOpenFile={onOpenFile}
      busy={!!session.busy}
      getPrompts={monoTranscript.getPrompts}
      editLastTurnSupported={editLastTurnSupported}
      lastTurnRecall={turnRecall}
      onRecallLastTurnReady={(recall) => {
        recallLastTurnRef.current = recall;
      }}
      onEditingLastTurnChange={setEditingLastTurn}
    >
      {turnToolsEnabled ? (
        <RewindCodeBar
          key={session.codeRewind?.undoId}
          rewind={session.codeRewind}
          busy={!!session.busy}
          onUndo={onUndoRewind ? () => onUndoRewind(session.id) : undefined}
          getChatsToAsk={getChatsToAsk}
          onAskChatsToCommit={turnTools?.onAskChatsToCommit}
          onDismiss={
            onDismissRewind ? () => onDismissRewind(session.id) : undefined
          }
        />
      ) : null}
      {jobsStrip}
      {runpodStrip}
      {progressBar}
      {freshHandoffStrips(session, freshHandoff)}
    </Composer>
  );

  return (
    <div
      data-session-drop={session.id}
      data-session-empty={isEmpty}
      data-project-chat-background={!!projectBackground}
      data-project-background-effect={projectBackground?.effect}
      data-project-background-scope={projectBackground?.scope}
      style={projectBackgroundStyle}
      className={`${
        agent && !projectBackground ? "" : "chat-pane-background "
      }relative isolate flex h-full min-h-0 min-w-0 flex-1 flex-col`}
      onMouseDown={() => onFocus(session.id)}
    >
      {projectBackground?.effect === "gradient-blur" ||
      (!agent &&
        !projectBackground &&
        globalBackgroundPath &&
        globalBackgroundEffect === "gradient-blur") ? (
        <GradientBlurBackground />
      ) : null}
      {modelWelcome && visible ? (
        modelWelcome.kind === "astra" ? (
          <AstraWelcome key={modelWelcome.run} onDone={dismissModelWelcome} />
        ) : (
          <OpusWelcome key={modelWelcome.run} onDone={dismissModelWelcome} />
        )
      ) : null}
      {inSplit ? (
        <div
          data-split-header=""
          className={`flex h-9 shrink-0 touch-none items-center gap-1.5 border-b border-stroke px-2 select-none ${
            onPaneDragStart ? "cursor-grab active:cursor-grabbing" : ""
          }`}
          onPointerDown={(event) => {
            if (event.button !== 0 || !onPaneDragStart) return;
            if (
              (event.target as HTMLElement | null)?.closest("[data-no-drag]")
            ) {
              return;
            }
            onPaneDragStart(event);
          }}
        >
          {onPaneDragStart ? (
            <GripVertical
              className="size-3.5 shrink-0 text-content/35"
              strokeWidth={1.75}
            />
          ) : null}
          <span
            className={`size-2 shrink-0 rounded-full ${focused ? "bg-accent" : "bg-transparent"}`}
          />
          <span
            className="min-w-0 flex-1 truncate text-xs text-content"
            title={title}
          >
            {title}
          </span>
          <button
            type="button"
            title={`Close Pane (${MOD}W)`}
            aria-label="Close pane"
            data-no-drag
            className="grid size-5 shrink-0 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-content"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onClose(session.id);
            }}
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        </div>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {turnToolsEnabled && !session.worktreeRemoved ? (
            <MergeBackButton
              className="mx-auto flex w-full max-w-4xl shrink-0 flex-col items-end gap-2 px-4 pt-2"
              cwd={session.cwd}
              worktreeCwd={session.worktreeCwd}
              branch={session.branch}
              target={session.mergeTarget}
              busy={!!session.busy}
              onMergeBack={
                onMergeBack
                  ? () => onMergeBack(session.id, { waitForTurn: true })
                  : undefined
              }
              onAskAgentToFix={
                onAskAgentToFixMerge
                  ? (conflicts) => onAskAgentToFixMerge(session.id, conflicts)
                  : undefined
              }
              onAskChatsToCommit={
                onAskChatsToCommit
                  ? (ids) => onAskChatsToCommit("merge", ids)
                  : undefined
              }
            />
          ) : null}
          {session.linkedWorkItem?.kind === "pr" ? (
            <div className="mx-auto w-full max-w-4xl shrink-0 px-4 pt-2">
              <PrCard
                sessionId={session.id}
                linked={session.linkedWorkItem}
                canWatch={!remoteSession}
                onOpen={() => {
                  if (session.linkedWorkItem) {
                    onOpenLinkedWorkItem?.(session.linkedWorkItem, session.id);
                  }
                }}
              />
            </div>
          ) : null}
          <div
            ref={transcriptScope}
            className={`relative min-h-0 flex-1${
              dockComposer && !agent ? " transcript-composer-fade" : ""
            }`}
          >
            {visible && focused && !session.inboxAsk ? (
              <LinkedWorkItemUpdateNotice
                sessionId={session.id}
                card={session.linkedWorkItemUpdateCard}
                onAcknowledge={() => {
                  const updatedAt = session.linkedWorkItemUpdateCard?.updatedAt;
                  if (updatedAt != null) {
                    markLinkedSessionUpdateSeen(session.id, updatedAt);
                  }
                }}
                onDismiss={() =>
                  onLinkedWorkItemUpdateCardDismiss?.(session.id)
                }
                onOpenDiscussion={() => {
                  if (session.linkedWorkItem) {
                    onOpenLinkedWorkItem?.(session.linkedWorkItem, session.id);
                  }
                }}
                onAddToChat={(text) => addSelectionToChat(text, "plain")}
                onArchiveSession={
                  onArchiveSession
                    ? () => onArchiveSession(session.id, true)
                    : undefined
                }
                onDeleteSession={
                  onDeleteSession
                    ? () => onDeleteSession(session.id)
                    : undefined
                }
              />
            ) : null}
            {remoteSessionLoading ? null : isEmpty ? (
              agent ? (
                <div className="scrollbar-none h-full min-h-0 overflow-y-auto">
                  <MonoHeader agent={agent} greeting />
                </div>
              ) : session.inboxAsk ? (
                <div className="scrollbar-none h-full min-h-0 overflow-y-auto">
                  <DiscussionEmpty message="Explore this item with your agent." />
                </div>
              ) : (
                <EmptySession
                  cwd={session.cwd}
                  hasChatBackground={Boolean(
                    projectBackground || globalBackgroundPath,
                  )}
                  composer={
                    dockComposer ? undefined : (
                      <div
                        ref={composerDockMotion.centeredRef}
                        data-session-composer
                        data-session-busy={session.busy ? "" : undefined}
                      >
                        {suggestionChip}
                        {composer}
                      </div>
                    )
                  }
                />
              )
            ) : (
              <>
                <PooledTranscript
                  pool={transcriptPool}
                  sessionId={session.id}
                  onMouseDown={focusPane}
                >
                  <AddToTerminalContext.Provider value={addToTerminal}>
                  <ReviewChatProvider session={session}>
                  <TurnToolsContext.Provider value={turnTools}>
                    <AgentTranscript
                      blocks={
                        agent && !monoTranscript.viewingOlderPage
                          ? monoPendingTranscriptBlocks(
                              session,
                              monoTranscript.blocks,
                            )
                          : monoTranscript.blocks
                      }
                      sessionId={remoteSession ? undefined : session.id}
                      taskTarget={session.id}
                      historicalBlockIds={monoTranscript.historicalBlockIds}
                      initialTurns={monoPaged ? MONO_PAGE_TURNS : undefined}
                      pageSize={monoPaged ? MONO_PAGE_TURNS : undefined}
                      hasEarlier={monoTranscript.hasEarlier}
                      loadEarlierOnScroll={monoPaged}
                      onLoadEarlier={
                        monoPaged ? monoTranscript.loadEarlier : undefined
                      }
                      onReturnToLatest={
                        monoTranscript.viewingOlderPage
                          ? monoTranscript.latest
                          : undefined
                      }
                      busy={!!session.busy && !monoTranscript.viewingOlderPage}
                      visible={visible}
                      cwd={workCwd}
                      agentName={agent?.name}
                      onOpenArtifact={
                        onOpenArtifact
                          ? (id) => onOpenArtifact(session.id, id)
                          : undefined
                      }
                      agentMascot={agent}
                      bottomAligned={!!agent}
                      inlineWork={!!agent}
                      messageDeliveries={agent ? messageDeliveries : undefined}
                      onRetryMessage={
                        agent ? () => onResumeQueue(session.id) : undefined
                      }
                      onShowWork={
                        agent && onShowMonoActivity
                          ? (turnId, blocks) =>
                              onShowMonoActivity(session.id, turnId, blocks)
                          : undefined
                      }
                      activeWorkTurnId={monoActivityTurnId}
                      onOpenSession={
                        agent && onOpenMonoSession
                          ? (turnId, blocks, launchedId) =>
                              onOpenMonoSession(
                                session.id,
                                turnId,
                                blocks,
                                launchedId,
                              )
                          : undefined
                      }
                      launchedSessions={monoLaunchedSessions}
                      openSessionId={openMonoSessionId}
                      // A Mono's turn keeps copy, save as note and the time.
                      daySeparators={!!agent}
                      hideTurnMetrics={!!agent}
                      harness={session.harness}
                      model={session.model}
                      modelSettings={session.modelSettings}
                      pendingQuestion={!!session.pendingQuestion}
                      backgroundTasks={
                        // The jobs strip replaces the old "waiting on" line.
                        session.jobs?.length
                          ? undefined
                          : session.backgroundTasks
                      }
                      onApproval={session.worktreeRemoved ? undefined : approve}
                      onAddToChat={addSelectionToChat}
                      onSaveNote={notesEnabled ? saveNote : undefined}
                      onSendDraft={
                        draftBlock
                          ? (block) =>
                              onSubmit(
                                session.id,
                                block.text,
                                block.attachments ?? [],
                                {
                                  draftBlockId: block.id,
                                  ...(block.appRequestId
                                    ? { appRequestId: block.appRequestId }
                                    : {}),
                                },
                              )
                          : undefined
                      }
                      onRemoveDraft={
                        draftBlock
                          ? (block) => onRemoveDraft(session.id, block.id)
                          : undefined
                      }
                      onSaveSelectionNote={
                        notesEnabled ? saveSelectionNote : undefined
                      }
                      onOpenFile={onOpenFile}
                      onOpenDiff={onOpenDiff}
                      onOpenPlan={openPlan}
                      onBuildPlan={
                        session.worktreeRemoved ? undefined : buildPlan
                      }
                      planBuildTargets={!remote}
                      onSecondOpinion={
                        !agent &&
                        !session.inboxAsk &&
                        !session.worktreeRemoved &&
                        onSecondOpinion
                          ? (target, turn) =>
                              onSecondOpinion(session.id, target, turn)
                          : undefined
                      }
                      onHandoff={
                        !agent &&
                        !session.inboxAsk &&
                        !session.worktreeRemoved &&
                        onHandoff
                          ? (target, turn) =>
                              onHandoff(session.id, target, turn)
                          : undefined
                      }
                      onJumpToBottomChange={jumpVisibility.setVisible}
                      onJumpToBottomReady={onJumpToBottomReady}
                      onRevealReady={onRevealReady}
                      onNavigateReady={onNavigateReady}
                      onScrollerChange={setTranscriptScroller}
                      editingLastTurn={editingLastTurn}
                      onEditLastTurn={
                        editLastTurnSupported &&
                        !monoTranscript.viewingOlderPage
                          ? () => {
                              onFocus(session.id);
                              recallLastTurnRef.current?.();
                            }
                          : undefined
                      }
                      latestTurnAccessory={
                        reviewHidden || agent ? undefined : (
                          <SessionReview
                            sessionId={session.id}
                            editedPaths={editedPaths}
                            cwd={workCwd}
                            enabled={visible}
                            busy={!!session.busy}
                            undoLocked={
                              reviewUndoLocked ||
                              orchestrationRuns.some(
                                (run) =>
                                  (run.status === "active" ||
                                    run.status === "paused") &&
                                  (run.leadId === session.id ||
                                    run.tasks.some(
                                      (task) => task.sessionId === session.id,
                                    )),
                              )
                            }
                            onOpenDiff={onOpenDiff}
                            onCommit={onCommitChanges}
                          />
                        )
                      }
                    />
                  </TurnToolsContext.Provider>
                  </ReviewChatProvider>
                  </AddToTerminalContext.Provider>
                </PooledTranscript>
                {!session.inboxAsk ? (
                  <TranscriptFind
                    blocks={session.blocks}
                    visible={visible}
                    focused={focused}
                    onNavigate={navigateBlock}
                    onSearch={monoTranscript.search}
                    side={
                      session.linkedWorkItemUpdateCard &&
                      session.linkedWorkItemUpdateCard.status !== "loading"
                        ? "left"
                        : "right"
                    }
                  />
                ) : null}
                {/* One mark per message would crowd a Mono's endless chat. */}
                {agent ? null : (
                  <PromptOutline
                    blocks={session.blocks}
                    scope={transcriptScope}
                    scroller={transcriptScroller}
                    visible={visible}
                    revealBlock={revealBlock}
                  />
                )}
                <TranscriptJumpToBottom
                  visibility={jumpVisibility}
                  onJump={() => {
                    if (monoTranscript.viewingOlderPage) {
                      monoTranscript.latest();
                      requestAnimationFrame(() => jumpToBottomRef.current?.());
                    } else jumpToBottomRef.current?.();
                  }}
                />
              </>
            )}
          </div>
          {dockComposer ? (
            <div
              ref={composerDockMotion.dockedRef}
              data-session-composer
              data-session-busy={session.busy ? "" : undefined}
              inert={btw.open}
              className="mx-auto w-full max-w-4xl shrink-0"
            >
              {agent ? (
                <>
                  <MessageQueue
                    messages={visibleMonoCompletionMessages(session)}
                    status={session.queueStatus}
                    sendingId={session.sendingQueuedMessageId}
                    onDelete={(messageId) =>
                      onDeleteQueuedMessage(session.id, messageId)
                    }
                    onResume={() => onResumeQueue(session.id)}
                    variant="messages"
                  />
                  {session.pendingQuestion ? (
                    <QuestionForm
                      prompt={session.pendingQuestion}
                      onReply={replyQuestion}
                      onInteraction={(id) =>
                        onQuestionInteraction?.(session.id, id)
                      }
                    />
                  ) : null}
                  {session.usageLimit ? (
                    <MonoUsageLimitNotice
                      session={session}
                      onModelChange={(harness, model) =>
                        onModelChange(session.id, harness, model)
                      }
                      onAccountChange={
                        onUsageLimitAccountChange
                          ? (accountId) =>
                              onUsageLimitAccountChange(session.id, accountId)
                          : undefined
                      }
                      onResume={() => onUsageLimitResume(session.id)}
                      onResumeAtReset={(enabled) =>
                        onUsageLimitResumeAtReset(session.id, enabled)
                      }
                    />
                  ) : null}
                  {jobsStrip}
                  {runpodStrip}
                  {progressBar}
                  {!session.inboxAsk && !remoteSession ? (
                    <ReadyCard
                      sessionId={session.id}
                      project={session.cwd}
                      onOpenProjectHome={() => openProjectHome(session.cwd)}
                    />
                  ) : null}
                  <MonoComposer
                    key={session.id}
                    sessionId={session.id}
                    getPrompts={monoTranscript.getPrompts}
                    name={agent.name}
                    enabled={visible}
                    quoteRequest={quoteRequest}
                    onQuoteRequestConsumed={acknowledgeQuote}
                    onDraftChange={(text) => {
                      draftRef.current = text;
                    }}
                    focusToken={
                      focused && composerFocused
                        ? composerFocusToken
                        : undefined
                    }
                    onFocus={() => onFocus(session.id)}
                    onSubmit={(text, attachments) =>
                      onSubmit(session.id, text, attachments)
                    }
                    asks={
                      mono &&
                      monoDisplayState(session).status === "idle" &&
                      monoRested
                        ? monoAsks(mono)
                        : undefined
                    }
                    // The plan's usage, as the session footer shows it,
                    // which a Mono in full view covers. Its account moves
                    // with the usage-limit notice, not here. A narrow chat
                    // drops it first, then shows the model controls as icons.
                    tools={
                      monoComposerUsage ? (
                        <div className="flex shrink-0 items-center gap-0.5 text-[11px] text-content/55 @max-md:hidden">
                          <UsageChips
                            providers={monoUsageProviders(session.harness)}
                            session={{
                              id: session.id,
                              harness: session.harness,
                              model: session.model,
                              providerAccountId: session.providerAccountId,
                            }}
                            project={session.cwd}
                            accountPicker={false}
                            variant="composer"
                          />
                        </div>
                      ) : undefined
                    }
                    controls={
                      <>
                        <ModelPicker
                          sessionId={session.id}
                          busy={session.busy}
                          harness={session.harness}
                          model={session.model}
                          values={session.modelSettings}
                          allowedHarnesses={allowedModelHarnesses}
                          project={workCwd}
                          hideSettings
                          hotkeys={focused && !btw.open}
                          variant="text"
                          labelClassName="@max-sm:hidden"
                          onChange={(harness, model) =>
                            onModelChange(session.id, harness, model)
                          }
                          onSettingsChange={(settings) =>
                            onModelSettingsChange(session.id, settings)
                          }
                        />
                        <ModelControlPills
                          harness={session.harness}
                          model={session.model}
                          values={session.modelSettings}
                          variant="text"
                          labelClassName="@max-sm:hidden"
                          onSettingsChange={(settings) =>
                            onModelSettingsChange(session.id, settings)
                          }
                        />
                        {visible ? <CacheTimer chat={session} /> : null}
                        {/* A Mono is one long conversation; this is how full
                            its current thread is. It rotates threads itself,
                            so there is nothing to compact here. */}
                        <div className="grid size-6.5 place-items-center rounded-md transition-colors hover:bg-content/8">
                          <ContextMeter
                            usage={session.context}
                            usageTotals={session.usageTotals}
                            empty={isEmpty}
                          />
                        </div>
                      </>
                    }
                  />
                </>
              ) : (
                <>
                  {!session.inboxAsk && !remoteSession ? (
                    <ReadyCard
                      sessionId={session.id}
                      project={session.cwd}
                      onOpenProjectHome={() => openProjectHome(session.cwd)}
                    />
                  ) : null}
                  {suggestionChip}
                  {composer}
                </>
              )}
            </div>
          ) : null}
          <BtwSheet
            btw={btw}
            cwd={workCwd}
            visible={visible}
            origin={() =>
              composerDockMotion.dockedRef.current?.querySelector<HTMLElement>(
                "[data-composer-box]",
              ) ?? null
            }
            onSaveNote={notesEnabled ? saveNote : undefined}
            onOpenFile={onOpenFile}
            onOpenDiff={onOpenDiff}
          />
        </div>
        {!session.inboxAsk && onChecklistToggle ? (
          <ChecklistPane
            checklist={session.checklist}
            onToggle={(index) => onChecklistToggle(session.id, index)}
            onReorder={
              onChecklistReorder
                ? (order) => onChecklistReorder(session.id, order)
                : undefined
            }
          />
        ) : null}
      </div>
    </div>
  );
});

/** The providers whose plan usage a Mono on `harness` shows by its composer. */
function monoUsageProviders(harness: HarnessId): RateLimitProvider[] {
  return harness === "claude" ||
    harness === "codex" ||
    harness === "opencode" ||
    harness === "devin"
    ? [harness]
    : [];
}
