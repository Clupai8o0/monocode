import {
  useEffortAsks,
} from "../features/sessions/hooks/useEffortAsks";
import { useFreshHandoff } from "../features/sessions/hooks/useFreshHandoff";
import { useContinueElsewhere } from "../features/sessions/hooks/useContinueElsewhere";
import {
  endedForEffortRaise,
  withEffortChange,
} from "../features/sessions/model/effortAsk";
import { useMobileCommands } from "../features/mobile/hooks/useMobileCommands";
import { sessionConversationPage } from "../features/agent-app/model/sessionConversation";
import { appMessageTarget, canStartAppMessage, rememberMonoLaunch, sessionForAppRead } from "../features/agent-app/model/agentChat";
import { isChatAction, type ChatSummary } from "../features/agent-app/model/agentAppChats";
import { useMobileWorkspace } from "../features/mobile/hooks/useMobileWorkspace";
import { useSettingsSync } from "../features/sync/model/scheduler";
import { usePhoneHub } from "../features/phoneHub/model/usePhoneHub";
import { archiveFromPhone, runningOnMac } from "../features/phoneHub/model/projectArchive";
import { usePhoneMachines } from "../features/phones/model/usePhoneMachines";
import { useMachineUpkeep } from "../features/connections/model/machineUpkeep";
import { readMonoConversation } from "../features/monos/model/monoConversation";
import {
  acknowledgeMonoMessage,
  monoRelayMustWait,
  showMonoMessage,
} from "../features/monos/model/monoMessaging";
import {
  dismissQueuedMonoSessionCompletion,
  monoCompletionDismissals,
  monoSessionCompletionResult,
} from "../features/monos/model/monoSessionCompletion";
import { useMonoReports, useMonoWrites } from "../features/monos/hooks/useMonoReports";
import { acceptQuickLaunch } from "./model/quickLaunchSession";
import { useWorkspaceNavigation } from "./hooks/useWorkspaceNavigation";
import { attachedSessionIds, goingRunChatIds, hasScheduledResume, useIdleSessionDetach } from "./hooks/useIdleSessionDetach";
import { useModelRunExpiry } from "./hooks/useModelRunExpiry";
import { useProgressClock } from "../features/progress/hooks/useProgressClock";
import {
  activitySnapshot,
  sessionActivity,
  waitingHarnesses,
  workingHarnesses,
} from "./model/sessionActivity";
import { HarnessEventQueue } from "./model/harnessFlush";
import { noteStreamApplied } from "../features/sessions/model/streamingPerformance";
import { updateSessionState } from "./model/sessionState";
import { beginTabSwitch, commitTabSwitch } from "./model/navigationPerformance";
import {
  SessionStateContext,
  useWorkspaceSessionState,
} from "../features/sessions/model/sessionStateStore";
import {
  handleAgentApp,
  isFreshRead,
  canAccessAgentAppProject,
  habitTargetDenial,
  requireDelegationMode,
  type AppSessionListing,
  type AppSessionPlacement,
} from "../features/agent-app/model/agentApp";
import {
  operatorProject,
  operatorWorkspaceClient,
  operatorVerifyCommand,
  operatorReach,
  withCanonicalPaths,
  type OperatorPolicy,
} from "../features/agent-app/model/operatorPolicy";
import {
  loadOperatorPolicy,
  loadProjectAccess,
  runVerify as runOperatorVerify,
  subscribeOperatorPolicy,
} from "../features/agent-app/data/operatorPolicyStore";
import {
  formatTaskPatch,
  TASK_PATCH_LIMIT,
} from "../features/orchestration/model/orchestrationPatch";
import { effortNote, withEffortStay } from "../features/sessions/model/effortNote";
import { operatorNote } from "../features/agent-app/model/operatorNote";
import {
  forgetHtmlPreviewRules,
  HTML_PREVIEW_RULES,
  htmlPreviewRulesEpoch,
  markHtmlPreviewRulesSent,
  needsHtmlPreviewRules,
  noteHtmlPreviewContext,
} from "../features/files/model/htmlPreviewRules";
import { submitWithSettlement } from "./model/managedSubmission";
import {
  submitAfterProjectSync,
  type SubmissionAcceptance,
} from "./model/submissionAcceptance";
import type { CiRepairRequest } from "../features/inbox/model/ciRepair";
import { ciRepairSessions } from "../features/inbox/model/ciRepairSessions";
import { checkRepairChat, requestCiRepair } from "../features/inbox/model/ciRepairChat";
import { rebaseCiRepairs } from "../features/inbox/model/ciRepairTracking";
import { invoke } from "@tauri-apps/api/core";
import {
  orchestrationCheckoutCwd,
  leadError,
  orchestrationProjectCwd,
  orchestrator,
  shellPath,
  workspaceIdentity,
  type ControlOutcome,
} from "../features/orchestration/model/orchestration";
import { startCatalogAutoRefresh } from "../features/sessions/model/catalogAutoRefresh";
import { modelsFor } from "../features/sessions/model/models";
import {
  addTurnToTotals,
  countsTowardTotals,
} from "../features/sessions/model/usageMeters";
import { report } from "../platform/errors/report";
import { isHarnessAvailable } from "../integrations/harness/core/availability";
import {
  completeOrchestrationProposal,
  completeOrRepairOrchestrationProposal,
  orchestrationPlanningPrompt,
  orchestrationRepairPrompt,
  proposalBlock,
  validateOrchestrationSettings,
  withOrchestrationProposal,
  type OrchestrationProposal,
  type RolePicker,
} from "../features/orchestration/model/orchestrationPlan";
import { discoverOrchestrationSettings } from "../features/orchestration/model/orchestrationCatalog";
import {
  guidanceError,
  guidanceMessage,
  settleRequest,
} from "../features/orchestration/model/guidance";
import {
  loadRoleCatalogs,
  windowModelRoles,
  windowProjectClient,
  windowPickForRole,
  windowRolePicker,
} from "../features/orchestration/model/modelAvailability";
import {
  attachOrchestrationWorkers,
  consolidateOrchestrationTabs,
  prepareOrchestrationWorkerDetails,
  releaseOrchestrationWorker,
} from "../features/orchestration/model/orchestrationWorkspace";
import {
  OrchestrationActions,
  OrchestrationWorkers,
  type OrchestrationWorkerDetail,
} from "../features/orchestration/ui/OrchestrationActions";
import { flushSync } from "react-dom";
import { addReadyItem, markReadyStarted, readyItems } from "../features/projectHome/model/readyList";
import { findAppSource } from "../features/agent-app/data/appSource";
import { checkedReadyLaunch, readySessionId, setReadyStarter, takeReadyItem } from "../features/projectHome/model/readyStart";
import { ProjectHomeHost } from "../features/projectHome/ui/ProjectHomeHost";
import {
  notifyProjectHomeSessionsChanged,
  registerProjectHomeActions,
} from "../features/projectHome/model/homeActions";
import {
  EMPTY_CHECKLIST,
  checklistOpProblem,
  rankChecklistRows,
  toggleChecklistItem,
} from "../features/checklist/model/checklist";
import { progressOpProblem, runProgressClock } from "../features/progress/model/progress";
import { listen } from "@tauri-apps/api/event";
import { listenInThisWindow } from "../platform/tauri/ownWindowEvents";
import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message } from "@tauri-apps/plugin-dialog";
import {
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { useStableValue } from "../shared/hooks/useStableValue";
import { useDragResize } from "../shared/hooks/useDragResize";
import { beginLayoutTransition } from "../shared/lib/layoutTransition";
import { noteProjectStep, Sidebar } from "./shell/Sidebar";
import { useLearnDue } from "../features/learning/ui";
import { startLearnHubSync } from "../features/learning/model/hubSync";
import { startNotionSync } from "../features/learning/notion/sync";
import {
  chatProjectFor,
  LEARN_CHAT_EVENT,
} from "../features/learning/model/tutor";
import type { LearnChatRequest } from "../features/learning/model/types";
import { RunpodProgressSlot } from "../features/runpod/ui/RunpodProgressSlot";
import { chooseRunpodSetupAgent } from "../features/runpod/model/setupAgent";
import { requestRunpodChat, useRunpodSetupChat } from "../features/runpod/model/setupChat";
import { RUNPOD_CLIENT_NOTE, RUNPOD_NOTE } from "../features/runpod/model/runpodGuide";
import { connectRunpodChats } from "../features/runpod/model/runpodNotices";
import { ApprovalToasts } from "../features/sessions/ui/ApprovalToasts";
import { MachineHealthNotices } from "../features/machineHealth/ui/MachineHealthNotices";
import { holdForBreaker, pendingBreakerTrip } from "../features/machineHealth/model/breakerLoop";
import { HarnessUpdateNotice } from "../features/providers/ui/HarnessUpdateNotice";
import { AccountHealthNotice } from "../features/accountHealth/ui/AccountHealthNotice";
import { HealthSignInProvider } from "../features/accountHealth/ui/HealthActions";
import { isHealthNotification, startHealthLoop } from "../features/accountHealth/model/healthReminder";
import { recheckHealth } from "../features/accountHealth/model/healthStore";
import { NewLayoutNotice } from "./shell/NewLayoutNotice";
import { WhatsNewDialog } from "./shell/WhatsNewDialog";
import { MoveInOffer } from "../features/moveIn/ui/MoveIn";
import { onMessageAcceptance, showOnboarding, useOnboarding } from "../features/onboarding/model/onboarding";
import { ProviderSignInDialog } from "../features/sessions/ui/ProviderSignInDialog";
import {
  MonoViewActions,
  TitleBar,
  titleTabsEqual,
  type Tab as TitleTab,
} from "./shell/TitleBar";
import { useSleepChatDeps } from "../features/machineHealth/hooks/useSleepChatDeps";
import { toggleHealthPanel } from "../features/machineHealth/model/healthPanelStore";
import { HealthPanel } from "../features/machineHealth/ui/HealthPanel";
import {
  APP_VIEW_LABELS,
  appViewForTab,
  appViewTabId,
  isViewTab,
  monoForTab,
  monoTabId,
  nextDisplayedTabAfterClose,
  reconcileTitleTabOrder,
  type AppView,
} from "../features/workspace/model/appViewTabs";
import { AppViewSurface } from "../features/workspace/ui/AppViewSurface";
import { WindowControls } from "./shell/WindowControls";
import {
  MonoOverview,
  type MonoOverviewTab,
} from "../features/monos/ui/MonoOverview";
import {
  isLearnAction,
  mcpSource,
  mcpWallDenial,
  resolveMcpCall,
  type McpCaller,
} from "../features/agent-app/model/mcpAccess";
import { runMcpLearnCall } from "../features/agent-app/model/mcpLearn";
import {
  forgetPastChat,
  forgetPastChatEverywhere,
  isPastMonoChat,
  pastChats,
  rememberPastChat,
} from "../features/monos/model/monoPastChats";
import { applyReadableMonos } from "../features/monos/starters/readableMonos";
import { mergeStarterMonos } from "../features/monos/starters/mergeStarterMonos";
import { seedStarterMonos } from "../features/monos/starters/starterMono";
import { seedStarterHabits } from "../features/monos/starters/starterHabits";
import {
  beginMonoAccessLift,
  liftHabitAccess,
  monoChatsToLift,
} from "../features/monos/starters/monoFullAccess";
import { draftMonoSuggestion } from "../features/monos/suggest/useMonoSuggestion";
import { createPath } from "../platform/tauri/fs";
import { MonoSettingsDialog } from "../features/monos/ui/MonoSettingsDialog";
import { MonoActivityView } from "../features/monos/ui/MonoActivityView";
import {
  launchedSessionState,
  monoSpawnedSessions,
  type LaunchedSessionState,
  type LaunchedSessionView,
} from "../features/monos/model/monoSpawnedSessions";
import { groupMonoTurns } from "../features/sessions/model/transcriptActivity";
import {
  resolveMonoActivity,
  type MonoActivitySelection,
} from "../features/monos/model/monoActivity";
import { MenuBar } from "./shell/MenuBar";
import { FilePicker } from "../features/files/ui/FilePicker";
import {
  DeleteSessionDialog,
  type SessionDeleteChoice,
} from "../features/sessions/ui/DeleteSessionDialog";
import {
  type WorktreeFocus,
  useWorktreeFocus,
  worktreeFocus,
} from "../features/source-control/model/worktreeFocus";
import { useProjectDiffStats } from "../features/source-control/hooks/useProjectDiffStats";
import {
  assertWorktreeFilesClosed,
  bringBackWorktree,
  createOrchestrationWorktree,
  createWorktree,
  detachSessionWorktree,
  checkWorktreeRemoval,
  listWorktrees,
  namedWorktreeBranch,
  orchestrationWorktreeBranchName,
  removeOrchestrationBranch,
  removeOrchestrationWorktree,
  removeWorktree,
  renameWorktreeBranch,
  mergeTargetFor,
  sessionInWorktree,
  temporaryWorktreeBranchName,
  worktreeDeletedExternally,
  worktreeSessionIds,
  type Worktree,
} from "../features/source-control/model/worktrees";
import { UsageFooter } from "./shell/UsageFooter";
import { MessagesChip } from "../features/messages/ui/MessagesChip";
import {
  sendToAllAdapter,
} from "../features/messages/model/sendCandidates";
import { setMessageProjectResolver, setMessageReceiverResolver } from "../features/messages/model/messageLog";
import { peerReceiver } from "../features/messages/model/messageParties";
import { useProjectBranches } from "../features/source-control/hooks/useProjectBranches";
import { useInboxActivity } from "../features/inbox/hooks/useInboxUnseen";
import {
  applyInsetLayout,
  INSET_LAYOUT_DEFAULT,
  loadInsetLayout,
  loadProjectRailOpen,
  loadRightPanelOpen,
  loadRightPanelTab,
  loadRightPanelWidth,
  loadSessionSidebarOpen,
  RIGHT_PANEL_WIDTH_DEFAULT,
  RIGHT_PANEL_WIDTH_MAX,
  RIGHT_PANEL_WIDTH_MIN,
  saveRightPanelOpen,
  saveRightPanelTab,
  saveRightPanelWidth,
  subscribeInsetLayout,
  type RightPanelTab,
  saveProjectRailOpen,
  saveSessionSidebarOpen,
  type SidebarTabId,
} from "../features/settings/model/appearance";
import {
  loadProjectSidebarTab,
  saveProjectSidebarTab,
} from "../features/settings/model/projectSidebarTab";
import { HAS_NATIVE_GLASS, IS_MAC } from "../platform/tauri/platform";
import {
  applyUiScale,
  loadUiScale,
  saveUiScale,
  UI_SCALE_DEFAULT,
  zoomInUiScale,
  zoomOutUiScale,
} from "../features/settings/model/uiScale";
import { resolveZoomKeybinding } from "../features/settings/model/zoomKeybinding";
import { resolveAppShortcut } from "../features/settings/model/appShortcuts";
import { runUpdateFlow } from "./model/updater";
import {
  displayAttachments,
  prepareAttachments,
} from "../features/sessions/model/attachments";
import {
  basename,
  homeDir,
  notifyGitChanged,
  pickFolders,
  type GitFileDiffKind,
  type GitHistoryCommit,
} from "../platform/tauri/fs";
import {
  invalidateProjectFiles,
  prefetchProjectFiles,
  rememberOpenedFile,
  resolveFileOpenRequest,
  resolveOpenablePath,
} from "../features/files/model/fileIndex";
import {
  closeLeaf,
  closeSurfacePanes,
  findSurfacePane,
  firstLeafId,
  focusedFileTab,
  isolateTerminalPanes,
  isFilesystemTab,
  isCommitTab,
  isTerminalTab,
  leaf,
  leafIds,
  movePane,
  neighborLeafId,
  newEditorWorkspaceTab,
  newFileTab,
  newPlanTab,
  newTab,
  newTerminalFile,
  newTerminalWorkspaceTab,
  nextTerminalTitle,
  openChangesTab,
  openCommitTab,
  newAgentTab,
  openEditorTab,
  openSessionChangesTab,
  pinEditorFile,
  openWorkspaceFile,
  previewWorkspaceFile,
  openTerminalTab,
  removePane,
  resetTabToSession,
  replaceLeafId,
  setSplitRatio,
  siblingLeafId,
  splitPane,
  surfacePanes,
  updateTerminalTab,
  withSurfacePanes,
  type EditorPane,
  type FilePaneTab,
  type FocusDir,
  type PaneEdge,
  type SplitDir,
  type WorkspaceTab,
} from "../features/workspace/model/layout";
import {
  releaseNotesForVersion,
  releaseNotesTitle,
} from "./model/releaseNotes";
import { mergeOrderedSubset, orderByIds } from "../shared/lib/reorder";
import {
  addTerminalToDock,
  applyDockGridStyle,
  closeTerminalInDock,
  createProjectTerminal,
  dockTerminalIds,
  findProjectTerminal,
  focusedDockTerminalId,
  isVerticalDock,
  mapProjectTerminal,
  nextDockTerminalTitle,
  patchProjectTerminals,
  reorderDockTerminals,
  selectDockTerminal,
  withDockOpen,
  withDockSide,
  withDockSize,
  type DockSide,
  type ProjectTerminalDock as ProjectTerminal,
} from "../features/projects/model/projectTerminal";
import {
  applyGroupedReorder,
  insertTabBesideActive,
  removeTabFromGroup,
  tabGroupProject,
} from "../features/workspace/model/tabGroups";
import { type WindowTransferPayload } from "./model/windowTransfer";
import {
  confirmCloseTerminal,
  confirmCloseTerminals,
} from "../features/terminal/model/terminalClose";
import {
  listRunningTerminals,
  newTerminalCwd,
  terminalTabLabel,
  type TerminalMetaPatch,
} from "../features/terminal/model/terminalTab";
import {
  applyHarnessEvent,
  applyHarnessEvents,
  appendUser,
  appendSteerUser,
  bindHarnessSession,
  cancelHarnessTurn,
  canRewindHarnessLastTurn,
  canSteerHarness,
  rewindHarnessLastTurn,
  forgetHarnessSession,
  generateHarnessTitle,
  generateHarnessBranchName,
  migrateMonoCodexSession,
  isLiveHarness,
  latestTurnNeedsHarnessLogin,
  probeHarnessAvailability,
  refreshHarnessCatalogs,
  registerBuiltinHarnesses,
  promoteLastAssistantToPlan,
  respondHarnessApproval,
  respondHarnessQuestion,
  runHarnessTextPrompt,
  sendHarnessTurn,
  steerHarnessTurn,
  startHarnessBridge,
  stopHarnessSession,
  applyHarnessSettings,
  setDangerGuard,
  configureHarnessIdlePark,
  stopHarnessTextPrompts,
  stopStreaming,
  pickTextHarness, chatTextModel, projectTextModel,
  type HarnessEvent,
} from "../integrations/harness";
import { supportsHarnessLogin } from "../integrations/harness/core/authSupport";
import {
  dangerGuarded,
  enforcesDangerGuard,
} from "../integrations/harness/core/dangerGuard";
import {
  clearGuardLowered,
  guardLowered,
  markGuardLowered,
} from "../features/sessions/model/guardLowered";
import {
  appendPreparingHandoff,
  buildDeterministicHandoff,
  buildHandoffComposerCard,
  chooseHandoffBrief,
  completeHandoff,
  consumeHandoff,
  HANDOFF_TITLE,
  handoffTurnCard,
  isPreparingHandoff,
  pendingHandoff,
  pendingComposerSwitch,
  planComposerSwitch,
  sessionChildHarnesses,
  sessionThroughTurn,
  shouldAskOutgoingAgent,
  userMessagesAfterHandoff,
  wrapHandoffPrompt,
} from "../features/sessions/model/handoff";
import {
  type HandbackMeta,
} from "../features/sessions/model/sessionHandback";
import { requestOutgoingHandoff } from "../features/sessions/model/handoffTurn";
import { powerTimer } from "../features/power/model/powerTimers";
import {
  accountStartError,
  autoAccountPick,
  harnessQuotaUntil,
  primeAccountCandidates,
} from "../features/providers/model/autoAccount";
import { startQuotaSnapshotSync, watchClientSeatConfig } from "../features/providers/model/harnessQuotaWriter";
import { clientToday, createClientWall } from "../features/agent-app/data/clientWall";
import { registerProjectWall } from "../integrations/harness/core/projectWall";
import {
  projectChatsUseWorktrees,
} from "../features/sessions/model/projectProviders";
import {
  CLIENT_HARNESSES,
} from "../features/orchestration/model/modelRoles";
import {
  limitHoldsTurn,
  earlierLinks,
} from "../features/sessions/model/freshHandoff";
import {
  applyBtwHarnessEvent,
  btwTurnHarness,
  buildBtwPrompt,
  replaceBtwThread,
  sealBtwResponseBlocks,
  supportsBtwHarness,
} from "../features/sessions/model/btw";

import { isEditTool } from "../integrations/harness/core/preview";
import { withoutStaleEffort } from "../integrations/harness/providers/codex/accountModels";
import { sessionEditPaths } from "../features/sessions/model/checkpointEdits";
import {
  askEachOnce,
  blockingChatIds,
  chatsToAsk,
  commitRequest,
  nameBlockingChats,
  nameRewindBlockers,
} from "../features/sessions/model/rewindBlocked";
import { useSessionChangeTotals } from "../features/sessions/ui/SessionReview";
import { rewindTurnId } from "../features/sessions/ui/useSessionTurns";
import {
  afterRewind,
  afterUndo,
  afterUndoRefused,
  keepRewindNotes,
  pendingRewindNotes,
  rewindSessionCode,
  takeRewindNotes,
  undoRewind,
  userMessageNumber,
  withCheckpointTurnId,
} from "../features/sessions/model/turnHistory";
import {
  hasUnmergedWork,
  mergeWorktreeBack,
  worktreeMergeStatus,
  type MergeResult,
  type MergeStatus,
} from "../features/source-control/model/worktreeMerge";
import { waitUntilIdle } from "../features/source-control/model/waitUntilIdle";
import { CloseUnmergedDialog } from "../features/source-control/ui/CloseUnmergedDialog";
import { canMergeBack } from "../features/source-control/ui/MergeBackButton";
import {
  createEditedResendAttempt,
  createEditedResendCoordinator,
} from "../features/sessions/model/editLastTurn";
import {
  beginSessionTurn,
  finishSessionTurn,
  applySessionCheckpoint,
  forgetSessionCheckpoint,
  flushSessionCheckpoint,
  keepSessionChanges,
  notifyReviewChanged,
  sessionCheckpointCleanupSafe,
  sessionCheckpointFileDiff,
  sessionCheckpointStatus,
} from "../features/sessions/model/checkpoint";
import { notifyDirsChanged } from "../features/files/model/fileTree";
import {
  invalidateWatchedFiles,
  nudgeWatchedFiles,
} from "../features/files/model/fileWatch";
import {
  type EditorNavigationTarget,
  type OpenFileFn,
} from "../features/search/model/search";
import {
  findModel,
  keepModelSettings,
  mergeModelSettings,
  nativeModelId,
  preferredModelSettings,
  defaultSessionChoice,
  resolveModel,
  saveLastModelSettings,
  saveLastUsedModel, chosenModelId,
  saveRecentModelChoice,
} from "../features/sessions/model/models";

import {
  buildPlanPrompt,
  isProviderFailureText,
  planTitle,
  planTurnKey,
  planTurnPrompt,
} from "../features/sessions/model/plan";
import {
  displayPath,
  isEqualOrInside,
  pathKey,
  projectName,
  rebasePath,
  resolveWorkspacePath,
} from "../shared/lib/paths";
import {
  rebaseProjectData,
  removeProjectData,
} from "../features/projects/model/projectData";
import {
  forgetProjectLocation,
  rememberProjectLocation,
  synchronizeProjectLocation,
} from "../features/projects/model/projectLocation";
import {
  archiveProject,
  forgetProject,
  lastProjectPath,
  loadRecents,
  loadPinnedProjects,
  isLocalProject,
  isRemoteProjectPath,
  looksLikeProject,
  normalizeProjectPath,
  projectRailItems,
  collectRailProjects,
  replaceProjectPath,
  sameProjectPath,
} from "../features/projects/model/recents";
import { removeProjectGroupAssignment } from "../features/projects/model/projectGroups";
import { useProjectUseTracking } from "../features/projects/model/projectUse";
import {
  applyDetachPaneToTab,
  applyPlaceTabOnPane,
  applyPlaceSessionOnPane,
  filterTabsForProject,
  findOpenSessionTab,
  planWorkspaceTabClose,
  switchSessionInTab,
  workspaceTabCwd,
  workspaceTabOwnCwd,
  workspaceTabWorktree,
  focusedWorkspaceTabOwnCwd,
} from "../features/workspace/model/workspaceTabGroups";
import { applyAddToChatRequest } from "../features/sessions/model/addChatToWorkspace";
import { newWorkspaceSession } from "./model/newWorkspaceSession";
import {
  ADD_TO_CHAT_EVENT,
  type AddToChatRequest,
} from "../features/sessions/model/quoteDraft";
import {
  setSessionRefSources,
  type SessionRefSource,
} from "../features/sessions/model/sessionRefs";
import { createSessionRemover } from "../features/sessions/model/sessionRemoval";
import { shouldGenerateSessionTitle } from "../features/sessions/model/sessionTitle";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  sameProviderAccountId,
  supportsAccountProfiles,
  selectedProviderAccountId,
  supportsProviderAccounts,
  type ProviderAccountProvider,
} from "../features/providers/model/providerAccounts";
import {
  everyHarness,
  harnessLabel,
  harnessTitle,
  canReplaceSessionTitle,
  formatSessionTitle,
  habitTurnForSubmit,
  newDefaultSession,
  newSession,
  retargetSessionToProject,
  removeSessionDraft,
  sessionDisplayTitle,
  sessionDraftBlock,
  sessionWorkCwd,
  titleFromPrompt,
  type Attachment,
  type Block,
  type BtwThread,
  type HarnessId,
  type LinkedWorkItem,
  type ModelTarget,
  type PlanBuildTarget,
  type QueuedMessage,
  type RuntimeMode,
  type PlanStatus,
  type SecondOpinionMeta,
  type MonoSpawnedSession,
  type PendingRewindNote,
  type Session,
  type WorkspaceMode,
} from "../features/sessions/model/session";
import { isAddedHarness, OPEN_ADDED_AGENTS_EVENT } from "../features/sessions/model/addedAgents";
import { sendRefusal } from "../features/sessions/model/sendRefusal";

import {
} from "../features/sessions/model/messageQueue";
import {
  disposeRuntime,
  adoptWindowQueue,
  runtimeFor,
  runtimeOutgoing,
  type AppTurnHooks,
} from "../features/sessions/runtime/appRuntimes";
import {
  chatRuntime,
  finishesInTurn,
  runsElsewhere,
  runtimeEligible,
  takesSendOn,
  type Submit,
  type SubmitOptions,
} from "../features/sessions/runtime/chatTurns";
import {
  STOP_KILL_AFTER_MS,
} from "../features/sessions/runtime/runtimeTypes";
import {
  resumeUsageLimitedSession,
} from "../features/sessions/model/usageLimit";
import {
  heldChatsChanged,
  viewedChatState,
  viewsChat,
} from "../features/sessions/owner/chatOwnership";
import {
  anyRunsInAnotherWindow,
  RUNS_IN_ANOTHER_WINDOW,
  runsInAnotherWindow,
} from "../features/sessions/owner/chatOwnershipTauri";
import { acceptance, chatAsRun, chatsAsRun, elsewhereActions, NO_OWNER_COPY, ownerTook } from "../features/sessions/owner/chatWrite";
import { useHandbacks } from "../features/sessions/owner/useHandbacks";
import { useChatQueue, useQueueHolds, useResumeQueue } from "../features/sessions/hooks/useChatQueue";
import {
  useStopLimitedTurn,
  useUsageLimit,
  useUsageLimitEffects,
  useUsageLimitNotice,
  useUsageLimitQueue,
  useUsageLimitState,
} from "../features/sessions/hooks/useUsageLimit";
import { useAppChatOwnership } from "../features/sessions/owner/useAppChatOwnership";
import { useOpenSession } from "../features/sessions/owner/useOpenSession";
import { relayToOwner } from "../features/sessions/owner/viewedChat";
import { dropContextWindow } from "../features/sessions/model/contextUsage";
import {
  discardDraftSessionRecord,
  deleteSession,
  getSession,
  peekSession,
  readSession,
  listLinkedSessions,
  listSessionsByProject,
  persistFingerprint,
  rebaseProjectSessions,
  saveWorkspaceSnapshot,
  setSessionArchived,
  setSessionLinkedWorkItem,
  setSessionPinned,
  shouldPersistSession,
  upsertSession,
  flushSessionWrites,
  type SessionSummary,
} from "../features/sessions/data/sessionStore";
import { rememberLoadedSession, WindowModelRuns } from "../features/sessions/data/sessionCache";
import {
  TranscriptPool,
  TranscriptPoolOutlet,
} from "../features/sessions/ui/TranscriptPool";
import type { ModelRunOp } from "../features/sessions/model/modelRuns";
import { useInFlightList } from "../features/sessions/hooks/useInFlightList";
import { hiddenApprovalNotices } from "../features/notifications/model/approvalToast";
import { useSessionReminders } from "../features/notifications/hooks/useSessionReminders";
import { pullRequestToAutoLink } from "../features/prWatch/model/prOpened";
import { usePrCards } from "../features/prWatch/hooks/usePrCards";
import { usePrWatch } from "../features/prWatch/hooks/usePrWatch";
import { ReminderNotices } from "../features/sessions/ui/ReminderNotices";
import { useUnseenFinishedSessions } from "../features/sessions/hooks/useUnseenFinishedSessions";
import { compareLiveAgents, liveAgentsFromSessions } from "../features/sessions/model/liveAgents";
import {
  hiddenWorkPaths,
  publishProjectWork,
} from "../features/sessions/model/projectWork";
import { useUnseenReplyCounts } from "../features/sessions/hooks/useUnseenReplyCounts";
import {
  loadNotificationsEnabled,
  NOTIFICATION_CLICK_EVENT,
  announceSessionFinished,
  probeNotificationPermission,
  setWindowFocused,
} from "../features/notifications/model/notifications";
import { useNeedsYou } from "../features/needsYou/hooks/useNeedsYou";
import { loadedWithoutTab, nextKeptNeeds } from "../features/needsYou/model/keepLoaded";
import { useMovableControls } from "../features/needsYou/ui/MovableControls";
import { NeedsYouControl } from "../features/needsYou/ui/NeedsYouControl";
import {
  NeedsSmokeLedger,
  needsSmokeLedgerOn,
} from "../features/needsYou/ui/NeedsSmokeLedger";
import {
  type ArchiveMode,
  archiveSelected,
  NEEDS_ANSWER,
  noteArchiveRefusal,
  noteArchiveRefusalIfNone,
} from "../features/tidy/model/archiveRefusals";
import { folderBeingRemoved } from "../features/tidy/model/folderCleanup";
import { noteArchiveMerged } from "../features/tidy/model/archiveUndo";
import { mergeForTidy } from "../platform/tauri/worktreeTidy";
import { TidyControl } from "../features/tidy/ui/TidyControl";
import {
  NEEDS_KINDS,
  type NeedsKind,
} from "../features/needsYou/model/needsYou";
import { archiveFocusedSession } from "../features/sessions/model/archiveShortcut";
import {
  adjacentItemId,
  deferUnhandledEscape,
  focusedBusyAgentSessionId,
  shouldHandleListNavigation,
  shouldStopFocusedTurnOnEscape,
  tabCommand,
  tabCommandForKeybinding,
  tabCommandKeybinding,
} from "../features/workspace/model/tabKeys";
import {
  canTabVisitBack,
  canTabVisitForward,
  emptyTabVisitHistory,
  pruneTabVisitHistory,
  recordTabVisit,
  tabVisitBack,
  tabVisitForward,
  type TabVisitHistory,
} from "../features/workspace/model/tabVisitHistory";
import { preparePrompt } from "../features/sessions/model/promptPreparation";
import {
  consumeOperatorCommand,
  operatorEnabledInThread,
} from "../features/sessions/model/operatorCommand";
import {
  createMono,
  findMono,
  monoWorksOn,
  isMonoSession,
  listMonos,
  loadOpenMono,
  monoForSession,
  monoLook,
  monoDisplayState,
  monosSnapshot,
  monoState,
  removeMono,
  saveOpenMono,
  subscribeMonos,
  type MonoState,
} from "../features/monos/model/mono";
import {
  loadMonoFiles,
  MONO_PROMPT_VERSION,
  planAgentContext,
  monoContext,
  monoTurn,
  readAgentFile,
  recordAgentContext,
  writeAgentFile,
} from "../features/monos/model/monoFiles";
import { useMonoHabits } from "./hooks/useMonoHabits";
import { useFloatingMono } from "./hooks/useFloatingMono";
import {
  dropRelays,
  habitPostsContext,
  habitRunMono,
  isHabitRun,
  noteHabitRunLaunch,
  relayApproval,
  loadHabits,
  unseenHabitPosts,
  updateHabits,
} from "../features/monos/model/monoHabits";
import {
  loadMonoRotation,
  planRotation,
  rotationReason,
  saveMonoRotation,
} from "../features/monos/model/monoRotation";
import {
  detachMonoTabs,
  ensureMonoSession,
  ensurePersistedMonoSession,
  resetMonoSession,
} from "../features/monos/model/monoWorkspace";
import {
  warmNativeSkills,
  isNativeCommandPrompt,
} from "../features/skills/model/skills";
import { nativeSkillContextForSession } from "../features/sessions/model/sessionSkills";
import {
  loadSessionFolders,
  placeSessionInFolder,
  saveSessionFolders,
  type SessionFolderTarget,
} from "../features/sessions/model/sessionFolders";
import {
  ADD_NOTE_TO_CHAT_EVENT,
  NOTES_CHANGED_EVENT,
  composeNoteMessage,
  loadNotes,
  noteCardMeta,
  upsertNote,
  type NoteComposerCard,
} from "../features/notes";
import {
  getArtifact,
  saveArtifact,
  artifactCards,
  removeArtifactCard,
  ARTIFACT_DELETED_EVENT,
} from "../features/artifacts/artifacts";
import { postArtifactCard } from "../features/artifacts/postArtifactCard";
import type { MonoChangesRequest } from "../features/monos/ui/MonoChangesView";
import {
  claimDueAutomations,
  listAutomations,
  recoverAutomationRuns,
  updateAutomationRun,
  type Automation,
  type AutomationRun,
} from "../features/automations/model/automations";
import { saveAutomationRunResult } from "../features/automations/model/automationRunResult";
import { useQuickComposerLaunches } from "../features/quick-composer/hooks/useQuickComposerLaunches";
import type { QuickLaunch } from "../features/quick-composer/model/quickComposer";
import { claimInboxAutomationRuns } from "../features/automations/model/automationEvents";
import {
  SECOND_OPINION_TITLE,
  buildSecondOpinionRequest,
  harnessForTurn,
  turnEditedFiles,
  turnUserRequest,
} from "../features/sessions/model/secondOpinion";

import { PaneTree } from "../features/workspace/ui/PaneTree";
import { SessionPane } from "../features/sessions/ui/SessionPane";
import { SessionSurface } from "../features/sessions/ui/SessionSurface";
import {
  insertIntoTerminal,
  terminalAtPrompt,
} from "../features/terminal/model/terminalInsert";
import { getPtyStatus, ptyShellInDir } from "../platform/tauri/pty";
import { ProjectTerminalDock } from "../features/terminal/ui/ProjectTerminalDock";
import { lazySurface } from "../shared/ui/lazySurface";
import { preloadNavigationWhenIdle } from "./model/preloadNavigation";
import { requestTranscriptJump } from "../features/sessions/model/transcriptJump";
import type { SettingsAnchor } from "../features/settings/ui/SettingsView";
import { OPEN_MODEL_PROVIDERS_EVENT } from "../features/providers/model/modelProviders";
import { OPEN_PROJECT_SETTINGS_EVENT } from "../features/projects/model/projectSettingsOpen";
import {
  OPEN_CONNECTIONS_EVENT,
  OPEN_REMOTE_PROJECT_EVENT,
  REMOTE_HISTORY_UPDATED,
  cachedRemoteSessionSummary,
  refreshRemoteMachines,
  rememberRemotePendingWorktree,
  rememberRemoteSession,
  remotePendingWorktree,
  remoteTabCwd,
  remoteSessionFor,
} from "../features/connections/model/connections";
import { LOCAL_ENGINE_STATUS_EVENT } from "../features/connections/model/localEngine";
import {
  watchAddedAgents,
  watchLocalEngineAgents,
} from "../features/addedAgents/model/addedAgentsSync";
import { useCliEngineProjects } from "../features/connections/model/cliProjects";
import { engineChatSession, useEngineChatWork, type EngineChatWork } from "../features/connections/model/engineChats";
import { useEngineFinishAlerts } from "../features/connections/model/engineFinishAlerts";
import { localFolderFor, rememberRailProject, resumeRailProject } from "../features/connections/model/localEngineProjects";
import { hostChatDraftKey, moveComposerDraft } from "../features/sessions/model/draftCache";
import { savedDraft } from "../features/sessions/data/chatStateStore";
import { isLocalEngineEnvironment, onRailFoldersChange, railFolderRevision } from "../features/connections/model/localFolder";
import {
  buildRemotePlan,
  remoteSessionActions,
} from "../features/connections/model/remoteSessionActions";
import { mirrorRemoteIdentity, remoteSessionState } from "../features/connections/model/remoteSessionState";
import { findRemoteSessionTab } from "../features/connections/model/remoteSessionTabs";
import {
  remotePath,
  remoteProjectFor,
  remoteSessionGitCwd,
} from "../features/connections/model/remoteProjects";
import type { HostSession, UpdateSessionCommand } from "../features/connections/model/protocol";
import { AddRemoteProjectDialog } from "../features/connections/ui/AddRemoteProjectDialog";
import { loadRemoteWorker } from "../features/connections/ui/RemoteSession";
import type { ConnectableInboxSource } from "../features/inbox/model/inboxFilters";
import type { InboxSessionPortal } from "../features/inbox/ui/InboxDiscussionPanel";
import { inboxAskKey, inboxAskPrompt } from "../features/inbox/model/inboxAsk";
import {
  githubWorkItemThread,
  inboxComposerCard,
  type InboxItem,
} from "../features/inbox/model/githubTasks";
import {
  linkedWorkItemFromAutomationEvent,
  linkedWorkItemFromInboxItem,
  resolveLinkedWorkItem,
} from "../features/sessions/model/sessionWorkItem";
import {
  completeLinkedWorkItemUpdateCard,
  failLinkedWorkItemUpdateCard,
  pendingLinkedWorkItemUpdateCard,
  type LinkedWorkItemUpdateCard,
} from "../features/inbox/model/linkedWorkItemActivity";
import type { LinkedSessionUpdate } from "../features/inbox/model/linkedSessionUpdates";
import { markLinkedSessionUpdateSeen } from "../features/inbox/model/linkedSessionSeen";
import { inboxTrackerDescription } from "../features/inbox/model/inboxContext";
import {
  gitlabWorkItemDetails,
  peekGitlabWorkItemDetails,
} from "../features/inbox/model/gitlab";
import {
  azureDevOpsWorkItemDetails,
  peekAzureDevOpsWorkItemDetails,
} from "../features/inbox/model/azureDevOps";
import {
  loadCloseToTray,
  loadAutosave,
  loadCollapsedProjectRailMode,
  loadProjectRailSort,
  subscribeProjectRailSort,
  loadFileTabMode,
  loadNotesEnabled,
  loadMonosEnabled,
  subscribeMonosEnabled,
  loadDiffViewer,
  loadSavedFollowUpBehavior,
  loadIdleAgentLimit,
  loadKeybindingOverrides,
  loadSettingsSection,
  keybindingPressed,
  matchCustomKeybinding,
  saveSettingsSection,
  saveAutosave,
  subscribeNotesEnabled,
  type CollapsedProjectRailMode,
  type ProjectRailSort,
  type SettingsSectionId,
} from "../features/settings/model/settings";
import { isFeatureOn, useFeature } from "../features/switches/model/featureSwitches";
import {
  handleEditorFindKey,
  openFindInActiveEditor,
} from "../features/files/editor/editorSearch";

import {
  mergeHistorySummary,
  mergeProjectHistorySummary,
  replaceProjectHistory,
  historyWithLiveSessions,
  sameSessionSummaries,
  summaryFromSession,
} from "../features/sessions/data/sessionHistory";
import {
  CONTINUE_PROMPT,
} from "../features/sessions/model/inFlight";
import {
  isBlankSession,
  reconcileProjectReturn,
  type ProjectReturnMemory,
} from "../features/projects/model/projectReturn";
import {
  planProjectOpenRun,
  type ProjectOpenStep,
} from "../features/projects/model/projectOpenRun";
import {
  collectWorkspaceSnapshot,
  workspaceSnapshotKey,
} from "../features/workspace/model/workspaceSnapshot";
import type { InstalledUpdate } from "./model/updateNotice";
import {
  bindResumedSessions,
  closeBusyWindow,
  closeCurrentWindow,
  confirmReload,
  hasInFlightSessions,
  hideCurrentWindow,
  isAppQuitting,
  isQuitSaving,
  persistLiveTranscripts,
  persistQuitState,
  reapWindowRuntime,
  setQuitWorkspace,
  type ResumedWorkspace,
} from "./model/appLifecycle";
import {
  useCutOffTurns,
  useRestoreCutOffTurns,
} from "../features/sessions/runtime/useCutOffTurns";
import { useCompaction } from "../features/sessions/runtime/useCompaction";
import {
  useLocalTurnCancel,
  useTurnStop,
  useReleaseMovedRuntime,
} from "../features/sessions/runtime/useTurnStop";
import {
  useChatAnswers,
  useQuestionInteraction,
} from "../features/sessions/hooks/useChatAnswers";
import { useTurnHooks } from "../features/sessions/runtime/useTurnHooks";
import { trackSessionEdits } from "../features/sessions/runtime/trackSessionEdits";

const SearchView = lazySurface(
  async () => {
    const module = await import("../features/search/ui/SearchView");
    return { default: module.SearchView };
  },
  { suspense: false },
);
const SettingsView = lazySurface(
  async () => {
    const module = await import("../features/settings/ui/SettingsView");
    return { default: module.SettingsView };
  },
  { suspense: false },
);
const InboxView = lazySurface(
  async () => {
    const module = await import("../features/inbox/ui/InboxView");
    return { default: module.InboxView };
  },
  { suspense: false },
);
const LinkedWorkItemPanel = lazySurface(async () => {
  const module = await import("../features/inbox/ui/InboxView");
  return { default: module.LinkedWorkItemPanel };
});
const NotesView = lazySurface(
  async () => {
    const module = await import("../features/notes/ui/NotesView");
    return { default: module.NotesView };
  },
  { suspense: false },
);
const AutomationsView = lazySurface(
  async () => {
    const module = await import("../features/automations/ui/AutomationsView");
    return { default: module.AutomationsView };
  },
  { suspense: false },
);

const LearnView = lazySurface(
  async () => {
    const module = await import("../features/learning/ui/LearnView");
    return { default: module.LearnView };
  },
  { suspense: false },
);
const PlayView = lazySurface(
  async () => {
    const module = await import("../features/games/ui/GamesView");
    return { default: module.GamesView };
  },
  { suspense: false },
);
const GamesDock = lazySurface(async () => {
  const module = await import("../features/games/ui/GamesDock");
  return { default: module.GamesDock };
});

// Keep the pack subscription out of App and off entirely when disabled.
function LearnSidebar(props: ComponentProps<typeof Sidebar>) {
  const learnDue = useLearnDue();
  return <Sidebar {...props} learnDue={learnDue} />;
}

type LinkedWorkItemPanelState = {
  item: LinkedWorkItem;
  sessionId: string;
  cwd: string;
};

function withPlanStatus(
  session: Session,
  blockId: string,
  status: PlanStatus,
): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) =>
      block.id === blockId && block.role === "plan"
        ? {
            ...block,
            plan: { ...(block.plan ?? { status: "ready" }), status },
          }
        : block,
    ),
  };
}

function lastAssistantTextInTurn(session: Session): string {
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    const block = session.blocks[index];
    if (session.queuedMessages?.some((message) => message.blockId === block.id))
      continue;
    if (block.role === "user" && (block.sentAt == null || block.startedAt != null)) return "";
    if (block.role === "assistant" && block.text.trim()) return block.text;
  }
  return "";
}

function setsEqual<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

const RUNPOD_SEED = "/runpod ";

// Restored tabs keep unsent text and the stash separately from the session stub.
function hasRunpodDraft(chat: Session): boolean {
  if (chat.composerSeed === RUNPOD_SEED) return true;
  if (!isBlankSession(chat)) return false;
  const draft = savedDraft(chat.id);
  return !!draft && [draft.text, draft.stash].some(
    (text) => text && consumeOperatorCommand(text).runpod,
  );
}

// A pane without a sent turn can still hold a draft, attachments or a card.
function canReplacePane(chat: Session | undefined): boolean {
  return !!chat && isBlankSession(chat) && !chat.composerSeed &&
    !chat.noteCard && !chat.inboxCard && !chat.handoffCard && !savedDraft(chat.id);
}

function userTurnCards(
  noteCard: NoteComposerCard | undefined,
  secondOpinion?: SecondOpinionMeta,
) {
  if (!noteCard && !secondOpinion) return undefined;
  return {
    ...(secondOpinion ? { secondOpinion } : {}),
    ...(noteCard ? { noteCard: noteCardMeta(noteCard) } : {}),
  };
}

function withHarnessChoice(
  session: Session,
  harness: HarnessId,
  model: string,
  modelSettings: Record<string, string>,
): Session {
  return {
    ...session,
    harness,
    model,
    modelSettings,
    title:
      session.blocks.length === 0
        ? harnessLabel(harness)
        : formatSessionTitle(
            harness,
            sessionDisplayTitle(session.title, session.harness),
          ),
    ...(session.model === model
      ? {}
      : { context: dropContextWindow(session.context) }),
    ...(session.harness === harness
      ? {}
      : { providerSessionId: undefined, providerAccountId: undefined }),
  };
}

function withPlanBuildTarget(
  session: Session,
  target: PlanBuildTarget,
): Session {
  const resolved = resolveModel(target.harness, target.model);
  const modelSettings = mergeModelSettings(resolved, target.modelSettings);
  const plan = planComposerSwitch(session, target.harness);
  const next = withHarnessChoice(
    session,
    target.harness,
    resolved.id,
    modelSettings,
  );

  if (plan.kind === "arm") {
    return { ...next, pendingSwitch: plan.pending };
  }
  if (plan.kind === "revert") {
    return {
      ...next,
      pendingSwitch: undefined,
      ...(plan.restoreProviderSessionId
        ? { providerSessionId: plan.restoreProviderSessionId }
        : { providerSessionId: undefined }),
      ...(plan.restoreProviderAccountId
        ? { providerAccountId: plan.restoreProviderAccountId }
        : { providerAccountId: undefined }),
    };
  }
  if (plan.kind === "empty") {
    return { ...next, pendingSwitch: undefined };
  }
  return next;
}

function openSessionIds(tabs: WorkspaceTab[]): Set<string> {
  const ids = new Set<string>();
  for (const tab of tabs) {
    for (const id of leafIds(tab.layout)) ids.add(id);
  }
  return ids;
}

/** Chats that can be using a folder. A host chat's shell stays in memory after
 * its tab closes but no longer follows the chat, so it says nothing. */
function chatsInUse(sessions: Session[], tabs: WorkspaceTab[]): Session[] {
  const open = openSessionIds(tabs);
  const used = sessions.filter(
    (session) => !isRemoteProjectPath(session.cwd) || open.has(session.id),
  );
  return used.length === sessions.length ? sessions : used;
}

function openSessionHarnesses(sessions: readonly Session[]): HarnessId[] {
  return [...new Set(sessions.map((session) => session.harness))];
}

function filesInWorkspaceTabs(tabs: readonly WorkspaceTab[]): FilePaneTab[] {
  return tabs.flatMap((tab) => [
    ...tab.editorPanes.flatMap((pane) => pane.files),
    ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
  ]);
}

/** Stable empty tab list for the title bar while a Mono is in full view. */
const NO_TITLE_TABS: [] = [];

/** Native sheet. `window.confirm` is swallowed when a macOS menu accelerator fires. */
function confirmDiscardUnsaved(message: string): Promise<boolean> {
  return ask(message, { title: "Clupiler", kind: "warning" });
}

// Register capabilities before composer hooks choose their discovery strategy.
registerBuiltinHarnesses();
// A Mono and its habit runs have full access, but a shell command that
// cannot be undone still asks first.
// A chat a Mono set aside keeps the check with the access it had.
setDangerGuard(
  (sessionId) =>
    isMonoSession(sessionId) ||
    isHabitRun(sessionId) ||
    isPastMonoChat(sessionId),
);

type AppProps = {
  clientSeatPath?: string;
  windowTransfer?: WindowTransferPayload | null;
  resumed?: ResumedWorkspace | null;
  installedUpdate?: InstalledUpdate | null;
  history?: SessionSummary[];
  historyCwd?: string | null;
};

/** The worktree a project's workspace currently shows. */
function currentWorkspace(project: string): string {
  return worktreeFocus(project)?.path ?? project;
}

/** Slot 2 jobs strip: stop one background job. Module level, so panes stay memoized. */
function onStopJob(sessionId: string, jobId: string): void {
  runtimeFor(sessionId)?.dispatch({ type: "job.stop", id: jobId });
}

const SetupSentence = lazy(() => import("../features/onboarding/ui/SetupSentence"));

export default function App(props: AppProps) {
  return (
    <Suspense fallback={null}>
      <Workspace {...props} />
    </Suspense>
  );
}

function Workspace({
  clientSeatPath,
  windowTransfer = null,
  resumed = null,
  installedUpdate = null,
  history: bootHistory = [],
  historyCwd: bootHistoryCwd = null,
}: AppProps) {
  const onboarding = useOnboarding();
  const [openedProject, setProjectCwd] = useState(
    () =>
      windowTransfer?.projectCwd ??
      resumed?.projectCwd ??
      lastProjectPath() ??
      "~",
  );
  // A chat the local engine runs, such as one started on a phone, is part of
  // its folder on this computer: opening it keeps the folder's tabs in place.
  const railFolderChanges = useSyncExternalStore(
    onRailFoldersChange,
    railFolderRevision,
  );
  const projectCwd = localFolderFor(openedProject);
  const [recents, setRecents] = useState(() =>
    resumed?.projectCwd && looksLikeProject(resumed.projectCwd)
      ? resumeRailProject(resumed.projectCwd)
      : loadRecents(),
  );
  const [seed] = useState(() => {
    const cwd = lastProjectPath() ?? "~";
    const session = newDefaultSession(cwd);
    const tab = newTab(session.id);
    return { session, tab };
  });
  const { sessions, setSessions, sessionsRef, store: sessionState } =
    useWorkspaceSessionState(
      () => windowTransfer?.sessions ?? resumed?.sessions ?? [seed.session],
    );
  const [sessionDeleteDialog, setSessionDeleteDialog] = useState<{
    title: string;
    unusedWorktree: string;
    resolve: (choice: SessionDeleteChoice) => void;
  }>();
  const [unmergedDialog, setUnmergedDialog] = useState<
    | {
        branch: string;
        target: string;
        status: MergeStatus;
        resolve: (choice: "merge" | "keep" | "discard" | "cancel") => void;
      }
    | undefined
  >();
  const switchingWorktrees = useRef(new Map<string, string>());
  const removingWorktreePaths = useRef(new Set<string>());
  const deleteConfirmationPending = useRef(false);
  const [tabs, setTabs] = useState<WorkspaceTab[]>(
    () => windowTransfer?.tabs ?? resumed?.tabs ?? [seed.tab],
  );
  const [projectTerminals, setProjectTerminals] = useState<ProjectTerminal[]>(
    () => windowTransfer?.projectTerminals ?? resumed?.projectTerminals ?? [],
  );
  /** Dock side a brand-new project's terminal starts with, persisted in the workspace snapshot. */
  const [lastDockSide, setLastDockSide] = useState<DockSide | null>(
    () => resumed?.lastDockSide ?? null,
  );
  const lastDockSideRef = useRef(lastDockSide);
  lastDockSideRef.current = lastDockSide;
  const [projectTerminalFocused, setProjectTerminalFocused] = useState(false);
  const [activeTabId, setActiveTabIdState] = useState(
    () => windowTransfer?.activeTabId ?? resumed?.activeTabId ?? seed.tab.id,
  );
  const [monoViewId, setMonoViewId] = useState<string | null>(null);
  // A Mono opens with its overview beside the chat until it is hidden.
  const [monoOverviewOpen, setMonoOverviewOpen] = useState(true);
  const [monoOverviewTab, setMonoOverviewTab] =
    useState<MonoOverviewTab>("sessions");
  const monoOverviewOpenRef = useRef(monoOverviewOpen);
  monoOverviewOpenRef.current = monoOverviewOpen;
  const monoOverviewTabRef = useRef(monoOverviewTab);
  monoOverviewTabRef.current = monoOverviewTab;
  // The Mono whose settings dialog is open; another Mono's view closes it.
  const [monoSettingsFor, setMonoSettingsFor] = useState<string | null>(null);
  // A document opened from the chat shows on the overview's Documents tab,
  // the same page the tab opens it on.
  const onOpenMonoArtifact = useCallback((_sessionId: string, id: string) => {
    setMonoShownSession(null);
    setMonoOverviewDocument(id);
    setMonoOverviewTab("documents");
    setMonoOverviewOpen(true);
  }, []);
  // What the overview's Changes tab was last asked to show.
  const [monoChangesRequest, setMonoChangesRequest] =
    useState<MonoChangesRequest>({});
  const prepareMono = useCallback((monoId: string, source?: Session) =>
    ensurePersistedMonoSession(monoId, {
      home: homeDir,
      load: async (id) =>
        sessionsRef.current.find((entry) => entry.id === id) ?? peekSession(id),
      saved: peekSession,
      persist: (session) => upsertSession(session, { allowEmptyMono: true }),
      create: (cwd) => source
        ? newSession(source.harness, cwd, source.model, source.runtimeMode, source.modelSettings)
        : newDefaultSession(cwd),
      runtimeMode: source?.runtimeMode,
      add: (created) => {
        sessionsRef.current = [...sessionsRef.current, created];
        setSessions(sessionsRef.current);
      },
    }), [sessionsRef, setSessions]);
  const [startersReady, setStartersReady] = useState(false);
  useEffect(() => {
    // The engine registers "This Mac · background" a few seconds after launch;
    // a machine list read before that must be read again.
    const listening = listen(LOCAL_ENGINE_STATUS_EVENT, refreshRemoteMachines);
    return () => {
      void listening.then((unlisten) => unlisten());
    };
  }, []);
  useEffect(() => watchAddedAgents(), []);
  useEffect(() => watchLocalEngineAgents(), []);
  // Slot 10: a project the `monocode` CLI made joins the rail once, heard on
  // the engine's existing watch.
  const engineChats = useCliEngineProjects(() => setRecents(loadRecents()));
  const engineChatsRef = useRef(engineChats);
  engineChatsRef.current = engineChats;
  useEffect(() => {
    const listening = listen<string>(
      ARTIFACT_DELETED_EVENT,
      ({ payload: id }) => {
        const previous = sessionsRef.current;
        const updated = previous.map((session) =>
          removeArtifactCard(session, id),
        );
        if (updated.some((session, index) => session !== previous[index])) {
          sessionsRef.current = updated;
          setSessions(updated);
        }
        setMonoOverviewDocument((current) => (current === id ? null : current));
      },
    );
    return () => {
      void listening.then((unlisten) => unlisten());
    };
  }, []);
  const [monoActivity, setMonoActivity] =
    useState<MonoActivitySelection | null>(null);
  // A launched session or a document open over the overview's list. Hiding
  // the overview leaves them, so it opens on its list again.
  const [monoShownSession, setMonoShownSession] = useState<string | null>(null);
  const [monoOverviewDocument, setMonoOverviewDocument] = useState<
    string | null
  >(null);
  useEffect(() => {
    if (monoOverviewOpen) return;
    setMonoShownSession(null);
    setMonoOverviewDocument(null);
  }, [monoOverviewOpen]);
  // Whether the shown session, rather than the Mono's chat, holds focus.
  const [monoShownSessionFocused, setMonoShownSessionFocused] = useState(false);
  const shownMonoSessionId =
    monoViewId && monoOverviewOpen && monoShownSession
      ? monoShownSession
      : undefined;
  const shownMonoSessionIdRef = useRef(shownMonoSessionId);
  shownMonoSessionIdRef.current = shownMonoSessionId;
  // A turn's activity shows on the overview's Activity tab; picking the shown
  // one again clears it.
  const onShowMonoActivity = useCallback(
    (sessionId: string, turnId: string, blocks: Block[]) => {
      const shown =
        monoOverviewOpenRef.current &&
        monoOverviewTabRef.current === "activity";
      setMonoShownSession(null);
      setMonoOverviewDocument(null);
      setMonoOverviewTab("activity");
      setMonoOverviewOpen(true);
      setMonoActivity((previous) =>
        shown && previous?.sessionId === sessionId && previous.turnId === turnId
          ? null
          : { sessionId, turnId, blocks },
      );
    },
    [],
  );
  const monoViewIdRef = useRef(monoViewId);
  monoViewIdRef.current = monoViewId;
  const monoViewRequest = useRef(0);
  const closeMonoView = useCallback(() => {
    monoViewRequest.current += 1;
    monoViewIdRef.current = null;
    saveOpenMono(undefined);
    setMonoViewId(null);
    setMonoActivity(null);
  }, []);
  const [composerFocused, setComposerFocused] = useState(() => {
    if (windowTransfer) return true;
    if (!resumed) return false;
    const tab =
      resumed.tabs.find((entry) => entry.id === resumed.activeTabId) ??
      resumed.tabs[0];
    return (
      !!tab && resumed.sessions.some((session) => session.id === tab.focusedId)
    );
  });
  const [composerFocusToken, setComposerFocusToken] = useState(0);
  /** Tab id -> project name, kept in sync with the rendered title tabs. */
  const tabProjectsRef = useRef(new Map<string, string>());
  const displayedTabNavigation = useRef<{
    tabs: readonly TitleTab[];
    activeId: string;
    select?: (id: string) => void;
  }>({ tabs: [], activeId: "" });
  const projectOfTab = useCallback(
    (id: string) => tabProjectsRef.current.get(id),
    [],
  );
  const [projectRailOpen, setProjectRailOpen] = useState(loadProjectRailOpen);
  const [sessionSidebarOpen, setSessionSidebarOpen] = useState(
    loadSessionSidebarOpen,
  );
  const tabCloseScope = "project" as const;
  const currentProjectDock = findProjectTerminal(projectTerminals, projectCwd);
  const dockVisible = !!currentProjectDock?.open;
  const [filesSearchOpen, setFilesSearchOpen] = useState(false);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [searchViewOpen, setSearchViewOpen] = useState(false);
  const [searchViewFocusToken, setSearchViewFocusToken] = useState(0);
  const [inboxViewOpen, setInboxViewOpen] = useState(false);
  const [linkedWorkItemPanels, setLinkedWorkItemPanels] = useState<
    ReadonlyMap<string, LinkedWorkItemPanelState>
  >(() => new Map());
  const linkedWorkItemPanelRequest = useRef(0);
  const closeLinkedWorkItemPanel = useCallback((sessionId: string) => {
    linkedWorkItemPanelRequest.current += 1;
    setLinkedWorkItemPanels((current) => {
      if (!current.has(sessionId)) return current;
      const next = new Map(current);
      next.delete(sessionId);
      return next;
    });
  }, []);
  const [inboxPanel, setInboxAskPortal] = useState<InboxSessionPortal | null>(null);
  const [memoryAsk, setMemoryAsk] = useState<InboxSessionPortal | null>(null);
  const inboxAskPortal = memoryAsk ?? inboxPanel;
  const openingInboxSessions = useRef(new Map<string, Promise<string>>());
  const [notesViewOpen, setNotesViewOpen] = useState(false);
  const [automationsViewOpen, setAutomationsViewOpen] = useState(false);
  const [learnViewOpen, setLearnViewOpen] = useState(false);
  const [playViewOpen, setPlayViewOpen] = useState(false);
  const [playDockOpen, setPlayDockOpen] = useState(false);
  const togglePlayDock = useCallback(() => setPlayDockOpen(open => !open), []);
  const closePlayDock = useCallback(() => setPlayDockOpen(false), []);
  const [openAppViews, setOpenAppViews] = useState<AppView[]>([]);
  // Monos open as title tabs in the inset layout, by Mono id.
  const [openMonoTabs, setOpenMonoTabs] = useState<string[]>([]);
  const [titleTabOrder, setTitleTabOrder] = useState(() =>
    tabs.map((tab) => tab.id),
  );
  const activeAppView: AppView | undefined = searchViewOpen
    ? "search"
    : inboxViewOpen
      ? "inbox"
      : notesViewOpen
        ? "notes"
        : automationsViewOpen
          ? "automations"
          : learnViewOpen
            ? "learn"
            : playViewOpen
              ? "play"
              : undefined;
  const rememberAppView = useCallback((view: AppView) => {
    setOpenAppViews((current) =>
      current.includes(view) ? current : [...current, view],
    );
  }, []);
  const [inspectedWorkerId, setInspectedWorkerId] = useState<string | null>(
    null,
  );
  // Set while the lead's tab is still opening; the agent tab lands on the
  // commit that brings it in.
  const [workerDetailRequest, setWorkerDetailRequest] = useState<{
    leadId: string;
    workers: OrchestrationWorkerDetail[];
  } | null>(null);
  const orchestrationRuns = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const notesEnabled = useSyncExternalStore(
    subscribeNotesEnabled,
    loadNotesEnabled,
    () => true,
  );
  const inboxFeatureOn = useFeature("inbox");
  const notesFeatureOn = useFeature("notes");
  const automationsFeatureOn = useFeature("automations");
  const learnFeatureOn = useFeature("learn");
  const gamesFeatureOn = useFeature("games");
  const remindersFeatureOn = useFeature("reminders");
  const notesUiEnabled = notesFeatureOn && notesEnabled;
  const [collapsedProjectRailMode, setCollapsedProjectRailMode] =
    useState<CollapsedProjectRailMode>(loadCollapsedProjectRailMode);
  const [projectRailSort, setProjectRailSort] =
    useState<ProjectRailSort>(loadProjectRailSort);
  useSettingsSync(setRecents, setCollapsedProjectRailMode, setProjectRailSort);
  useEffect(
    () =>
      subscribeProjectRailSort(() => setProjectRailSort(loadProjectRailSort())),
    [],
  );
  const insetLayout = useSyncExternalStore(
    subscribeInsetLayout,
    loadInsetLayout,
    () => INSET_LAYOUT_DEFAULT,
  );
  const [insetRailHost, setInsetRailHost] = useState<HTMLDivElement | null>(
    null,
  );
  // Where Settings puts its breadcrumb and actions in the inset title bar.
  const [settingsHeaderHost, setSettingsHeaderHost] =
    useState<HTMLDivElement | null>(null);
  const insetLayoutRef = useRef(insetLayout);
  insetLayoutRef.current = insetLayout;
  // The inset layout's project tools beside the card.
  const [rightPanelHost, setRightPanelHost] = useState<HTMLDivElement | null>(
    null,
  );
  const [rightPanelOpen, setRightPanelOpenState] = useState(loadRightPanelOpen);
  const [rightPanelTab, setRightPanelTabState] =
    useState<RightPanelTab>(loadRightPanelTab);
  // A closed panel keeps its contents until it has slid out.
  const [rightPanelClosing, setRightPanelClosing] = useState(false);
  const rightPanelOpenRef = useRef(rightPanelOpen);
  rightPanelOpenRef.current = rightPanelOpen;
  const showRightPanel = useCallback((tab: RightPanelTab) => {
    setRightPanelTabState(tab);
    saveRightPanelTab(tab);
    setRightPanelOpenState(true);
    setRightPanelClosing(false);
    saveRightPanelOpen(true);
  }, []);
  const onToggleRightPanel = useCallback(() => {
    const next = !rightPanelOpenRef.current;
    rightPanelOpenRef.current = next;
    saveRightPanelOpen(next);
    setRightPanelOpenState(next);
    setRightPanelClosing(!next);
  }, []);
  // Its handle sits on the left edge, so dragging left widens it.
  const rightPanelResize = useDragResize({
    direction: "left",
    min: RIGHT_PANEL_WIDTH_MIN,
    max: () =>
      Math.min(RIGHT_PANEL_WIDTH_MAX, Math.floor(window.innerWidth * 0.5)),
    defaultWidth: RIGHT_PANEL_WIDTH_DEFAULT,
    initial: loadRightPanelWidth(),
    onCommit: saveRightPanelWidth,
  });
  const rightPanelRef = useRef<HTMLDivElement | null>(null);
  const setRightPanelPane = rightPanelResize.setPaneRef;
  const setRightPanelRef = useCallback(
    (el: HTMLDivElement | null) => {
      rightPanelRef.current = el;
      setRightPanelPane(el);
    },
    [setRightPanelPane],
  );
  const rightPanelAnimation = useRef<Animation | null>(null);
  const endRightPanelTransition = useRef<(() => void) | null>(null);
  const rightPanelWasOpen = useRef(rightPanelOpen);
  useLayoutEffect(() => {
    applyInsetLayout(insetLayout);
  }, [insetLayout]);
  // The title bar's navigation spans the open rail, so its tabs line up with
  // the card. Written straight to the shell to follow a rail drag per frame.
  useLayoutEffect(() => {
    const host = insetRailHost;
    const shell = host?.closest<HTMLElement>(".inset-shell");
    if (!host || !shell) return;
    const sync = () =>
      shell.style.setProperty("--inset-rail-width", `${host.offsetWidth}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => {
      observer.disconnect();
      shell.style.removeProperty("--inset-rail-width");
    };
  }, [insetRailHost]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsReturnViewRef = useRef({
    search: false,
    inbox: false,
    notes: false,
    automations: false,
    learn: false,
    play: false,
  });
  const [updateNotice, setUpdateNotice] = useState(installedUpdate);
  const [whatsNewVersion, setWhatsNewVersion] = useState<string | null>(null);
  const monosEnabled = useSyncExternalStore(
    subscribeMonosEnabled,
    loadMonosEnabled,
    () => true,
  );
  const monosSnap = useSyncExternalStore(subscribeMonos, monosSnapshot);
  useEffect(() => {
    // Settle chat and habit ownership before reopening a Mono or running habits.
    const ready = seedStarterMonos().then(applyReadableMonos);
    if (!monosEnabled) return;
    void ready.then(() => mergeStarterMonos(prepareMono)).then(() => {
      beginMonoAccessLift();
      setStartersReady(true);
      if (!windowTransfer)
        return seedStarterHabits(prepareMono).then(() =>
          liftHabitAccess(async (monoId) => {
            const chatId = findMono(monoId)?.sessionId;
            if (!chatId) return undefined;
            const chat =
              sessionsRef.current.find((entry) => entry.id === chatId) ??
              (await peekSession(chatId));
            return chat?.harness;
          }),
        );
    });
  }, [monosEnabled, prepareMono, windowTransfer]);
  // A deleted Mono, or Monos turned off, drop their tabs.
  const shownMonoTabs = useMemo(
    () =>
      insetLayout && monosEnabled
        ? openMonoTabs.filter((monoId) => findMono(monoId))
        : [],
    // The roster is read through its snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [insetLayout, monosEnabled, openMonoTabs, monosSnap],
  );
  useLayoutEffect(() => {
    if (!insetLayout) return;
    setTitleTabOrder((order) =>
      reconcileTitleTabOrder(order, [
        ...tabs.map((tab) => tab.id),
        ...openAppViews.map(appViewTabId),
        ...shownMonoTabs.map(monoTabId),
      ]),
    );
  }, [insetLayout, tabs, openAppViews, shownMonoTabs]);
  /** A Mono hides the terminal, so reaching for one leaves it. */
  const leaveCoveringMono = useCallback(() => {
    if (monoViewIdRef.current) closeMonoView();
  }, [closeMonoView]);
  const [providerSignInRequest, setProviderSignInRequest] = useState<{
    key: string;
    sessionId: string;
    harness: HarnessId;
  } | null>(null);
  const seenProviderSignInRequestsRef = useRef<Set<string> | null>(null);
  const seenProviderSignInRequests =
    seenProviderSignInRequestsRef.current ??
    (seenProviderSignInRequestsRef.current = new Set(
      sessions.flatMap((session) => {
        if (
          !supportsHarnessLogin(session.harness) ||
          !latestTurnNeedsHarnessLogin(session.blocks)
        ) {
          return [];
        }
        return [providerSignInRequestKey(session)];
      }),
    ));
  const [settingsSection, setSettingsSection] =
    useState<SettingsSectionId>(loadSettingsSection);
  const [settingsAnchor, setSettingsAnchor] = useState<SettingsAnchor | null>(
    null,
  );
  /** A project page to open in Settings, or its list with a null path. */
  const [settingsProject, setSettingsProject] = useState<{
    path: string | null;
  } | null>(null);
  const [notificationProjectPath, setNotificationProjectPath] = useState<
    string | null
  >(null);
  const [notificationSettingsRequest, setNotificationSettingsRequest] =
    useState(0);
  const [editorNavigation, setEditorNavigation] =
    useState<EditorNavigationTarget | null>(null);
  const editorNavigationToken = useRef(0);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [filePickerInitialQuery, setFilePickerInitialQuery] = useState("");
  const [filePickerResetToken, setFilePickerResetToken] = useState(0);
  const [dirtyFiles, setDirtyFiles] = useState<Set<string>>(
    () => new Set(windowTransfer?.dirtyFileIds ?? []),
  );
  // Not carried across a window transfer the way dirty state is: the editor
  // re-lints whatever it mounts, so the counts rebuild themselves.
  const [fileErrorCounts, setFileErrorCounts] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [history, setHistory] = useState<SessionSummary[]>(() => bootHistory);
  const historyRef = useRef(history);
  historyRef.current = history;
  const [, refreshRemoteTabTitles] = useState(0);
  useEffect(() => {
    const updated = () => refreshRemoteTabTitles((value) => value + 1);
    window.addEventListener(REMOTE_HISTORY_UPDATED, updated);
    return () => window.removeEventListener(REMOTE_HISTORY_UPDATED, updated);
  }, []);
  const [storedLinkedSessions, setStoredLinkedSessions] = useState<
    SessionSummary[]
  >(() => bootHistory.filter((session) => session.linkedWorkItem));
  /**
   * Projects whose rows are already in `history`. This has to be state, not a
   * ref: `sidebarCwd` is derived during render, so the frame that first shows
   * a new project must already know the listing has not arrived yet.
   */
  const btwRequestsRef = useRef(
    new Map<string, { sessionId: string; controller: AbortController }>(),
  );
  const [loadedProjects, setLoadedProjects] = useState<ReadonlySet<string>>(
    () =>
      bootHistoryCwd
        ? new Set([normalizeProjectPath(bootHistoryCwd)])
        : new Set(),
  );
  const loadedProjectsRef = useRef(loadedProjects);
  loadedProjectsRef.current = loadedProjects;
  usePhoneMachines(!windowTransfer);
  useMachineUpkeep(!windowTransfer);
  /** Project whose listing failed, so the error cannot leak to another one. */
  const [historyErrorCwd, setHistoryErrorCwd] = useState<string | null>(null);

  const linkedSessionUpdatesRef = useRef<
    ReadonlyMap<string, LinkedSessionUpdate>
  >(new Map());
  const linkedWorkItemActivityFetches = useRef(new Map<string, number>());
  // Chats whose worktree is being merged back: no queued follow-up may start
  // a turn in a folder that is about to go.
  const mergingBack = useRef(new Set<string>());
  // Chats whose Continue after a quit was refused: their follow-ups stop
  // waiting for it.
  const continueRefused = useRef(new Set<string>());
  // Chats taken over from a closed window with a turn its user stopped.
  const adoptedCutOff = useRef(new Set<string>());
  const [queueDispatchVersion, setQueueDispatchVersion] = useState(0);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const dirtyFilesRef = useRef(dirtyFiles);
  dirtyFilesRef.current = dirtyFiles;
  const projectTerminalsRef = useRef(projectTerminals);
  projectTerminalsRef.current = projectTerminals;
  // A phone archive may race a render or a close dialog restoring older tabs.
  // Keep the latest editor and PTY reports until their files actually close.
  const fileActivity = useRef(new Map<string, boolean>());
  useLayoutEffect(() => {
    const reports = fileActivity.current;
    if (!reports.size) return;
    const open = new Set(filesInWorkspaceTabs(tabs).map(file => file.id));
    for (const dock of projectTerminals) {
      for (const file of dock.pane.files) open.add(file.id);
    }
    for (const id of reports.keys()) {
      if (!open.has(id)) reports.delete(id);
    }
  }, [tabs, projectTerminals]);
  const projectTerminalFocusedRef = useRef(projectTerminalFocused);
  projectTerminalFocusedRef.current = projectTerminalFocused;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  useLayoutEffect(() => commitTabSwitch(activeTabId), [activeTabId]);
  // Slot 11c: the engine's role picks read who is out from this snapshot.
  useEffect(() => watchClientSeatConfig(clientSeatPath), [clientSeatPath]);
  useEffect(() => startQuotaSnapshotSync(), []);
  const {
    mobileUsageActions,
    mobileUsagePending,
    usageResumingRef,
    loadingResumes,
    recoveredLimits,
    armedResumes,
  } = useUsageLimitState({ sessions });

  useLayoutEffect(() => {
    const migration = detachMonoTabs(
      tabs,
      sessions,
      activeTabId,
      projectCwd,
      (cwd) => newDefaultSession(cwd),
    );
    if (!migration) return;
    tabsRef.current = migration.tabs;
    sessionsRef.current = [...sessions, ...migration.addedSessions];
    setTabs(migration.tabs);
    setSessions(sessionsRef.current);
    setActiveTabIdState(migration.activeTabId);
    if (migration.agentViewId) {
      monoViewIdRef.current = migration.agentViewId;
      setMonoViewId(migration.agentViewId);
    }
  }, [tabs, sessions, activeTabId, projectCwd]);

  const projectWorktree = useWorktreeFocus(projectCwd);
  /** Tab or session id -> the workspace it was opened or moved in. A tab
   * belongs to the workspace it was opened in, whatever worktree it runs in:
   * opening a session, or moving one from its composer, never switches the
   * workspace. Unpinned tabs (restored ones) group by their own worktree. */
  // Only the default workspace's tabs were saved, so every restored tab
  // belongs to it, including one its composer moved to a worktree.
  const [restoredPins] = useState(
    () =>
      new Map(
        tabs.flatMap((tab) => {
          const project = workspaceTabCwd(tab, sessions);
          return project && !isRemoteProjectPath(project)
            ? [[tab.id, workspaceTabOwnCwd(tab, sessions)!] as const]
            : [];
        }),
      ),
  );
  const workspacePins = useRef(restoredPins);
  const tabWorkspace = useCallback(
    (tab: WorkspaceTab, list: readonly Session[]) => {
      const pinnedTab = workspacePins.current.get(tab.id);
      if (pinnedTab) return localFolderFor(pinnedTab);
      for (const id of leafIds(tab.layout)) {
        const pinned = workspacePins.current.get(id);
        if (pinned) return localFolderFor(pinned);
      }
      return workspaceTabWorktree(tab, list);
    },
    [],
  );
  const tabWorktreeOf = useCallback(
    (tab: WorkspaceTab) => tabWorkspace(tab, sessionsRef.current),
    [tabWorkspace],
  );
  /** Saved tabs: the app reopens on each project's default workspace, so
   * tabs from other worktrees close with it instead of piling up. */
  const keepWorkspaceTab = useCallback(
    (tab: WorkspaceTab) => {
      const project = workspaceTabCwd(tab, sessionsRef.current);
      if (!project || isRemoteProjectPath(project)) return true;
      const workspace = tabWorkspace(tab, sessionsRef.current);
      return !workspace || sameProjectPath(workspace, project);
    },
    [tabWorkspace],
  );

  const workspaceNavigation = useWorkspaceNavigation({
    project: projectCwd,
    activeTabId,
    tabs,
    sessions,
    pins: workspacePins.current,
    tabWorkspace,
    moveSession: (id, tree, isCurrent) =>
      onWorktreeChange(id, tree, false, isCurrent),
    activateTab: (id) => {
      if (tabsRef.current.some((tab) => tab.id === id)) {
        activateTab(id, undefined, "workspace");
      } else {
        // A newly created tab has not rendered into tabsRef yet.
        closeMonoView();
        setActiveTabIdState(id);
        setComposerFocused(true);
      }
    },
    createTab: (project, focus) => createWorkspaceTab(project, focus),
  });
  // Every ordinary tab activation supersedes an unfinished workspace request,
  // including opening a session in the same tab or selecting a project.
  const setActiveTabId = useCallback(
    (id: string) => {
      workspaceNavigation.cancel();
      closeMonoView();
      setActiveTabIdState(id);
    },
    [workspaceNavigation.cancel, closeMonoView],
  );

  const projectCwdRef = useRef(projectCwd);
  projectCwdRef.current = projectCwd;
  const searchViewOpenRef = useRef(searchViewOpen);
  searchViewOpenRef.current = searchViewOpen;
  const inboxViewOpenRef = useRef(inboxViewOpen);
  inboxViewOpenRef.current = inboxViewOpen;
  const foregroundSurfaceRef = useRef<{
    workspaceVisible: boolean;
    standaloneSessionId?: string;
    /** A session shown beside the Mono's chat. */
    sideSessionId?: string;
  }>({ workspaceVisible: true });
  foregroundSurfaceRef.current = {
    workspaceVisible:
      !searchViewOpen &&
      !inboxViewOpen &&
      !notesViewOpen &&
      !automationsViewOpen &&
      !learnViewOpen &&
      !playViewOpen &&
      !settingsOpen &&
      !monoViewId,
    standaloneSessionId: inboxViewOpen || memoryAsk
      ? inboxAskPortal?.sessionId
      : !searchViewOpen &&
          !notesViewOpen &&
          !automationsViewOpen &&
          !learnViewOpen &&
          !playViewOpen &&
          !settingsOpen
        ? (monoViewId ?? undefined)
        : undefined,
    sideSessionId:
      !inboxViewOpen &&
      !searchViewOpen &&
      !notesViewOpen &&
      !automationsViewOpen &&
      !learnViewOpen &&
      !playViewOpen &&
      !settingsOpen
        ? shownMonoSessionId
        : undefined,
  };
  const notesViewOpenRef = useRef(notesViewOpen);
  notesViewOpenRef.current = notesViewOpen;
  const automationsViewOpenRef = useRef(automationsViewOpen);
  automationsViewOpenRef.current = automationsViewOpen;
  const learnViewOpenRef = useRef(learnViewOpen);
  learnViewOpenRef.current = learnViewOpen;
  const playViewOpenRef = useRef(playViewOpen);
  playViewOpenRef.current = playViewOpen;
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const sessionNavigationIdsRef = useRef<readonly string[]>([]);
  /** The host project a listed chat runs in; none for this app's own chats. */
  const remoteProjectOfListedRef = useRef<(id: string) => string | undefined>(
    () => undefined,
  );
  const filePickerOpenRef = useRef(filePickerOpen);
  filePickerOpenRef.current = filePickerOpen;
  const whatsNewVersionRef = useRef(whatsNewVersion);
  whatsNewVersionRef.current = whatsNewVersion;
  useEffect(() => {
    const liveSessionIds = new Set(sessions.map((session) => session.id));
    for (const [key, request] of btwRequestsRef.current) {
      if (liveSessionIds.has(request.sessionId)) continue;
      request.controller.abort();
      btwRequestsRef.current.delete(key);
    }
  }, [sessions]);

  useEffect(
    () => () => {
      for (const request of btwRequestsRef.current.values()) {
        request.controller.abort();
      }
      btwRequestsRef.current.clear();
      void stopHarnessTextPrompts();
    },
    [],
  );

  useEffect(() => {
    if (!notesUiEnabled) setNotesViewOpen(false);
  }, [notesUiEnabled]);

  useEffect(() => {
    if (!gamesFeatureOn) {
      setPlayDockOpen(false);
      setPlayViewOpen(false);
    }
  }, [gamesFeatureOn]);

  useEffect(() => {
    if (!learnFeatureOn) {
      setLearnViewOpen(false);
      return;
    }
    // Each service can be unavailable independently. Learn still works offline.
    const stops: (() => void)[] = [];
    for (const start of [startLearnHubSync, startNotionSync]) {
      try {
        stops.push(start());
      } catch {
        // Keep the other timer running.
      }
    }
    return () => {
      for (const stop of stops) {
        stop();
      }
    };
  }, [learnFeatureOn]);

  useEffect(
    () =>
      preloadNavigationWhenIdle([
        InboxView.preload,
        LinkedWorkItemPanel.preload,
        AutomationsView.preload,
        listAutomations,
        ...(notesUiEnabled ? [NotesView.preload, loadNotes] : []),
        ...(learnFeatureOn ? [LearnView.preload] : []),
        ...(gamesFeatureOn ? [PlayView.preload] : []),
      ]),
    [notesUiEnabled, learnFeatureOn, gamesFeatureOn],
  );

  const projectReturnRef = useRef<ProjectReturnMemory>(
    resumed?.projectReturnMemory ?? new Map(),
  );
  const readProjectReturnMemory = useCallback(() => {
    projectReturnRef.current = reconcileProjectReturn({
      memory: projectReturnRef.current,
      tabs: tabsRef.current,
      sessions: sessionsRef.current,
      activeTabId: activeTabIdRef.current,
    });
    return projectReturnRef.current;
  }, []);
  useEffect(() => {
    readProjectReturnMemory();
  }, [activeTabId, tabs, sessions, readProjectReturnMemory]);

  const tabVisitRef = useRef(emptyTabVisitHistory(activeTabId));
  const tabVisitFromHistoryRef = useRef(false);
  const [tabVisitNav, setTabVisitNav] = useState({
    canBack: false,
    canForward: false,
  });
  const turnGen = useRef(new Map<string, number>());
  // Last good Operator policy, for the synchronous send path. The CLI
  // handler reads the store itself, so a malformed file fails closed there.
  const operatorPolicyRef = useRef<OperatorPolicy | null>(null);
  useEffect(() => {
    let live = true;
    // Only the newest read may land: an older one resolving after a save
    // would otherwise put the previous policy back.
    let latest = 0;
    const refresh = () => {
      const read = ++latest;
      loadOperatorPolicy().then(
        (policy) => {
          if (live && read === latest) {
            operatorPolicyRef.current = policy;
          }
        },
        (error: unknown) => {
          console.warn("Operator policy could not be read", error);
        },
      );
    };
    refresh();
    const unsubscribe = subscribeOperatorPolicy(refresh);
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  useEffect(
    () =>
      registerProjectWall(
        createClientWall({
          policy: () => operatorPolicyRef.current,
          place: (cwd, sessionId) =>
            sessionsRef.current.find((item) => item.id === sessionId) ??
            sessionsRef.current.find((item) => item.worktreeCwd === cwd),
        }),
      ),
    [],
  );
  const editedResends = useRef(createEditedResendCoordinator()).current;
  const lastPersisted = useRef(new Map<string, string>());
  const lastBoundProvider = useRef(new Map<string, string>());
  const lastPersistedUserBlock = useRef(new Map<string, string>());
  const workspaceSyncKey = useRef<string | null>(null);
  const observedSessions = useRef(new Map<string, Session>());
  const pendingPersist = useRef(new Map<string, Session>());
  const removingSessionIds = useRef(new Set<string>());
  // Chats the window that ran them deleted, being closed here.
  const deletedElsewhere = useRef(new Set<string>());
  const loadedSessionCache = useRef(new Map<string, Session>());
  const [reportedSessions, setReportedSessions] = useState<Session[]>([]);
  const [windowRuns] = useState(() => new WindowModelRuns(setReportedSessions));
  // History and outstanding reads can outlive a removal.
  const removedRunSessionIds = useRef(new Set<string>());
  const purgingProjects = useRef(new Set<string>());
  // Orders purges against report reads that started before them.
  const purgeSeq = useRef(0);
  const purgedAt = useRef(new Map<string, number>());
  const runSourceRemoved = useCallback((id: string, cwd: string) =>
    removedRunSessionIds.current.has(id) || purgingProjects.current.has(pathKey(cwd)), []);
  const removeRunSource = useCallback((id: string) => {
    removedRunSessionIds.current.add(id);
    armedResumes.forget(id);
    windowRuns.forget(id);
  }, [armedResumes, windowRuns]);
  const sessionLoads = useRef(new Map<string, Promise<Session | null>>());
  const sessionLoadEpochs = useRef(new Map<string, number>());
  const openingSessionIds = useRef(new Set<string>());
  const activeSessionPrefetch = useRef<Promise<Session | null> | null>(null);
  const [transcriptPool] = useState(() => new TranscriptPool());
  // Visible output advances per frame; hidden streams keep their own cadence.
  const [harnessEvents] = useState<HarnessEventQueue>(
    () =>
      new HarnessEventQueue(
        (sessionId) => {
          const tab = tabsRef.current.find(
            (entry) => entry.id === activeTabIdRef.current,
          );
          // Standalone conversations live outside the workspace tab tree.
          return (
            foregroundSurfaceRef.current.standaloneSessionId === sessionId ||
            foregroundSurfaceRef.current.sideSessionId === sessionId ||
            (foregroundSurfaceRef.current.workspaceVisible &&
              !!tab &&
              (leafIds(tab.layout).includes(sessionId) ||
                tab.editorPanes.some((pane) =>
                  pane.files.some(
                    (file) =>
                      file.id === pane.activeFileId &&
                      file.agent?.sessionId === sessionId,
                  ),
                )))
          );
        },
        (batches) => {
          const textOnly = [...batches.values()].every((events) =>
            events.every(
              (event) => event.type === "message.delta" || event.type === "reasoning.delta",
            ),
          );
          sessionState.update(
            (current) => {
              const updated = current.map((session) => {
                const events = batches.get(session.id);
                if (!events) return session;
                const updated = applyHarnessEvents(session, events);
                noteStreamApplied(
                  session.blocks, updated.blocks, events,
                  harnessEvents.isForeground(session.id),
                );
                return updated;
              });
              return updated.some(
                (session, index) => session !== current[index],
              )
                ? updated
                : current;
            },
            textOnly,
          );
        },
      ),
  );
  // Cap warm agent CLIs, sparing the conversations on screen.
  useEffect(() => {
    configureHarnessIdlePark({
      limit: loadIdleAgentLimit,
      keep: harnessEvents.isForeground,
    });
  }, [harnessEvents]);
  const skipForgetSessionIds = useRef(new Set<string>());
  const importedSessionsApplied = useRef(false);
  const projectLocationSyncs = useRef(
    new Map<string, ReturnType<typeof synchronizeProjectLocation>>(),
  );
  const submitAfterProjectSyncRef = useRef<Submit>(() => false);

  useEffect(() => {
    for (const project of recents) {
      void rememberProjectLocation(project.path).catch(() => undefined);
    }
  }, [recents]);

  useEffect(() => {
    if (importedSessionsApplied.current) return;
    const imported = windowTransfer?.sessions ?? resumed?.sessions;
    if (!imported?.length) return;
    importedSessionsApplied.current = true;
    for (const session of imported) {
      observedSessions.current.set(session.id, session);
      lastPersisted.current.set(session.id, persistFingerprint(session));
      const userId = lastUserBlockId(session);
      if (userId) lastPersistedUserBlock.current.set(session.id, userId);
      if (session.providerSessionId) {
        lastBoundProvider.current.set(session.id, session.providerSessionId);
      }
    }
  }, [windowTransfer, resumed]);

  const flushHarnessEvents = harnessEvents.flush;
  const flushForegroundHarnessEvents = harnessEvents.flushForeground;

  /** Add a stopped turn's late usage/cost to the session totals only. */
  const countLateTurnCost = useCallback(
    (
      sessionId: string,
      metrics: Extract<HarnessEvent, { type: "turn.metrics" }>,
    ) => {
      if (!countsTowardTotals(metrics)) return;
      flushHarnessEvents();
      // Through the ref too, or a pending event flush puts the old totals back.
      sessionsRef.current = sessionsRef.current.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              usageTotals: addTurnToTotals(session.usageTotals, metrics),
            }
          : session,
      );
      setSessions(sessionsRef.current);
    },
    [flushHarnessEvents],
  );

  const stopSessionForRemoval = useCallback(
    async (sessionId: string): Promise<Session | undefined> => {
      // A new generation first: a provider switch waiting on the old runtime
      // wakes when it is dropped and must see that its turn is over.
      turnGen.current.set(sessionId, (turnGen.current.get(sessionId) ?? 0) + 1);
      await orchestrator.stopForSession(sessionId);
      await disposeRuntime(sessionId, true);
      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!open?.busy) return open;

      flushHarnessEvents();
      await Promise.all(
        sessionChildHarnesses(open).map(async (harness) => {
          await cancelHarnessTurn(harness, sessionId).catch(() => undefined);
          await stopHarnessSession(harness, sessionId);
        }),
      );
      await finishSessionTurn(sessionId, sessionWorkCwd(open));
      flushHarnessEvents();
      return sessionsRef.current.find((session) => session.id === sessionId);
    },
    [flushHarnessEvents],
  );

  const enqueueHarnessEvent = harnessEvents.enqueue;
  const reportRun = useCallback(
    (sessionId: string, op: ModelRunOp, source?: Session) => {
      const event = { type: "modelRuns.op", op } as const;
      if (sessionState.session(sessionId)) {
        enqueueHarnessEvent(sessionId, event);
        harnessEvents.flushSession(sessionId);
        const updated = sessionState.session(sessionId);
        if (updated) windowRuns.remember(updated);
      } else if (op.action === "prune") {
        windowRuns.prune(sessionId, Date.now());
      } else if (source) {
        // A released chat has no pane queue. Apply the same reducer to its
        // latest runs, even if another report landed during the storage read.
        const detached = windowRuns.get(sessionId) ?? { ...source, modelRuns: undefined };
        windowRuns.remember(applyHarnessEvents(detached, [event]));
      }
      return windowRuns.get(sessionId)?.modelRuns ?? [];
    },
    [enqueueHarnessEvent, harnessEvents, sessionState, windowRuns],
  );
  // Detaching an idle transcript must not hide its runs or cancel their expiry.
  const activitySessions = useMemo(() => {
    if (!reportedSessions.length) return sessions;
    return activitySnapshot(sessions, reportedSessions);
  }, [sessions, reportedSessions]);
  useModelRunExpiry(activitySessions, reportRun);
  const runProgress = useCallback((sessionId: string, running: boolean) => {
    const now = Date.now();
    setSessions((prev) =>
      prev.map((session) => {
        const progress = runProgressClock(session.progress, running, now);
        return session.id === sessionId && progress !== session.progress
          ? { ...session, progress }
          : session;
      }),
    );
  }, []);
  useProgressClock(sessions, runProgress);

  const enqueueTurnEvent = useCallback(
    (started: Session, event: HarnessEvent) => {
      const fallback =
        event.type === "session.configChanged" && started.harness === "codex";
      // Workers retry against their approved assignment. For chats, a
      // newer picker selection made during startup owns the next turn.
      // Either way the running turn is named after the model it really uses.
      const now = fallback ? sessionState.session(started.id) : undefined;
      const keepPick =
        fallback &&
        (Boolean(started.orchestrationLeadId) || now?.model !== started.model);
      harnessEvents.enqueue(
        started.id,
        keepPick
          ? {
              type: "session.configChanged",
              runningTurnModel: event.runningTurnModel,
            }
          : fallback
            ? withoutStaleEffort(
                event,
                started.modelSettings,
                now?.modelSettings,
              )
            : event,
      );
      if (fallback) harnessEvents.flushSession(started.id);
    },
    [harnessEvents, sessionState],
  );

  useEffect(() => {
    if (resumed?.sessions.length) bindResumedSessions(resumed.sessions);
    const stopBridge = startHarnessBridge();
    let reaping = false;
    const reap = () => {
      if (reaping || isAppQuitting()) return;
      reaping = true;
      void persistQuitState(
        sessionsRef.current,
        tabsRef.current,
        activeTabIdRef.current,
        projectCwdRef.current,
        readProjectReturnMemory(),
        "unload",
        projectTerminalsRef.current,
        lastDockSideRef.current ?? undefined,
      ).finally(() => {
        void reapWindowRuntime(
          sessionsRef.current,
          tabsRef.current,
          projectTerminalsRef.current,
        );
      });
    };
    window.addEventListener("pagehide", reap);
    window.addEventListener("beforeunload", reap);
    return () => {
      window.removeEventListener("pagehide", reap);
      window.removeEventListener("beforeunload", reap);
      stopBridge();
      harnessEvents.cancelScheduled();
    };
  }, [resumed, readProjectReturnMemory, harnessEvents]);

  useEffect(() => {
    let cancelled = false;
    // Retain known existing Mono threads before hiding their original entries.
    // Sending a turn uses the same migration lock, so it can safely overlap.
    void (async () => {
      for (const mono of listMonos()) {
        if (cancelled) return;
        if (!mono.sessionId) continue;
        try {
          const session =
            sessionsRef.current.find((s) => s.id === mono.sessionId) ??
            (await getSession(mono.sessionId));
          if (
            !session ||
            cancelled ||
            sessionsRef.current.find((s) => s.id === session.id)?.busy
          )
            continue;
          const cwd = sessionWorkCwd(session);
          if (!cwd || cwd === "~") continue;
          const threadIds = new Set<string>();
          if (session.harness === "codex" && session.providerSessionId)
            threadIds.add(session.providerSessionId);
          for (const block of session.blocks) {
            for (const thread of block.btwThreads ?? []) {
              if (
                (thread.harness ?? session.harness) === "codex" &&
                thread.providerThreadId
              )
                threadIds.add(thread.providerThreadId);
            }
          }
          for (const threadId of threadIds) {
            if (cancelled) return;
            await migrateMonoCodexSession({
              sessionId: session.id,
              threadId,
              cwd,
              providerAccountId: session.providerAccountId,
            });
          }
        } catch (error) {
          // Keep the original context intact; the next native operation retries.
          console.warn("Could not migrate saved Mono Codex context", error);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [monosSnap]);

  useEffect(() => {
    void probeHarnessAvailability();
    // Only the harnesses already in this window. Probing every installed CLI
    // at boot left unused agents (especially Pi) running in the background.
    const harnesses = openSessionHarnesses(sessionsRef.current);
    void refreshHarnessCatalogs(harnesses).then(() => {
      setSessions((prev) =>
        prev.map((session) => {
          // Only the harnesses just refreshed: a chat opened meanwhile on
          // another harness has no live catalog to check against yet.
          if (
            !isLiveHarness(session.harness) ||
            !harnesses.includes(session.harness)
          )
            return session;
          // The global Codex catalog cannot validate a different login's pick.
          if (
            session.harness === "codex" &&
            session.model &&
            !sameProviderAccountId(session.providerAccountId, undefined)
          )
            return session;
          const resolved = resolveModel(session.harness, session.model);
          // Never fill in catalog defaults here: that changed a running
          // agent's effort on its own after a reopen.
          const modelSettings = keepModelSettings(
            resolved,
            session.modelSettings,
          );
          if (
            resolved.id === session.model &&
            sameSettings(modelSettings, session.modelSettings)
          ) {
            return session;
          }
          return { ...session, model: resolved.id, modelSettings };
        }),
      );
    });
  }, []);

  useEffect(() => {
    return startCatalogAutoRefresh({
      harnesses: () => openSessionHarnesses(sessionsRef.current),
    });
  }, []);

  // A stale id falls back within the project, never to another project's tab.
  const activeTab =
    tabs.find((t) => t.id === activeTabId) ??
    filterTabsForProject(tabs, sessions, projectCwd)[0] ??
    tabs[0];
  const active =
    sessions.find((session) => session.id === activeTab?.focusedId) ??
    sessions.find(
      (session) => activeTab && leafIds(activeTab.layout).includes(session.id),
    );
  const monoViewSession = monoViewId
    ? sessions.find((session) => session.id === monoViewId)
    : undefined;
  const monoCovers = !!monoViewId;
  // The open Mono's title tab, in the inset layout.
  const monoViewTabId = useMemo(() => {
    const monoId = monoViewId ? monoForSession(monoViewId)?.id : undefined;
    return monoId ? monoTabId(monoId) : undefined;
    // The roster is read through its snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monoViewId, monosSnap]);
  const activeTabSessionIds = activeTab ? leafIds(activeTab.layout) : [];
  const activeLinkedWorkItemPanel = activeTab
    ? (linkedWorkItemPanels.get(activeTab.focusedId) ??
      [...linkedWorkItemPanels.values()]
        .reverse()
        .find((panel) => activeTabSessionIds.includes(panel.sessionId)) ??
      null)
    : null;

  // Panels are tab-local UI. Keep mounted panels alive while their tab is in
  // the workspace so switching away preserves the fetched issue and its UI
  // state, then discard them when their session leaves every open tab.
  useEffect(() => {
    const openSessionIds = new Set(tabs.flatMap((tab) => leafIds(tab.layout)));
    setLinkedWorkItemPanels((current) => {
      if ([...current.keys()].every((id) => openSessionIds.has(id))) {
        return current;
      }
      return new Map([...current].filter(([id]) => openSessionIds.has(id)));
    });
  }, [tabs]);

  const sessionDefaults = active ?? sessions[0];

  useEffect(() => {
    const openSessionForAddToChat = (event: Event) => {
      const detail = (event as CustomEvent<AddToChatRequest>).detail;
      if (!detail?.text || detail.sessionId) return;

      const result = applyAddToChatRequest({
        sessions: sessionsRef.current,
        tabs: tabsRef.current,
        activeTabId: activeTabIdRef.current,
        projectCwd: projectCwdRef.current,
        fallbackCwd: sessionDefaults?.cwd,
        text: detail.text,
        mode: detail.mode,
      });
      if (!result) return;

      sessionsRef.current = result.sessions;
      tabsRef.current = result.tabs;
      setSessions(result.sessions);
      setTabs(result.tabs);
      setActiveTabId(result.activeTabId);
      setProjectTerminalFocused(false);
      setComposerFocused(true);
    };

    window.addEventListener(ADD_TO_CHAT_EVENT, openSessionForAddToChat);
    return () =>
      window.removeEventListener(ADD_TO_CHAT_EVENT, openSessionForAddToChat);
  }, [sessionDefaults?.cwd, sessionDefaults?.runtimeMode]);

  useEffect(() => {
    const sources: SessionRefSource[] = [];
    for (const item of history) {
      sources.push({
        id: item.id,
        // Stored titles carry a "Claude · " prefix; replies name the bare one.
        title: item.title
          ? sessionDisplayTitle(item.title, item.harness)
          : undefined,
        providerSessionId: item.providerSessionId,
      });
    }
    for (const item of sessions) {
      if (item.ephemeral) continue;
      sources.push({
        id: item.id,
        // Stored titles carry a "Claude · " prefix; replies name the bare one.
        title: item.title
          ? sessionDisplayTitle(item.title, item.harness)
          : undefined,
        providerSessionId: item.providerSessionId,
      });
    }
    setSessionRefSources(sources);
  }, [history, sessions]);

  const activeSkillContext = active
    ? nativeSkillContextForSession(active)
    : null;
  const activeSkillCwd = activeSkillContext?.cwd;

  useEffect(() => {
    if (!activeSkillContext || !activeSkillCwd) return;
    warmNativeSkills(activeSkillContext);
  }, [activeSkillCwd, active?.id, active?.harness]);

  const activeFile = activeTab ? focusedFileTab(activeTab) : undefined;
  // A Mono belongs to no project, so its view keeps the project in place.
  // A CLI (local engine) session opened from a folder keeps the folder's sidebar.
  const sidebarCwd = localFolderFor(
    activeFile?.projectCwd ?? activeFile?.cwd ?? active?.cwd ?? projectCwd,
  );
  const sidebarCwdRef = useRef(sidebarCwd);
  sidebarCwdRef.current = sidebarCwd;
  // Each inset space is one project, so its Inbox, Notes and Automations (and
  // the Inbox dot) show that project's items; the classic layout shows all.
  const appViewScope =
    insetLayout && looksLikeProject(sidebarCwd) ? sidebarCwd : undefined;
  const [sidebarTabSelection, setSidebarTabSelection] = useState<{
    project: string;
    tab: SidebarTabId;
  }>(() => ({
    project: pathKey(sidebarCwd),
    tab: loadProjectSidebarTab(sidebarCwd),
  }));
  const sidebarTab =
    sidebarTabSelection.project === pathKey(sidebarCwd)
      ? sidebarTabSelection.tab
      : loadProjectSidebarTab(sidebarCwd);
  const setSidebarTab = useCallback(
    (tab: SidebarTabId, project?: string) => {
      // Inset: Explorer and Changes open in the right panel; the sidebar stays
      // on the sessions.
      if (insetLayoutRef.current && (tab === "files" || tab === "changes")) {
        showRightPanel(tab);
        return;
      }
      const cwd = project ?? sidebarCwdRef.current;
      saveProjectSidebarTab(cwd, tab);
      setSidebarTabSelection({
        project: pathKey(cwd),
        tab: tab === "inbox" ? "sessions" : tab,
      });
    },
    [showRightPanel],
  );
  const sidebarCwdKey =
    sidebarCwd && sidebarCwd !== "~" ? normalizeProjectPath(sidebarCwd) : null;
  const historyFailed =
    sidebarCwdKey != null && historyErrorCwd === sidebarCwdKey;
  // True from the very first frame that shows a project we have never listed,
  // so the sidebar can stay blank instead of flashing "No sessions yet".
  const historyPending =
    sidebarCwdKey != null &&
    !loadedProjects.has(sidebarCwdKey) &&
    !historyFailed;
  const ownGitCwd =
    activeFile?.cwd ?? (active ? sessionWorkCwd(active) : sidebarCwd);
  const gitCwd = localFolderFor(ownGitCwd);
  const terminalCwd = localFolderFor(
    newTerminalCwd({ activeFile, session: active, fallback: sidebarCwd }),
  );
  const gitCwdBranches = useProjectBranches(
    gitCwd,
    Boolean(gitCwd) && gitCwd !== "~" && !isRemoteProjectPath(sidebarCwd),
  );
  const explorerRootLabel =
    active?.worktreeCwd && sameProjectPath(gitCwd, localFolderFor(sessionWorkCwd(active)))
      ? active.branch || gitCwdBranches?.current || undefined
      : undefined;
  const remoteFilesProject = remoteProjectFor(sidebarCwd);
  // The host checkout the remote tab is aimed at — the attached session's
  // work path or a worktree picked before the first message.
  const remoteTabCheckout = remoteFilesProject
    ? remoteTabCwd(sidebarCwd, active?.id)
    : undefined;
  const filesCwd = remoteFilesProject
    ? isRemoteProjectPath(gitCwd)
      ? gitCwd
      : remotePath(
          remoteFilesProject.environmentId,
          remoteTabCheckout ??
            (gitCwd && gitCwd !== sidebarCwd ? gitCwd : remoteFilesProject.cwd),
        )
    : gitCwd;
  // Git follows the session's own work path (a linked worktree included),
  // never the terminal-following files cwd: a remote session working in a
  // separate worktree diffed the main checkout and showed "No file changes".
  const gitRootCwd = remoteFilesProject
    ? remoteSessionGitCwd(
        remoteFilesProject,
        gitCwd,
        sidebarCwd,
        remoteTabCheckout,
      )
    : gitCwd;
  const gitCwdRef = useRef(gitRootCwd);
  gitCwdRef.current = gitRootCwd;
  const ownGitCwdRef = useRef(ownGitCwd);
  ownGitCwdRef.current = ownGitCwd;
  /** The folder a file opens in. A chat the local engine runs links its files
   * by the engine's path, and those only match the engine's folder. */
  const openCwdFor = useCallback(
    (path?: string) =>
      path &&
      isRemoteProjectPath(path) &&
      localFolderFor(ownGitCwdRef.current) !== ownGitCwdRef.current
        ? ownGitCwdRef.current
        : gitCwdRef.current,
    [],
  );
  const projectBranches = useProjectBranches(
    sidebarCwd,
    Boolean(sidebarCwd) && sidebarCwd !== "~",
  );

  const activity = useMemo(
    () => sessionActivity(activitySessions, Date.now()),
    [activitySessions],
  );
  const busySessionIds = useStableValue(activity.workingIds, setsEqual);
  const waitingSessionIds = useStableValue(activity.waitingIds, setsEqual);
  const busyTurnIds = useStableValue(activity.turnIds, setsEqual);

  /** Probe the active session's harness for its live model catalog whenever
   * the active harness changes. Catalogs load lazily (probing spawns a CLI
   * process) and the boot refresh runs before restored sessions land, so a
   * fresh session would otherwise show only the built-in fallback model
   * until the picker happened to be opened. Idempotent: refreshHarnessCatalogs
   * dedupes via hasLiveCatalog and its inflight map. */
  const activeHarness = active?.harness;
  useEffect(() => {
    if (!activeHarness || !isLiveHarness(activeHarness)) return;
    void refreshHarnessCatalogs([activeHarness]);
  }, [activeHarness]);

  // The footer's usage follows what is in view: under the inset layout a
  // Mono's tab keeps the footer, which then reads the Mono's model.
  const usageSource =
    insetLayout && monoViewSession ? monoViewSession : active;
  const usageRemote = usageSource && remoteProjectFor(usageSource.cwd);
  // Another machine's chat spends that machine's plan, which is not known here.
  const usageElsewhere =
    !!usageRemote && !isLocalEngineEnvironment(usageRemote.environmentId);
  const usageProviders = useMemo(() => {
    if (usageElsewhere) return [];
    if (
      usageSource?.harness === "claude" ||
      usageSource?.harness === "codex" ||
      usageSource?.harness === "opencode" ||
      (usageSource?.harness === "devin" && isFeatureOn("provider.devin"))
    ) {
      return [usageSource.harness];
    }
    return [];
  }, [usageSource?.harness, usageElsewhere]);
  const usageSession = useMemo(() => {
    if (!usageSource) return undefined;
    return {
      id: usageSource.id,
      harness: usageSource.harness,
      model: usageSource.model,
      authRequired: latestTurnNeedsHarnessLogin(usageSource.blocks),
      providerAccountId:
        usageSource.providerAccountId ??
        (usageSource.blocks.some((block) => block.role === "user")
          ? DEFAULT_PROVIDER_ACCOUNT_ID
          : undefined),
      elsewhere: usageElsewhere,
    };
  }, [
    usageElsewhere,
    usageSource?.id,
    usageSource?.harness,
    usageSource?.model,
    usageSource?.blocks,
    usageSource?.providerAccountId,
  ]);
  const activeProviderSignInRequest = useMemo(() => {
    if (
      !active ||
      !supportsHarnessLogin(active.harness) ||
      !latestTurnNeedsHarnessLogin(active.blocks)
    ) {
      return null;
    }
    return {
      key: providerSignInRequestKey(active),
      sessionId: active.id,
      harness: active.harness,
    };
  }, [active]);
  useEffect(() => {
    if (!activeProviderSignInRequest) return;
    if (seenProviderSignInRequests.has(activeProviderSignInRequest.key)) {
      return;
    }
    seenProviderSignInRequests.add(activeProviderSignInRequest.key);
    setProviderSignInRequest(activeProviderSignInRequest);
  }, [activeProviderSignInRequest, seenProviderSignInRequests]);
  useEffect(() => {
    if (
      providerSignInRequest &&
      active?.id !== providerSignInRequest.sessionId
    ) {
      setProviderSignInRequest(null);
    }
  }, [active?.id, providerSignInRequest]);
  const runningTerminals = useMemo(() => {
    const files: FilePaneTab[] = [];
    const dock = findProjectTerminal(projectTerminals, projectCwd);
    if (dock) files.push(...dock.pane.files);
    for (const tab of tabs) {
      for (const pane of tab.terminalPanes ?? []) {
        files.push(...pane.files);
      }
    }
    return listRunningTerminals(files);
  }, [projectCwd, projectTerminals, tabs]);
  const runningTerminalOpen = useMemo(() => {
    const ids = new Set(runningTerminals.map((terminal) => terminal.id));
    if (
      currentProjectDock?.open &&
      currentProjectDock.pane.files.some((file) => ids.has(file.id))
    ) {
      return true;
    }
    const focused = activeTab ? focusedFileTab(activeTab) : undefined;
    return !!focused && ids.has(focused.id);
  }, [activeTab, currentProjectDock, runningTerminals]);

  const activeSessionId = inboxViewOpen || memoryAsk
    ? inboxAskPortal?.sessionId
    : shownMonoSessionId && monoShownSessionFocused
      ? shownMonoSessionId
      : (monoViewSession?.id ?? active?.id);
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  // Sessions that belong in the UI: a habit's hidden run is not one of them,
  // and asks through its Mono's chat rather than on its own.
  const promptableSessions = useMemo(
    () => sessions.filter((session) => !session.ephemeral),
    [sessions],
  );
  // The bell's Clear: bumping this drops every "done, not looked at" mark.
  const [doneClearToken, setDoneClearToken] = useState(0);
  // Chats started on a phone or with the CLI run in the engine, not here.
  const engineWork = useEngineChatWork(engineChats, sessions, activeSessionId, doneClearToken);
  // Slot 5: the one needs-you state (rows, tabs, title, Dock, banners).
  const needs = useNeedsYou(sessions, activeSessionId, inspectedWorkerId, engineWork);
  useEngineFinishAlerts(
    engineChats,
    activeSessionId && engineWork.tabs.get(activeSessionId),
    needs.alerts,
  );
  const [smokeLedgerOn] = useState(needsSmokeLedgerOn);
  const nextApprovalSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [id, kind] of needs.bySession) {
      if (kind === "approval" || kind === "question") ids.add(id);
    }
    return ids;
  }, [needs.bySession]);
  const approvalSessionIdsRef = useRef(nextApprovalSessionIds);
  if (!setsEqual(approvalSessionIdsRef.current, nextApprovalSessionIds)) {
    approvalSessionIdsRef.current = nextApprovalSessionIds;
  }
  const approvalSessionIds = approvalSessionIdsRef.current;

  // Cache the OS decision so a turn ending later can skip a denied banner.
  useEffect(() => {
    if (loadNotificationsEnabled()) void probeNotificationPermission();
  }, []);
  const clearNeedsYou = needs.clear;
  const onClearNeedsList = useCallback(() => {
    clearNeedsYou();
    setDoneClearToken((token) => token + 1);
  }, [clearNeedsYou]);
  // A reset must not resurrect a failed turn's done mark. Only remove the
  // chat's own mark here, since a worker can also light up its lead.
  const failedOrLimitedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of needs.items) {
      if (item.kind === "failed" || item.kind === "limit") ids.add(item.sessionId);
    }
    return ids;
  }, [needs.items]);
  const finishedIds = useUnseenFinishedSessions(
    sessions,
    busyTurnIds,
    activeSessionId,
    doneClearToken,
    failedOrLimitedIds,
  );
  // A failed turn or a limit is not "done": it shows as its needs-you kind.
  const nextUnseenFinishedIds = useMemo(() => {
    let out: Set<string> | undefined;
    for (const id of finishedIds) {
      const kind = needs.bySession.get(id);
      if (kind === "failed" || kind === "limit") {
        out ??= new Set(finishedIds);
        out.delete(id);
      }
    }
    return out ?? finishedIds;
  }, [finishedIds, needs.bySession]);
  const unseenFinishedRef = useRef(nextUnseenFinishedIds);
  if (!setsEqual(unseenFinishedRef.current, nextUnseenFinishedIds)) {
    unseenFinishedRef.current = nextUnseenFinishedIds;
  }
  const unseenFinishedIds = unseenFinishedRef.current;
  // Only count chats the workspace would otherwise unload.
  const keptNeedsRef = useRef<readonly string[]>([]);
  const keptNeeds = useMemo(() => {
    if (!needs.bySession.size) return nextKeptNeeds(keptNeedsRef.current, needs.bySession);
    const attached = attachedSessionIds(sessions, tabs, orchestrationRuns);
    const idle = new Set(sessions.filter((s) => !s.busy && !hasScheduledResume(s)).map((s) => s.id));
    // A worker can override its lead's row. Keep each chat for its own
    // highest-priority alert, independent of what the row displays.
    const candidates = new Map<string, NeedsKind>();
    for (const { sessionId: id, kind } of needs.items) {
      if (!needs.bySession.has(id) || candidates.has(id)) continue;
      if (idle.has(id) && !attached.has(id) && !finishedIds.has(id)) {
        candidates.set(id, kind);
      }
    }
    return nextKeptNeeds(keptNeedsRef.current, candidates);
  }, [needs.items, needs.bySession, sessions, tabs, orchestrationRuns, finishedIds]);
  keptNeedsRef.current = keptNeeds;
  const keepLoadedIds = useMemo(() => {
    // A worker can hide its lead's done mark. The finished lead still has
    // its own reason to stay loaded, leaving the alert place for the worker.
    const kept = finishedIds.size === unseenFinishedIds.size
      ? keptNeeds
      : [...keptNeeds, ...finishedIds];
    return loadedWithoutTab(unseenFinishedIds, kept);
  }, [unseenFinishedIds, keptNeeds, finishedIds]);
  // A phone chat in a tab is listed once, under the chat's own id.
  const listedFinishedIds = useMemo(
    () => engineWork.doneIds.size
      ? new Set([
          ...[...unseenFinishedIds].filter((id) => !engineWork.doneIds.has(engineWork.tabs.get(id) ?? "")),
          ...engineWork.doneIds,
        ])
      : unseenFinishedIds,
    [unseenFinishedIds, engineWork.doneIds, engineWork.tabs],
  );
  const monoSessionIds = useMemo(
    () =>
      new Set(
        listMonos().flatMap((mono) => (mono.sessionId ? [mono.sessionId] : [])),
      ),
    // The roster is read through its snapshot.
    [monosSnap],
  );
  const projectWorkAgents = useMemo(
    () =>
      liveAgentsFromSessions(
        activitySessions.filter((session) => !session.ephemeral),
        unseenFinishedIds,
        monoSessionIds,
      ),
    [activitySessions, unseenFinishedIds, monoSessionIds],
  );
  useEffect(
    () =>
      publishProjectWork(
        engineWork.agents.length
          ? [...projectWorkAgents, ...engineWork.agents].sort(compareLiveAgents)
          : projectWorkAgents,
        hiddenWorkPaths(activitySessions, projectWorkAgents, Date.now()),
      ),
    [projectWorkAgents, activitySessions, engineWork.agents],
  );

  // How many replies each Mono has that the user has not read, for the rail.
  const monoReplies = useUnseenReplyCounts(
    monoSessionIds,
    busyTurnIds,
    activeSessionId,
  );

  const hiddenApprovalToasts = useMemo(
    () =>
      hiddenApprovalNotices(
        monoViewId
          ? promptableSessions.filter((session) => session.id !== monoViewId)
          : promptableSessions,
        monoCovers ? "" : activeTabId,
        tabs,
        composerFocused,
      ),
    [
      promptableSessions,
      activeTabId,
      tabs,
      composerFocused,
      monoViewId,
      monoCovers,
    ],
  );
  const [reminderNoticesHeight, setReminderNoticesHeight] = useState(0);
  const [newLayoutNoticeHeight, setNewLayoutNoticeHeight] = useState(0);
  const [harnessUpdateHeight, setHarnessUpdateHeight] = useState(0);
  // The footer's slot for the resource pressure chip. Monitoring continues
  // while the footer is hidden.
  const [pressureChipHost, setPressureChipHost] =
    useState<HTMLSpanElement | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        setWindowFocused(focused);
        if (focused) {
          flushForegroundHarnessEvents();
          if (
            document.activeElement === document.body &&
            !projectTerminalFocusedRef.current &&
            !searchViewOpenRef.current &&
            !inboxViewOpenRef.current &&
            !notesViewOpenRef.current &&
            !automationsViewOpenRef.current &&
            !learnViewOpenRef.current &&
            !playViewOpenRef.current &&
            !settingsOpenRef.current
          ) {
            setComposerFocused(true);
            setComposerFocusToken((token) => token + 1);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [flushForegroundHarnessEvents]);

  useEffect(() => {
    const onVisible = () => {
      // Flush on hiding too: WebKit can suspend a pending animation frame,
      // leaving the last output stranded until another event or activation.
      flushHarnessEvents();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [flushHarnessEvents]);

  useLayoutEffect(() => {
    // Catch up only the newly visible panes before paint. Other streams keep
    // their background timer instead of adding work to this tab switch.
    flushForegroundHarnessEvents();
  }, [
    activeTabId,
    monoViewId,
    inboxViewOpen,
    inboxAskPortal?.sessionId,
    shownMonoSessionId,
    searchViewOpen,
    notesViewOpen,
    automationsViewOpen,
    learnViewOpen,
    playViewOpen,
    settingsOpen,
    flushForegroundHarnessEvents,
  ]);

  // This window is saving for the last time before it closes for good.
  const windowClosing = useRef(false);
  useEffect(() => {
    let unlistenClose: (() => void) | undefined;
    const releaseQuit = setQuitWorkspace(
      () => sessionsRef.current,
      () => tabsRef.current,
      () => activeTabIdRef.current,
      () => projectCwdRef.current,
      () => projectTerminalsRef.current,
      readProjectReturnMemory,
      flushHarnessEvents,
      () => lastDockSideRef.current,
      keepWorkspaceTab,
      () => [...windowRuns.values()],
    );
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        // Listening here makes close our job. Letting the default path run
        // calls JS `window.destroy`, which Tauri denies without a permission.
        event.preventDefault();
        if (
          IS_MAC &&
          (await invoke<boolean>("mono_chat_keep_alive").catch(() => false))
        ) {
          flushHarnessEvents();
          void persistLiveTranscripts(sessionsRef.current);
          void hideCurrentWindow();
          return;
        }
        const toTray = loadCloseToTray();
        if (
          hasInFlightSessions([...sessionsRef.current, ...windowRuns.values()])
        ) {
          flushHarnessEvents();
          if (!toTray && !IS_MAC) {
            void closeBusyWindow();
            return;
          }
          // Not `persistQuitState`: that marks the live turns interrupted.
          void persistLiveTranscripts(sessionsRef.current);
          void hideCurrentWindow();
          return;
        }
        // A window that goes for good takes nothing more from another
        // window: what came now would not be in the save made here.
        windowClosing.current = !toTray;
        void persistQuitState(
          sessionsRef.current,
          tabsRef.current,
          activeTabIdRef.current,
          projectCwdRef.current,
          readProjectReturnMemory(),
          "unload",
          projectTerminalsRef.current,
          lastDockSideRef.current ?? undefined,
          keepWorkspaceTab,
        ).finally(() => {
          if (toTray) {
            void hideCurrentWindow();
            return;
          }
          // Still here after all: it answers again.
          void Promise.resolve(closeCurrentWindow()).catch(() => {
            windowClosing.current = false;
          });
        });
      })
      .then((fn) => {
        unlistenClose = fn;
      });
    return () => {
      releaseQuit();
      unlistenClose?.();
    };
  }, [flushHarnessEvents, keepWorkspaceTab, readProjectReturnMemory, windowRuns]);

  const refreshHistory = useCallback(async (cwd: string) => {
    if (!cwd || cwd === "~") return;
    // `history` holds every visited project's rows and the sidebar filters it
    // by cwd, so a project loaded once paints from cache on the way back and
    // revalidates quietly underneath the cards already on screen. Whether the
    // first load is still pending is derived from `loadedProjects`, not
    // tracked here — a status set from this effect lands a render too late to
    // suppress the empty state.
    const key = normalizeProjectPath(cwd);
    setHistoryErrorCwd((prev) => (prev === key ? null : prev));
    try {
      const previouslyRemoved = new Set(removedRunSessionIds.current);
      const rows = await listSessionsByProject(cwd);
      if (cwd !== sidebarCwdRef.current) return;
      // Another window can restore an archive made in this one.
      if (!purgingProjects.current.has(pathKey(cwd))) {
        for (const row of rows) {
          if (previouslyRemoved.has(row.id) && !row.archived && !removingSessionIds.current.has(row.id)) {
            removedRunSessionIds.current.delete(row.id);
          }
        }
      }
      // Other windows can archive or delete a chat while its shell is running.
      for (const session of windowRuns.values()) {
        if (!sameProjectPath(session.cwd, cwd) || sessionState.session(session.id)) continue;
        const row = rows.find((entry) => entry.id === session.id);
        if (!row) removeRunSource(session.id);
        else if (row.archived) windowRuns.forget(session.id);
      }
      setHistory((current) => replaceProjectHistory(current, cwd, rows));
      setLoadedProjects((prev) =>
        prev.has(key) ? prev : new Set(prev).add(key),
      );
    } catch {
      if (cwd !== sidebarCwdRef.current) return;
      // A failed revalidate keeps the cached cards rather than replacing a
      // good list with an error.
      if (!loadedProjectsRef.current.has(key)) setHistoryErrorCwd(key);
    }
  }, [removeRunSource, sessionState, windowRuns]);

  useEffect(() => {
    void refreshHistory(sidebarCwd);
  }, [sidebarCwd, refreshHistory]);

  useEffect(() => {
    if (!inboxViewOpen) return;
    let cancelled = false;
    void listLinkedSessions()
      .then((rows) => {
        if (!cancelled) setStoredLinkedSessions(rows);
      })
      .catch(() => {
        // Already-loaded and live sessions still provide a useful fallback.
      });
    return () => {
      cancelled = true;
    };
  }, [inboxViewOpen]);

  useEffect(() => {
    prefetchProjectFiles(gitCwd);
  }, [gitCwd]);

  // Saving reads the branch from the folder. Keep it on the open chat too: an
  // agent can switch branches, and a deleted folder comes back from this one.
  const keepSavedBranch = useCallback(
    (saved: Session, branch: string | null | undefined) => {
      // Chats sharing the folder follow too. A detached HEAD reads as a commit
      // id, which cannot bring a folder back, so the last real branch stays.
      if (branch && /^[0-9a-f]{7,40}$/.test(branch)) return;
      const switched = (s: Session) =>
        !!s.worktreeCwd &&
        !s.worktreeRemoved &&
        s.worktreeCwd === saved.worktreeCwd &&
        s.branch === saved.branch &&
        s.branch !== branch;
      if (!branch || !sessionsRef.current.some(switched)) return;
      const synced = (list: Session[]) =>
        list.map((s) => (switched(s) ? { ...s, branch } : s));
      sessionsRef.current = synced(sessionsRef.current);
      setSessions(synced);
    },
    [],
  );

  const persistSession = useCallback((session: Session | undefined) => {
    if (
      !session ||
      isQuitSaving() ||
      !shouldPersistSession(session) ||
      removingSessionIds.current.has(session.id) ||
      switchingWorktrees.current.has(session.id)
    )
      return;
    const fingerprint = persistFingerprint(session);
    // Leaving a session flushes it. An unchanged one would still rewrite and
    // re-diff its whole transcript under the store lock, stalling the next load.
    if (lastPersisted.current.get(session.id) === fingerprint) return;
    void upsertSession(session)
      .then((summary) => {
        if (!summary) return;
        lastPersisted.current.set(session.id, fingerprint);
        keepSavedBranch(session, summary.branch);
        if (summary.cwd === sidebarCwdRef.current) {
          setHistory((current) => mergeProjectHistorySummary(current, summary));
        }
      })
      .catch(() => undefined);
  }, [keepSavedBranch]);

  useEffect(() => {
    let timer: number | undefined;
    const observe = () => {
      const sessions = sessionState.snapshot();
      const liveIds = new Set(sessions.map((session) => session.id));
      const visibleIds = openSessionIds(tabsRef.current);
      for (const session of sessions) {
        if (
          removingSessionIds.current.has(session.id) ||
          switchingWorktrees.current.has(session.id)
        )
          continue;
        const previouslyObserved = observedSessions.current.get(session.id);
        if (previouslyObserved === session) continue;
        observedSessions.current.set(session.id, session);
        const queueChanged =
          previouslyObserved?.queuedMessages !== session.queuedMessages ||
          previouslyObserved?.queueStatus !== session.queueStatus;
        const parked = !visibleIds.has(session.id);
        const newlyBound =
          !!session.providerSessionId &&
          lastBoundProvider.current.get(session.id) !==
            session.providerSessionId;
        const lastUserId = lastUserBlockId(session);
        const newUserTurn =
          !!lastUserId &&
          lastPersistedUserBlock.current.get(session.id) !== lastUserId;
        if (newlyBound && session.providerSessionId) {
          lastBoundProvider.current.set(session.id, session.providerSessionId);
        }
        if (newUserTurn && lastUserId) {
          lastPersistedUserBlock.current.set(session.id, lastUserId);
        }
        if (
          (newlyBound || newUserTurn || queueChanged) &&
          shouldPersistSession(session)
        ) {
          persistSession(session);
        }
        if (
          shouldPersistSession(session) &&
          (!session.busy ||
            parked ||
            newlyBound ||
            newUserTurn ||
            !lastPersisted.current.has(session.id))
        ) {
          pendingPersist.current.set(session.id, session);
        }
      }
      for (const sessionId of observedSessions.current.keys()) {
        if (liveIds.has(sessionId)) continue;
        observedSessions.current.delete(sessionId);
        pendingPersist.current.delete(sessionId);
      }
      if (pendingPersist.current.size === 0) return;

      if (timer !== undefined) window.clearTimeout(timer);
      const save = () => {
        // Wait, so nothing is lost if the quit is called off.
        if (isQuitSaving()) {
          timer = window.setTimeout(save, 650);
          return;
        }
        const dirty = [...pendingPersist.current.values()];
        pendingPersist.current.clear();
        void Promise.all(
          dirty.map(async (session) => {
            if (
              removingSessionIds.current.has(session.id) ||
              switchingWorktrees.current.has(session.id)
            )
              return;
            const fingerprint = persistFingerprint(session);
            if (lastPersisted.current.get(session.id) === fingerprint) return;
            const summary = await upsertSession(session).catch(() => null);
            if (!summary) return;
            lastPersisted.current.set(session.id, fingerprint);
            keepSavedBranch(session, summary.branch);
            if (summary.cwd === sidebarCwdRef.current) {
              setHistory((current) =>
                mergeProjectHistorySummary(current, summary),
              );
            }
          }),
        );
      };
      timer = window.setTimeout(save, 650);
    };
    observe();
    const unsubscribe = sessionState.observe(observe);
    return () => {
      unsubscribe();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [keepSavedBranch, persistSession, sessionState]);

  const { inFlightSyncKey, sawInFlight } = useInFlightList({ sessions, tabs });

  useEffect(() => {
    if (windowTransfer) return;
    const snapshot = collectWorkspaceSnapshot(
      tabs,
      sessions,
      activeTabId,
      projectCwd,
      reconcileProjectReturn({
        memory: projectReturnRef.current,
        tabs,
        sessions,
        activeTabId,
      }),
      projectTerminals,
      lastDockSide ?? undefined,
      keepWorkspaceTab,
    );
    const key = workspaceSnapshotKey(snapshot);
    if (workspaceSyncKey.current === key) return;
    workspaceSyncKey.current = key;
    const timer = window.setTimeout(() => {
      void saveWorkspaceSnapshot(snapshot).catch(() => undefined);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    tabs,
    sessions,
    activeTabId,
    projectCwd,
    projectTerminals,
    lastDockSide,
    windowTransfer,
    keepWorkspaceTab,
    projectWorktree?.path,
    workspaceNavigation.revision,
  ]);

  useEffect(() => {
    if (lastProjectPath()) return;
    void invoke<string>("default_cwd")
      .then((cwd) => {
        if (!looksLikeProject(cwd)) return;
        setProjectCwd(cwd);
        setRecents((prev) => (prev.length > 0 ? prev : resumeRailProject(cwd)));
        setSessions((prev) =>
          prev.map((s) => (s.cwd === "~" ? { ...s, cwd } : s)),
        );
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setTabs((prev) => {
      let changed = false;
      const next = prev.map((tab) => {
        const isolated = isolateTerminalPanes(tab);
        if (isolated !== tab) changed = true;
        return isolated;
      });
      return changed ? next : prev;
    });
  }, [tabs]);

  // Tabs are views. Hidden idle sessions drop their child. A visible session
  // keeps its child for a few minutes after a turn so follow-ups stay instant,
  // then parks it and resumes on the next prompt.
  useIdleSessionDetach({
    sessions,
    sessionsRef,
    tabs,
    tabsRef,
    orchestrationRuns,
    keepLoadedIds,
    keptNeeds,
    openingSessionIds,
    loadedSessionCache,
    skipForgetSessionIds,
    persistSession,
    setSessions,
  });

  const activateTab = useCallback(
    (
      id: string,
      paneId?: string,
      reason: "session" | "workspace" = "session",
    ) => {
      if (id !== activeTabIdRef.current) beginTabSwitch(id);
      closeMonoView();
      const tab = tabsRef.current.find((entry) => entry.id === id);
      const nextFocusedId =
        tab &&
        paneId &&
        (leafIds(tab.layout).includes(paneId) ||
          tab.editorPanes.some((entry) => entry.id === paneId) ||
          (tab.terminalPanes ?? []).some((entry) => entry.id === paneId))
          ? paneId
          : tab?.focusedId;

      if (reason === "workspace") setActiveTabIdState(id);
      else setActiveTabId(id);
      if (tab && nextFocusedId && nextFocusedId !== tab.focusedId) {
        setTabs((prev) =>
          prev.map((entry) =>
            entry.id === id
              ? { ...entry, focusedId: nextFocusedId, diffFocused: false }
              : entry,
          ),
        );
      }

      if (tab) {
        const focusedTab = nextFocusedId
          ? { ...tab, focusedId: nextFocusedId }
          : tab;
        const cwd = focusedWorkspaceTabOwnCwd(focusedTab, sessionsRef.current);
        if (cwd && looksLikeProject(localFolderFor(cwd))) {
          const normalized = normalizeProjectPath(cwd);
          if (
            !sameProjectPath(localFolderFor(normalized), projectCwdRef.current)
          ) {
            setProjectCwd(normalized);
            setRecents(rememberRailProject(normalized));
          }
        }
      }
      setComposerFocused(
        !!nextFocusedId &&
          sessionsRef.current.some((session) => session.id === nextFocusedId),
      );
    },
    [],
  );

  const commitTabVisit = useCallback((history: TabVisitHistory) => {
    tabVisitRef.current = history;
    const canBack = canTabVisitBack(history);
    const canForward = canTabVisitForward(history);
    setTabVisitNav((prev) =>
      prev.canBack === canBack && prev.canForward === canForward
        ? prev
        : { canBack, canForward },
    );
  }, []);

  useEffect(() => {
    const openIds = new Set(tabs.map((tab) => tab.id));
    let next = pruneTabVisitHistory(tabVisitRef.current, openIds, activeTabId);
    if (tabVisitFromHistoryRef.current) {
      tabVisitFromHistoryRef.current = false;
    } else if (next.current !== activeTabId) {
      next = recordTabVisit(next, activeTabId);
    }
    commitTabVisit(pruneTabVisitHistory(next, openIds, activeTabId));
  }, [activeTabId, commitTabVisit, tabs]);

  /** `cwd` scopes group inheritance: a tab from another project starts alone. */
  const insertBeside = useCallback(
    (
      prev: WorkspaceTab[],
      tab: WorkspaceTab,
      anchorId: string | undefined,
      cwd?: string,
    ) =>
      insertTabBesideActive(prev, tab, anchorId, (id) =>
        id === tab.id ? (cwd ? projectName(localFolderFor(cwd)) : undefined) : projectOfTab(id),
      ),
    [projectOfTab],
  );

  const insertBesideActive = useCallback(
    (prev: WorkspaceTab[], tab: WorkspaceTab, cwd?: string) =>
      insertBeside(prev, tab, activeTabIdRef.current, cwd),
    [insertBeside],
  );

  const appendTab = useCallback(
    (tab: WorkspaceTab, cwd?: string) => {
      setTabs((prev) => insertBesideActive(prev, tab, cwd));
    },
    [insertBesideActive],
  );

  // Chats whose turn is being ended only to move them, and chats whose queue
  // only their limit or that stop paused: the continue lets it go again.
  const movingChats = useRef(new Set<string>());
  const moveHolds = useRef(new Set<string>());
  /** The stop under way is the app's own, for a move; any other cancels it. */
  const stoppingToMove = useRef(false);
  const { queuePausedByUser, usageLimitAccountChangeRef } = useUsageLimitQueue({ moveHolds });
  const onSelectProviderAccount = useCallback(
    (provider: ProviderAccountProvider, accountId: string) => {
      const current = sessionsRef.current.find(
        (session) => session.id === active?.id,
      );
      if (!current || current.harness !== provider) return;
      // The engine picks the account of a chat it runs.
      if (runsElsewhere(current)) return;

      // A limited session continues in place under the selected account.
      if (current.usageLimit && (!current.busy || limitHoldsTurn(current))) {
        void usageLimitAccountChangeRef.current?.(current.id, accountId);
        return;
      }

      if (current.blocks.length === 0 && !current.busy) {
        if (current.providerAccountId === accountId) return;
        updateSessionState(sessionsRef, setSessions, (sessions) =>
          sessions.map((session) =>
            session.id === current.id
              ? { ...session, providerAccountId: accountId }
              : session,
          ),
        );
        return;
      }

      const currentId =
        current.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
      if (currentId === accountId) return;

      // Provider thread ids are account-owned. Keep the current conversation
      // pinned to its account and open a clean one for the selected profile.
      const session = {
        ...newSession(
          current.harness,
          current.cwd,
          current.model,
          current.runtimeMode,
          current.modelSettings,
        ),
        providerAccountId: accountId,
      };
      const tab = newTab(session.id);
      updateSessionState(sessionsRef, setSessions, (sessions) => [
        ...sessions,
        session,
      ]);
      appendTab(tab, current.cwd);
      setActiveTabId(tab.id);
      setComposerFocused(true);
    },
    [active?.id, appendTab],
  );

  const onOpenWhatsNew = useCallback((version: string) => {
    const document = releaseNotesForVersion(version);
    if (!document) {
      void message(
        "Release notes for this version are not available in this build.",
        { title: "Clupiler" },
      );
      return;
    }
    setWhatsNewVersion(document.source.version);
  }, []);

  const createWorkspaceTab = useCallback(
    (cwd: string, focus?: WorktreeFocus) => {
      const session = {
        ...newDefaultSession(cwd),
        ...(focus && !sameProjectPath(focus.path, cwd)
          ? { worktreeCwd: focus.path, branch: focus.branch ?? undefined }
          : {}),
      };
      const tab = newTab(session.id);
      setSessions((prev) => [...prev, session]);
      appendTab(tab, cwd);
      return tab.id;
    },
    [appendTab, sessionDefaults?.runtimeMode],
  );

  const onNew = useCallback(() => {
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setLearnViewOpen(false);
    setPlayViewOpen(false);
    const cwd = sidebarCwd;
    const session = newWorkspaceSession(cwd);
    const tab = newTab(session.id);
    setSessions((prev) => [...prev, session]);
    appendTab(tab, cwd);
    setActiveTabId(tab.id);
    setComposerFocused(true);
    return session.id;
  }, [appendTab, sessionDefaults?.runtimeMode, sidebarCwd]);

  // Open the draft in its own tab, including when its project is elsewhere.
  const openChatDraft = useCallback(
    (session: Session) => {
      const tab = newTab(session.id);
      setSessions((prev) => [...prev, session]);
      appendTab(tab, session.cwd);
      setActiveTabId(tab.id);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setSettingsOpen(false);
      setFilePickerOpen(false);
      setSidebarTab("sessions", session.cwd);
      if (!sameProjectPath(session.cwd, projectCwdRef.current)) {
        setProjectCwd(session.cwd);
        setRecents(rememberRailProject(session.cwd));
      }
      setProjectTerminalFocused(false);
      setComposerFocused(true);
    },
    [appendTab, setActiveTabId, setSidebarTab, setSessions],
  );

  // Project home reads the plan in the project folder, outside any focused worktree.
  const onNewChatWithPrompt = useCallback(
    (project: string, prompt: string) =>
      openChatDraft({ ...newDefaultSession(project), composerSeed: prompt }),
    [openChatDraft],
  );

  const onSelectRemoteSession = useCallback(
    (project: string, remoteSessionId: string, worker?: Awaited<ReturnType<typeof loadRemoteWorker>>) => {
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      const existing = findRemoteSessionTab(
        tabsRef.current,
        sessionsRef.current,
        project,
        remoteSessionId,
      );
      if (existing) {
        if (worker) {
          setSessions((prev) => prev.map((entry) => entry.id === existing.shellId
            ? remoteSessionState(entry, worker.snapshot, worker.project) : entry));
        }
        activateTab(existing.tab.id, existing.shellId);
        return;
      }
      // Reserve a dedicated tab immediately. An apparently blank remote tab
      // may hold composer text or a create/upload that the host has not accepted.
      const shell = newDefaultSession(project);
      const session = worker ? remoteSessionState(shell, worker.snapshot, worker.project) : shell;
      const tab = newTab(session.id);
      moveComposerDraft(hostChatDraftKey(remoteSessionId), session.id);
      rememberRemoteSession(session.id, remoteSessionId);
      setSessions((prev) => [...prev, session]);
      appendTab(tab, project);
      setActiveTabId(tab.id);
      // The bell and search open chats of other projects: the tab strip follows.
      const normalized = normalizeProjectPath(project);
      if (!sameProjectPath(normalized, projectCwdRef.current)) {
        setProjectCwd(normalized);
        setRecents(rememberRailProject(normalized));
      }
    },
    [activateTab, appendTab, sessionDefaults?.runtimeMode],
  );

  const onStartInboxItem = useCallback(
    async (item: InboxItem, body?: string) => {
      const start = (description?: string) => {
        setInboxViewOpen(false);
        setNotesViewOpen(false);
        setAutomationsViewOpen(false);
        setLearnViewOpen(false);
        setPlayViewOpen(false);
        const cwd = localFolderFor(
          item.projectPath || active?.cwd || sessionDefaults?.cwd || projectCwd,
        );
        setSidebarTab("sessions", cwd);
        const ref =
          item.provider === "linear" || item.provider === "jira"
            ? item.identifier?.trim() || `#${item.number}`
            : `#${item.number}`;
        const linkedWorkItem = linkedWorkItemFromInboxItem(item);
        const session = {
          ...newDefaultSession(cwd),
          title: `${ref} ${item.title}`,
          inboxCard: inboxComposerCard(item, description),
          ...(linkedWorkItem ? { linkedWorkItem } : {}),
        };
        const tab = newTab(session.id);
        setSessions((prev) => [...prev, session]);
        appendTab(tab, cwd);
        setActiveTabId(tab.id);
        setComposerFocused(true);
      };

      start(await inboxTrackerDescription(item, body));
    },
    [
      active?.cwd,
      appendTab,
      sessionDefaults?.cwd,
      sessionDefaults?.runtimeMode,
      projectCwd,
    ],
  );

  useEffect(() => {
    if (!learnFeatureOn) return;
    const openLearnChat = (event: Event) => {
      const detail = (event as CustomEvent<LearnChatRequest>).detail;
      if (!detail?.cwd || !detail.prompt) return;
      const { title, prompt } = detail;
      const rail = collectRailProjects(recents, localFolderFor(projectCwd));
      const cwd = chatProjectFor(
        detail.cwd,
        [...rail.values()].map((project) => project.path),
      );
      openChatDraft({
        ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
        title,
        composerSeed: prompt,
      });
    };
    window.addEventListener(LEARN_CHAT_EVENT, openLearnChat);
    return () => window.removeEventListener(LEARN_CHAT_EVENT, openLearnChat);
  }, [learnFeatureOn, openChatDraft, projectCwd, recents, sessionDefaults?.runtimeMode]);

  const onAddNoteToChat = useCallback(
    (card: NoteComposerCard) => {
      if (!card.id) return;
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      const cwd = localFolderFor(
        (card.sourceCwd && looksLikeProject(card.sourceCwd)
          ? card.sourceCwd
          : undefined) ||
          active?.cwd ||
          sessionDefaults?.cwd ||
          projectCwd,
      );
      setSidebarTab("sessions", cwd);
      const title = card.title.trim();
      const session = {
        ...newDefaultSession(cwd),
        ...(title ? { title } : {}),
        noteCard: card,
      };
      const tab = newTab(session.id);
      setSessions((prev) => [...prev, session]);
      appendTab(tab, cwd);
      setActiveTabId(tab.id);
      setComposerFocused(true);
    },
    [
      active?.cwd,
      appendTab,
      sessionDefaults?.cwd,
      sessionDefaults?.runtimeMode,
      projectCwd,
    ],
  );

  useEffect(() => {
    const onAdd = (event: Event) => {
      const card = (event as CustomEvent<NoteComposerCard>).detail;
      if (!card?.id) return;
      onAddNoteToChat(card);
    };
    window.addEventListener(ADD_NOTE_TO_CHAT_EVENT, onAdd);
    return () => window.removeEventListener(ADD_NOTE_TO_CHAT_EVENT, onAdd);
  }, [onAddNoteToChat]);

  const onInboxCardDismiss = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.inboxCard
          ? { ...session, inboxCard: undefined }
          : session,
      ),
    );
  }, []);

  const setLinkedWorkItemUpdateCard = useCallback(
    (
      sessionId: string,
      update: (
        card: LinkedWorkItemUpdateCard | undefined,
      ) => LinkedWorkItemUpdateCard | undefined,
    ) => {
      if (viewsChat(sessionId)) {
        return;
      }
      const previous = sessionsRef.current;
      const next = previous.map((session) => {
        if (session.id !== sessionId) return session;
        const card = update(session.linkedWorkItemUpdateCard);
        return card === session.linkedWorkItemUpdateCard
          ? session
          : { ...session, linkedWorkItemUpdateCard: card };
      });
      if (!next.some((session, index) => session !== previous[index])) return;
      sessionsRef.current = next;
      setSessions(next);
    },
    [],
  );

  const onLinkedWorkItemUpdateCardDismiss = useCallback(
    (sessionId: string) => {
      setLinkedWorkItemUpdateCard(sessionId, () => undefined);
    },
    [setLinkedWorkItemUpdateCard],
  );

  const onNoteCardDismiss = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.noteCard
          ? { ...session, noteCard: undefined }
          : session,
      ),
    );
  }, []);

  const onHandoffCardDismiss = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.handoffCard
          ? { ...session, handoffCard: undefined }
          : session,
      ),
    );
  }, []);

  // Slot 13: the user ticks a step in the checklist pane.
  const onChecklistToggle = useCallback((sessionId: string, index: number) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.checklist
          ? {
              ...session,
              checklist: toggleChecklistItem(session.checklist, index, "user"),
            }
          : session,
      ),
    );
  }, []);

  const onDismissProgress = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.progress
          ? { ...session, progress: undefined }
          : session,
      ),
    );
  }, []);

  // The user drags the steps under one heading into a new order.
  const onChecklistReorder = useCallback(
    (sessionId: string, order: number[]) => {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId && session.checklist
            ? {
                ...session,
                checklist: rankChecklistRows(session.checklist, order),
              }
            : session,
        ),
      );
    },
    [],
  );

  const onSplit = useCallback(
    (dir: SplitDir) => {
      closeMonoView();
      if (!activeTab) return;
      const session = newDefaultSession(
        localFolderFor(sessionDefaults?.cwd ?? projectCwd),
      );
      setSessions((prev) => [...prev, session]);
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeTab.id) return t;
          return {
            ...t,
            layout: splitPane(t.layout, t.focusedId, dir, session.id),
            focusedId: session.id,
          };
        }),
      );
      setComposerFocused(true);
    },
    [activeTab, projectCwd, sessionDefaults?.cwd, sessionDefaults?.runtimeMode],
  );

  const focusProjectTerminal = useCallback(() => {
    setProjectTerminalFocused(true);
    setComposerFocused(false);
  }, []);

  const openProjectTerminal = useCallback(
    (cwd: string, id?: string) => {
      const workdir = cwd || projectCwdRef.current;
      const projectPath = projectCwdRef.current;
      if (!isLocalProject(projectPath)) return false;
      setProjectTerminals((prev) => {
        const existing = findProjectTerminal(prev, projectPath);
        const file = newTerminalFile(
          workdir,
          existing ? nextDockTerminalTitle(existing, workdir) : undefined,
          projectPath,
        );
        if (id) file.id = id;
        if (!existing) {
          return [
            ...prev,
            createProjectTerminal(
              projectPath,
              file,
              lastDockSideRef.current ?? "bottom",
            ),
          ];
        }
        return mapProjectTerminal(prev, projectPath, (dock) =>
          addTerminalToDock(dock, file),
        );
      });
      focusProjectTerminal();
      return true;
    },
    [focusProjectTerminal],
  );

  const onOpenTerminal = useCallback(
    (cwd: string, asWorkspaceTab = false, occupySessionId?: string) => {
      const workdir = localFolderFor(cwd || terminalCwd);
      if (!isLocalProject(projectCwdRef.current) || !isLocalProject(workdir))
        return;
      if (openProjectTerminal(workdir)) return;

      if (asWorkspaceTab || !activeTab) {
        const file = newTerminalFile(workdir, undefined, sidebarCwd);
        const tab = newTerminalWorkspaceTab(file);
        appendTab(tab, sidebarCwd);
        setActiveTabId(tab.id);
        setComposerFocused(false);
        return;
      }

      const occupying = sessionsRef.current.find(
        (session) => session.id === (occupySessionId ?? activeTab.focusedId),
      );
      const occupyPaneId =
        occupying && canReplacePane(occupying) ? occupying.id : undefined;
      if (occupyPaneId && occupying) {
        lastPersisted.current.delete(occupyPaneId);
        void forgetHarnessSession(occupying.harness, occupyPaneId);
        setSessions((prev) =>
          prev.filter((session) => session.id !== occupyPaneId),
        );
      }

      const file = newTerminalFile(
        workdir,
        nextTerminalTitle(activeTab, workdir),
        sidebarCwd,
      );
      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === activeTab.id
            ? openTerminalTab(tab, file, occupyPaneId)
            : tab,
        ),
      );
      setComposerFocused(false);
    },
    [terminalCwd, activeTab, appendTab, openProjectTerminal, sidebarCwd],
  );

  const onNewTerminal = useCallback(() => {
    onOpenTerminal(terminalCwd);
  }, [terminalCwd, onOpenTerminal]);

  const onNewTerminalInSession = useCallback(
    (sessionId: string) => {
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      if (session?.worktreeRemoved) return;
      onOpenTerminal(
        session ? sessionWorkCwd(session) : projectCwd,
        false,
        sessionId,
      );
    },
    [onOpenTerminal, projectCwd],
  );

  const onToggleProjectTerminal = useCallback(() => {
    if (!isLocalProject(projectCwd)) return;
    leaveCoveringMono();
    const dock = findProjectTerminal(projectTerminalsRef.current, projectCwd);
    if (!dock) {
      openProjectTerminal(terminalCwd);
      return;
    }
    const nextOpen = !dock.open;
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwd, (entry) =>
        withDockOpen(entry, nextOpen),
      ),
    );
    if (nextOpen) focusProjectTerminal();
    else setProjectTerminalFocused(false);
  }, [
    terminalCwd,
    focusProjectTerminal,
    leaveCoveringMono,
    openProjectTerminal,
    projectCwd,
  ]);

  // Types the command at an idle prompt in the chat's folder, opening a
  // terminal when there is none. The user presses Return.
  const onAddToTerminal = useCallback(
    async (sessionId: string, command: string) => {
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      const projectPath = projectCwdRef.current;
      if (!session || session.worktreeRemoved) return false;
      const cwd = localFolderFor(sessionWorkCwd(session));
      if (!isLocalProject(projectPath) || !isLocalProject(cwd)) return false;
      const dockNow = () =>
        findProjectTerminal(projectTerminalsRef.current, projectPath);
      let id: string | undefined;
      for (const candidate of dockTerminalIds(dockNow())) {
        if (!terminalAtPrompt(candidate)) continue;
        const [status, place] = await Promise.all([
          getPtyStatus(candidate),
          ptyShellInDir(candidate, cwd),
        ]).catch(() => [null, null] as const);
        if (place !== "ready" || !status || status.foreground?.trim()) continue;
        id = candidate;
        break;
      }
      // The project or the terminal may have gone while it was asked.
      if (!sameProjectPath(projectCwdRef.current, projectPath)) return false;
      if (id && dockTerminalIds(dockNow()).includes(id)) {
        const target = id;
        setProjectTerminals((prev) =>
          mapProjectTerminal(prev, projectPath, (dock) =>
            withDockOpen(selectDockTerminal(dock, target), true),
          ),
        );
        focusProjectTerminal();
      } else {
        id = crypto.randomUUID();
        if (!openProjectTerminal(cwd, id)) return false;
      }
      return insertIntoTerminal(id, command, cwd);
    },
    [focusProjectTerminal, openProjectTerminal],
  );

  const onHideProjectTerminal = useCallback(() => {
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        withDockOpen(dock, false),
      ),
    );
    setProjectTerminalFocused(false);
  }, []);

  const onProjectTerminalSide = useCallback((side: DockSide) => {
    setLastDockSide(side);
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        withDockSide(dock, side, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      ),
    );
  }, []);

  const onProjectTerminalSize = useCallback((size: number) => {
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        withDockSize(dock, size, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      ),
    );
  }, []);

  const onSelectProjectTerminal = useCallback(
    (fileId: string) => {
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
          selectDockTerminal(dock, fileId),
        ),
      );
      focusProjectTerminal();
    },
    [focusProjectTerminal],
  );

  const onReorderProjectTerminals = useCallback((ids: string[]) => {
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        reorderDockTerminals(dock, orderByIds(dock.pane.files, ids)),
      ),
    );
  }, []);

  const onCloseProjectTerminal = useCallback((fileId: string) => {
    const dock = findProjectTerminal(
      projectTerminalsRef.current,
      projectCwdRef.current,
    );
    const file = dock?.pane.files.find((entry) => entry.id === fileId);
    if (!file) return;
    const finishClose = () => {
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectCwdRef.current, (entry) =>
          closeTerminalInDock(entry, fileId),
        ),
      );
    };
    void confirmCloseTerminal(file).then((ok) => ok && finishClose());
  }, []);

  const onCloseOtherProjectTerminals = useCallback((fileId: string) => {
    const projectPath = projectCwdRef.current;
    const dock = findProjectTerminal(projectTerminalsRef.current, projectPath);
    if (!dock?.pane.files.some((file) => file.id === fileId)) return;
    const closingFiles = dock.pane.files.filter((file) => file.id !== fileId);
    if (closingFiles.length === 0) return;
    const closingIds = new Set(closingFiles.map((file) => file.id));

    const finishClose = () => {
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectPath, (entry) => {
          if (!entry.pane.files.some((file) => file.id === fileId)) {
            return entry;
          }
          const files = entry.pane.files.filter(
            (file) => !closingIds.has(file.id),
          );
          return {
            ...entry,
            pane: { ...entry.pane, files, activeFileId: fileId },
          };
        }),
      );
    };

    void confirmCloseTerminals(closingFiles).then((ok) => ok && finishClose());
  }, []);

  const onTerminalMetaChange = useCallback(
    (fileId: string, patch: TerminalMetaPatch) => {
      if (patch.foreground !== undefined) {
        fileActivity.current.set(fileId, !!patch.foreground?.trim());
      }
      setProjectTerminals((prev) => patchProjectTerminals(prev, fileId, patch));
      setTabs((prev) =>
        prev.map((tab) => updateTerminalTab(tab, fileId, patch)),
      );
    },
    [],
  );

  const onToggleRunningTerminal = useCallback(
    (fileId: string) => {
      const dock = projectTerminalsRef.current.find((entry) =>
        entry.pane.files.some((file) => file.id === fileId),
      );
      if (dock) {
        if (dock.open) {
          setProjectTerminals((prev) =>
            mapProjectTerminal(prev, dock.projectPath, (entry) =>
              withDockOpen(entry, false),
            ),
          );
          setProjectTerminalFocused(false);
          return;
        }
        setProjectTerminals((prev) =>
          mapProjectTerminal(prev, dock.projectPath, (entry) =>
            withDockOpen(selectDockTerminal(entry, fileId), true),
          ),
        );
        focusProjectTerminal();
        return;
      }
      for (const tab of tabsRef.current) {
        for (const pane of tab.terminalPanes ?? []) {
          if (!pane.files.some((file) => file.id === fileId)) continue;
          const showing =
            activeTabIdRef.current === tab.id &&
            tab.focusedId === pane.id &&
            pane.activeFileId === fileId;
          if (showing) {
            setComposerFocused(true);
            setProjectTerminalFocused(false);
            return;
          }
          setActiveTabId(tab.id);
          setTabs((prev) =>
            prev.map((entry) => {
              if (entry.id !== tab.id) return entry;
              return withSurfacePanes(
                { ...entry, focusedId: pane.id },
                "terminal",
                (entry.terminalPanes ?? []).map((item) =>
                  item.id === pane.id
                    ? { ...item, activeFileId: fileId }
                    : item,
                ),
              );
            }),
          );
          setProjectTerminalFocused(false);
          setComposerFocused(false);
          return;
        }
      }
    },
    [focusProjectTerminal],
  );

  const onNewTerminalTab = useCallback(() => {
    onOpenTerminal(terminalCwd, true);
  }, [terminalCwd, onOpenTerminal]);

  const onCloseTab = useCallback(
    (id: string, opts?: { confirmedTerminalIds?: string[] }) => {
      const current = tabsRef.current;
      const index = current.findIndex((t) => t.id === id);
      if (index < 0) return;
      const closePlan = planWorkspaceTabClose({
        tabs: current,
        sessions: sessionsRef.current,
        closingTabId: id,
        scope: tabCloseScope,
        worktreeOf: tabWorktreeOf,
      });
      if (closePlan.action === "keep") return;
      const closing = current[index];
      const closingFiles = [
        ...closing.editorPanes.flatMap((pane) => pane.files),
        ...(closing.terminalPanes ?? []).flatMap((pane) => pane.files),
      ];
      const unsaved = closingFiles.filter(
        (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
      );
      const confirmed = new Set(opts?.confirmedTerminalIds ?? []);
      const terminals = closingFiles.filter(
        (file) => file.terminal && !confirmed.has(file.id),
      );

      const finishClose = () => {
        const nextActiveTabId = closePlan.nextActiveTabId;
        const next = current.filter((t) => t.id !== id);
        const gone = new Set(
          leafIds(closing.layout).filter((paneId) =>
            sessionsRef.current.some((session) => session.id === paneId),
          ),
        );
        for (const sessionId of gone) {
          persistSession(sessionsRef.current.find((s) => s.id === sessionId));
          rememberRemoteSession(sessionId);
          rememberRemotePendingWorktree(sessionId);
        }
        setDirtyFiles((prev) => {
          const updated = new Set(prev);
          for (const file of closingFiles) updated.delete(file.id);
          return updated;
        });
        if (id !== activeTabIdRef.current) {
          setTabs(next);
          void refreshHistory(sidebarCwd);
          return;
        }
        const navigation = displayedTabNavigation.current;
        // A view shown over this tab stays up; only the workspace beneath it
        // moves on.
        if (
          insetLayoutRef.current &&
          navigation.activeId !== id &&
          isViewTab(navigation.activeId)
        ) {
          setTabs(next);
          if (nextActiveTabId) setActiveTabIdState(nextActiveTabId);
          void refreshHistory(sidebarCwd);
          return;
        }
        const nextId = nextDisplayedTabAfterClose(
          navigation.tabs,
          navigation.activeId,
          id,
        );
        const close = () => {
          setTabs(next);
          // View tabs still need a valid workspace to return to underneath;
          // a Mono's opens over it, so it moves there without revealing it.
          if (nextActiveTabId) {
            if (nextId && monoForTab(nextId)) {
              setActiveTabIdState(nextActiveTabId);
            } else if (!nextId || appViewForTab(nextId)) {
              activateTab(nextActiveTabId);
            }
          }
          if (nextId) navigation.select?.(nextId);
        };
        // A view tab opens in a transition; closing alongside it keeps the
        // workspace beneath from painting between the two.
        if (nextId && isViewTab(nextId)) startTransition(close);
        else close();
        void refreshHistory(sidebarCwd);
      };

      void (async () => {
        if (unsaved.length > 0) {
          const ok = await confirmDiscardUnsaved(
            "Close this tab with unsaved files?",
          );
          if (!ok) return;
        }
        if (terminals.length > 0) {
          const ok = await confirmCloseTerminals(terminals);
          if (!ok) return;
        }
        finishClose();
      })();
    },
    [activateTab, persistSession, refreshHistory, sidebarCwd, tabCloseScope],
  );

  const onCloseTabs = useCallback(
    (ids: string[], fallbackId: string, opts?: { confirmed?: boolean }) => {
      const current = tabsRef.current;
      const closingIds = new Set(ids);
      const closing = current.filter((tab) => closingIds.has(tab.id));
      const fallback = current.find(
        (tab) => tab.id === fallbackId && !closingIds.has(tab.id),
      );
      if (!fallback || closing.length === 0) return;

      const closingFiles = closing.flatMap((tab) => [
        ...tab.editorPanes.flatMap((pane) => pane.files),
        ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
      ]);
      const unsaved = closingFiles.filter(
        (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
      );
      const terminals = closingFiles.filter((file) => file.terminal);

      const finishClose = () => {
        const sessionIds = new Set(
          closing.flatMap((tab) =>
            leafIds(tab.layout).filter((paneId) =>
              sessionsRef.current.some((session) => session.id === paneId),
            ),
          ),
        );
        for (const sessionId of sessionIds) {
          persistSession(
            sessionsRef.current.find((session) => session.id === sessionId),
          );
          rememberRemoteSession(sessionId);
          rememberRemotePendingWorktree(sessionId);
        }
        setDirtyFiles((prev) => {
          const next = new Set(prev);
          for (const file of closingFiles) next.delete(file.id);
          return next;
        });
        setTabs((prev) => prev.filter((tab) => !closingIds.has(tab.id)));
        if (closingIds.has(activeTabIdRef.current)) activateTab(fallback.id);
        void refreshHistory(sidebarCwd);
      };

      // The caller already confirmed unsaved files and terminals.
      if (opts?.confirmed) {
        finishClose();
        return;
      }

      void (async () => {
        if (unsaved.length > 0) {
          const ok = await confirmDiscardUnsaved(
            "Close these tabs with unsaved files?",
          );
          if (!ok) return;
        }
        if (terminals.length > 0) {
          const ok = await confirmCloseTerminals(terminals);
          if (!ok) return;
        }
        finishClose();
      })();
    },
    [activateTab, persistSession, refreshHistory, sidebarCwd],
  );

  const onCloseOtherTabs = useCallback(() => {
    const current = tabsRef.current;
    const activeId = activeTabIdRef.current;
    if (!current.some((tab) => tab.id === activeId)) return;
    onCloseTabs(
      current.filter((tab) => tab.id !== activeId).map((tab) => tab.id),
      activeId,
    );
  }, [onCloseTabs]);

  const onCloseFile = useCallback(
    (paneId: string, fileId: string) => {
      const tab = tabsRef.current.find((entry) =>
        findSurfacePane(entry, paneId),
      );
      if (!tab) return;
      const found = findSurfacePane(tab, paneId);
      if (!found) return;
      const { kind, pane } = found;
      const index = pane.files.findIndex((file) => file.id === fileId);
      if (index < 0) return;
      const file = pane.files[index];
      const needsUnsavedConfirm =
        isFilesystemTab(file) && dirtyFilesRef.current.has(fileId);

      const finishClose = () => {
        const files = pane.files.filter((entry) => entry.id !== fileId);
        let nextFocus = tab.focusedId;
        let nextLayout = tab.layout;
        let nextPanes = surfacePanes(tab, kind);
        if (files.length > 0) {
          nextFocus = paneId;
          const activeFileId =
            pane.activeFileId === fileId
              ? files[Math.min(index, files.length - 1)].id
              : pane.activeFileId;
          nextPanes = nextPanes.map((entry) =>
            entry.id === paneId ? { ...entry, files, activeFileId } : entry,
          );
        } else {
          const sibling = siblingLeafId(tab.layout, paneId);
          const withoutPane = removePane(tab.layout, paneId);
          if (!withoutPane) {
            setDirtyFiles((prev) => {
              const next = new Set(prev);
              next.delete(fileId);
              return next;
            });
            const closePlan = planWorkspaceTabClose({
              tabs: tabsRef.current,
              sessions: sessionsRef.current,
              closingTabId: tab.id,
              scope: tabCloseScope,
              worktreeOf: tabWorktreeOf,
            });
            if (closePlan.action === "close") {
              onCloseTab(
                tab.id,
                file.terminal ? { confirmedTerminalIds: [fileId] } : undefined,
              );
              return;
            }
            const seed = sessionsRef.current[0];
            const session = newSession(
              seed?.harness ?? "claude",
              file.cwd || projectCwd,
              seed?.model,
              seed?.runtimeMode,
              seed?.modelSettings,
            );
            setSessions((prev) => [...prev, session]);
            setTabs((prev) =>
              prev.map((entry) =>
                entry.id === tab.id
                  ? {
                      ...entry,
                      layout: leaf(session.id),
                      focusedId: session.id,
                      editorPanes: [],
                      terminalPanes: [],
                      diffOpen: false,
                      diffFocused: false,
                    }
                  : entry,
              ),
            );
            setComposerFocused(true);
            const navigation = displayedTabNavigation.current;
            const nextId = nextDisplayedTabAfterClose(
              navigation.tabs,
              navigation.activeId,
              tab.id,
            );
            if (nextId) navigation.select?.(nextId);
            return;
          }
          nextLayout = withoutPane;
          nextFocus =
            tab.focusedId === paneId
              ? (sibling ?? firstLeafId(withoutPane))
              : tab.focusedId;
          nextPanes = nextPanes.filter((entry) => entry.id !== paneId);
        }

        setTabs((prev) =>
          prev.map((entry) =>
            entry.id === tab.id
              ? withSurfacePanes(
                  {
                    ...entry,
                    layout: nextLayout,
                    focusedId: nextFocus,
                  },
                  kind,
                  nextPanes,
                )
              : entry,
          ),
        );
        setDirtyFiles((prev) => {
          const next = new Set(prev);
          next.delete(fileId);
          return next;
        });
        if (tab.id === activeTabId && files.length === 0) {
          setComposerFocused(
            sessionsRef.current.some((session) => session.id === nextFocus),
          );
        }
      };

      void (async () => {
        if (needsUnsavedConfirm) {
          const ok = await confirmDiscardUnsaved(
            `Close ${basename(file.path)} without saving?`,
          );
          if (!ok) return;
        }
        if (file.terminal) {
          const ok = await confirmCloseTerminal(file);
          if (!ok) return;
        }
        finishClose();
      })();
    },
    [activeTabId, onCloseTab, projectCwd, tabCloseScope],
  );

  const onCloseOtherFiles = useCallback((paneId: string, fileId: string) => {
    const tab = tabsRef.current.find((entry) => findSurfacePane(entry, paneId));
    if (!tab) return;
    const found = findSurfacePane(tab, paneId);
    if (!found?.pane.files.some((file) => file.id === fileId)) return;
    const closingFiles = found.pane.files.filter((file) => file.id !== fileId);
    if (closingFiles.length === 0) return;
    const closingIds = new Set(closingFiles.map((file) => file.id));
    const unsaved = closingFiles.filter(
      (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
    );
    const terminals = closingFiles.filter((file) => file.terminal);

    const finishClose = () => {
      setTabs((prev) =>
        prev.map((entry) => {
          if (entry.id !== tab.id) return entry;
          const current = findSurfacePane(entry, paneId);
          if (!current?.pane.files.some((file) => file.id === fileId)) {
            return entry;
          }
          return withSurfacePanes(
            { ...entry, focusedId: paneId },
            current.kind,
            surfacePanes(entry, current.kind).map((pane) =>
              pane.id === paneId
                ? {
                    ...pane,
                    files: pane.files.filter(
                      (file) => !closingIds.has(file.id),
                    ),
                    activeFileId: fileId,
                  }
                : pane,
            ),
          );
        }),
      );
      setDirtyFiles((prev) => {
        const next = new Set(prev);
        for (const id of closingIds) next.delete(id);
        return next;
      });
    };

    void (async () => {
      if (unsaved.length > 0) {
        const ok = await confirmDiscardUnsaved(
          "Close other tabs with unsaved files?",
        );
        if (!ok) return;
      }
      if (terminals.length > 0) {
        const ok = await confirmCloseTerminals(terminals);
        if (!ok) return;
      }
      finishClose();
    })();
  }, []);

  const onClearTabSession = useCallback(
    (id: string, opts?: { confirmed?: boolean; selectNeighbor?: boolean }) => {
      const tab = tabs.find((entry) => entry.id === id);
      if (!tab) return;
      const navigation = displayedTabNavigation.current;
      const neighborId = opts?.selectNeighbor
        ? nextDisplayedTabAfterClose(navigation.tabs, navigation.activeId, id)
        : undefined;
      const selectNeighbor = () => {
        if (neighborId) navigation.select?.(neighborId);
      };
      if (isBlankWorkspaceTab(tab, sessionsRef.current)) {
        selectNeighbor();
        return;
      }

      const closingFiles = [
        ...tab.editorPanes.flatMap((pane) => pane.files),
        ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
      ];
      const unsaved = closingFiles.filter(
        (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
      );

      const oldSessionId = leafIds(tab.layout).find((paneId) =>
        sessionsRef.current.some((session) => session.id === paneId),
      );
      const oldSession = sessionsRef.current.find(
        (session) => session.id === oldSessionId,
      );
      if (!oldSession) return;

      const clear = () => {
        persistSession(oldSession);
        for (const shellId of leafIds(tab.layout)) {
          rememberRemoteSession(shellId);
          rememberRemotePendingWorktree(shellId);
        }

        // The blank replacement stays in the tab's worktree, so clearing the
        // last tab there does not switch the workspace back to the project.
        const workspace = tabWorkspace(tab, sessionsRef.current);
        // After a chat the local engine runs, the blank one is this app's own.
        const cwd = localFolderFor(oldSession.cwd);
        const focus = worktreeFocus(cwd);
        const session = {
          // The engine's chat had its own permissions and models; neither
          // carries over to a chat that runs here.
          ...(cwd !== oldSession.cwd
            ? newDefaultSession(cwd)
            : newSession(
                oldSession.harness,
                cwd,
                oldSession.model,
                oldSession.runtimeMode,
                oldSession.modelSettings,
              )),
          ...(workspace && !sameProjectPath(workspace, cwd)
            ? {
                worktreeCwd: workspace,
                branch:
                  (focus && sameProjectPath(focus.path, workspace)
                    ? focus.branch
                    : undefined) ??
                  (oldSession.worktreeCwd &&
                  sameProjectPath(
                    localFolderFor(oldSession.worktreeCwd),
                    workspace,
                  )
                    ? oldSession.branch
                    : undefined) ??
                  undefined,
              }
            : {}),
        };

        setSessions((prev) => [...prev, session]);
        setDirtyFiles((prev) => {
          const updated = new Set(prev);
          for (const file of closingFiles) updated.delete(file.id);
          return updated;
        });
        setTabs((prev) =>
          prev.map((entry) =>
            entry.id === id
              ? {
                  ...entry,
                  layout: leaf(session.id),
                  focusedId: session.id,
                  editorPanes: [],
                  terminalPanes: [],
                  diffOpen: false,
                  diffFocused: false,
                }
              : entry,
          ),
        );
        setComposerFocused(true);
        void refreshHistory(sidebarCwd);
        selectNeighbor();
      };
      // A view tab opens in a transition; clearing alongside it keeps the
      // blank tab from painting before the view.
      const finishClear = () => {
        if (neighborId && isViewTab(neighborId)) startTransition(clear);
        else clear();
      };

      // The caller already confirmed unsaved files.
      if (unsaved.length === 0 || opts?.confirmed) {
        finishClear();
        return;
      }
      void confirmDiscardUnsaved(
        "Close this conversation with unsaved files?",
      ).then((ok) => ok && finishClear());
    },
    [tabs, persistSession, refreshHistory, sidebarCwd],
  );

  const onRemoteSessionDeleted = useCallback(
    (remoteSessionId: string) => {
      const tab = tabsRef.current.find((entry) =>
        leafIds(entry.layout).some(
          (shellId) => remoteSessionFor(shellId) === remoteSessionId,
        ),
      );
      if (!tab) return;
      const closePlan = planWorkspaceTabClose({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        closingTabId: tab.id,
        scope: tabCloseScope,
        worktreeOf: tabWorktreeOf,
      });
      if (closePlan.action === "keep") onClearTabSession(tab.id);
      else onCloseTab(tab.id);
    },
    [onClearTabSession, onCloseTab, tabCloseScope],
  );

  const seedSession = useCallback((cwd: string) => {
    const seed = sessionsRef.current[0];
    return newSession(
      seed?.harness ?? "claude",
      cwd,
      seed?.model,
      seed?.runtimeMode,
      seed?.modelSettings,
    );
  }, []);

  // The workspace always keeps one tab, so close every other tab and reset
  // the active one to a blank session. `scope` limits this to those tabs,
  // such as the ones the title bar shows. Every confirmation runs before
  // any tab changes, so a cancelled prompt leaves all tabs.
  const onCloseEveryTab = useCallback(
    (scope?: readonly string[]) => {
      const inScope = scope ? new Set(scope) : null;
      const tab = tabsRef.current.find(
        (entry) => entry.id === activeTabIdRef.current,
      );
      if (!tab || (inScope && !inScope.has(tab.id))) return;

      const otherIds = tabsRef.current
        .filter((entry) => entry.id !== tab.id)
        .filter((entry) => !inScope || inScope.has(entry.id))
        .map((entry) => entry.id);
      const keptFiles = [
        ...tab.editorPanes.flatMap((pane) => pane.files),
        ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
      ];
      const closingFiles = [
        ...tabsRef.current
          .filter((entry) => otherIds.includes(entry.id))
          .flatMap((entry) => [
            ...entry.editorPanes.flatMap((pane) => pane.files),
            ...(entry.terminalPanes ?? []).flatMap((pane) => pane.files),
          ]),
        ...keptFiles,
      ];
      const unsaved = closingFiles.filter(
        (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
      );
      const terminals = closingFiles.filter((file) => file.terminal);

      void (async () => {
        if (unsaved.length > 0) {
          const ok = await confirmDiscardUnsaved(
            "Close all tabs with unsaved files?",
          );
          if (!ok) return;
        }
        if (terminals.length > 0) {
          const ok = await confirmCloseTerminals(terminals);
          if (!ok) return;
        }
        if (otherIds.length > 0) {
          onCloseTabs(otherIds, tab.id, { confirmed: true });
        }
        const hasSession = leafIds(tab.layout).some((paneId) =>
          sessionsRef.current.some((session) => session.id === paneId),
        );
        if (hasSession) {
          onClearTabSession(tab.id, { confirmed: true });
          return;
        }
        // The tab held no session: seed one so the workspace stays usable.
        const session = seedSession(keptFiles[0]?.cwd || projectCwd);
        setSessions((prev) => [...prev, session]);
        setDirtyFiles((prev) => {
          const updated = new Set(prev);
          for (const file of keptFiles) updated.delete(file.id);
          return updated;
        });
        setTabs((prev) =>
          prev.map((entry) =>
            entry.id === tab.id ? resetTabToSession(entry, session.id) : entry,
          ),
        );
        setComposerFocused(true);
      })();
    },
    [onCloseTabs, onClearTabSession, projectCwd, seedSession],
  );

  const onCloseAllTabs = useCallback(() => {
    closeMonoView();
    const tab = tabsRef.current.find(
      (entry) => entry.id === activeTabIdRef.current,
    );
    if (!tab) return;

    // Stage one: files open in the active tab's editor panes close first.
    // Only when none are open does the command close every workspace tab.
    const editorFiles = tab.editorPanes.flatMap((pane) => pane.files);
    if (editorFiles.length > 0) {
      const remaining = closeSurfacePanes(tab, "editor");
      if (!remaining) {
        const closePlan = planWorkspaceTabClose({
          tabs: tabsRef.current,
          sessions: sessionsRef.current,
          closingTabId: tab.id,
          scope: tabCloseScope,
          worktreeOf: tabWorktreeOf,
        });
        if (closePlan.action === "close") {
          onCloseTab(tab.id);
          return;
        }
      }
      const unsaved = editorFiles.filter(
        (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
      );

      const finishClose = () => {
        let nextTab: WorkspaceTab;
        let focusesSession: boolean;
        if (remaining) {
          nextTab = remaining;
          focusesSession = sessionsRef.current.some(
            (session) => session.id === remaining.focusedId,
          );
        } else {
          // The tab held only editor panes and must stay: seed a session.
          const session = seedSession(editorFiles[0].cwd || projectCwd);
          setSessions((prev) => [...prev, session]);
          nextTab = resetTabToSession(tab, session.id);
          focusesSession = true;
        }
        setTabs((prev) =>
          prev.map((entry) => (entry.id === tab.id ? nextTab : entry)),
        );
        setDirtyFiles((prev) => {
          const updated = new Set(prev);
          for (const file of editorFiles) updated.delete(file.id);
          return updated;
        });
        setComposerFocused(focusesSession);
      };

      void (async () => {
        if (unsaved.length > 0) {
          const ok = await confirmDiscardUnsaved(
            "Close all open files with unsaved changes?",
          );
          if (!ok) return;
        }
        finishClose();
      })();
      return;
    }

    // Stage two: no files are open, so close every workspace tab.
    onCloseEveryTab();
  }, [onCloseEveryTab, onCloseTab, projectCwd, seedSession, tabCloseScope]);

  const onClosePane = useCallback(
    (sessionId?: string) => {
      if (monoViewIdRef.current) {
        closeMonoView();
        setComposerFocused(true);
        return;
      }
      // The project terminal is shared by every workspace tab in the project,
      // so pane and title-bar close buttons stay scoped to workspace tabs and
      // panes. ⌘W / Ctrl+W goes through onCloseFocused to reach the dock.
      if (!activeTab) return;
      const focusedSurface = findSurfacePane(activeTab, activeTab.focusedId);
      if (sessionId === undefined && focusedSurface) {
        onCloseFile(focusedSurface.pane.id, focusedSurface.pane.activeFileId);
        return;
      }
      const closingId = sessionId ?? activeTab.focusedId;
      const ids = leafIds(activeTab.layout);
      const sessionIds = ids.filter((paneId) =>
        sessionsRef.current.some((session) => session.id === paneId),
      );
      if (!sessionIds.includes(closingId)) return;
      const nextTab = closeLeaf(activeTab, closingId);
      if (!nextTab) {
        const closePlan = planWorkspaceTabClose({
          tabs: tabsRef.current,
          sessions: sessionsRef.current,
          closingTabId: activeTab.id,
          scope: tabCloseScope,
          worktreeOf: tabWorktreeOf,
        });
        if (closePlan.action === "keep") {
          onClearTabSession(activeTab.id, { selectNeighbor: true });
        } else {
          onCloseTab(activeTab.id);
        }
        return;
      }
      persistSession(sessionsRef.current.find((s) => s.id === closingId));
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? { ...t, layout: nextTab.layout, focusedId: nextTab.focusedId }
            : t,
        ),
      );
      if (closingId === activeTab.focusedId) {
        setComposerFocused(
          nextTab &&
            sessionsRef.current.some(
              (session) => session.id === nextTab.focusedId,
            ),
        );
      }
      void refreshHistory(sidebarCwd);
    },
    [
      activeTab,
      closeMonoView,
      onCloseFile,
      onCloseTab,
      onClearTabSession,
      persistSession,
      refreshHistory,
      sidebarCwd,
      tabCloseScope,
    ],
  );

  /** The dock terminal that ⌘T / ⌘W act on while the keyboard is in the dock. */
  const focusedDockTerminal = useCallback(() => {
    // Require DOM focus as well as the dock flag: the flag outlives clicks on
    // chrome that does not clear it, and the shortcuts must follow the keyboard.
    const dockFocused =
      projectTerminalFocusedRef.current &&
      Boolean(document.activeElement?.closest("[data-project-terminal-dock]"));
    return focusedDockTerminalId(
      findProjectTerminal(projectTerminalsRef.current, projectCwdRef.current),
      dockFocused,
    );
  }, []);

  /** ⌘T / Ctrl+T: add a dock terminal while the dock has focus, else a tab. */
  const onNewFocused = useCallback(() => {
    if (focusedDockTerminal()) onNewTerminal();
    else onNew();
  }, [focusedDockTerminal, onNew, onNewTerminal]);

  /** ⌘W / Ctrl+W: close the focused dock terminal, else the focused pane. */
  const onCloseFocused = useCallback(() => {
    const fileId = focusedDockTerminal();
    if (fileId) onCloseProjectTerminal(fileId);
    else onClosePane();
  }, [focusedDockTerminal, onCloseProjectTerminal, onClosePane]);

  const onCloseTitleTab = useCallback(
    (id: string) => {
      // The inset layout shows a Mono as its own tab, which closing another
      // tab leaves alone.
      if (!insetLayoutRef.current) closeMonoView();
      const closePlan = planWorkspaceTabClose({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        closingTabId: id,
        scope: tabCloseScope,
        worktreeOf: tabWorktreeOf,
      });
      if (closePlan.action === "keep" && id === activeTabIdRef.current) {
        onClosePane();
        return;
      }
      onCloseTab(id);
    },
    [onClosePane, onCloseTab, tabCloseScope],
  );

  /** Open tabs per workspace in the sidebar's project, keyed by worktree
   * path, so the switcher can show what each worktree still has open. */
  const worktreeTabStats = useMemo(() => {
    const stats = new Map<string, { tabs: number; busy: boolean }>();
    if (!sidebarCwd || sidebarCwd === "~" || isRemoteProjectPath(sidebarCwd))
      return stats;
    for (const tab of filterTabsForProject(tabs, sessions, sidebarCwd)) {
      const workspace = tabWorkspace(tab, sessions) ?? sidebarCwd;
      const key = pathKey(workspace);
      const entry = stats.get(key) ?? { tabs: 0, busy: false };
      entry.tabs += 1;
      entry.busy ||= leafIds(tab.layout).some((id) => busySessionIds.has(id));
      stats.set(key, entry);
    }
    return stats;
  }, [tabs, sessions, sidebarCwd, tabWorkspace, workspaceNavigation.revision, busySessionIds, railFolderChanges]);
  const deckProjectTabs = useMemo(() => {
    // A projectless session belongs to no project, so it stands on its own
    // rather than trailing the last project's tabs.
    const active = tabs.find((tab) => tab.id === activeTabId);
    if (active && !workspaceTabCwd(active, sessions)) return [active];
    // Each worktree keeps its own tabs; the others stay open, just hidden.
    const worktree = projectWorktree?.path ?? projectCwd;
    return filterTabsForProject(tabs, sessions, projectCwd).filter((tab) => {
      if (tab.id === activeTabId) return true;
      const workspace = tabWorkspace(tab, sessions);
      return !workspace || sameProjectPath(workspace, worktree);
    });
  }, [
    activeTabId,
    tabs,
    sessions,
    projectCwd,
    projectWorktree?.path,
    tabWorkspace,
    workspaceNavigation.revision,
    railFolderChanges,
  ]);

  const onNext = useCallback(() => {
    if (monoViewIdRef.current) {
      activateTab(activeTabId);
      return;
    }
    const index = deckProjectTabs.findIndex((t) => t.id === activeTabId);
    if (index >= 0)
      activateTab(deckProjectTabs[(index + 1) % deckProjectTabs.length].id);
  }, [activateTab, activeTabId, deckProjectTabs]);

  const onPrev = useCallback(() => {
    if (monoViewIdRef.current) {
      activateTab(activeTabId);
      return;
    }
    const index = deckProjectTabs.findIndex((t) => t.id === activeTabId);
    if (index >= 0) {
      activateTab(
        deckProjectTabs[
          (index - 1 + deckProjectTabs.length) % deckProjectTabs.length
        ].id,
      );
    }
  }, [activateTab, activeTabId, deckProjectTabs]);

  const onVisitBack = useCallback(() => {
    if (monoViewIdRef.current) {
      activateTab(activeTabIdRef.current);
      return;
    }
    const openIds = new Set(tabsRef.current.map((tab) => tab.id));
    const pruned = pruneTabVisitHistory(
      tabVisitRef.current,
      openIds,
      activeTabIdRef.current,
    );
    const next = tabVisitBack(pruned);
    if (!next || !openIds.has(next.current)) return;
    tabVisitFromHistoryRef.current = true;
    commitTabVisit(next);
    activateTab(next.current);
  }, [activateTab, commitTabVisit]);

  const onVisitForward = useCallback(() => {
    if (monoViewIdRef.current) {
      activateTab(activeTabIdRef.current);
      return;
    }
    const openIds = new Set(tabsRef.current.map((tab) => tab.id));
    const pruned = pruneTabVisitHistory(
      tabVisitRef.current,
      openIds,
      activeTabIdRef.current,
    );
    const next = tabVisitForward(pruned);
    if (!next || !openIds.has(next.current)) return;
    tabVisitFromHistoryRef.current = true;
    commitTabVisit(next);
    activateTab(next.current);
  }, [activateTab, commitTabVisit]);

  const onActivate = useCallback(
    (slot: number) => {
      const tab =
        slot < 0
          ? deckProjectTabs[deckProjectTabs.length - 1]
          : deckProjectTabs[slot];
      if (tab) activateTab(tab.id);
    },
    [activateTab, deckProjectTabs],
  );

  const onFocusPane = useCallback(
    (paneId: string) => {
      if (paneId === monoViewIdRef.current) {
        setMonoShownSessionFocused(false);
        setProjectTerminalFocused(false);
        setComposerFocused(true);
        return;
      }
      if (paneId === shownMonoSessionIdRef.current) {
        setMonoShownSessionFocused(true);
        setProjectTerminalFocused(false);
        setComposerFocused(true);
        return;
      }
      // Over the Mono, only its sidebar holds panes outside the workspace: a
      // launched session sliding away as another opens. Its late focus must
      // not close the Mono and send that session to its project.
      if (
        monoViewIdRef.current &&
        !tabsRef.current.some((tab) => leafIds(tab.layout).includes(paneId))
      )
        return;
      closeMonoView();
      if (
        tabsRef.current.find((tab) => tab.id === activeTabIdRef.current)
          ?.focusedId !== paneId
      )
        workspaceNavigation.cancel();
      setProjectTerminalFocused(false);
      if (inboxAskPortal?.sessionId === paneId) {
        setComposerFocused(true);
        return;
      }
      setTabs((prev) => {
        const selectedId = activeTabIdRef.current;
        const selected = prev.find((tab) => tab.id === selectedId);
        if (!selected || (selected.focusedId === paneId && !selected.diffFocused)) return prev;
        return prev.map((tab) => tab.id === selectedId
          ? { ...tab, focusedId: paneId, diffFocused: false }
          : tab);
      });
      setComposerFocused(
        sessionsRef.current.some((session) => session.id === paneId),
      );
    },
    [inboxAskPortal, closeMonoView],
  );

  const onOpenDiff = useCallback(
    (
      path?: string,
      session?: { sessionId: string; cwd: string },
      changeKind?: GitFileDiffKind,
      pin = false,
      options?: { exact?: boolean },
    ) => {
      void (async () => {
        const diffCwd = session?.cwd ?? openCwdFor(path);
        const diffProjectCwd = session
          ? sessionsRef.current.find((entry) => entry.id === session.sessionId)
              ?.cwd
          : sidebarCwdRef.current;
        const resolved = path
          ? options?.exact
            ? path
            : ((await resolveOpenablePath(diffCwd, path)) ?? path)
          : undefined;
        if (resolved && folderBeingRemoved(resolved)) return;
        if (resolved) rememberOpenedFile(diffCwd, resolved);
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== activeTabId) return tab;
            if (session) {
              return openSessionChangesTab(
                tab,
                session.cwd,
                session.sessionId,
                resolved,
                diffProjectCwd,
                pin,
              );
            }
            if (loadDiffViewer() === "unified") {
              return openChangesTab(
                tab,
                diffCwd,
                resolved,
                changeKind,
                diffProjectCwd,
              );
            }
            if (!resolved) return tab;
            return openEditorTab(
              tab,
              newFileTab(resolved, diffCwd, true, changeKind, diffProjectCwd),
              { pin },
            );
          }),
        );
        setSidebarTab("changes", diffProjectCwd);
        setComposerFocused(false);
      })();
    },
    [activeTabId],
  );

  // A Mono view covers the workspace, so its session changes open on the
  // overview's Changes tab instead of in a project tab hidden behind it.
  const openMonoChanges = useCallback((request: MonoChangesRequest) => {
    setMonoShownSession(null);
    setMonoOverviewDocument(null);
    setMonoChangesRequest(request);
    setMonoOverviewTab("changes");
    setMonoOverviewOpen(true);
  }, []);
  const onOpenMonoDiff = useCallback(
    (path?: string, session?: { sessionId: string; cwd: string }) => {
      if (!session) {
        onOpenDiff(path);
        return;
      }
      openMonoChanges({ path });
    },
    [onOpenDiff, openMonoChanges],
  );
  const onCommitMonoChanges = useCallback(
    () => openMonoChanges({}),
    [openMonoChanges],
  );

  const onOpenWorkingTreeDiff = useCallback(
    (path: string, kind?: GitFileDiffKind, pin?: boolean) =>
      onOpenDiff(path, undefined, kind, pin, { exact: true }),
    [onOpenDiff],
  );

  /** Stack one section's working-tree changes in one review, whatever the diff-view setting. */
  const onOpenAllChanges = useCallback(
    (kind: GitFileDiffKind) => {
      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === activeTabId
            ? openChangesTab(
                tab,
                gitCwdRef.current,
                undefined,
                kind,
                sidebarCwdRef.current,
              )
            : tab,
        ),
      );
      setComposerFocused(false);
    },
    [activeTabId],
  );

  const onOpenCommit = useCallback(
    (commit: GitHistoryCommit, pin?: boolean) => {
      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === activeTabId
            ? openCommitTab(
                tab,
                gitCwdRef.current,
                {
                  sha: commit.sha,
                  shortSha: commit.shortSha,
                  subject: commit.subject,
                },
                sidebarCwdRef.current,
                pin,
              )
            : tab,
        ),
      );
      setComposerFocused(false);
    },
    [activeTabId],
  );

  const onShowSourceControl = useCallback(() => {
    setSidebarTab("changes");
  }, []);

  const onToggleChanges = useCallback(() => {
    onShowSourceControl();
  }, [onShowSourceControl]);

  const onReorderTabs = useCallback(
    (ids: string[], movedId?: string) => {
      setTabs((prev) => {
        const visibleIds = new Set(ids);
        const visibleTabs = prev.filter((tab) => visibleIds.has(tab.id));
        if (movedId) {
          const reordered = applyGroupedReorder(
            visibleTabs,
            ids,
            movedId,
            projectOfTab,
          );
          return reordered ? mergeOrderedSubset(prev, reordered) : prev;
        }
        return mergeOrderedSubset(prev, orderByIds(visibleTabs, ids));
      });
    },
    [projectOfTab],
  );

  const onReorderFiles = useCallback((paneId: string, ids: string[]) => {
    setTabs((prev) =>
      prev.map((tab) => {
        const found = findSurfacePane(tab, paneId);
        if (!found) return tab;
        return withSurfacePanes(
          tab,
          found.kind,
          surfacePanes(tab, found.kind).map((pane) =>
            pane.id === paneId
              ? { ...pane, files: orderByIds(pane.files, ids) }
              : pane,
          ),
        );
      }),
    );
  }, []);

  const onMovePane = useCallback(
    (fromId: string, toId: string, edge: PaneEdge) => {
      setTabs((prev) =>
        prev.map((tab) => {
          return leafIds(tab.layout).includes(fromId)
            ? {
                ...tab,
                layout: movePane(tab.layout, fromId, toId, edge),
                focusedId: fromId,
              }
            : tab;
        }),
      );
    },
    [],
  );

  const onDetachPane = useCallback(
    (paneId: string, targetTabId: string, position: "before" | "after") => {
      const result = applyDetachPaneToTab({
        tabs: tabsRef.current,
        paneId,
        targetTabId,
        position,
      });
      if (!result) return;

      tabsRef.current = result.tabs;
      setTabs(result.tabs);
      setProjectTerminalFocused(false);
      activateTab(result.activeTabId, result.focusedId);
    },
    [activateTab],
  );

  const focusOpenSession = useCallback((sessionId: string) => {
    const tab = findOpenSessionTab(
      tabsRef.current,
      sessionsRef.current,
      sessionId,
    );
    if (!tab) return false;
    loadedSessionCache.current.delete(sessionId);
    setSearchViewOpen(false);
    setSettingsOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setLearnViewOpen(false);
    setPlayViewOpen(false);
    setProjectTerminalFocused(false);
    activateTab(tab.id, sessionId);
    return true;
  }, [activateTab]);

  const replaceBlankPaneWithSession = useCallback((session: Session) => {
    const tab =
      tabsRef.current.find((entry) => entry.id === activeTabIdRef.current) ??
      tabsRef.current[0];
    if (!tab) return false;

    const canReplace = (id: string) =>
      canReplacePane(sessionsRef.current.find((entry) => entry.id === id));
    const paneId = canReplace(tab.focusedId)
      ? tab.focusedId
      : leafIds(tab.layout).find(canReplace);
    if (!paneId || paneId === session.id) return false;

    lastPersisted.current.delete(paneId);
    {
      const blank = sessionsRef.current.find((entry) => entry.id === paneId);
      if (blank) void forgetHarnessSession(blank.harness, paneId);
    }
    setSessions((prev) => {
      const next = prev.filter((entry) => entry.id !== paneId);
      return next.some((entry) => entry.id === session.id)
        ? next
        : [...next, session];
    });
    setTabs((prev) =>
      prev.map((entry) =>
        entry.id === tab.id
          ? {
              ...entry,
              layout: replaceLeafId(entry.layout, paneId, session.id),
              focusedId: session.id,
            }
          : entry,
      ),
    );
    setActiveTabId(tab.id);
    setComposerFocused(true);
    return true;
  }, []);

  const invalidateLoadedSession = useCallback((sessionId: string) => {
    openingSessionIds.current.delete(sessionId);
    loadedSessionCache.current.delete(sessionId);
    sessionLoads.current.delete(sessionId);
    sessionLoadEpochs.current.set(
      sessionId,
      (sessionLoadEpochs.current.get(sessionId) ?? 0) + 1,
    );
  }, []);

  const loadStoredSession = useCallback(
    (sessionId: string): Promise<Session | null> => {
      const cached = loadedSessionCache.current.get(sessionId);
      if (cached) {
        // The cache owns closed sessions only. Transfer this reference into
        // live state instead of retaining a stale duplicate while it changes.
        loadedSessionCache.current.delete(sessionId);
        return Promise.resolve(cached);
      }

      const pending = sessionLoads.current.get(sessionId);
      if (pending) return pending;

      const epoch = sessionLoadEpochs.current.get(sessionId) ?? 0;
      const loading = readSession(sessionId)
        .then((loaded) => {
          if (
            !loaded ||
            removingSessionIds.current.has(sessionId) ||
            (sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch
          ) {
            return null;
          }
          return loaded;
        })
        .catch(() => null);
      sessionLoads.current.set(sessionId, loading);
      void loading.then(() => {
        if (sessionLoads.current.get(sessionId) === loading) {
          sessionLoads.current.delete(sessionId);
        }
      });
      return loading;
    },
    [],
  );

  // Only runs.report can resolve a caller outside the open workspace.
  const reportLoads = useRef(new Map<string, Promise<Session | undefined>>());
  const runReportSource = (id: string) => {
    const pending = reportLoads.current.get(id);
    if (pending) return pending;
    if (removedRunSessionIds.current.has(id) || removingSessionIds.current.has(id)) return;
    const known = sessionState.session(id) ?? windowRuns.get(id);
    if (known) return known;
    const row = historyRef.current.find((entry) => entry.id === id);
    const cached = loadedSessionCache.current.get(id);
    if (row) return cached ?? { ...row, blocks: [], modelSettings: {} };

    // Share both reads so a fast end cannot overtake the first start. Purging
    // any project invalidates every shared transcript load, so this read is
    // its own and checks only its own chat and project.
    const startedAt = purgeSeq.current;
    const gone = (cwd: string) =>
      removingSessionIds.current.has(id) || runSourceRemoved(id, cwd) ||
      (purgedAt.current.get(pathKey(cwd)) ?? 0) > startedAt;
    const transcript = cached
      ? Promise.resolve(cached)
      : readSession(id).catch(() => null);
    const loading = transcript.then(async (loaded) => {
      if (!loaded || gone(loaded.cwd)) return;
      // session_get omits the archive flag. Require a current project listing.
      const rows = await listSessionsByProject(loaded.cwd);
      if (gone(loaded.cwd)) return;
      if (rows.some((entry) => entry.id === id && !entry.archived)) return loaded;
    }).finally(() => reportLoads.current.delete(id));
    reportLoads.current.set(id, loading);
    return loading;
  };

  const { unreadOpens, openMonoChat, ensureOpenSession } = useOpenSession({
    sessionsRef,
    setSessions,
    openingSessionIds,
    invalidateLoadedSession,
    loadStoredSession,
    removingSessionIds,
    refreshHistory,
    sidebarCwd,
    loadedSessionCache,
    windowRuns,
    lastPersisted,
    late: () => ({ ensureOpenSessionRef }),
  });

  const onPrefetchHistorySession = useCallback(
    (sessionId: string) => {
      if (
        removingSessionIds.current.has(sessionId) ||
        sessionsRef.current.some((session) => session.id === sessionId) ||
        loadedSessionCache.current.has(sessionId) ||
        sessionLoads.current.has(sessionId) ||
        activeSessionPrefetch.current
      ) {
        return;
      }
      const loading = loadStoredSession(sessionId);
      activeSessionPrefetch.current = loading;
      void loading.then((loaded) => {
        if (
          loaded &&
          !removingSessionIds.current.has(sessionId) &&
          !sessionsRef.current.some((session) => session.id === sessionId)
        ) {
          rememberLoadedSession(loadedSessionCache.current, loaded);
        }
        if (activeSessionPrefetch.current === loading) {
          activeSessionPrefetch.current = null;
        }
      });
    },
    [loadStoredSession],
  );

  const revealLinkedSessionUpdate = useCallback(
    (sessionId: string, update: LinkedSessionUpdate) => {
      if (viewsChat(sessionId)) {
        return;
      }
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      if (!session?.linkedWorkItem) return;
      if (
        session.linkedWorkItemUpdateCard?.updatedAt === update.updatedAt &&
        session.linkedWorkItemUpdateCard.status !== "error"
      ) {
        return;
      }
      if (
        linkedWorkItemActivityFetches.current.get(sessionId) ===
        update.updatedAt
      ) {
        return;
      }
      const pending = pendingLinkedWorkItemUpdateCard(update);
      linkedWorkItemActivityFetches.current.set(sessionId, update.updatedAt);
      // A stale/error card should not remain visible while fresh details load.
      // The session itself is already open; this request stays fully detached
      // from the navigation path.
      setLinkedWorkItemUpdateCard(sessionId, (current) =>
        current?.updatedAt === update.updatedAt && current.status === "ready"
          ? current
          : undefined,
      );

      void githubWorkItemThread(
        session.cwd,
        session.linkedWorkItem.repo,
        session.linkedWorkItem.kind,
        session.linkedWorkItem.number,
        { force: true },
      ).then(
        (thread) => {
          if (
            linkedWorkItemActivityFetches.current.get(sessionId) !==
            pending.updatedAt
          ) {
            return;
          }
          linkedWorkItemActivityFetches.current.delete(sessionId);
          if (
            linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !==
            pending.updatedAt
          ) {
            return;
          }
          setLinkedWorkItemUpdateCard(sessionId, () =>
            completeLinkedWorkItemUpdateCard(pending, thread),
          );
        },
        () => {
          if (
            linkedWorkItemActivityFetches.current.get(sessionId) !==
            pending.updatedAt
          ) {
            return;
          }
          linkedWorkItemActivityFetches.current.delete(sessionId);
          if (
            linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !==
            pending.updatedAt
          ) {
            return;
          }
          setLinkedWorkItemUpdateCard(sessionId, () =>
            failLinkedWorkItemUpdateCard(pending),
          );
        },
      );
    },
    [setLinkedWorkItemUpdateCard],
  );

  const onAskInboxItem = useCallback(
    (item: InboxItem): Promise<string> => {
      const key = inboxAskKey(item);
      const pending = openingInboxSessions.current.get(key);
      if (pending) return pending;
      const opening = (async () => {
        let session = sessionsRef.current.find(
          (entry) => entry.inboxAsk?.key === key,
        );
        if (!session) {
          const candidate = item.projectPath || sidebarCwd;
          const cwd =
            candidate && candidate !== "~"
              ? candidate
              : await invoke<string>("default_cwd");
          const description =
            item.provider === "linear" || item.provider === "jira"
              ? await inboxTrackerDescription(item)
              : item.provider === "gitlab" &&
                  (item.kind === "issue" || item.kind === "pr")
                ? (
                    peekGitlabWorkItemDetails(
                      item.repo,
                      item.kind,
                      item.number,
                    ) ??
                    (await gitlabWorkItemDetails(
                      item.repo,
                      item.kind,
                      item.number,
                    ))
                  ).body
                : item.provider === "azuredevops" &&
                    (item.kind === "issue" || item.kind === "pr")
                  ? (
                      peekAzureDevOpsWorkItemDetails(
                        item.repo,
                        item.kind,
                        item.number,
                      ) ??
                      (await azureDevOpsWorkItemDetails(
                        item.repo,
                        item.kind,
                        item.number,
                      ))
                    ).body
                  : undefined;
          session = {
            ...newDefaultSession(cwd),
            title: `Ask · ${item.title}`,
            inboxAsk: {
              key,
              title: item.title,
              url: item.url,
              provider: item.provider,
              description,
            },
          };
          sessionsRef.current = [...sessionsRef.current, session];
          setSessions(sessionsRef.current);
        }
        return session.id;
      })();
      openingInboxSessions.current.set(key, opening);
      void opening.then(
        () => openingInboxSessions.current.delete(key),
        () => openingInboxSessions.current.delete(key),
      );
      return opening;
    },
    [sidebarCwd],
  );

  const onRestartInboxAsk = useCallback(
    async (item: InboxItem): Promise<string> => {
      const id = await onAskInboxItem(item);
      const current = sessionsRef.current.find((session) => session.id === id)!;
      removingSessionIds.current.add(id);
      try {
        await stopSessionForRemoval(id);
        const stopped =
          sessionsRef.current.find((session) => session.id === id) ?? current;
        await Promise.all(
          sessionChildHarnesses(stopped).map((harness) =>
            forgetHarnessSession(harness, id),
          ),
        );
        const imagePaths = stopped.blocks.flatMap((block) =>
          block.role === "image" && block.image ? [block.image.path] : [],
        );
        await deleteSession(id, imagePaths);
        const fresh = {
          ...newSession(
            stopped.harness,
            stopped.cwd,
            stopped.model,
            stopped.runtimeMode,
            stopped.modelSettings,
          ),
          title: stopped.title,
          inboxAsk: stopped.inboxAsk,
        };
        const next = sessionsRef.current.map((session) =>
          session.id === id ? fresh : session,
        );
        sessionsRef.current = next;
        setSessions(next);
        setInboxAskPortal((portal) =>
          portal?.sessionId === id
            ? { ...portal, sessionId: fresh.id }
            : portal,
        );
        return fresh.id;
      } finally {
        removingSessionIds.current.delete(id);
      }
    },
    [onAskInboxItem, stopSessionForRemoval],
  );

  useEffect(() => {
    if (!inboxAskPortal || !inboxViewOpen) return;
    setComposerFocused(true);
  }, [inboxAskPortal, inboxViewOpen]);

  /** The last Mono opened, which the shortcut brings back. */
  const lastMonoIdRef = useRef<string | undefined>(undefined);

  /** A Mono's conversation is a view over the existing workspace tabs. */
  const onOpenMono = useCallback(
    async (monoId: string, prompt?: string) => {
      setMonoActivity(null);
      workspaceNavigation.cancel();
      const request = ++monoViewRequest.current;
      lastMonoIdRef.current = monoId;
      const session = await ensureMonoSession(monoId, {
        home: homeDir,
        load: openMonoChat,
        create: (path) => newDefaultSession(path),
        replaced: moveComposerDraft,
        add: (created) => {
          sessionsRef.current = [...sessionsRef.current, created];
          setSessions(sessionsRef.current);
        },
        // Its conversation could not be read: the open has said so.
      }).catch(() => undefined);
      if (!session || request !== monoViewRequest.current) return false;
      if (prompt) draftMonoSuggestion(session.id, prompt);
      // What the last Mono had open over its overview is its own; another
      // Mono opens on its list.
      if (monoViewIdRef.current !== session.id) {
        setMonoShownSession(null);
        setMonoShownSessionFocused(false);
        setMonoOverviewDocument(null);
      }
      monoViewIdRef.current = session.id;
      saveOpenMono(monoId);
      // App views close with the Mono's arrival, not before the await, so
      // the workspace tab never shows between them.
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setMonoViewId(session.id);
      if (insetLayoutRef.current) {
        setOpenMonoTabs((current) =>
          current.includes(monoId) ? current : [...current, monoId],
        );
      }
      setProjectTerminalFocused(false);
      setComposerFocused(true);
      setComposerFocusToken((token) => token + 1);
      return true;
    },
    [ensureOpenSession, workspaceNavigation.cancel],
  );

  // A Mono open when the app last closed opens again; a moved window keeps
  // what it carried.
  const reopenedMono = useRef(false);
  useEffect(() => {
    if (!startersReady || reopenedMono.current) return;
    reopenedMono.current = true;
    if (windowTransfer || !monosEnabled) return;
    const monoId = loadOpenMono();
    if (monoId && findMono(monoId)) void onOpenMono(monoId);
    else if (monoId) saveOpenMono(undefined);
  }, [monosEnabled, onOpenMono, startersReady, windowTransfer]);

  /** The shortcut opens the last Mono, or the first on the rail. */
  const onToggleMono = useCallback(() => {
    if (monoViewIdRef.current) {
      closeMonoView();
      setComposerFocused(true);
      return;
    }
    if (!monosEnabled) return;
    const last = lastMonoIdRef.current;
    const monoId =
      (last && findMono(last) ? last : undefined) ?? listMonos()[0]?.id;
    if (monoId) void onOpenMono(monoId);
  }, [closeMonoView, monosEnabled, onOpenMono]);

  /** A new Mono opens straight away, ready to be told what it works on. */
  const onCreateMono = useCallback((projects?: readonly string[]) => {
    const monoId = createMono(projects).id;
    setMonoSettingsFor(monoId);
    void onOpenMono(monoId);
  }, [onOpenMono]);

  const onResetMono = useCallback(
    async (sessionId: string, keepOld = false): Promise<void> => {
      if (viewsChat(sessionId)) {
        throw new Error(RUNS_IN_ANOTHER_WINDOW);
      }
      const current = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!current || !isMonoSession(sessionId))
        throw new Error("This Mono's conversation is no longer available.");
      if (removingSessionIds.current.has(sessionId))
        throw new Error("This conversation is already being reset.");

      removingSessionIds.current.add(sessionId);
      pendingPersist.current.delete(sessionId);
      invalidateLoadedSession(sessionId);
      try {
        await resetMonoSession(current, {
          stop: async (id) => {
            const latest = (await stopSessionForRemoval(id)) ?? current;
            const stopped = {
              ...stopStreaming(latest),
              queueStatus: "paused" as const,
            };
            sessionsRef.current = sessionsRef.current.map((session) =>
              session.id === id ? stopped : session,
            );
            setSessions(sessionsRef.current);
            return stopped;
          },
          ...(keepOld
            ? {
                keep: async (stopped: Session) => {
                  // An empty chat has nothing to keep; the fresh one replaces it.
                  if (!shouldPersistSession(stopped)) return;
                  await flushSessionCheckpoint(sessionId);
                  const saved = await upsertSession(stopped);
                  if (!saved) {
                    throw new Error("The conversation could not be saved.");
                  }
                  await setSessionArchived(sessionId, true, undefined, { undo: false });
                  const monoId = monoForSession(sessionId)?.id;
                  if (monoId) {
                    rememberPastChat(monoId, {
                      id: sessionId,
                      title:
                        sessionDisplayTitle(stopped.title, stopped.harness) ||
                        "Conversation",
                      at: Date.now(),
                    });
                  }
                },
              }
            : {}),
          remove: async (stopped) => {
            await Promise.all(
              sessionChildHarnesses(stopped).map((harness) =>
                forgetHarnessSession(harness, sessionId),
              ),
            );
            await flushSessionCheckpoint(sessionId);
            const imagePaths = stopped.blocks.flatMap((block) =>
              block.role === "image" && block.image ? [block.image.path] : [],
            );
            await orchestrator.deleteSession(sessionId, () =>
              deleteSession(sessionId, imagePaths),
            );
          },
          replace: (fresh) => {
            removeRunSource(sessionId);
            pendingPersist.current.delete(sessionId);
            lastPersisted.current.delete(sessionId);
            lastPersistedUserBlock.current.delete(sessionId);
            lastBoundProvider.current.delete(sessionId);
            invalidateLoadedSession(sessionId);
            sessionsRef.current = sessionsRef.current.map((session) =>
              session.id === sessionId ? fresh : session,
            );
            setSessions(sessionsRef.current);
            if (keepOld) {
              setHistory((history) =>
                history.map((entry) =>
                  entry.id === sessionId ? { ...entry, archived: true } : entry,
                ),
              );
            } else {
              setHistory((history) =>
                history.filter((entry) => entry.id !== sessionId),
              );
              setStoredLinkedSessions((history) =>
                history.filter((entry) => entry.id !== sessionId),
              );
            }
            if (monoViewIdRef.current === sessionId) {
              monoViewRequest.current += 1;
              monoViewIdRef.current = fresh.id;
              setMonoViewId(fresh.id);
              setComposerFocused(true);
              setComposerFocusToken((token) => token + 1);
            }
          },
        });
      } finally {
        removingSessionIds.current.delete(sessionId);
      }
    },
    [invalidateLoadedSession, removeRunSource, stopSessionForRemoval],
  );

  const onSelectHistorySession = useCallback(
    async (sessionId: string) => {
      const isCurrent = workspaceNavigation.cancel();
      let session = await ensureOpenSession(sessionId);
      if (!isCurrent() || !session || session.inboxAsk) return;
      const mono = monoForSession(session.id);
      if (mono) {
        await onOpenMono(mono.id);
        return;
      }
      const parentId =
        session.orchestrationLeadId ??
        orchestrator.forSession(sessionId)?.leadId;
      if (parentId && parentId !== sessionId) {
        session = await ensureOpenSession(parentId);
        if (!isCurrent() || !session) return;
        setInspectedWorkerId(sessionId);
      }
      setSearchViewOpen(false);
      setSettingsOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      if (looksLikeProject(session.cwd))
        setProjectCwd(normalizeProjectPath(session.cwd));
      const linkedUpdate = linkedSessionUpdatesRef.current.get(session.id);
      if (focusOpenSession(session.id)) {
        if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
        return;
      }
      if (replaceBlankPaneWithSession(session)) {
        if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
        return;
      }
      const tab = newTab(session.id);
      appendTab(tab, session.cwd);
      setActiveTabId(tab.id);
      setComposerFocused(true);
      if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
    },
    [
      appendTab,
      ensureOpenSession,
      onOpenMono,
      focusOpenSession,
      replaceBlankPaneWithSession,
      revealLinkedSessionUpdate,
      workspaceNavigation.cancel,
    ],
  );

  // Slot 6b: a handback card opens the worker's tab, or its tab and the
  // Changes panel to review the diff.
  useEffect(() => {
    const open = (event: Event, review: boolean) => {
      const { sessionId: id, environmentId } = (event as CustomEvent<{
        sessionId?: string; environmentId?: string;
      }>).detail ?? {};
      if (!id) return;
      if (environmentId) {
        void loadRemoteWorker(environmentId, id).then((worker) => {
          onSelectRemoteSession(worker.project.key, id, worker);
          if (review) showRightPanel("changes");
        }).catch(() => message("Could not open the remote worker.", { title: "Clupiler" }));
        return;
      }
      if (!focusOpenSession(id)) void onSelectHistorySession(id);
      if (review) showRightPanel("changes");
    };
    const onOpen = (event: Event) => open(event, false);
    const onReview = (event: Event) => open(event, true);
    window.addEventListener("monocode:open-session", onOpen);
    window.addEventListener("monocode:review-session-diff", onReview);
    return () => {
      window.removeEventListener("monocode:open-session", onOpen);
      window.removeEventListener("monocode:review-session-diff", onReview);
    };
  }, [focusOpenSession, onSelectHistorySession, onSelectRemoteSession, showRightPanel]);

  const onOpenMonoLaunchedSession = useCallback(
    async (sessionId: string) => {
      const session = await ensureOpenSession(sessionId);
      if (!session) throw new Error("This session is no longer available.");
      closeMonoView();
      setSidebarTab("sessions", session.cwd);
      await onSelectHistorySession(sessionId);
    },
    [ensureOpenSession, closeMonoView, setSidebarTab, onSelectHistorySession],
  );

  // A launched session opens over the overview, where it can be followed,
  // answered or stopped without leaving the chat. Back lands on every session
  // the Mono started; opening the one already shown hides it again.
  const showMonoLaunchedSession = useCallback(
    async (monoSessionId: string, launchedId: string) => {
      if (shownMonoSessionIdRef.current === launchedId) {
        setMonoShownSession(null);
        return;
      }
      // Load it first, then switch in one step: the overview goes straight
      // from what it shows to this session, never through the list.
      const session = await ensureOpenSession(launchedId).catch(() => null);
      if (monoViewIdRef.current !== monoSessionId) return;
      setMonoOverviewTab("sessions");
      setMonoOverviewDocument(null);
      setMonoOverviewOpen(true);
      // One that is gone leaves the sessions list open, which says so.
      if (!session) {
        setMonoShownSession(null);
        return;
      }
      setMonoShownSession(launchedId);
      setMonoShownSessionFocused(true);
      setProjectTerminalFocused(false);
      setComposerFocused(true);
    },
    [ensureOpenSession],
  );
  const onOpenMonoSession = useCallback(
    (
      monoSessionId: string,
      _turnId: string,
      _blocks: Block[],
      launchedId: string,
    ) => showMonoLaunchedSession(monoSessionId, launchedId),
    [showMonoLaunchedSession],
  );

  const openReminderSession = useCallback(
    async (sessionId: string) => {
      const session = await ensureOpenSession(sessionId);
      if (!session)
        throw new Error("This conversation is no longer available.");
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setSettingsOpen(false);
      setFilePickerOpen(false);
      setSidebarTab("sessions", session.cwd);
      setProjectCwd(session.cwd);
      setRecents(rememberRailProject(session.cwd));
      await onSelectHistorySession(sessionId);
    },
    [ensureOpenSession, onSelectHistorySession],
  );

  const ensureReminderSessionsSaved = useCallback(
    async (ids: readonly string[]) => {
      for (const id of ids) {
        const session = sessionsRef.current.find(
          (session) => session.id === id,
        );
        // The window that runs a chat saves it.
        if (session && !viewsChat(id) && !(await upsertSession(session))) {
          throw new Error(
            "Send a message in this conversation before snoozing it.",
          );
        }
      }
    },
    [],
  );

  const sessionReminders = useSessionReminders(
    openReminderSession,
    ensureReminderSessionsSaved,
    sessions
      .filter((session) => !session.inboxAsk)
      .map((session) => session.id),
    remindersFeatureOn,
  );
  usePrCards();
  const prWatchSubmitRef = useRef<Submit | null>(null);
  usePrWatch({
    sessionsRef,
    ensureOpenSession,
    submitSession: (sessionId, text, attachments = []) =>
      prWatchSubmitRef.current?.(sessionId, text, attachments) ?? false,
    onSettled: () => {},
  });

  const dismissNoticesForContinuedSession = useCallback(
    (sessionId: string) => {
      void sessionReminders.dismissDue(sessionId);
      if (viewsChat(sessionId)) {
        return;
      }
      const updatedAt = sessionsRef.current.find(
        (session) => session.id === sessionId,
      )?.linkedWorkItemUpdateCard?.updatedAt;
      if (updatedAt == null) return;
      markLinkedSessionUpdateSeen(sessionId, updatedAt);
      setLinkedWorkItemUpdateCard(sessionId, (card) =>
        card?.updatedAt === updatedAt ? undefined : card,
      );
    },
    [sessionReminders.dismissDue, setLinkedWorkItemUpdateCard],
  );

  const onPlaceSessionOnPane = useCallback(
    async (sessionId: string, targetId: string, edge: PaneEdge) => {
      if (sessionId === targetId) return;
      const targetTab = tabsRef.current.find((tab) =>
        leafIds(tab.layout).includes(targetId),
      );
      if (!targetTab) return;

      const alreadyHere = leafIds(targetTab.layout).includes(sessionId);
      if (!alreadyHere) {
        const session = await ensureOpenSession(sessionId);
        if (!session) return;
      }

      const tab = tabsRef.current.find((entry) => entry.id === targetTab.id);
      if (!tab || !leafIds(tab.layout).includes(targetId)) return;

      const replaceTarget =
        !leafIds(tab.layout).includes(sessionId) &&
        canReplacePane(
          sessionsRef.current.find((entry) => entry.id === targetId),
        );

      if (replaceTarget) {
        lastPersisted.current.delete(targetId);
        const blank = sessionsRef.current.find(
          (entry) => entry.id === targetId,
        );
        if (blank) void forgetHarnessSession(blank.harness, targetId);
      }

      const result = applyPlaceSessionOnPane({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        sessionId,
        targetId,
        edge,
        replaceTarget,
        scope: tabCloseScope,
        createReplacement: (seed) =>
          newDefaultSession(
            seed?.cwd ?? projectCwdRef.current,
            seed?.runtimeMode,
          ),
      });
      if (!result) return;

      sessionsRef.current = result.sessions;
      tabsRef.current = result.tabs;
      setSessions(result.sessions);
      setTabs(result.tabs);
      setActiveTabId(result.activeTabId);
      setProjectTerminalFocused(false);
      setComposerFocused(true);
    },
    [ensureOpenSession, tabCloseScope],
  );

  const onPlaceTabOnPane = useCallback(
    (sourceTabId: string, targetId: string, edge: PaneEdge) => {
      const targetTab = tabsRef.current.find((tab) =>
        leafIds(tab.layout).includes(targetId),
      );
      if (!targetTab || targetTab.id === sourceTabId) return;

      const blankTarget = sessionsRef.current.find(
        (session) => session.id === targetId && canReplacePane(session),
      );
      const result = applyPlaceTabOnPane({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        sourceTabId,
        targetId,
        edge,
        replaceTarget: blankTarget != null,
      });
      if (!result) return;

      if (blankTarget) {
        lastPersisted.current.delete(blankTarget.id);
        void forgetHarnessSession(blankTarget.harness, blankTarget.id);
      }
      sessionsRef.current = result.sessions;
      tabsRef.current = result.tabs;
      setSessions(result.sessions);
      setTabs(result.tabs);
      setActiveTabId(result.activeTabId);
      setProjectTerminalFocused(false);
      setComposerFocused(
        result.sessions.some((session) => session.id === result.focusedId),
      );
    },
    [],
  );

  const onRenameHistorySession = useCallback(
    async (sessionId: string, displayTitle: string, check?: () => void) => {
      const trimmed = displayTitle.trim();
      if (!trimmed || isQuitSaving() || removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId)) return false;
      if (await runsInAnotherWindow(sessionId)) {
        void message(RUNS_IN_ANOTHER_WINDOW, { kind: "info" });
        return false;
      }
      invalidateLoadedSession(sessionId);

      if (!sessionState.session(sessionId)) await flushSessionWrites(sessionId);
      const loaded = sessionState.session(sessionId) ?? await getSession(sessionId).catch(() => null);
      const open = sessionState.session(sessionId);
      const source = open ?? loaded;
      if (!source) {
        void refreshHistory(sidebarCwd);
        return false;
      }
      const title = formatSessionTitle(source.harness, trimmed);
      const updated = { ...source, title };
      check?.();
      if (open) {
        // Replacing the live title before queueing the save means a streaming
        // update can't enqueue the old title behind this write.
        pendingPersist.current.delete(sessionId);
        setSessions((prev) =>
          prev.map((session) => (session.id === sessionId ? updated : session)),
        );
        loadedSessionCache.current.delete(sessionId);
      }
      const saved = await upsertSession(updated).catch(() => null);
      if (!saved) {
        if (open && shouldPersistSession(open) && sessionState.session(sessionId)?.title === title) {
          pendingPersist.current.delete(sessionId);
          setSessions((prev) => prev.map(session => session.id === sessionId ? { ...session, title: open.title } : session));
        }
        return false;
      }
      if (!open) rememberLoadedSession(loadedSessionCache.current, updated);
      lastPersisted.current.set(sessionId, persistFingerprint(updated));
      keepSavedBranch(updated, saved.branch);
      setHistory((current) => mergeProjectHistorySummary(current, saved));
      void refreshHistory(sidebarCwd);
      return true;
    },
    [invalidateLoadedSession, keepSavedBranch, refreshHistory, sessionState, sidebarCwd],
  );

  const checkOpenWorktreeFiles = useCallback((path: string) => {
    assertWorktreeFilesClosed(path, [
      ...filesInWorkspaceTabs(tabsRef.current),
      ...projectTerminalsRef.current.flatMap((dock) => dock.pane.files),
    ], chatsInUse(sessionsRef.current, tabsRef.current));
  }, []);

  const onCheckWorktreeRemoval = useCallback(
    async (cwd: string, path: string, force: boolean) => {
      checkOpenWorktreeFiles(path);
      await checkWorktreeRemoval(cwd, path, force);
      // Re-read UI state after the native check, before deleting sessions.
      checkOpenWorktreeFiles(path);
    },
    [checkOpenWorktreeFiles],
  );

  const onRemoveWorktree = useCallback(
    async (cwd: string, path: string, force: boolean, keepSessions = false) => {
      if (removingWorktreePaths.current.has(path)) {
        throw new Error("This worktree is already being deleted.");
      }
      removingWorktreePaths.current.add(path);
      const lockedIds = new Set<string>();
      const forgottenIds = new Set<string>();
      try {
        if (
          [...switchingWorktrees.current.values()].some((target) =>
            isEqualOrInside(target, path),
          )
        ) {
          throw new Error(
            "A session is selecting this worktree. Try deleting it again once selection finishes.",
          );
        }
        await onCheckWorktreeRemoval(cwd, path, force);
        const listed = await listWorktrees(cwd);
        const tree = listed.worktrees.find(
          (entry) => pathKey(entry.path) === pathKey(path),
        );
        if (!tree) throw new Error("This worktree is no longer available.");
        const ids = worktreeSessionIds(
          tree,
          chatsInUse(sessionsRef.current, tabsRef.current),
        );
        if (!keepSessions && ids.length) {
          throw new Error(
            "Move or delete the sessions using this worktree first.",
          );
        }
        if (
          ids.some(
            (id) =>
              removingSessionIds.current.has(id) ||
              switchingWorktrees.current.has(id),
          )
        ) {
          throw new Error(
            "Wait for these sessions to finish changing before deleting the worktree.",
          );
        }
        for (const id of ids) {
          if (await runsInAnotherWindow(id)) {
            throw new Error(
              "Another window runs a session in this worktree. Close it there first.",
            );
          }
        }
        for (const id of ids) {
          removingSessionIds.current.add(id);
          lockedIds.add(id);
          pendingPersist.current.delete(id);
          invalidateLoadedSession(id);
        }
        for (const id of ids) {
          await stopSessionForRemoval(id);
          const session = sessionsRef.current.find((entry) => entry.id === id);
          if (!session) continue;
          await flushSessionCheckpoint(id);
          forgottenIds.add(id);
          for (const harness of sessionChildHarnesses(session)) {
            await forgetHarnessSession(harness, id);
          }
          const latest = sessionsRef.current.find((entry) => entry.id === id);
          if (!latest) continue;
          const stopped = {
            ...stopStreaming(latest),
            busy: false,
            queueStatus: "paused" as const,
            pendingQuestion: undefined,
          };
          sessionsRef.current = sessionsRef.current.map((entry) =>
            entry.id === id ? stopped : entry,
          );
          setSessions(sessionsRef.current);
          if (shouldPersistSession(stopped)) await upsertSession(stopped);
        }
        await flushSessionWrites();
        checkOpenWorktreeFiles(path);
        const removed = await removeWorktree(cwd, path, force, keepSessions);
        const affected = new Set([...ids, ...removed.sessionIds]);
        if (isEqualOrInside(projectCwdRef.current, path)) {
          setProjectCwd(removed.projectCwd);
          setRecents(rememberRailProject(removed.projectCwd));
        }
        for (const id of affected) {
          invalidateLoadedSession(id);
          pendingPersist.current.delete(id);
          lastPersisted.current.delete(id);
        }
        sessionsRef.current = sessionsRef.current.map((session) =>
          affected.has(session.id)
            ? detachSessionWorktree(session, removed.projectCwd, path)
            : session,
        );
        setSessions(sessionsRef.current);
        const patchSummary = (entry: SessionSummary) =>
          affected.has(entry.id)
            ? detachSessionWorktree(entry, removed.projectCwd, path)
            : entry;
        setHistory((current) => current.map(patchSummary));
        setStoredLinkedSessions((current) => current.map(patchSummary));
        for (const id of affected) notifyReviewChanged(id);
      } catch (error) {
        // Removal may fail after idle agent processes were stopped. Rebind
        // their saved threads so the unchanged working copy can still resume.
        const kept = sessionsRef.current.filter(
          (session) => forgottenIds.has(session.id) && !session.worktreeRemoved,
        );
        bindResumedSessions(kept);
        for (const session of kept) {
          const pending = session.pendingSwitch;
          if (pending?.fromProviderSessionId) {
            bindHarnessSession(
              pending.from,
              session.id,
              pending.fromProviderSessionId,
              sessionWorkCwd(session),
              pending.fromProviderAccountId,
              session.blocks,
            );
          }
        }
        throw error;
      } finally {
        removingWorktreePaths.current.delete(path);
        for (const id of lockedIds) removingSessionIds.current.delete(id);
      }
    },
    [
      checkOpenWorktreeFiles,
      invalidateLoadedSession,
      onCheckWorktreeRemoval,
      stopSessionForRemoval,
    ],
  );

  const onRemoveHistorySession = useCallback(
    async (
      sessionId: string,
      mode: "archive" | "delete",
      skipDeleteConfirm = false,
      origin: "ui" | "cli" = "ui",
      tidy?: ArchiveMode,
    ): Promise<boolean> => {
      if (
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId) ||
        deleteConfirmationPending.current
      ) {
        noteArchiveRefusal(
          sessionId,
          deleteConfirmationPending.current
            ? "Another close was waiting on a question."
            : "It was already being closed or moved.",
        );
        return false;
      }
      if (!deletedElsewhere.current.has(sessionId) && (await runsInAnotherWindow(sessionId))) {
        noteArchiveRefusal(sessionId, "Another window runs this chat.");
        if (origin === "ui") void message(RUNS_IN_ANOTHER_WINDOW, { kind: "info" });
        return false;
      }
      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const summary = history.find((entry) => entry.id === sessionId);
      const seed = open ?? summary;
      const label = seed
        ? sessionDisplayTitle(seed.title, seed.harness)
        : "this session";
      removingSessionIds.current.add(sessionId);
      let deleteWorktreePath: string | undefined;
      let discardWorktree = false;
      let offerWorktreeCleanup = mode === "delete" && !skipDeleteConfirm;
      const quiet = tidy?.quiet ? tidy : undefined;
      const mergeChat = open ?? quiet?.saved;
      if (!skipDeleteConfirm && origin === "ui" && mergeChat && canMergeBack(mergeChat)) {
        let statusError = "";
        const status = await worktreeMergeStatus(
          mergeChat.cwd,
          mergeChat.worktreeCwd!,
          mergeChat.mergeTarget!,
          // Tidy stops on a failed check, so a deleted folder must still answer.
          tidy ? mergeChat.branch : undefined,
        ).catch((error: unknown) => {
          report(error, "slot3.closeMergeStatus");
          statusError = error instanceof Error ? error.message : String(error);
          return null;
        });
        if (tidy && !status) {
          removingSessionIds.current.delete(sessionId);
          throw new Error(`Could not check for unmerged work: ${statusError}`);
        }
        if (quiet && status?.branchMissing) {
          removingSessionIds.current.delete(sessionId);
          noteArchiveRefusal(sessionId, `${NEEDS_ANSWER}its folder and branch ${status.branch} are gone`);
          return false;
        }
        if (status && hasUnmergedWork(status)) {
          if (quiet || !open) {
            removingSessionIds.current.delete(sessionId);
            noteArchiveRefusal(sessionId, `${NEEDS_ANSWER}unmerged work on ${status.branch}`);
            return false;
          }
          deleteConfirmationPending.current = true;
          const choice = await new Promise<
            "merge" | "keep" | "discard" | "cancel"
          >((resolve) => {
            setUnmergedDialog({
              branch: status.branch,
              target: status.target,
              status,
              resolve,
            });
          });
          deleteConfirmationPending.current = false;
          if (choice === "cancel") {
            removingSessionIds.current.delete(sessionId);
            noteArchiveRefusal(sessionId, "Cancelled at the merge question.");
            return false;
          }
          if (choice === "merge") {
            const result = await onMergeBack(sessionId, { tidy: !!tidy }).catch(
              (error: unknown): MergeResult => ({
                status: "blocked",
                commit: null,
                conflicts: [],
                reason: error instanceof Error ? error.message : String(error),
                removed: false,
              }),
            );
            if (result.status !== "merged" && result.status !== "nothing") {
              // Keep the chat open so the conflict or reason stays in view.
              removingSessionIds.current.delete(sessionId);
              const why =
                result.status === "conflict"
                  ? `Merge back hit conflicts in ${result.conflicts.join(", ")}.`
                  : `Merge back did not run: ${result.reason ?? "unknown reason"}`;
              noteArchiveRefusal(sessionId, why);
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `${why.replace(/\.$/, "")}. The chat stays open.`,
              });
              flushHarnessEvents();
              // Decide shows errors in the open Tidy panel, above the chat.
              if (tidy && result.status === "blocked" && result.reason) {
                throw new Error(result.reason);
              }
              return false;
            }
            noteArchiveMerged(sessionId);
          }
          if (choice === "keep" || choice === "discard") {
            offerWorktreeCleanup = false;
          }
          if (choice === "keep" && tidy && !tidy.quiet) tidy.keepFolder();
          if (choice === "discard") {
            if (tidy) {
              removingSessionIds.current.delete(sessionId);
              throw new Error("Tidy keeps unmerged work. Open the chat to discard it.");
            }
            // The worktree and its uncommitted files go; the branch is kept.
            deleteWorktreePath = open.worktreeCwd;
            discardWorktree = true;
          }
        }
      }
      if (offerWorktreeCleanup) {
        deleteConfirmationPending.current = true;
        let unusedWorktree: string | undefined;
        if (seed?.worktreeCwd) {
          try {
            const { worktrees } = await listWorktrees(seed.cwd);
            const tree = worktrees.find(
              (entry) => pathKey(entry.path) === pathKey(seed.worktreeCwd!),
            );
            if (
              tree &&
              !tree.isMain &&
              !tree.locked &&
              tree.branch &&
              worktreeSessionIds(
                tree,
                chatsInUse(sessionsRef.current, tabsRef.current),
              ).every((id) => id === sessionId)
            )
              unusedWorktree = tree.path;
          } catch {
            // A failed lookup must never offer filesystem cleanup.
          }
        }
        if (!unusedWorktree) {
          deleteConfirmationPending.current = false;
        } else {
          const choice = await new Promise<SessionDeleteChoice>((resolve) => {
            setSessionDeleteDialog({ title: label, unusedWorktree, resolve });
          });
          deleteConfirmationPending.current = false;
          if (!choice.confirmed) {
            removingSessionIds.current.delete(sessionId);
            noteArchiveRefusal(sessionId, "Cancelled at the delete question.");
            return false;
          }
          if (choice.deleteWorktree) deleteWorktreePath = unusedWorktree;
        }
      }
      invalidateLoadedSession(sessionId);
      pendingPersist.current.delete(sessionId);
      try {
        const remover = createSessionRemover({
          mode,
          preserveOpenFiles: origin === "cli",
          scope: tabCloseScope,
          replacement: {
            harness: seed?.harness ?? "cursor",
            cwd: seed?.cwd ?? sidebarCwd,
            model: seed?.model,
            runtimeMode: seed?.runtimeMode,
            modelSettings: open?.modelSettings,
          },
          workspace: {
            snapshot: () => ({
              tabs: tabsRef.current,
              sessions: sessionsRef.current,
              activeTabId: activeTabIdRef.current,
              dirtyFiles: dirtyFilesRef.current,
            }),
            apply: (change) => {
              if (change.type === "stopped") {
                const next = sessionsRef.current.map((session) =>
                  session.id === sessionId ? change.session : session,
                );
                sessionsRef.current = next;
                setSessions(next);
                return;
              }

              if (change.type === "orchestrationReleased") {
                const released = sessionsRef.current.map((session) =>
                  releaseOrchestrationWorker(session, change.leadId),
                );
                sessionsRef.current = released;
                setSessions(released);
                for (const [id, cached] of loadedSessionCache.current) {
                  if (
                    releaseOrchestrationWorker(cached, change.leadId) !== cached
                  )
                    invalidateLoadedSession(id);
                }
                // Pending reads may still carry the deleted lead's ownership.
                for (const id of sessionLoads.current.keys()) {
                  invalidateLoadedSession(id);
                }
                for (const [id, pending] of pendingPersist.current) {
                  pendingPersist.current.set(
                    id,
                    releaseOrchestrationWorker(pending, change.leadId),
                  );
                }
                const releaseSummary = (entry: SessionSummary) =>
                  entry.orchestrationLeadId === change.leadId
                    ? { ...entry, orchestrationLeadId: undefined }
                    : entry;
                setHistory((current) => current.map(releaseSummary));
                setStoredLinkedSessions((current) =>
                  current.map(releaseSummary),
                );
                return;
              }

              const { removal } = change;
              removeRunSource(sessionId);
              lastPersisted.current.delete(sessionId);
              pendingPersist.current.delete(sessionId);
              const closingFiles = filesInWorkspaceTabs(removal.closedTabs);
              setDirtyFiles((current) => {
                const next = new Set(current);
                for (const file of closingFiles) next.delete(file.id);
                return next;
              });
              sessionsRef.current = removal.sessions;
              tabsRef.current = removal.tabs;
              setSessions(removal.sessions);
              setTabs(removal.tabs);
              if (removal.activeTabId !== activeTabIdRef.current) {
                activateTab(removal.activeTabId);
              }
              const activeTab = removal.tabs.find(
                (tab) => tab.id === removal.activeTabId,
              );
              setComposerFocused(
                removal.sessions.some(
                  (session) => session.id === activeTab?.focusedId,
                ),
              );
              if (change.mode === "archive") {
                if (
                  change.session &&
                  !viewsChat(change.session.id) &&
                  shouldPersistSession(change.session)
                ) {
                  rememberLoadedSession(
                    loadedSessionCache.current,
                    change.session,
                  );
                }
                const archived =
                  change.savedSummary ??
                  summary ??
                  (change.session && summaryFromSession(change.session));
                if (archived) {
                  setHistory((current) =>
                    mergeHistorySummary(current, {
                      ...archived,
                      archived: true,
                    }),
                  );
                }
              } else {
                setHistory((current) =>
                  current.filter((entry) => entry.id !== sessionId),
                );
                void refreshHistory(sidebarCwd);
              }
            },
          },
          confirm: async (closedTabs, removalMode) => {
            if (origin === "cli") return true;
            const files = filesInWorkspaceTabs(closedTabs);
            const unsaved = files.some(
              (file) =>
                isFilesystemTab(file) && (dirtyFilesRef.current.has(file.id) || fileActivity.current.get(file.id)),
            );
            if (quiet && (unsaved || files.some((file) => file.terminal))) {
              noteArchiveRefusal(sessionId, NEEDS_ANSWER + (unsaved ? "unsaved files" : "open terminals"));
              return false;
            }
            if (
              unsaved &&
              !(await confirmDiscardUnsaved(
                `${removalMode === "archive" ? "Archive" : "Delete"} this conversation with unsaved files?`,
              ))
            ) {
              noteArchiveRefusal(sessionId, "Cancelled: it has unsaved files.");
              return false;
            }
            const terminals = files.filter((file) => file.terminal);
            if (
              terminals.length > 0 &&
              !(await confirmCloseTerminals(terminals))
            ) {
              noteArchiveRefusal(sessionId, "Cancelled: it has open terminals.");
              return false;
            }
            return true;
          },
          checkArchive: quiet?.check,
          stop: async (id) => {
            quiet?.check?.();
            if (quiet) {
              const run = orchestrator.forSession(id);
              if (run?.status === "active" || run?.tasks.some(task => task.status === "running" || task.status === "cancelling") ||
                [sessionState.session(id), windowRuns.get(id), quiet.saved].some(chat => chat && runningOnMac(chat))) {
                throw new Error("This chat is still running. Stop it first");
              }
            }
            return stopSessionForRemoval(id);
          },
        });
        const removed = await remover.remove(sessionId);
        if (!removed) {
          noteArchiveRefusalIfNone(sessionId, "Cancelled at a question.");
        }
        if (removed && mode === "delete") forgetPastChatEverywhere(sessionId);
        if (removed && deleteWorktreePath && seed && discardWorktree) {
          await onRemoveWorktree(seed.cwd, deleteWorktreePath, true).catch(
            (error: unknown) => report(error, "slot3.discardWorktree"),
          );
        } else if (removed && deleteWorktreePath && seed) {
          try {
            await onRemoveWorktree(seed.cwd, deleteWorktreePath, false);
          } catch (error) {
            void message(
              `The session was deleted. Its worktree was kept.\n\n${String(error)}\n\nYou can manage it in Settings → Worktrees.`,
              { title: "Clupiler", kind: "warning" },
            );
          }
        }
        return removed;
      } catch (error) {
        if (origin === "cli") throw error;
        const detail = error instanceof Error ? error.message : String(error);
        noteArchiveRefusal(sessionId, detail);
        if (quiet) return false;
        void message(`Could not ${mode} this conversation.\n\n${detail}`, {
          title: "Clupiler",
          kind: "error",
        });
        return false;
      } finally {
        removingSessionIds.current.delete(sessionId);
      }
    },
    [
      activateTab,
      history,
      invalidateLoadedSession,
      refreshHistory,
      removeRunSource,
      sidebarCwd,
      stopSessionForRemoval,
      sessionState,
      windowRuns,
      tabCloseScope,
      onRemoveWorktree,
    ],
  );

  const onArchiveHistorySession = useCallback(
    async (sessionId: string, archived: boolean, mode?: ArchiveMode) => {
      if (archived) {
        if (mode && !mode.quiet) {
          if (!(await ensureOpenSession(sessionId))) return false;
          return onRemoveHistorySession(sessionId, "archive", false, "ui", mode)
            .finally(() => {
              openingSessionIds.current.delete(sessionId);
              heldChatsChanged();
            });
        }
        return onRemoveHistorySession(sessionId, "archive", false, "ui", mode);
      }
      if (removingSessionIds.current.has(sessionId)) return false;
      try {
        await setSessionArchived(sessionId, false);
        removedRunSessionIds.current.delete(sessionId);
        setHistory((current) =>
          current.map((entry) =>
            entry.id === sessionId ? { ...entry, archived: false } : entry,
          ),
        );
        return true;
      } catch (error) {
        void message(
          `Could not unarchive this conversation.\n\n${String(error)}`,
          {
            title: "Clupiler",
            kind: "error",
          },
        );
        return false;
      }
    },
    [ensureOpenSession, onRemoveHistorySession],
  );

  const onArchiveFocusedSession = useCallback(
    (event: KeyboardEvent) => {
      archiveFocusedSession(
        event,
        {
          activeTabId: activeTabIdRef.current,
          tabs: tabsRef.current,
          sessions: sessionsRef.current,
          projectTerminalFocused: projectTerminalFocusedRef.current,
          surfaceOpen: Boolean(
            monoViewIdRef.current ||
            searchViewOpenRef.current ||
            inboxViewOpenRef.current ||
            notesViewOpenRef.current ||
            automationsViewOpenRef.current ||
            learnViewOpenRef.current ||
            playViewOpenRef.current ||
            settingsOpenRef.current ||
            filePickerOpenRef.current ||
            whatsNewVersionRef.current,
          ),
        },
        (sessionId) => {
          void onArchiveHistorySession(sessionId, true);
        },
      );
    },
    [onArchiveHistorySession],
  );

  const onPinHistorySession = useCallback(
    async (sessionId: string, pinned: boolean, check?: () => void) => {
      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      try {
        // The window that runs a chat saves it; the pin is kept beside it.
        if (open && !viewsChat(sessionId) && shouldPersistSession(open) && !await upsertSession(open)) return false;
        check?.();
        await setSessionPinned(sessionId, pinned);
      } catch {
        return false;
      }
      setHistory((current) => {
        const existing = current.find((entry) => entry.id === sessionId);
        if (existing) {
          return mergeProjectHistorySummary(current, { ...existing, pinned });
        }
        if (!open) return current;
        return mergeProjectHistorySummary(current, {
          ...summaryFromSession(open),
          pinned,
        });
      });
      return true;
    },
    [],
  );

  const onSetHistorySessionLinkedWorkItem = useCallback(
    async (sessionId: string, linkedWorkItem: LinkedWorkItem | undefined) => {
      // A history row can belong to another window without a tab open here.
      const open = sessionsRef.current.some((session) => session.id === sessionId);
      if ((!open && await runsInAnotherWindow(sessionId)) || viewsChat(sessionId)) {
        void message(RUNS_IN_ANOTHER_WINDOW, { kind: "info" });
        return;
      }
      const previousLinkedWorkItem =
        sessionsRef.current.find((session) => session.id === sessionId)
          ?.linkedWorkItem ??
        history.find((session) => session.id === sessionId)?.linkedWorkItem;
      invalidateLoadedSession(sessionId);
      loadedSessionCache.current.delete(sessionId);

      const nextSessions = sessionsRef.current.map((session) =>
        session.id === sessionId ? { ...session, linkedWorkItem } : session,
      );
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      setHistory((current) =>
        current.map((session) =>
          session.id === sessionId ? { ...session, linkedWorkItem } : session,
        ),
      );
      setStoredLinkedSessions((current) =>
        linkedWorkItem
          ? current.map((session) =>
              session.id === sessionId
                ? { ...session, linkedWorkItem }
                : session,
            )
          : current.filter((session) => session.id !== sessionId),
      );
      setLinkedWorkItemPanels((current) => {
        if (!current.has(sessionId)) return current;
        const next = new Map(current);
        next.delete(sessionId);
        return next;
      });

      void setSessionLinkedWorkItem(sessionId, linkedWorkItem).catch(
        (error) => {
          const rolledBackSessions = sessionsRef.current.map((session) =>
            session.id === sessionId &&
            !viewsChat(sessionId) &&
            session.linkedWorkItem === linkedWorkItem
              ? { ...session, linkedWorkItem: previousLinkedWorkItem }
              : session,
          );
          sessionsRef.current = rolledBackSessions;
          setSessions(rolledBackSessions);
          setHistory((current) =>
            current.map((session) =>
              session.id === sessionId &&
              session.linkedWorkItem === linkedWorkItem
                ? { ...session, linkedWorkItem: previousLinkedWorkItem }
                : session,
            ),
          );
          setStoredLinkedSessions((current) =>
            previousLinkedWorkItem
              ? current.map((session) =>
                  session.id === sessionId
                    ? {
                        ...session,
                        linkedWorkItem: previousLinkedWorkItem,
                      }
                    : session,
                )
              : current.filter((session) => session.id !== sessionId),
          );
          void refreshHistory(sidebarCwd);
          void message(
            `Could not update this conversation's GitHub link.\n\n${String(error)}`,
            { title: "Clupiler", kind: "error" },
          );
        },
      );
    },
    [history, invalidateLoadedSession, refreshHistory, sidebarCwd],
  );

  const linkOpenedPrRef = useRef<
    (sessionId: string, event: HarnessEvent) => void
  >(() => undefined);
  linkOpenedPrRef.current = (sessionId, event) => {
    const current = sessionsRef.current.find(
      (session) => session.id === sessionId,
    )?.linkedWorkItem;
    const opened = pullRequestToAutoLink(event, current);
    if (opened) {
      void onSetHistorySessionLinkedWorkItem(sessionId, opened);
    }
  };

  const onArchiveHistorySessions = useCallback(
    async (sessionIds: readonly string[], archived: boolean) => {
      for (const sessionId of sessionIds) {
        if (!(await onArchiveHistorySession(sessionId, archived))) break;
      }
    },
    [onArchiveHistorySession],
  );

  const onPinHistorySessions = useCallback(
    async (sessionIds: readonly string[], pinned: boolean) => {
      await Promise.all(
        sessionIds.map((sessionId) => onPinHistorySession(sessionId, pinned)),
      );
    },
    [onPinHistorySession],
  );

  const onDeleteWorktreeSessions = useCallback(
    async (sessionIds: readonly string[]): Promise<boolean> => {
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) {
          return false;
        }
      }
      return true;
    },
    [onRemoveHistorySession],
  );

  const confirmDeleteConversations = useCallback(async (target: string) => {
    if (deleteConfirmationPending.current) return false;
    deleteConfirmationPending.current = true;
    try {
      return await ask(`Delete ${target}? This can’t be undone.`, {
        title: "Clupiler",
        kind: "warning",
      });
    } finally {
      deleteConfirmationPending.current = false;
    }
  }, []);

  const onDeleteHistorySession = useCallback(
    async (sessionId: string) => {
      const session =
        sessionsRef.current.find((entry) => entry.id === sessionId) ??
        history.find((entry) => entry.id === sessionId);
      const title =
        session?.title &&
        !canReplaceSessionTitle(session.title, session.harness, "")
          ? sessionDisplayTitle(session.title, session.harness).trim()
          : "";
      const target = title ? `"${title}"` : "this conversation";
      if (!(await confirmDeleteConversations(target))) return false;
      return onRemoveHistorySession(sessionId, "delete");
    },
    [confirmDeleteConversations, history, onRemoveHistorySession],
  );

  /** Deletes the Mono's conversation, then the Mono. Its files stay on disk. */
  const onDeleteMono = useCallback(
    async (monoId: string) => {
      const mono = findMono(monoId);
      if (!mono) return;
      const { name } = monoLook(mono);
      const confirmed = await ask(
        `Delete ${name}? Its conversation will be deleted and its habits stop. This can’t be undone.`,
        { title: "Clupiler", kind: "warning" },
      );
      if (!confirmed) return;
      if (mono.sessionId) {
        if (monoViewIdRef.current === mono.sessionId) closeMonoView();
        if (
          sessionsRef.current.some(
            (session) => session.id === mono.sessionId,
          ) ||
          history.some((entry) => entry.id === mono.sessionId)
        ) {
          const removed = await onRemoveHistorySession(
            mono.sessionId,
            "delete",
            true,
          );
          if (!removed) return;
        }
      }
      removeMono(monoId);
      for (const chat of pastChats(monoId)) forgetPastChat(monoId, chat.id);
      if (lastMonoIdRef.current === monoId) lastMonoIdRef.current = undefined;
    },
    [closeMonoView, history, onRemoveHistorySession],
  );

  const onDeleteHistorySessions = useCallback(
    async (sessionIds: readonly string[]) => {
      if (sessionIds.length === 0) return;
      const target = `${sessionIds.length} selected conversations`;
      if (!(await confirmDeleteConversations(target))) return;
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) break;
      }
    },
    [confirmDeleteConversations, onRemoveHistorySession],
  );

  const sessionIdsInTitleTab = useCallback((tabId: string): string[] => {
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    if (!tab) return [];
    const openSessionIds = new Set(
      sessionsRef.current.map((session) => session.id),
    );
    return leafIds(tab.layout).filter((id) => openSessionIds.has(id));
  }, []);

  const onArchiveTitleTab = useCallback(
    (tabId: string) => {
      const sessionIds = sessionIdsInTitleTab(tabId);
      void onArchiveHistorySessions(sessionIds, true);
    },
    [onArchiveHistorySessions, sessionIdsInTitleTab],
  );

  const onDeleteTitleTab = useCallback(
    (tabId: string) => {
      const sessionIds = sessionIdsInTitleTab(tabId);
      if (sessionIds.length === 1) {
        void onDeleteHistorySession(sessionIds[0]);
      } else if (sessionIds.length > 1) {
        void onDeleteHistorySessions(sessionIds);
      }
    },
    [onDeleteHistorySession, onDeleteHistorySessions, sessionIdsInTitleTab],
  );

  const onFocusDir = useCallback(
    (dir: FocusDir) => {
      if (!activeTab) return;
      const next = neighborLeafId(activeTab.layout, activeTab.focusedId, dir);
      if (next) onFocusPane(next);
    },
    [activeTab, onFocusPane],
  );

  const onRatio = useCallback(
    (tabId: string, splitId: string, index: number, ratio: number) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? { ...t, layout: setSplitRatio(t.layout, splitId, index, ratio) }
            : t,
        ),
      );
    },
    [],
  );

  const onCwdChange = useCallback(
    (sessionId: string, cwd: string) => {
      const normalized = normalizeProjectPath(cwd);
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      const previous = current?.cwd;
      // A Runpod draft's account and full access belong to its chosen project.
      if (current && !sameProjectPath(current.cwd, normalized) && hasRunpodDraft(current)) {
        openChatDraft(newDefaultSession(normalized));
        return;
      }
      // Threads stay bound to their project. Switching from the composer opens a
      // new tab instead of retargeting the conversation.
      if (
        current &&
        previous &&
        looksLikeProject(previous) &&
        !sameProjectPath(previous, normalized) &&
        !isBlankSession(current)
      ) {
        setProjectCwd(normalized);
        setRecents(rememberRailProject(normalized));
        const session = newSession(
          current.harness,
          normalized,
          current.model,
          current.runtimeMode,
          current.modelSettings,
        );
        const tab = newTab(session.id);
        setSessions((prev) => [...prev, session]);
        appendTab(tab, normalized);
        setActiveTabId(tab.id);
        setComposerFocused(true);
        return;
      }
      if (previous && !sameProjectPath(previous, normalized)) {
        // Clear bindings left by older versions before reusing a local shell.
        if (remoteSessionFor(sessionId)) rememberRemoteSession(sessionId);
        if (remotePendingWorktree(sessionId))
          rememberRemotePendingWorktree(sessionId);
      }
      if (
        previous &&
        !sameProjectPath(previous, normalized) &&
        previous !== "~"
      ) {
        void keepSessionChanges(sessionId, previous).catch(() => undefined);
      }
      setProjectCwd(normalized);
      setRecents(rememberRailProject(normalized));
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          // A blank session moving into a project adopts its provider defaults;
          // a conversation keeps its own provider.
          const base = isBlankSession(s)
            ? retargetSessionToProject(s, normalized)
            : s;
          return {
            ...base,
            cwd: normalized,
            branch: undefined,
            worktreeCwd: undefined,
            worktreeRemoved: undefined,
            workspaceMode: undefined,
            worktreeBase: undefined,
          };
        }),
      );
      // The session's project just moved in place; a group only holds tabs that
      // share one project, so drop this tab out if it no longer matches.
      setTabs((prev) => {
        const tab = prev.find((t) => leafIds(t.layout).includes(sessionId));
        // The tab's visible project follows its focused pane; a background
        // pane changing project doesn't change what the group check should see.
        if (!tab?.groupId || tab.focusedId !== sessionId) return prev;
        const newProject = projectName(normalized);
        const othersProject = tabGroupProject(
          prev.filter((t) => t.id !== tab.id),
          tab.groupId,
          projectOfTab,
        );
        if (othersProject && newProject && othersProject !== newProject) {
          return removeTabFromGroup(prev, tab.id);
        }
        return prev;
      });
      notifyReviewChanged(sessionId);
    },
    [appendTab, projectOfTab, openChatDraft],
  );

  const onBranchChange = useCallback(
    (sessionId: string) => {
      notifyGitChanged();
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (!current) return;
      void forgetHarnessSession(current.harness, sessionId);
      const next = {
        ...current,
        branch: undefined,
        providerSessionId: undefined,
        context: undefined,
      };
      sessionsRef.current = sessionsRef.current.map((s) =>
        s.id === sessionId ? next : s,
      );
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? next : s)));
      persistSession(next);
      notifyReviewChanged(sessionId);
    },
    [persistSession],
  );

  const onWorkspaceModeChange = useCallback(
    (sessionId: string, mode: WorkspaceMode, base?: string) => {
      setSessions((prev) =>
        prev.map((session) => {
          if (
            session.id !== sessionId ||
            (!isBlankSession(session) &&
              !(session.workspaceMode && !session.worktreeCwd && !session.busy))
          ) {
            return session;
          }
          return mode === "worktree"
            ? base || session.worktreeBase
              ? {
                  ...session,
                  workspaceMode: "worktree",
                  worktreeBase: base || session.worktreeBase,
                }
              : session
            : {
                ...session,
                workspaceMode: "current",
                worktreeBase: undefined,
              };
        }),
      );
    },
    [],
  );

  const onWorktreeBaseChange = useCallback(
    (sessionId: string, base: string) => {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId &&
          (isBlankSession(session) ||
            (!!session.workspaceMode &&
              !session.worktreeCwd &&
              !session.busy)) &&
          session.workspaceMode === "worktree"
            ? { ...session, worktreeBase: base }
            : session,
        ),
      );
    },
    [],
  );

  const onWorktreeChange = useCallback(
    async (
      sessionId: string,
      tree: Worktree,
      fromComposer = false,
      isCurrent: () => boolean = () => true,
    ) => {
      if (!isCurrent()) return;
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (
        !current ||
        current.busy ||
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId)
      ) {
        throw new Error(
          "Wait for this session to finish before changing working copies.",
        );
      }
      if (
        !current.worktreeRemoved &&
        pathKey(sessionWorkCwd(current)) === pathKey(tree.path)
      )
        return;
      if (
        folderBeingRemoved(tree.path) ||
        [...removingWorktreePaths.current].some((path) =>
          isEqualOrInside(tree.path, path),
        )
      ) {
        throw new Error(
          "This worktree is being deleted. Select another working copy.",
        );
      }
      if (!current.worktreeRemoved && current.queuedMessages?.length) {
        throw new Error(
          "Clear queued messages before changing working copies.",
        );
      }
      const run = orchestrator.forSession(sessionId);
      if (run && ["active", "paused"].includes(run.status)) {
        throw new Error(
          "Stop this orchestration run before changing working copies.",
        );
      }
      switchingWorktrees.current.set(sessionId, tree.path);
      pendingPersist.current.delete(sessionId);
      try {
        const listed = await listWorktrees(current.cwd);
        if (!isCurrent()) return;
        const target = listed.worktrees.find(
          (entry) =>
            pathKey(entry.path) === pathKey(tree.path) && !entry.missing,
        );
        if (!target) {
          throw new Error(
            "This worktree is no longer available. Refresh the picker.",
          );
        }
        const source = sessionsRef.current.find((s) => s.id === sessionId);
        if (
          !source ||
          source.busy ||
          source.cwd !== current.cwd ||
          sessionWorkCwd(source) !== sessionWorkCwd(current)
        ) {
          throw new Error(
            "The session changed. Try selecting the working copy again.",
          );
        }
        const selected = sessionInWorktree(source, target);
        if (selected.id !== sessionId) {
          // Leave the original conversation, checkpoints, and live provider
          // context attached to the files they describe.
          const tab = newTab(selected.id);
          if (fromComposer)
            workspacePins.current.set(
              selected.id,
              currentWorkspace(source.cwd),
            );
          sessionsRef.current = [...sessionsRef.current, selected];
          setSessions(sessionsRef.current);
          appendTab(tab, selected.cwd);
          setActiveTabId(tab.id);
          setComposerFocused(true);
          return;
        }
        await flushSessionCheckpoint(sessionId);
        if (!isCurrent()) return;
        for (const harness of sessionChildHarnesses(source)) {
          await forgetHarnessSession(harness, sessionId);
          if (!isCurrent()) return;
        }
        const latest = sessionsRef.current.find((s) => s.id === sessionId);
        if (
          !latest ||
          (!latest.worktreeRemoved && !isBlankSession(latest)) ||
          latest.cwd !== current.cwd ||
          sessionWorkCwd(latest) !== sessionWorkCwd(current)
        ) {
          throw new Error(
            "The session changed. Try selecting the working copy again.",
          );
        }
        const next = sessionInWorktree(latest, target);
        if (fromComposer)
          workspacePins.current.set(sessionId, currentWorkspace(latest.cwd));
        else workspacePins.current.delete(sessionId);
        if (latest.worktreeRemoved)
          await keepSessionChanges(sessionId, target.path);
        pendingPersist.current.delete(sessionId);
        if (shouldPersistSession(next)) await upsertSession(next);
        if (!isCurrent()) return;
        invalidateLoadedSession(sessionId);
        sessionsRef.current = sessionsRef.current.map((s) =>
          s.id === sessionId ? next : s,
        );
        setSessions(sessionsRef.current);
        notifyGitChanged();
        notifyReviewChanged(sessionId);
        void refreshHistory(next.cwd);
      } finally {
        switchingWorktrees.current.delete(sessionId);
      }
    },
    [appendTab, invalidateLoadedSession, refreshHistory],
  );

  const onComposerWorktreeChange = useCallback(
    (sessionId: string, tree: Worktree) =>
      onWorktreeChange(sessionId, tree, true),
    [onWorktreeChange],
  );

  const onSelectWorkspace = useCallback(
    (focus?: WorktreeFocus) => {
      closeMonoView();
      setProjectCwd(sidebarCwdRef.current);
      workspaceNavigation.selectWorkspace(sidebarCwdRef.current, focus);
    },
    [workspaceNavigation.selectWorkspace, closeMonoView],
  );

  /**
   * Open a run of folders from one snapshot, committed in a single transition.
   *
   * Planning per folder from refs would read state React has not rendered yet,
   * so the whole run is planned first and applied here in selection order.
   */
  const openProjects = useCallback(
    (paths: readonly string[]) => {
      const focused = tabsRef.current.find((tab) => tab.id === activeTabIdRef.current)?.focusedId;
      const steps = planProjectOpenRun({
        memory: readProjectReturnMemory(),
        tabs: tabsRef.current,
        // Reserve the draft in the planning snapshot only. Later folders in
        // this same selection must still find it in its original project.
        sessions: sessionsRef.current.map((chat) =>
          chat.id === focused && hasRunpodDraft(chat) ? { ...chat, busy: true } : chat,
        ),
        activeTabId: activeTabIdRef.current,
        paths,
        protectDraft: onboarding,
      });
      const last = steps[steps.length - 1];
      if (!last) return;

      // After the early return, not before it. `pickFolders` hands back an
      // empty list when the picker is dismissed, and every path failing
      // `looksLikeProject` comes out the same way — so closing these first
      // meant cancelling a folder picker shut whatever the user had open.
      // Nothing below opens a project without also leaving one of these views.
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);

      // At most one folder can take the blank session, and it keeps the
      // retargeting rules `onCwdChange` already owns.
      const blank = steps.find(
        (step): step is Extract<ProjectOpenStep, { action: "reuse-blank" }> =>
          step.action === "reuse-blank",
      );
      if (blank) onCwdChange(blank.sessionId, blank.path);

      const created = steps.filter(
        (step): step is Extract<ProjectOpenStep, { action: "create" }> =>
          step.action === "create",
      );
      if (created.length > 0) {
        setSessions((prev) => [
          ...prev,
          ...created.map((step) => step.session),
        ]);
        // Each tab sits beside the one before it in the run, so the folders keep
        // their selection order.
        setTabs((prev) =>
          created.reduce(
            (tabs, step) =>
              insertBeside(tabs, step.tab, step.besideTabId, step.path),
            prev,
          ),
        );
      }

      // The folder chosen last ends up focused.
      switch (last.action) {
        case "create":
          setProjectCwd(last.path);
          setActiveTabId(last.tab.id);
          setComposerFocused(true);
          break;
        case "activate":
          setProjectCwd(last.path);
          activateTab(last.tabId, last.paneId);
          break;
        case "keep":
          setProjectCwd(last.path);
          break;
        case "reuse-blank":
          // `onCwdChange` already moved to it.
          break;
      }
      // Every project opened is remembered, the one chosen last most recently.
      for (const step of steps) setRecents(rememberRailProject(step.path));
    },
    [activateTab, insertBeside, onCwdChange, readProjectReturnMemory, onboarding],
  );

  const onSelectProject = useCallback(
    (path: string) => {
      closeMonoView();
      workspaceNavigation.cancel();
      openProjects([path]);
      workspaceNavigation.selectProject(path);
    },
    [
      openProjects,
      closeMonoView,
      workspaceNavigation.cancel,
      workspaceNavigation.selectProject,
    ],
  );

  const pickProject = useCallback(async () => {
    workspaceNavigation.cancel();
    // Several folders can be taken at once; each opens as its own project, and
    // the last one selected ends up focused.
    openProjects(await pickFolders());
  }, [openProjects, workspaceNavigation.cancel]);

  const onPlaceSessionInFolder = useCallback(
    (sessionId: string, target: SessionFolderTarget) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!source || !looksLikeProject(source.cwd)) return;
      const folders = loadSessionFolders(source.cwd);
      if (
        target.kind === "existing" &&
        !folders.some((folder) => folder.id === target.folderId)
      ) {
        return;
      }
      saveSessionFolders(
        source.cwd,
        placeSessionInFolder(
          folders,
          isRemoteProjectPath(source.cwd)
            ? (remoteSessionFor(sessionId) ?? sessionId)
            : sessionId,
          target,
        ),
      );
    },
    [],
  );

  const onRemoveProject = useCallback(
    (path: string, options: { purgeData: boolean }) => {
      const normalized = normalizeProjectPath(path);
      const wasCurrent = sameProjectPath(projectCwdRef.current, normalized);
      // Before the rail lets go of the folder: it is what ties an engine
      // chat's path to a folder opened through a symlink.
      const tabs = tabsRef.current;
      const sessions = sessionsRef.current;
      const projectTabs = filterTabsForProject(tabs, sessions, normalized);
      const projectTabIds = new Set(projectTabs.map((tab) => tab.id));
      const projectSessions = sessions.filter((session) =>
        sameProjectPath(localFolderFor(session.cwd), normalized),
      );
      const remaining = options.purgeData
        ? forgetProject(normalized)
        : archiveProject(normalized);
      if (options.purgeData) {
        forgetProjectLocation(normalized);
        removeProjectGroupAssignment(normalized);
        setSidebarTabSelection((current) =>
          sameProjectPath(current.project, normalized)
            ? { project: "~", tab: loadProjectSidebarTab("~") }
            : current,
        );
      }
      setRecents(remaining);

      const projectSessionIds = new Set(
        projectSessions.map((session) => session.id),
      );
      // A host's chat keeps running there. Only its tab closes here.
      const hostShells = new Set(
        projectSessions
          .filter((session) => isRemoteProjectPath(session.cwd))
          .map((session) => session.id),
      );
      // A run that goes on keeps its lead and agents here, like a busy chat:
      // let go, another window could open the lead and stop the run's agents.
      const inGoingRun = goingRunChatIds(orchestrator.snapshot());
      const ownSessions = projectSessions.filter(
        (session) => !hostShells.has(session.id),
      );
      for (const shellId of hostShells) {
        rememberRemoteSession(shellId);
        rememberRemotePendingWorktree(shellId);
      }

      if (options.purgeData) {
        const key = pathKey(normalized);
        purgingProjects.current.add(key);
        purgedAt.current.set(key, ++purgeSeq.current);
        const belongs = (cwd: string) => sameProjectPath(cwd, normalized);
        for (const session of [
          ...historyRef.current, ...projectSessions,
          ...loadedSessionCache.current.values(), ...windowRuns.values(),
        ]) {
          if (belongs(session.cwd)) removedRunSessionIds.current.add(session.id);
        }
        windowRuns.forgetProject(belongs);
        setHistory((current) => current.filter((row) => !belongs(row.cwd)));
        const cachedOrLoading = new Set([
          ...loadedSessionCache.current.keys(),
          ...sessionLoads.current.keys(),
        ]);
        for (const sessionId of cachedOrLoading) {
          invalidateLoadedSession(sessionId);
        }
        for (const session of ownSessions) {
          pendingPersist.current.delete(session.id);
          if (session.busy) {
            turnGen.current.set(
              session.id,
              (turnGen.current.get(session.id) ?? 0) + 1,
            );
            for (const id of sessionChildHarnesses(session)) {
              void cancelHarnessTurn(id, session.id);
            }
          }
          for (const id of sessionChildHarnesses(session)) {
            void forgetHarnessSession(id, session.id);
          }
          lastPersisted.current.delete(session.id);
        }
        void removeProjectData(normalized).finally(() => purgingProjects.current.delete(key));
      } else {
        for (const session of ownSessions) {
          if (session.busy || inGoingRun.has(session.id)) continue;
          // Another window's chat, or one still moving here: what this
          // window shows of it is a shell, never a copy to open it from.
          if (viewsChat(session.id)) continue;
          if (shouldPersistSession(session)) {
            rememberLoadedSession(loadedSessionCache.current, session);
          }
          persistSession(session);
          pendingPersist.current.delete(session.id);
          for (const id of sessionChildHarnesses(session)) {
            void forgetHarnessSession(id, session.id);
          }
        }
      }

      let nextTabs = tabs.filter((tab) => !projectTabIds.has(tab.id));
      let nextSessions = sessions.filter((session) => {
        if (!projectSessionIds.has(session.id)) return true;
        return (
          !options.purgeData &&
          (session.busy || inGoingRun.has(session.id)) &&
          !hostShells.has(session.id)
        );
      });
      let nextActiveTabId = activeTabIdRef.current;

      if (nextTabs.length === 0) {
        const session = newDefaultSession("~");
        const tab = newTab(session.id);
        nextSessions = [...nextSessions, session];
        nextTabs = [tab];
        nextActiveTabId = tab.id;
      } else if (projectTabIds.has(nextActiveTabId)) {
        nextActiveTabId = nextTabs[0]?.id ?? nextActiveTabId;
      }

      sessionsRef.current = nextSessions;
      tabsRef.current = nextTabs;
      activeTabIdRef.current = nextActiveTabId;
      setSessions(nextSessions);
      setTabs(nextTabs);
      if (nextActiveTabId !== activeTabId) {
        setActiveTabId(nextActiveTabId);
      }
      setDirtyFiles((prev) => {
        const updated = new Set(prev);
        for (const tab of projectTabs) {
          for (const file of [
            ...tab.editorPanes.flatMap((pane) => pane.files),
            ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
          ]) {
            updated.delete(file.id);
          }
        }
        return updated;
      });
      setProjectTerminals((prev) =>
        prev.filter((dock) => !sameProjectPath(dock.projectPath, normalized)),
      );

      if (wasCurrent) {
        const next = remaining.find((item) => looksLikeProject(item.path));
        if (next) {
          onSelectProject(next.path);
          setProjectCwd(next.path);
        } else {
          setProjectCwd("~");
          setComposerFocused(true);
        }
      }
    },
    [activeTabId, invalidateLoadedSession, onSelectProject, persistSession, windowRuns],
  );

  /** Both ways of removing a project close its tabs, so ask about unsaved files first. */
  const onRemoveProjectAsked = useCallback(
    async (path: string, options: { purgeData: boolean }) => {
      const files = filesInWorkspaceTabs(
        filterTabsForProject(tabsRef.current, sessionsRef.current, path),
      );
      for (const dock of projectTerminalsRef.current) {
        if (sameProjectPath(dock.projectPath, path)) files.push(...dock.pane.files);
      }
      const unsaved = files.some(
        (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
      );
      if (
        unsaved &&
        !(await confirmDiscardUnsaved(
          options.purgeData
            ? "Delete this project with unsaved files?"
            : "Archive this project with unsaved files?",
        ))
      ) {
        return;
      }
      // Its saved chats go with it, and one of them may run in another window.
      if (options.purgeData) {
        // Not knowing is not a no: the project is deleted only once it is
        // known that no other window runs one of its chats.
        const busy = await anyRunsInAnotherWindow(async () =>
          (await listSessionsByProject(normalizeProjectPath(path))).map((row) => row.id),
        ).catch((error: unknown) => {
          report(error, "chatOwner.purgeCheck");
          return undefined;
        });
        if (busy !== false) {
          void message(
            busy
              ? "Another window runs a chat in this project. Close it there first."
              : "Could not check whether another window runs a chat in this project. Try again.",
            { kind: "error" },
          );
          return;
        }
      }
      onRemoveProject(path, options);
    },
    [onRemoveProject],
  );

  const onRestoreProject = useCallback(
    (path: string) => {
      setRecents(rememberRailProject(path));
      onSelectProject(path);
    },
    [onSelectProject],
  );

  const onFileMoved = useCallback((from: string, to: string) => {
    invalidateProjectFiles();
    setTabs((prev) =>
      prev.map((tab) => {
        return {
          ...tab,
          editorPanes: tab.editorPanes.map((pane) => ({
            ...pane,
            files: pane.files.map((file) =>
              isFilesystemTab(file)
                ? { ...file, path: rebasePath(file.path, from, to) }
                : file,
            ),
          })),
        };
      }),
    );
  }, []);

  const applyProjectLocationChange = useCallback(
    async (from: string, to: string) => {
      await rebaseProjectSessions(from, to);
      rebaseCiRepairs(from, to);

      const nextSessions = sessionsRef.current.map((session) =>
        !viewsChat(session.id) && sameProjectPath(session.cwd, from) ? { ...session, cwd: to } : session,
      );
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      for (const session of windowRuns.values()) {
        if (sameProjectPath(session.cwd, from)) windowRuns.remember({ ...session, cwd: to });
      }
      for (const [id, session] of loadedSessionCache.current) {
        if (sameProjectPath(session.cwd, from)) {
          loadedSessionCache.current.set(id, { ...session, cwd: to });
        }
      }
      for (const [id, session] of pendingPersist.current) {
        if (sameProjectPath(session.cwd, from)) {
          pendingPersist.current.set(id, { ...session, cwd: to });
        }
      }
      setHistory((current) =>
        current.map((session) =>
          sameProjectPath(session.cwd, from)
            ? { ...session, cwd: to }
            : session,
        ),
      );
      setStoredLinkedSessions((current) =>
        current.map((session) =>
          sameProjectPath(session.cwd, from)
            ? { ...session, cwd: to }
            : session,
        ),
      );
      setLoadedProjects((current) => {
        const next = new Set(current);
        next.delete(normalizeProjectPath(from));
        next.add(normalizeProjectPath(to));
        return next;
      });

      if (sameProjectPath(projectCwdRef.current, from)) {
        projectCwdRef.current = to;
        setProjectCwd(to);
      }
      const nextDocks = projectTerminalsRef.current.map((dock) =>
        sameProjectPath(dock.projectPath, from)
          ? { ...dock, projectPath: to }
          : dock,
      );
      projectTerminalsRef.current = nextDocks;
      setProjectTerminals(nextDocks);
      rebaseProjectData(from, to);
      setSidebarTabSelection((current) =>
        sameProjectPath(current.project, from)
          ? { ...current, project: pathKey(to) }
          : current,
      );
      setRecents(replaceProjectPath(from, to));
      onFileMoved(from, to);
      notifyDirsChanged();
    },
    [onFileMoved, windowRuns],
  );

  const onFileDeleted = useCallback((path: string) => {
    invalidateProjectFiles();
    const dropped = new Set<string>();
    for (const tab of tabsRef.current) {
      for (const pane of tab.editorPanes) {
        for (const file of pane.files) {
          if (isFilesystemTab(file) && isEqualOrInside(file.path, path)) {
            dropped.add(file.id);
          }
        }
      }
    }
    setTabs((prev) =>
      prev.map((tab) =>
        dropOpenFiles(tab, (filePath) => isEqualOrInside(filePath, path)),
      ),
    );
    if (dropped.size === 0) return;
    setDirtyFiles((prev) => {
      const next = new Set(prev);
      for (const id of dropped) next.delete(id);
      return next;
    });
  }, []);

  const onOpenFile = useCallback<OpenFileFn>(
    (path, navigation, options) => {
      closeMonoView();
      void (async () => {
        const fileCwd = openCwdFor(path);
        const fileProjectCwd = sidebarCwdRef.current;
        const resolved = await resolveFileOpenRequest(fileCwd, path, options);
        if (folderBeingRemoved(resolved)) return;
        rememberOpenedFile(fileCwd, resolved);
        const tab = tabsRef.current.find(
          (entry) => entry.id === activeTabIdRef.current,
        );
        if (!tab) return;
        const file = newFileTab(
          resolved,
          fileCwd,
          false,
          undefined,
          fileProjectCwd,
        );
        const pin = !!options?.pin;
        if (loadFileTabMode() === "workspace") {
          // Built once: the updater may run twice in StrictMode.
          const created = newEditorWorkspaceTab(
            pin ? file : { ...file, preview: true },
          );
          let target: { tabId: string; paneId?: string } | undefined;
          // Select inside the updater, not from `tabsRef`: two opens resuming
          // before a render would otherwise both miss the preview and append
          // twice. flushSync runs the updater now so `target` is set below.
          flushSync(() => {
            setTabs((prev) => {
              const result = openWorkspaceFile(
                prev,
                file,
                created,
                (tabs, tab) => insertBesideActive(tabs, tab, fileProjectCwd),
                pin,
              );
              target = result;
              return result.tabs;
            });
          });
          if (target?.paneId) activateTab(target.tabId, target.paneId);
          else if (target) setActiveTabId(target.tabId);
          setProjectTerminalFocused(false);
          setComposerFocused(false);
          if (navigation) {
            editorNavigationToken.current += 1;
            setEditorNavigation({
              path: resolved,
              ...navigation,
              token: editorNavigationToken.current,
            });
          }
          return;
        }
        setTabs((prev) =>
          prev.map((entry) => {
            if (entry.id !== tab.id) return entry;
            const focusedSession = sessionsRef.current.find(
              (session) => session.id === entry.focusedId,
            );
            return openEditorTab(entry, file, {
              split: focusedSession?.blocks.length === 0 ? "left" : "right",
              pin,
            });
          }),
        );
        if (navigation) {
          editorNavigationToken.current += 1;
          setEditorNavigation({
            path: resolved,
            ...navigation,
            token: editorNavigationToken.current,
          });
        }
        setComposerFocused(false);
      })();
    },
    [activateTab, insertBesideActive, closeMonoView],
  );

  const onOpenPlan = useCallback(
    (sessionId: string, blockId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === activeTabId);
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      const block = session?.blocks.find((entry) => entry.id === blockId);
      if (!tab || !session || !block) return;
      const file = {
        ...newPlanTab(
          session.id,
          block.id,
          planTitle(block.text),
          sessionWorkCwd(session),
        ),
        ...(session.worktreeCwd ? { projectCwd: session.cwd } : {}),
      };
      setTabs((prev) =>
        prev.map((entry) =>
          entry.id === tab.id ? openEditorTab(entry, file) : entry,
        ),
      );
      setComposerFocused(false);
    },
    [activeTabId],
  );

  const onPinFile = useCallback((fileId: string) => {
    setTabs((prev) => {
      const next = prev.map((tab) => pinEditorFile(tab, fileId));
      return next.some((tab, index) => tab !== prev[index]) ? next : prev;
    });
  }, []);

  const onFileDirtyChange = useCallback(
    (fileId: string, dirty: boolean) => {
      fileActivity.current.set(fileId, dirty);
      // An edited preview must not be replaced by the next click.
      if (dirty) onPinFile(fileId);
      setDirtyFiles((prev) => {
        if (prev.has(fileId) === dirty) return prev;
        const next = new Set(prev);
        if (dirty) next.add(fileId);
        else next.delete(fileId);
        return next;
      });
    },
    [onPinFile],
  );

  /** The editor reports 0 as it unmounts, so closed tabs drop out on their own. */
  const onFileErrorCountChange = useCallback(
    (fileId: string, count: number) => {
      setFileErrorCounts((prev) => {
        if ((prev.get(fileId) ?? 0) === count) return prev;
        const next = new Map(prev);
        if (count > 0) next.set(fileId, count);
        else next.delete(fileId);
        return next;
      });
    },
    [],
  );

  const onSelectFileSurface = useCallback((paneId: string, fileId: string) => {
    closeMonoView();
    setTabs((prev) =>
      prev.map((tab) => {
        const found = findSurfacePane(tab, paneId);
        if (!found) return tab;
        return withSurfacePanes(
          { ...tab, focusedId: paneId },
          found.kind,
          surfacePanes(tab, found.kind).map((pane) =>
            pane.id === paneId ? { ...pane, activeFileId: fileId } : pane,
          ),
        );
      }),
    );
    setComposerFocused(false);
  }, []);

  /** Access changes also apply to local turns waiting for Sleep to finish. */
  const applyLiveSettings = useCallback(
    (session: Session) => {
      if (runsElsewhere(session) || !isLiveHarness(session.harness)) {
        return;
      }
      const providerAccountId =
        session.providerAccountId ??
        (supportsProviderAccounts(session.harness)
          ? selectedProviderAccountId(session.harness, session.cwd)
          : undefined);
      void applyHarnessSettings({
        harness: session.harness,
        sessionId: session.id,
        cwd: sessionWorkCwd(session),
        model: session.model,
        modelSettings: session.modelSettings,
        providerAccountId,
        runtimeMode: session.runtimeMode,
        ephemeral: session.ephemeral === true,
        onEvent: (event) => enqueueHarnessEvent(session.id, event),
      }).catch((error: unknown) => report(error, "app.applyLiveSettings"));
    },
    [enqueueHarnessEvent],
  );

  const onModelChange = useCallback(
    (sessionId: string, harness: HarnessId, model: string, picked = true) => {
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (!current) return;
      if (isPreparingHandoff(current)) return;
      const refused = orchestrator.switchError(sessionId, harness);
      if (refused) {
        enqueueHarnessEvent(sessionId, { type: "status", text: refused });
        flushHarnessEvents();
        return;
      }
      const resolved = resolveModel(harness, model);
      saveRecentModelChoice(resolved.harness, resolved.id);
      saveLastUsedModel(resolved.harness, resolved.id, picked && resolved.id === model);
      if (current.modelSettings) {
        saveLastModelSettings(current.modelSettings, "fill");
      }
      const modelSettings = preferredModelSettings(
        resolved,
        current.modelSettings,
      );
      const plan = planComposerSwitch(current, harness);
      const recoverLimit =
        !current.busy &&
        !!current.usageLimit &&
        (current.harness !== harness || current.model !== resolved.id);
      if (plan.kind === "empty") {
        void forgetHarnessSession(plan.forget, sessionId);
      }
      if (current.harness === harness && !current.pendingSwitch)
        applyLiveSettings(
          withHarnessChoice(current, harness, resolved.id, modelSettings),
        );
      // Full access on a Mono leans on a check only some providers have:
      // without it the chat goes to Auto, and comes back with it.
      let guardMode: RuntimeMode | undefined;
      const guardMono = monoForSession(sessionId)?.id;
      const monoKey = guardMono ? `mono:${guardMono}` : undefined;
      if (dangerGuarded(sessionId)) {
        if (
          current.runtimeMode === "full-access" &&
          enforcesDangerGuard(current.harness) &&
          !enforcesDangerGuard(harness)
        ) {
          markGuardLowered(sessionId);
          if (monoKey) markGuardLowered(monoKey);
          guardMode = "auto";
        } else if (
          enforcesDangerGuard(harness) &&
          // A fresh chat of the same Mono has a new id: the Mono's mark counts.
          (guardLowered(sessionId) || (!!monoKey && guardLowered(monoKey)))
        ) {
          clearGuardLowered(sessionId);
          if (monoKey) clearGuardLowered(monoKey);
          if (current.runtimeMode === "auto") guardMode = "full-access";
        }
      }
      const choose = (prev: Session[]) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          let next = withHarnessChoice(s, harness, resolved.id, modelSettings);
          if (guardMode) next = { ...next, runtimeMode: guardMode };
          if (plan.kind === "arm") {
            next = { ...next, pendingSwitch: plan.pending };
          } else if (plan.kind === "revert") {
            next = {
              ...next,
              pendingSwitch: undefined,
              ...(plan.restoreProviderSessionId
                ? { providerSessionId: plan.restoreProviderSessionId }
                : { providerSessionId: undefined }),
              ...(plan.restoreProviderAccountId
                ? { providerAccountId: plan.restoreProviderAccountId }
                : { providerAccountId: undefined }),
            };
          } else if (plan.kind === "empty") {
            next = { ...next, pendingSwitch: undefined };
          }
          return recoverLimit ? resumeUsageLimitedSession(next) : next;
        });
      // A Mono shows no queue to resume: what its limit held goes on with
      // the new model. Its runtime has to see the chat without the limit.
      if (recoverLimit && isMonoSession(sessionId)) {
        updateSessionState(sessionsRef, setSessions, choose);
        runtimeFor(sessionId)?.dispatch({ type: "queue.release", owner: "failure" });
      } else {
        setSessions(choose);
      }
    },
    [applyLiveSettings],
  );

  const onModelSettingsChange = useCallback(
    (sessionId: string, modelSettings: Record<string, string>) => {
      saveLastModelSettings(modelSettings);
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (current && !current.pendingSwitch)
        applyLiveSettings({ ...current, modelSettings });
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, modelSettings } : s)),
      );
    },
    [applyLiveSettings],
  );

  const onRuntimeModeChange = useCallback(
    (sessionId: string, runtimeMode: RuntimeMode) => {
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (current && !current.pendingSwitch)
        applyLiveSettings({ ...current, runtimeMode });
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, runtimeMode } : s)),
      );
    },
    [applyLiveSettings],
  );

  // Once: Monos that started on a lower mode move to full access.
  useEffect(() => {
    if (!startersReady) return;
    for (const sessionId of monoChatsToLift(sessions)) {
      onRuntimeModeChange(sessionId, "full-access");
    }
  }, [onRuntimeModeChange, sessions, startersReady]);

  const onSaveDraft = useCallback(
    (
      sessionId: string,
      text: string,
      attachments: Attachment[] = [],
      appRequestId?: string,
    ) => {
      const current = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      // A pane's draft: a writer with no pane asks the owner itself (the CLI).
      if (current && runsElsewhere(current))
        return remoteSessionActions(sessionId)?.saveDraft(text, attachments) === true;
      if (
        !current ||
        current.busy ||
        sessionDraftBlock(current) ||
        current.inboxAsk ||
        current.worktreeRemoved ||
        (!text.trim() && attachments.length === 0)
      ) {
        return false;
      }
      const placeholderTitle = canReplaceSessionTitle(
        current.title,
        current.harness,
        harnessLabel(current.harness),
      );
      const title = placeholderTitle
        ? titleFromPrompt(text, current.harness, attachments)
        : current.title;
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId && !sessionDraftBlock(session)
            ? {
                ...session,
                title,
                blocks: [
                  ...session.blocks,
                  {
                    id: crypto.randomUUID(),
                    role: "user",
                    text,
                    ...(attachments.length > 0 ? { attachments } : {}),
                    draft: true,
                    ...(appRequestId ? { appRequestId } : {}),
                  },
                ],
              }
            : session,
        ),
      );
      return true;
    },
    [],
  );

  const onRemoveDraft = useCallback(
    (sessionId: string, draftBlockId: string) => {
      const current = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!current) return false;
      const withoutDraft = removeSessionDraft(current, draftBlockId);
      if (!withoutDraft) return false;

      if (!shouldPersistSession(withoutDraft)) {
        pendingPersist.current.delete(sessionId);
        lastPersisted.current.delete(sessionId);
        lastPersistedUserBlock.current.delete(sessionId);
        invalidateLoadedSession(sessionId);
        setHistory((history) =>
          history.filter((session) => session.id !== sessionId),
        );
        setStoredLinkedSessions((history) =>
          history.filter((session) => session.id !== sessionId),
        );
        void discardDraftSessionRecord(sessionId).catch(() => undefined);
      }

      setSessions((sessions) =>
        sessions.map((session) =>
          session.id === sessionId
            ? (removeSessionDraft(session, draftBlockId) ?? session)
            : session,
        ),
      );
      return true;
    },
    [invalidateLoadedSession],
  );

  // Session runtime glue (local Codex chats). The hooks are rebuilt each
  // render so the runtime always calls the current turn pipeline.
  const runtimeHooksRef = useRef<AppTurnHooks | null>(null);
  const runtimeHooks = useCallback((): AppTurnHooks => {
    if (!runtimeHooksRef.current)
      throw new Error("Session runtime used before the app finished loading");
    return runtimeHooksRef.current;
  }, []);
  /** Submit options of messages the runtime holds, until their turn starts. */
  const runtimeSubmitOptions = useRef(new Map<string, SubmitOptions>());
  /** Each chat's failed request, whose options are kept for Retry. */
  const runtimeFailedRequest = useRef(new Map<string, string>());
  /** Chats whose running turn has to do its work before it ends, by its request. */
  const turnsToFinish = useRef(new Map<string, string>());
  /** What the turn pipeline answered for a send the runtime started at once. */
  const runtimeStartAccepted = useRef(new Map<string, SubmissionAcceptance>());
  const runtimeSyncSendId = useRef<string | undefined>(undefined);
  // The stop of a runtime a chat left with its turn still running, by chat,
  // until that turn is down: the new agent's first turn waits for it.
  const outgoingStops = useRef(new Map<string, Promise<void>>());
  // Set below, beside the code that releases a moved chat's runtime.
  const leaveOutgoingRuntime = useRef<(session: Session) => Session>((session) => session);

  const submitSession = useCallback(
    (
      sessionId: string,
      text: string,
      attachments: Attachment[] = [],
      options?: SubmitOptions,
    ): SubmissionAcceptance => {
      const remote = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      // Check before forwarding and again when project sync retries the send.
      if (options?.appTarget && remote && !viewsChat(sessionId) && !canStartAppMessage(remote, options.appTarget)) {
        return false;
      }
      if (remote && runsElsewhere(remote))
        return acceptance(elsewhereActions(sessionId)?.submit(text, attachments, options));
      if (editedResends.isActive(sessionId)) return false;
      // Output already received belongs before the submitted user message.
      // Flush before reading the session too, since pending errors can settle it.
      flushHarnessEvents();
      const controlError = orchestrator.submissionError(
        sessionId,
        options?.managed,
      );
      if (controlError) {
        enqueueHarnessEvent(sessionId, { type: "status", text: controlError });
        flushHarnessEvents();
        return false;
      }
      if (options?.managed) {
        const target = sessionsRef.current.find((s) => s.id === sessionId);
        if (
          !target ||
          (target.busy && !options.runtimeTurn) ||
          target.pendingSwitch ||
          isPreparingHandoff(target) ||
          removingSessionIds.current.has(sessionId)
        ) {
          options.onSettled?.({
            status: "failed",
            text: "",
            error: "Session is unavailable or already running",
          });
          return false;
        }
      }
      if (
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId) ||
        workspaceNavigation.isSwitching(sessionId)
      )
        return false;
      const storedCurrent = sessionsRef.current.find((s) => s.id === sessionId);
      // A runtime-owned turn starts only when its runtime is idle; the busy
      // flag it already shows is its own.
      const busyBefore = !options?.runtimeTurn && storedCurrent?.busy;
      if (options?.appRequestId && !options.followsUp && busyBefore)
        return false;
      if (
        options?.ciRepair &&
        storedCurrent &&
        (busyBefore ||
          storedCurrent.pendingSwitch ||
          isPreparingHandoff(storedCurrent))
      )
        return false;
      if (
        !storedCurrent ||
        storedCurrent.worktreeRemoved ||
        [...removingWorktreePaths.current].some((path) =>
          isEqualOrInside(sessionWorkCwd(storedCurrent), path),
        )
      )
        return false;
      const draftBlock = options?.draftBlockId
        ? storedCurrent.blocks.find(
            (block) =>
              block.id === options.draftBlockId &&
              block.role === "user" &&
              block.draft,
          )
        : undefined;
      if (options?.draftBlockId && !draftBlock) return false;
      const draftCleared = draftBlock
        ? {
            ...storedCurrent,
            blocks: storedCurrent.blocks.filter(
              (block) => block.id !== draftBlock.id,
            ),
          }
        : storedCurrent;
      let current = options?.buildTarget
        ? withPlanBuildTarget(draftCleared, options.buildTarget)
        : draftCleared;
      // A Mono has no Resume to press: any turn it starts at its usage limit
      // takes what the limit held along behind it, as the Continue does.
      const monoLeavesLimit = isMonoSession(sessionId) && !!storedCurrent.usageLimit;
      // Check the actual launch or relay again on the retry after project sync.
      const habitTurn = habitTurnForSubmit(current, options);
      const delegation = habitTurn ?? (!current.blocks.length ? current.habitDelegation : undefined);
      if (delegation && habitTargetDenial(delegation, current)) return false;
      if (habitTurn && busyBefore) return false;
      const editedResend = options?.resendEdited
        ? createEditedResendAttempt(current, options.onResendRejected)
        : undefined;
      if (options?.resendEdited && !editedResend) return false;
      const editedProviderTurnId = editedResend?.providerTurnId;
      if (editedResend) {
        current = { ...current, blocks: editedResend.blocks };
      }
      const intent = options?.intent ?? "default";
      if (intent === "orchestrate") {
        try {
          const unfit = leadError(current.harness);
          if (unfit) {
            throw new Error(unfit);
          }
          const run = orchestrator.forSession(sessionId);
          if (run && ["active", "paused"].includes(run.status))
            throw new Error(
              "Stop the current orchestration run before preparing another proposal.",
            );
        } catch (error) {
          enqueueHarnessEvent(sessionId, {
            type: "status",
            text: error instanceof Error ? error.message : String(error),
          });
          flushHarnessEvents();
          return false;
        }
      }
      const approvedPlan = options?.planBlockId
        ? current.blocks.find(
            (block) =>
              block.id === options.planBlockId && block.role === "plan",
          )
        : undefined;
      if (intent === "build" && !approvedPlan?.text.trim()) return false;
      const noteCard =
        options && "noteCard" in options ? options.noteCard : current.noteCard;
      const handoffCard =
        options && "handoffCard" in options
          ? options.handoffCard
          : current.handoffCard;
      if (
        !text.trim() &&
        attachments.length === 0 &&
        !noteCard &&
        !handoffCard
      ) {
        return false;
      }
      if (isPreparingHandoff(current)) return false;
      // Local Codex chats: the session runtime decides whether this starts a
      // turn now, waits in the queue, or steers the running turn. It calls
      // back into this function with `runtimeTurn` when the turn starts.
      // Not while a turn the window started itself still runs (the first
      // after a switch of agent): a runtime made now would start a second
      // turn over it, so the follow-up waits in the window's queue.
      // A busy Mono that picked another agent for its next message: the
      // message waits in the running turn's runtime, which owns the queue
      // the chat shows, and goes on with the new agent after that turn.
      const monoWaitsForSwitch =
        !!pendingComposerSwitch(current) &&
        isMonoSession(sessionId) &&
        !!current.busy &&
        !!chatRuntime(sessionId, current);
      // Any other message sent after a switch of agent or account: the
      // runtime the chat is leaving goes first. It stops its own turn out of
      // sight and the chat takes what it left, so the new agent's runtime
      // starts this turn and owns the chat from here. That turn waits for
      // the stop before it asks the old agent for its recap.
      if (!options?.runtimeTurn && !monoWaitsForSwitch && runtimeOutgoing(current)) {
        // A message that will be refused stops nothing the old agent runs.
        const provider = supportsProviderAccounts(current.harness)
          ? current.harness
          : undefined;
        // The login as the turn itself would pick it.
        const account = provider
          ? (current.providerAccountId ??
            (current.blocks.some((block) => block.role === "user" && !block.draft)
              ? undefined
              : autoAccountPick(provider, "lead", [], current.cwd)?.id) ??
            selectedProviderAccountId(provider, current.cwd))
          : undefined;
        const refused = sendRefusal({
          session: current,
          text,
          intent,
          accountError: provider && account
            ? accountStartError(provider, account, current.cwd)
            : undefined,
          orchestrating: !!orchestrator.run(sessionId),
          operatorOn:
            !operatorPolicyRef.current ||
            operatorProject(operatorPolicyRef.current, current.cwd).operator,
        });
        if (refused) {
          // An error line would end the turn the chat shows, which the old
          // agent still runs: there the reason is a plain line.
          enqueueHarnessEvent(
            sessionId,
            current.busy && refused.type === "session.error"
              ? { type: "status", text: refused.message }
              : refused,
          );
          flushHarnessEvents();
          return false;
        }
        current = leaveOutgoingRuntime.current(current);
      }
      if (!options?.runtimeTurn) {
        const monoChat = isMonoSession(sessionId);
        // Never put a new relay behind a Mono's running turn or its outbox.
        if (monoChat && habitTurn && monoRelayMustWait(current, options?.continuation))
          return false;
        // A queue the window kept comes along and follows this message.
        const runtime = adoptWindowQueue(current, runtimeHooks, false);
        // This runtime may have been created while the old agent was stopping.
        holdForBreaker(runtime, pendingBreakerTrip(sessionId));
        const id = options?.appRequestId ?? crypto.randomUUID();
        const message: QueuedMessage = {
          id, text, attachments, noteCard, handoffCard, intent, habitTurn,
          ...(options?.appTarget ? { appTarget: options.appTarget } : {}),
          // A Mono's message is shown at once; its row remembers the bubble.
          ...(monoChat ? { blockId: id } : {}),
        };
        runtimeSubmitOptions.current.set(id, options ?? {});
        runtimeStartAccepted.current.delete(id);
        runtimeSyncSendId.current = id;
        const receipt = runtime.dispatch({
          type: "send",
          message,
          // Queue by default (slot 1 spec); a saved Follow-ups choice wins.
          // Plans and orchestration always wait for their own turn.
          // A Mono's follow-up always joins the running turn.
          mode:
            ((monoWaitsForSwitch ? "queue" : options?.followUpBehavior) ??
              (intent === "plan" || intent === "orchestrate"
                ? "queue"
                : monoChat
                  ? "steer"
                  : loadSavedFollowUpBehavior())) === "steer"
              ? "steer"
              : "queue",
        });
        runtimeSyncSendId.current = undefined;
        if (!receipt.accepted) {
          runtimeSubmitOptions.current.delete(id);
          return false;
        }
        // Started at once: answer with what the turn pipeline answered.
        const started = runtimeStartAccepted.current.get(id);
        runtimeStartAccepted.current.delete(id);
        if (started !== undefined) return started;
        updateSessionState(sessionsRef, setSessions, (prev) =>
          prev.map((s) => {
            if (s.id !== sessionId) return s;
            const cleared = {
              ...s,
              inboxCard: undefined,
              noteCard: undefined,
              handoffCard: undefined,
            };
            // The bubble is there before the agent has the message; the
            // start or the steer fills it in rather than adding a second.
            return monoChat
              ? showMonoMessage(
                  cleared,
                  message,
                  isNativeCommandPrompt(text, s.harness)
                    ? undefined
                    : userTurnCards(noteCard),
                )
              : cleared;
          }),
        );
        dismissNoticesForContinuedSession(sessionId);
        return true;
      }
      saveRecentModelChoice(current.harness, current.model);
      const initialWorkCwd = sessionWorkCwd(current);
      // Slot 3: a chat's first send gets its own worktree unless the user
      // picked the project folder or the project turned "Worktree per chat"
      // off; folders without git or a commit fall back.
      const autoWorktree =
        !current.worktreeCwd &&
        current.workspaceMode === undefined &&
        current.blocks.length === 0 &&
        !current.ephemeral &&
        !current.inboxAsk &&
        !options?.managed &&
        !isMonoSession(sessionId) &&
        !orchestrator.forSession(sessionId) &&
        !remoteProjectFor(current.cwd) &&
        projectChatsUseWorktrees(current.cwd);
      const createDraftWorktree =
        !current.worktreeCwd &&
        (current.workspaceMode === "worktree" || autoWorktree);
      const accountProvider = supportsProviderAccounts(current.harness)
        ? current.harness
        : undefined;
      // Slot 6: a new chat on Auto takes the best plan with room (lead).
      // Only before its first sent message: an older chat without a saved
      // account stays on the default, where its provider thread lives.
      const autoPick =
        accountProvider &&
        !current.providerAccountId &&
        !current.blocks.some((block) => block.role === "user" && !block.draft)
          ? autoAccountPick(accountProvider, "lead", [], current.cwd)
          : null;
      const providerAccountId = accountProvider
        ? (current.providerAccountId ??
          autoPick?.id ??
          selectedProviderAccountId(accountProvider, current.cwd))
        : undefined;
      const submittedText = intent === "build" ? "Build approved plan" : text;
      const operatorCommand = consumeOperatorCommand(submittedText);
      // An added agent is a program nobody here has vetted: it never gets the
      // app's own commands, whatever the project or the chat allows.
      const outsider = isAddedHarness(current.harness);
      // The Mono has app access in every turn, without the command.
      const mono = isMonoSession(sessionId);
      // A set-aside Mono chat keeps its Codex context in the Mono store.
      const monoStore = mono || isPastMonoChat(sessionId);
      // A project's Operator switch wins over /operator for normal sessions.
      // An unread policy leaves Operator on here. The CLI handler checks the
      // policy for project actions, while run status is local to the caller.
      const projectOperatorOn =
        !operatorPolicyRef.current ||
        operatorProject(operatorPolicyRef.current, current.cwd).operator;
      const refused = sendRefusal({
        session: current,
        text,
        intent,
        accountError: accountProvider && providerAccountId
          ? accountStartError(accountProvider, providerAccountId, current.cwd)
          : undefined,
        orchestrating: !!orchestrator.run(sessionId),
        operatorOn: projectOperatorOn,
      });
      if (refused) {
        enqueueHarnessEvent(sessionId, refused);
        flushHarnessEvents();
        return false;
      }
      // On the runtime the request itself names the bubble it already shows.
      const queuedMonoMessage =
options?.monoBubble;
      // /operator still opts a sandboxed Codex thread into network access.
      const operatorAccess =
        !outsider &&
        (mono ||
          (projectOperatorOn &&
            (operatorCommand.matched ||
              operatorEnabledInThread(current.blocks))));
      // Every other session has app access by default. Non-full-access Codex
      // sandboxes block loopback unless /operator enables network access, so
      // default access skips sandboxed Codex.
      const defaultSessionAppAccess =
        !outsider &&
        projectOperatorOn &&
        !current.inboxAsk &&
        !current.orchestrationLeadId &&
        !orchestrator.run(sessionId) &&
        looksLikeProject(current.cwd) &&
        (current.harness !== "codex" || current.runtimeMode === "full-access");
      const sessionFirstTurn = !current.blocks.some(
        (block) => block.role === "user" && !block.draft,
      );
      const monoFirstTurn = mono && sessionFirstTurn;
      const promptText = operatorCommand.matched
        ? operatorCommand.text.trim() ||
          (operatorCommand.runpod
            ? "I want to run something on a rented GPU. Ask me what."
            : "Explain what you can do in Clupiler with the app CLI.")
        : submittedText;
      const rawCommand =
        !operatorCommand.matched &&
        isNativeCommandPrompt(submittedText, current.harness);
      const ciContext = options?.ciRepair?.prompt ?? options?.ciContext;
      const harnessText =
        options?.ciRepair?.prompt ??
        (rawCommand ? submittedText : composeNoteMessage(noteCard, promptText));

      const pendingSwitch = pendingComposerSwitch(current);

      if (
        !options?.projectLocationReady &&
        looksLikeProject(current.cwd) &&
        !current.worktreeCwd
      ) {
        const key = pathKey(current.cwd);
        let sync = projectLocationSyncs.current.get(key);
        if (!sync) {
          sync = synchronizeProjectLocation(current.cwd);
          projectLocationSyncs.current.set(key, sync);
          void sync.then(
            () => projectLocationSyncs.current.delete(key),
            () => projectLocationSyncs.current.delete(key),
          );
        }
        const beforeSync = turnGen.current.get(sessionId);
        return submitAfterProjectSync({
          cwd: current.cwd,
          sync,
          applyLocationChange: applyProjectLocationChange,
          submit: async () => {
            const accepted = beforeSync === turnGen.current.get(sessionId) && await submitAfterProjectSyncRef.current(
              sessionId,
              text,
              attachments,
              { ...options, habitTurn, projectLocationReady: true },
            );
            if (!accepted) {
              editedResend?.reject();
              options?.onSettled?.({
                status: "failed",
                text: "",
                error:
                  "The chat became unavailable before the request could start. Try again when it is ready.",
              });
            }
            return accepted;
          },
          onError: (error: unknown) => {
            const message =
              error instanceof Error
                ? error.message
                : "The project folder could not be opened.";
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message,
            });
            flushHarnessEvents();
            editedResend?.reject();
            options?.onSettled?.({
              status: "failed",
              text: "",
              error: message,
            });
          },
        });
      }

      // A Mono's chat never ends, but the provider session behind it does:
      // once it fills most of the model's context window, this turn starts
      // a fresh one, briefed on where the conversation was.
      const monoRotationReason =
        mono && !pendingSwitch && !editedResend
          ? rotationReason(current)
          : undefined;
      const monoRotation = monoRotationReason
        ? planRotation(
            current.blocks,
            loadMonoRotation(sessionId),
            monoRotationReason,
            Date.now(),
          )
        : undefined;

      // The runtime the chat left was stopped by the send that left it; the
      // handoff waits for that stop, which kills a child that has not ended
      // in time.
      const outgoingStopped = outgoingStops.current.get(sessionId);

      const gen = (turnGen.current.get(sessionId) ?? 0) + 1;
      turnGen.current.set(sessionId, gen);
      const proposalId =
        intent === "orchestrate" ? crypto.randomUUID() : undefined;
      let proposalDraft: OrchestrationProposal | undefined = proposalId
        ? {
            version: 1,
            leadId: sessionId,
            cwd: current.cwd,
            checkoutCwd: initialWorkCwd,
            request: harnessText,
            author: {
              harness: current.harness,
              model: current.model,
              name: resolveModel(current.harness, current.model).name,
            },
            settings: { choices: [], maxWorkers: 2 },
            status: "planning",
            title: "Orchestration plan",
            summary: "",
            tasks: [],
          }
        : undefined;
      const isFirstTurn = current.blocks.length === 0;
      const placeholderTitle =
        canReplaceSessionTitle(
          current.title,
          current.harness,
          harnessLabel(current.harness),
        ) || !!draftBlock;
      const titleSeed =
        isFirstTurn &&
        !current.inboxCard &&
        !current.noteCard &&
        placeholderTitle
          ? titleFromPrompt(
              operatorCommand.matched ? promptText : submittedText,
              current.harness,
              attachments,
            )
          : current.title;
      const visible = displayAttachments(attachments);
      const card =
        options?.secondOpinion ??
        (handoffCard ? handoffTurnCard(handoffCard) : undefined);
      const visibleText = operatorCommand.matched
        ? promptText
        : card?.kind === "handoff"
          ? submittedText
          : card
            ? SECOND_OPINION_TITLE
            : submittedText;
      const cards = {
        ...(rawCommand ? undefined : userTurnCards(noteCard, card)),
        ...(ciContext ? { ciContext } : {}),
        ...(operatorCommand.matched ? { monocode: true } : {}),
        ...(intent === "plan" || intent === "orchestrate" ? { intent } : {}),
        ...(options?.appRequestId
          ? { appRequestId: options.appRequestId }
          : {}),
        resumeFromLimit: options?.resumeFromLimit,
        // The orchestrator writes these turns, not the user; hide them.
        ...(options?.managed || options?.monoSessionCompletion
          ? { internal: true }
          : {}),
        ...(options?.monoSessionCompletion
          ? { monoSessionCompletion: options.monoSessionCompletion }
          : {}),
      };
      const live = isLiveHarness(current.harness);
      const queuedHandoff =
        live && !pendingSwitch ? pendingHandoff(current) : null;

      dismissNoticesForContinuedSession(sessionId);
      const commitSubmittedTurn = () => {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.id !== sessionId) return s;
            const draftRemoved = draftBlock
              ? {
                  ...s,
                  blocks: s.blocks.filter(
                    (block) => block.id !== draftBlock.id,
                  ),
                }
              : s;
            const selected = options?.buildTarget
              ? withPlanBuildTarget(draftRemoved, options.buildTarget)
              : draftRemoved;
            const titled = isFirstTurn ? titleSeed : selected.title;
            let next: Session = {
              ...selected,
              composerSeed: undefined,
              habitTurn,
              providerAccountId,
              ...(autoPick
                ? { accountPick: { chip: autoPick.chip, reason: autoPick.reason } }
                : {}),
              usageLimit: undefined,
              // Slot 6: working on in a chat that handed off makes it live
              // again, so a later limit shows and can hand off once more.
              handedOffTo: undefined,
              ...(selected.handedOffTo
                ? { handedOffEarlier: earlierLinks(selected) }
                : {}),
              worktreePreparing: createDraftWorktree
                ? true
                : selected.worktreePreparing,
              // An explicit "project folder" choice only matters until the first send.
              ...(selected.workspaceMode === "current"
                ? { workspaceMode: undefined }
                : {}),
              inboxCard:
                rawCommand || options?.ciRepair ? s.inboxCard : undefined,
              noteCard:
                rawCommand || options?.ciRepair ? s.noteCard : undefined,
              handoffCard:
                rawCommand || options?.ciRepair ? s.handoffCard : undefined,
            };
            if (editedResend) {
              next = editedResend.replace(next);
            }
            if (approvedPlan && intent === "build") {
              next = {
                ...next,
                blocks: next.blocks.map((block) =>
                  block.id === approvedPlan.id && block.role === "plan"
                    ? {
                        ...block,
                        plan: {
                          ...(block.plan ?? { status: "ready" as const }),
                          status: "building" as const,
                          approvedText: block.text,
                        },
                      }
                    : block,
                ),
              };
            }
            if (!live) {
              return {
                ...next,
                title: titled,
                pendingSwitch: undefined,
                busy: false,
                blocks: [
                  ...next.blocks,
                  ...(queuedMonoMessage?.blockId
                    ? []
                    : [
                        {
                          id: crypto.randomUUID(),
                          role: "user",
                          text: visibleText,
                          ...(visible.length > 0
                            ? { attachments: visible }
                            : {}),
                          ...cards,
                        } as Block,
                      ]),
                  {
                    id: crypto.randomUUID(),
                    role: "system",
                    text: `${next.harness} is not connected yet — install and sign in to that provider, then retry.`,
                    notice: "error",
                  },
                ],
              };
            }
            if (pendingSwitch) {
              const sealed = stopStreaming({
                ...next,
                title: titled,
                pendingSwitch: undefined,
              });
              const prepared = appendPreparingHandoff(
                sealed,
                pendingSwitch.from,
                next.harness,
              );
              return queuedMonoMessage
                ? acknowledgeMonoMessage(prepared, queuedMonoMessage, {
                    mode: "new-turn",
                    text: visibleText,
                    attachments: visible,
                    cards,
                  })
                : appendUser(prepared, visibleText, visible, cards);
            }
            return queuedMonoMessage
              ? acknowledgeMonoMessage(
                  { ...next, title: titled },
                  queuedMonoMessage,
                  {
                    mode: "new-turn",
                    text: visibleText,
                    attachments: visible,
                    cards,
                  },
                )
              : appendUser(
                  { ...next, title: titled },
                  visibleText,
                  visible,
                  cards,
                );
          }),
        );
      };
      if (!options?.resendEdited) {
        flushSync(commitSubmittedTurn);
      }

      const launchTitleGeneration = (workCwd: string) => {
        if (
          !live ||
          !shouldGenerateSessionTitle(
            isFirstTurn,
            placeholderTitle,
            options?.refreshTitle,
          )
        ) {
          return;
        }
        const titleMessage =
          harnessText || attachments.map((file) => file.name).join(", ");
        void generateHarnessTitle(current.harness, {
          sessionId,
          cwd: workCwd,
          message: titleMessage,
          model: current.model,
          providerAccountId,
        })
          .then(async (generated) => {
            if (
              options?.refreshTitle &&
              !isFirstTurn &&
              turnGen.current.get(sessionId) !== gen
            ) {
              return;
            }
            const linkedWorkItem = await resolveLinkedWorkItem(
              titleMessage,
              workCwd,
              generated?.workItem ?? null,
            );
            if (!generated && !linkedWorkItem) return;
            setSessions((prev) =>
              prev.map((s) => {
                if (s.id !== sessionId) return s;
                let next = s;
                if (
                  generated &&
                  (options?.refreshTitle ||
                    canReplaceSessionTitle(s.title, s.harness, titleSeed))
                ) {
                  next = {
                    ...next,
                    title: formatSessionTitle(s.harness, generated.title),
                  };
                }
                if (linkedWorkItem && !next.linkedWorkItem) {
                  next = { ...next, linkedWorkItem };
                }
                return next;
              }),
            );
          })
          .catch(() => undefined);
      };

      if (!live) {
        if (pendingSwitch) {
          void forgetHarnessSession(pendingSwitch.from, sessionId);
        }
        editedResend?.reject();
        options?.onSettled?.({
          status: "failed",
          text: "",
          error: "Harness is not connected",
        });
        return true;
      }
      if (editedResend && canRewindHarnessLastTurn(current.harness)) {
        editedResends.start(sessionId);
        const locked = sessionsRef.current.map((session) =>
          session.id === sessionId ? { ...session, busy: true } : session,
        );
        sessionsRef.current = locked;
        setSessions(locked);
      }

      if (proposalId && proposalDraft) {
        const draft = proposalDraft;
        setSessions((prev) =>
          prev.map((session) =>
            session.id === sessionId
              ? {
                  ...session,
                  blocks: [...session.blocks, proposalBlock(proposalId, draft)],
                }
              : session,
          ),
        );
      }

      let controlOutcome: ControlOutcome = {
        status: "failed",
        text: "",
        error: "Turn did not complete",
      };
      let controlText = "";
      let proposalText = "";
      let nativeProposalText = "";
      let completedProposal: OrchestrationProposal | undefined;
      void (async () => {
        let workCwd = initialWorkCwd;
        let draftTree: Awaited<ReturnType<typeof createWorktree>> | undefined;
        const broughtBack = remoteProjectFor(current.cwd)
          ? null
          : await bringBackWorktree(current, () =>
              stopHarnessSession(current.harness, sessionId),
            ).catch((error: unknown) => {
              // The turn then fails on the missing folder and offers another.
              report(error, "slot3.bringBackWorktree");
              return null;
            });
        if (turnGen.current.get(sessionId) !== gen) return;
        if (broughtBack) {
          keepSavedBranch(current, broughtBack);
          enqueueHarnessEvent(sessionId, {
            type: "status",
            text: `This chat’s folder had been deleted. Brought it back from ${broughtBack}. Changes that were never committed are not in it.`,
          });
          flushHarnessEvents();
        }
        // An automatic worktree needs a branch to merge back into; on a
        // detached HEAD the composer shows the project folder, so stay there.
        const autoTarget =
          createDraftWorktree && current.workspaceMode === undefined
            ? await mergeTargetFor(current.cwd, current.worktreeBase).catch(
                () => undefined,
              )
            : undefined;
        const skipAuto =
          createDraftWorktree &&
          current.workspaceMode === undefined &&
          !autoTarget;
        if (skipAuto) {
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? {
                    ...session,
                    workspaceMode: "current",
                    worktreeBase: undefined,
                    worktreePreparing: undefined,
                  }
                : session,
            ),
          );
        }
        if (createDraftWorktree && !skipAuto) {
          try {
            draftTree = await createWorktree(
              current.cwd,
              temporaryWorktreeBranchName(),
              current.worktreeBase || "HEAD",
              false,
            );
          } catch (error) {
            const reason =
              error instanceof Error ? error.message : String(error);
            // A worktree the user picked by hand must not quietly become the
            // shared project folder: stop, nothing has run yet.
            if (current.workspaceMode === "worktree") {
              throw new Error(
                `Couldn’t create the worktree (${reason}). Nothing ran. Pick “Current checkout” to work in the project folder.`,
              );
            }
            // Automatic worktree: no git, no commit yet, or git refused, so
            // run in the project folder and say so.
            setSessions((prev) =>
              prev.map((session) =>
                session.id === sessionId
                  ? {
                      ...session,
                      workspaceMode: "current",
                      worktreeBase: undefined,
                      worktreePreparing: undefined,
                    }
                  : session,
              ),
            );
            enqueueHarnessEvent(sessionId, {
              type: "status",
              text: `No worktree for this chat (${reason}). Working in the project folder.`,
            });
            flushHarnessEvents();
          }
        }
        if (draftTree) {
          const tree = draftTree;
          workCwd = tree.path;
          const mergeTarget = autoTarget ?? await mergeTargetFor(
            current.cwd,
            current.worktreeBase,
          ).catch((error: unknown) => {
            report(error, "slot3.mergeTarget");
            return undefined;
          });
          workspacePins.current.set(sessionId, currentWorkspace(current.cwd));
          if (proposalDraft)
            proposalDraft = { ...proposalDraft, checkoutCwd: tree.path };
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? {
                    ...session,
                    worktreeCwd: tree.path,
                    branch: tree.branch ?? undefined,
                    workspaceMode: undefined,
                    worktreeBase: undefined,
                    worktreePreparing: undefined,
                    ...(mergeTarget ? { mergeTarget } : {}),
                  }
                : session,
            ),
          );
          notifyReviewChanged(sessionId);

          void generateHarnessBranchName(
            pickTextHarness(current.harness, current.cwd),
            workCwd,
            harnessText || attachments.map((file) => file.name).join(", "),
            current.harness === "opencode" ? current.model : projectTextModel(current.harness, current.cwd),
          )
            .then(async (fragment) => {
              const branch = fragment ? namedWorktreeBranch(fragment) : null;
              if (!branch) return;
              const renamed = await renameWorktreeBranch(
                current.cwd,
                tree.path,
                branch,
              );
              setSessions((prev) =>
                prev.map((session) =>
                  session.id === sessionId &&
                  pathKey(sessionWorkCwd(session)) === pathKey(tree.path)
                    ? { ...session, branch: renamed.branch ?? undefined }
                    : session,
                ),
              );
            })
            .catch(() => undefined);
        }
        launchTitleGeneration(workCwd);
        if (turnGen.current.get(sessionId) !== gen) return;
        if (proposalDraft && proposalId) {
          const settings = await discoverOrchestrationSettings();
          if (turnGen.current.get(sessionId) !== gen) return;
          proposalDraft = { ...proposalDraft, settings };
          const discovering = proposalDraft;
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? withOrchestrationProposal(session, proposalId, discovering)
                : session,
            ),
          );
        }
        let wrap = handoffCard
          ? {
              from: handoffCard.from,
              to: current.harness,
              text: handoffCard.brief,
            }
          : queuedHandoff;
        // The agent the chat left must be down, and forgotten when a Stop cut
        // its handoff short, before anything of this turn reaches an agent:
        // both run under the chat's id. A Stop pressed meanwhile ends the turn
        // here (the chain's end reports it).
        if (outgoingStopped) {
          await outgoingStopped;
          if (turnGen.current.get(sessionId) !== gen) return;
        }
        if (pendingSwitch) {
          let agentText = "";
          if (
            (!delegation?.clientOnly || CLIENT_HARNESSES.includes(pendingSwitch.from)) &&
            shouldAskOutgoingAgent(current) &&
            isLiveHarness(pendingSwitch.from)
          ) {
            try {
              agentText = await requestOutgoingHandoff({
                harness: pendingSwitch.from,
                sessionId,
                cwd: workCwd,
                model: pendingSwitch.fromModel,
                modelSettings: pendingSwitch.fromSettings,
                providerAccountId: pendingSwitch.fromProviderAccountId,
                userRequest: text,
              });
            } catch {
              agentText = "";
            }
          }
          if (turnGen.current.get(sessionId) !== gen) return;
          const latest = sessionsRef.current.find((s) => s.id === sessionId);
          const brief = chooseHandoffBrief(agentText, latest ?? current, text);
          await forgetHarnessSession(pendingSwitch.from, sessionId);
          if (turnGen.current.get(sessionId) !== gen) return;
          wrap = { from: pendingSwitch.from, to: current.harness, text: brief };
        }

        const revealHandoff = (brief: string) => {
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId || !isPreparingHandoff(s)) return s;
              return { ...completeHandoff(s, brief), busy: true };
            }),
          );
        };

        const planEventKey = planTurnKey(gen);
        let nativePlanSeen = false;
        let providerFailureSeen = false;
        const routePlanEvent = (event: HarnessEvent): HarnessEvent | null => {
          if (event.type === "session.error") providerFailureSeen = true;
          if (event.type === "context" && event.used) {
            noteHtmlPreviewContext(sessionId, event.used);
          }
          if (proposalDraft) {
            if (event.type === "message.delta") {
              proposalText = (proposalText + event.text).slice(-200_000);
              return null;
            }
            if (event.type === "message.completed") {
              proposalText += "\n";
              return null;
            }
            if (event.type === "plan") {
              nativeProposalText = event.append
                ? nativeProposalText + event.text
                : event.text;
              return null;
            }
          }
          if (intent !== "plan") return event;
          if (event.type === "plan") {
            nativePlanSeen = true;
            return {
              ...event,
              key: planEventKey,
            };
          }
          return event;
        };

        const pendingEditedEvents: HarnessEvent[] = [];
        const applyTurnEvent = (event: HarnessEvent) => {
          orchestrator.observe(sessionId, event);
          if (options?.onSettled && event.type === "message.delta")
            controlText = (controlText + event.text).slice(-20_000);
          if (options?.onSettled && event.type === "message.completed")
            controlText += "\n";
          if (event.type === "session.error")
            controlOutcome.error = event.message;
          if (
            wrap &&
            (event.type === "session.started" ||
              event.type === "session.providerBound")
          ) {
            revealHandoff(wrap.text);
          }
          nudgeOpenEditors(event, workCwd);
          if (!orchestrator.forSession(sessionId))
            trackSessionEdits(sessionId, workCwd, event);
          linkOpenedPrRef.current(sessionId, event);
          const routed = routePlanEvent(event);
          if (routed) enqueueTurnEvent(current, routed);
          // A proposal repair sends again from this turn's own snapshot.
          if (
            proposalDraft &&
            current.harness === "codex" &&
            event.type === "session.configChanged"
          )
            current = applyHarnessEvent(current, event);
        };
        const routeTurnEvent = (event: HarnessEvent) => {
          if (turnGen.current.get(sessionId) !== gen) {
            // A stopped turn's result still spent tokens/money: count it in the
            // session totals, though its transcript has moved on.
            if (event.type === "turn.metrics" && countsTowardTotals(event))
              countLateTurnCost(sessionId, event);
            return;
          }
          options?.runtimeTurn?.event(event);
          if (editedResend && !editedResend.isAccepted()) {
            pendingEditedEvents.push(event);
            return;
          }
          applyTurnEvent(event);
        };
        const acceptEditedResend = () => {
          if (!editedResend || editedResend.isAccepted()) return;
          flushSync(commitSubmittedTurn);
          editedResend.markAccepted();
          for (const event of pendingEditedEvents) applyTurnEvent(event);
          pendingEditedEvents.length = 0;
        };
        const recoverEditedResend = () => {
          if (!editedResend || editedResend.isAccepted()) return;
          pendingEditedEvents.length = 0;
          const previous = sessionsRef.current.find(
            (session) => session.id === sessionId,
          );
          const recovered = previous
            ? editedResend.recoverAfterFailure(previous)
            : undefined;
          flushSync(() => {
            setSessions((prev) =>
              prev.map((session) =>
                session.id === sessionId && recovered ? recovered : session,
              ),
            );
          });
        };

        const checkpointTurnId =
          !current.inboxAsk && !orchestrator.forSession(sessionId)
            ? await beginSessionTurn(
                sessionId,
                workCwd,
                sessionEditPaths(current.blocks),
              )
            : undefined;
        if (checkpointTurnId) {
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? withCheckpointTurnId(session, checkpointTurnId)
                : session,
            ),
          );
        }
        if (turnGen.current.get(sessionId) !== gen) {
          if (checkpointTurnId) {
            await finishSessionTurn(sessionId, workCwd, {
              turnId: checkpointTurnId,
            });
          }
          return;
        }
        let buildSucceeded = false;
        // A send that fails may never reach the agent: its rewind and undo
        // notes go out again with the next message.
        let sentRewindNotes: PendingRewindNote[] = [];
        const keepRewindNotesOfFailedSend = () => {
          const sent = sentRewindNotes;
          sentRewindNotes = [];
          if (sent.length) {
            setSessions((prev) => prev.map((entry) => entry.id === sessionId
              ? { ...entry, pendingRewindNotes: keepRewindNotes(entry, sent) }
              : entry));
          }
        };
        try {
          const prepared = await prepareAttachments(attachments);
          if (turnGen.current.get(sessionId) !== gen) {
            return;
          }
          // A native command owns its arguments. Keep notes for a chat prompt.
          const source = rawCommand ? undefined : sessionState.session(sessionId);
          const withPendingNotes = (text: string) => source ? takeRewindNotes(source, text) : text;
          const prompt =
            intent === "build" && approvedPlan
              ? withPendingNotes(buildPlanPrompt(approvedPlan.text))
              : await preparePrompt(withPendingNotes(harnessText), {
                  harness: current.harness,
                  sessionId,
                  cwd: workCwd,
                });
          const turnPrompt = proposalDraft
            ? options?.orchestrationRetry?.response
              ? orchestrationRepairPrompt({
                  ...proposalDraft,
                  request: prompt,
                  error: options.orchestrationRetry.error,
                  response: options.orchestrationRetry.response,
                })
              : orchestrationPlanningPrompt(
                  prompt,
                  proposalDraft.settings,
                  proposalDraft.checkoutCwd ?? proposalDraft.cwd,
                )
            : intent === "plan" && !rawCommand
              ? planTurnPrompt(prompt)
              : prompt;
          const earlier = queuedHandoff
            ? userMessagesAfterHandoff(current)
            : [];
          const latestMode = () =>
            sessionsRef.current.find((chat) => chat.id === sessionId)?.runtimeMode;
          if (editedResend && canRewindHarnessLastTurn(current.harness)) {
            try {
              await rewindHarnessLastTurn({
                harness: current.harness,
                sessionId,
                canStart: () => turnGen.current.get(sessionId) === gen,
                cwd: workCwd,
                model: current.model,
                modelSettings: current.modelSettings,
                providerAccountId,
                runtimeMode: current.runtimeMode,
                ephemeral: current.ephemeral === true,
                codexStore: monoStore ? "mono" : undefined,
                controlsAgents:
                  operatorAccess ||
                  orchestrator.run(sessionId)?.status === "active",
                ...(editedProviderTurnId
                  ? { providerTurnId: editedProviderTurnId }
                  : {}),
                onEvent: (event) => {
                  if (turnGen.current.get(sessionId) !== gen) return;
                  enqueueHarnessEvent(sessionId, event);
                },
              }, latestMode);
            } catch (error) {
              flushHarnessEvents();
              editedResend.reject();
              throw error;
            }
            editedResend.markProviderRewound();
            // The rewind may take the turn that carried the rules with it.
            forgetHtmlPreviewRules(sessionId);
            flushHarnessEvents();
            if (turnGen.current.get(sessionId) !== gen) {
              const latest = sessionsRef.current.find(
                (session) => session.id === sessionId,
              );
              if (
                !latest ||
                (!latest.busy &&
                  latest.providerSessionId === current.providerSessionId)
              ) {
                await forgetHarnessSession(current.harness, sessionId);
                if (latest) {
                  setSessions((prev) =>
                    prev.map((session) =>
                      session.id === sessionId &&
                      session.providerSessionId === current.providerSessionId
                        ? { ...session, providerSessionId: undefined }
                        : session,
                    ),
                  );
                }
              }
              recoverEditedResend();
              return;
            }
          }
          let habitAppCli: string | undefined;
          const sendTurn = (text: string, turnAttachments = prepared) => {
            // A repair is a second send in this turn: the child works again.
            options?.runtimeTurn?.providerEnded?.(false);
            return sendHarnessTurn({
              harness: current.harness,
              sessionId,
              cwd: workCwd,
              model: current.model,
              modelSettings: current.modelSettings,
              providerAccountId,
              runtimeMode: current.runtimeMode,
              ephemeral: current.ephemeral === true,
              codexStore: monoStore ? "mono" : undefined,
              intent: intent === "orchestrate" ? "plan" : intent,
              // A /operator user turn enables app access for this thread;
              // orchestration leads retain their separate control access.
              controlsAgents:
                !outsider &&
                (operatorAccess ||
                  orchestrator.run(sessionId)?.status === "active"),
              appAccess: operatorAccess || defaultSessionAppAccess,
              habitAppCli,
              text,
              attachments: turnAttachments,
              onHeldBack: keepRewindNotesOfFailedSend,
              ...(editedResend ? { onAccepted: acceptEditedResend } : {}),
              // A runtime turn ends on the provider's own end-of-turn frame,
              // never on the interrupt reply: the runtime kills a child that
              // says it stopped but keeps running.
              // Its end-of-turn frame tells the runtime that only this
              // function's bookkeeping (checkpoints) is left, so a Stop never
              // kills a child that has already finished.
              ...(options?.runtimeTurn
                ? { onTurnResult: () => options.runtimeTurn?.providerEnded?.() }
                : {}),
              onEvent: routeTurnEvent,
            }, latestMode);
          };
          let sendText = orchestrator.prompt(
            sessionId,
            inboxAskPrompt(
              rawCommand ? undefined : current.inboxAsk,
              wrap && !rawCommand
                ? wrapHandoffPrompt(
                    wrap.text,
                    wrap.from,
                    turnPrompt.trim() || CONTINUE_PROMPT,
                    earlier,
                  )
                : turnPrompt,
            ),
          );
          if (monoRotation) {
            if (current.harness === "codex" && current.providerSessionId) {
              await migrateMonoCodexSession({
                sessionId,
                threadId: current.providerSessionId,
                cwd: workCwd,
                providerAccountId,
              });
            }
            await forgetHarnessSession(current.harness, sessionId);
            const fresh = (session: Session) =>
              session.id === sessionId
                ? {
                    ...session,
                    providerSessionId: undefined,
                    context: undefined,
                  }
                : session;
            current = fresh(current);
            sessionsRef.current = sessionsRef.current.map(fresh);
            setSessions((prev) => prev.map(fresh));
            saveMonoRotation(sessionId, monoRotation.rotation);
          }
          // The agent's soul and memory live in its folder. A native session
          // is handed them once, and memory again only when it changes.
          const monoRecord = mono ? monoForSession(sessionId) : undefined;
          const agentLook = monoRecord ? monoLook(monoRecord) : undefined;
          const agentFiles = monoRecord
            ? await loadMonoFiles(monoRecord.id).catch(() => undefined)
            : undefined;
          // Who it is counts as part of its soul: a rename or a change to its
          // projects is handed over too, and so is a change to the fixed rules.
          const handedFiles = agentFiles &&
            agentLook && {
              ...agentFiles,
              soulHash: `${agentFiles.soulHash}:${agentLook.name}:${agentLook.projects
                .map((project) => project.path)
                .join("|")}:${MONO_PROMPT_VERSION}`,
            };
          const agentPlan = handedFiles
            ? planAgentContext(
                sessionId,
                current.providerSessionId,
                handedFiles,
              )
            : undefined;
          const handAgent = agentPlan ? agentPlan.soul : monoFirstTurn;
          // What the app adds to the user's message rather than them.
          const appContext: string[] = [];
          if (monoRotation) {
            appContext.push(monoRotation.brief(sessionId));
          }
          // Habit posts land in the chat outside any turn, so the Mono's
          // session has not seen them; the next message carries them once.
          const habitPosts = mono ? unseenHabitPosts(current.blocks) : [];
          if (habitPosts.length) {
            appContext.push(habitPostsContext(habitPosts));
          }
          if (broughtBack && !rawCommand) {
            appContext.push(
              `<restored_folder>\nThis chat's working folder had been deleted outside the app. Clupiler recreated it from the branch ${broughtBack}. Edits that were never committed, and ignored files such as node_modules, are not in it. Check the files before relying on earlier work.\n</restored_folder>`,
            );
          }
          // Slot 6b: handbacks from sessions this one started, since the
          // user last wrote, go out once with the next message.
          const handbacks: HandbackMeta[] = [];
          for (let i = current.blocks.length - 1; i >= 0; i--) {
            const block = current.blocks[i];
            if (block.role === "user" && (block.sentAt == null || block.startedAt != null) && !block.draft && !block.internal) break;
            if (block.handback) handbacks.unshift(block.handback);
          }
          if (handbacks.length) {
            appContext.push(
              `<handbacks>\nSessions you started finished a turn since the user's last message. The user has seen these cards.\n${handbacks
                .map((raw) => {
                  const clean = (text: string) => text.replace(/[<>]/g, " ");
                  return {
                    ...raw,
                    title: clean(raw.title),
                    branch: raw.branch && clean(raw.branch),
                    checkDetail: raw.checkDetail && clean(raw.checkDetail),
                    changed: raw.changed && clean(raw.changed),
                    risks: raw.risks && clean(raw.risks),
                  };
                })
                .map(
                  (h) =>
                    `- ${h.title} (session ${h.workerId}${h.branch ? `, branch ${h.branch}` : ""}): turn ${h.outcome}, check ${h.check}${h.checkDetail ? ` (${h.checkDetail})` : ""}${h.changed ? `. ${h.changed}` : ""}${h.risks ? ` Risks: ${h.risks}` : ""}`,
                )
                .join("\n")}\n</handbacks>`,
            );
          }
          if (
            agentFiles &&
            agentLook &&
            agentPlan &&
            (agentPlan.soul || agentPlan.memory)
          ) {
            appContext.push(monoContext(agentLook, agentFiles, agentPlan));
          }
          const operatorClient =
            !!operatorPolicyRef.current &&
            operatorWorkspaceClient(operatorPolicyRef.current, current.cwd, current.worktreeCwd);
          if (!outsider && (operatorCommand.matched || handAgent)) {
            const cli = `${shellPath(await invoke<string>("app_cli_path"))} app`;
            if (isHabitRun(sessionId) && current.runtimeMode === "supervised") {
              habitAppCli = cli;
              appContext.push(`For app reads use the exact command \`${cli} ACTION --json '{"field":"value"}'\` with single quotes around the JSON. Run each command separately.`);
            }
            appContext.push(
              operatorNote({
                cli,
                reason: handAgent || isHabitRun(sessionId) ? "mono" : "command",
                client: operatorClient,
              }),
            );
            if (operatorCommand.runpod) appContext.push(operatorClient ? RUNPOD_CLIENT_NOTE : RUNPOD_NOTE);
          } else if (
            (defaultSessionAppAccess || operatorAccess) &&
            sessionFirstTurn &&
            !rawCommand
          ) {
            const exePath = await invoke<string>("app_cli_path").catch(
              (error: unknown) => {
                console.warn("App CLI path is unavailable", error);
                return null;
              },
            );
            if (exePath) {
              appContext.push(
                operatorNote({
                  cli: `${shellPath(exePath)} app`,
                  reason: mono ? "mono" : "default",
                  client: operatorClient,
                }),
              );
            }
          }
          // Every agent, with or without app access, learns what an HTML page
          // needs to load in the preview. A handoff starts a fresh context, and
          // an edited message rewinds the turn that may have carried the rules.
          if (wrap || monoRotation || editedResend) {
            forgetHtmlPreviewRules(sessionId);
          }
          const tellHtmlRules =
            !rawCommand &&
            !current.ephemeral &&
            !current.inboxAsk &&
            needsHtmlPreviewRules(
              sessionId,
              current.harness,
              current.providerSessionId,
            );
          const htmlRulesEpoch = htmlPreviewRulesEpoch(sessionId);
          if (tellHtmlRules) {
            appContext.push(HTML_PREVIEW_RULES);
          }
          // Last, so it is the freshest thing the model reads. A proposal is
          // parsed as a whole and its line is never read.
          if (!rawCommand && !proposalDraft) {
            const note = effortNote(current, {
              text: options?.ciRepair?.prompt ?? promptText,
              hasAttachments: attachments.length > 0,
              sentOn: !finishesInTurn(sessionId, options),
            });
            if (note) {
              appContext.push(note);
            }
          }
          // A Mono reads who it is ahead of the message, so it never takes it
          // for something the user pasted. A command must stay first.
          if (mono && !rawCommand) sendText = monoTurn(sendText, appContext);
          else if (appContext.length)
            sendText += `\n\n${appContext.join("\n\n")}`;
          if (turnGen.current.get(sessionId) !== gen) {
            recoverEditedResend();
            return;
          }
          // Stop during prompt preparation leaves the notes for the next turn.
          if (source?.codeRewind || source?.pendingRewindNotes) {
            sentRewindNotes = pendingRewindNotes(source);
            setSessions((prev) => prev.map((entry) => entry.id === sessionId &&
              entry.pendingRewindNotes === source.pendingRewindNotes && (!entry.codeRewind || entry.codeRewind === source.codeRewind)
              ? { ...entry, codeRewind: undefined, pendingRewindNotes: undefined }
              : entry));
          }
          await sendTurn(sendText);
          if (turnGen.current.get(sessionId) !== gen) {
            recoverEditedResend();
            return;
          }
          if (tellHtmlRules && !providerFailureSeen) {
            markHtmlPreviewRulesSent(
              sessionId,
              current.harness,
              sessionsRef.current.find((session) => session.id === sessionId)
                ?.providerSessionId ?? current.providerSessionId,
              htmlRulesEpoch,
            );
          }
          if (agentFiles) {
            recordAgentContext(
              sessionId,
              sessionsRef.current.find((session) => session.id === sessionId)
                ?.providerSessionId ?? current.providerSessionId,
              handedFiles ?? agentFiles,
            );
          }
          acceptEditedResend();
          if (proposalDraft && !providerFailureSeen) {
            // Slot 8b: tasks labelled with a role get their worker from the table.
            // A policy that cannot be read must not unlock outside models in a
            // client project: role-only tasks then fail instead of picking.
            const rolePolicy = await loadOperatorPolicy({ fresh: true }).catch(
              () => null,
            );
            if (rolePolicy)
              await loadRoleCatalogs(rolePolicy, proposalDraft.cwd).catch(() => undefined);
            const pickRole: RolePicker = rolePolicy
              ? windowRolePicker(
                  rolePolicy,
                  proposalDraft.cwd,
                  await windowProjectClient(rolePolicy, proposalDraft.cwd, proposalDraft.checkoutCwd),
                )
              : () => ({ error: "Could not read the operator policy; pick a model for this task" });
            completedProposal = await completeOrRepairOrchestrationProposal(
              proposalDraft,
              nativeProposalText || proposalText,
              async (repairPrompt) => {
                proposalText = "";
                nativeProposalText = "";
                await sendTurn(repairPrompt, []);
                if (providerFailureSeen)
                  throw new Error(
                    controlOutcome.error ??
                      "The lead could not repair the proposal.",
                  );
                return nativeProposalText || proposalText;
              },
              () =>
                turnGen.current.get(sessionId) === gen &&
                !isProviderFailureText(nativeProposalText || proposalText),
              pickRole,
            );
            // Confirmation checks the lead against the model that wrote the proposal.
            if (
              current.harness === "codex" &&
              completedProposal.author.model !== current.model
            ) {
              completedProposal.author = {
                harness: current.harness,
                model: current.model,
                name:
                  findModel(current.model)?.name ?? nativeModelId(current.model),
              };
            }
          }
          if (turnGen.current.get(sessionId) !== gen) return;
          if (wrap) {
            // Settle the ref too: the flush in `finally` rebuilds sessions from
            // it, and a stale ref would drop the consumed flag and resend the
            // recap with every later turn.
            sessionsRef.current = sessionsRef.current.map((s) => {
              if (s.id !== sessionId) return s;
              const ready = isPreparingHandoff(s)
                ? completeHandoff(s, wrap.text)
                : s;
              // A command owns its arguments; deliver the recap with the next chat prompt.
              return rawCommand ? ready : consumeHandoff(ready);
            });
            setSessions(sessionsRef.current);
          }
          buildSucceeded = true;
        } catch (error: unknown) {
          recoverEditedResend();
          if (turnGen.current.get(sessionId) !== gen) return;
          keepRewindNotesOfFailedSend();
          if (wrap) revealHandoff(wrap.text);
          const message =
            error instanceof Error
              ? error.message
              : String(error) || `${current.harness} adapter failed`;
          controlOutcome.error = message;
          if (!providerFailureSeen) {
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message,
            });
          }
          providerFailureSeen = true;
        } finally {
          // A failed provider can leave its process writing after the event
          // stream ends. Stop it before recording the final workspace state.
          if (providerFailureSeen && turnGen.current.get(sessionId) === gen) {
            await stopHarnessSession(current.harness, sessionId).catch(
              () => undefined,
            );
          }
          if (checkpointTurnId) {
            await finishSessionTurn(sessionId, workCwd, {
              turnId: checkpointTurnId,
            });
          }
          if (turnGen.current.get(sessionId) !== gen) return;
          if (providerFailureSeen || isProviderFailureText(controlText)) {
            keepRewindNotesOfFailedSend();
          }
          flushHarnessEvents();
          controlOutcome = {
            status:
              providerFailureSeen ||
              isProviderFailureText(controlText) ||
              !buildSucceeded
                ? "failed"
                : "completed",
            text: controlText.trim(),
            ...(providerFailureSeen ? { error: controlOutcome.error } : {}),
          };
          await flushSessionCheckpoint(sessionId);
          if (turnGen.current.get(sessionId) !== gen) return;
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId) return s;
              const stopped = stopStreaming(s);
              const providerFailed =
                providerFailureSeen ||
                isProviderFailureText(lastAssistantTextInTurn(stopped));
              const finalized =
                proposalDraft && proposalId
                  ? withOrchestrationProposal(
                      stopped,
                      proposalId,
                      completedProposal && !providerFailed && buildSucceeded
                        ? completedProposal
                        : completeOrchestrationProposal(
                            proposalDraft,
                            nativeProposalText || proposalText,
                            providerFailed || !buildSucceeded
                              ? (controlOutcome.error ??
                                  "The lead could not finish planning.")
                              : undefined,
                          ),
                    )
                  : intent === "plan" && !nativePlanSeen && !providerFailed
                    ? promoteLastAssistantToPlan(stopped, planEventKey)
                    : stopped;
              return approvedPlan && intent === "build"
                ? withPlanStatus(
                    finalized,
                    approvedPlan.id,
                    buildSucceeded && !providerFailed ? "built" : "ready",
                  )
                : finalized;
            }),
          );
          // A worktree removed outside the app fails every turn. Detach the
          // session as an in-app removal would, so it can pick a new checkout.
          const worktreePath = current.worktreeCwd;
          if (providerFailureSeen && worktreePath) {
            void worktreeDeletedExternally(worktreePath)
              .then((deleted) => {
                if (!deleted || switchingWorktrees.current.has(sessionId))
                  return;
                // Through the ref too, or a pending event flush puts it back.
                sessionsRef.current = sessionsRef.current.map((s) =>
                  s.id === sessionId &&
                  !s.busy &&
                  !s.worktreeRemoved &&
                  s.worktreeCwd === worktreePath
                    ? detachSessionWorktree(s, s.cwd, worktreePath)
                    : s,
                );
                setSessions(sessionsRef.current);
              })
              .catch(() => undefined);
          }
          // Settling this turn can start the next queued message immediately.
          const ended = sessionsRef.current.find((s) => s.id === sessionId);
          const sentOn =
            ended &&
            controlOutcome.status === "completed" &&
            takesSendOn(ended) &&
            endedForEffortRaise(ended);
          if (ended?.startedBy && !sentOn)
            postHandbackRef.current(
              ended,
              controlOutcome.status === "failed" ? "failed" : undefined,
            );
          // The banner deduplicates by turn too. Keep the same snapshot.
          window.setTimeout(() => {
            if (!ended || sentOn) return;
            const visible = sessionId === activeSessionIdRef.current;
            // A habit's hidden run speaks through its Mono's chat instead.
            if (!isHabitRun(sessionId) && controlOutcome.status !== "failed")
              void announceSessionFinished(ended, visible);
            if (ended.lead)
              void checkLeadNudgeRef.current(sessionId).catch(console.error);
          }, 0);
          notifyReviewChanged(sessionId);
          notifyGitChanged({ cwd: workCwd });
          nudgeWorkspace(workCwd);
          nudgeWatchedFiles();
          window.setTimeout(() => nudgeWatchedFiles(), 150);
        }
      })()
        .catch((error: unknown) => {
          controlOutcome = {
            status: "failed",
            text: controlText,
            error: error instanceof Error ? error.message : String(error),
          };
          if (turnGen.current.get(sessionId) === gen) {
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message: controlOutcome.error!,
            });
            flushHarnessEvents();
            setSessions((prev) =>
              prev.map((session) => {
                if (session.id !== sessionId) return session;
                const stopped = {
                  ...stopStreaming(session),
                  worktreePreparing: undefined,
                };
                return proposalId && proposalDraft
                  ? withOrchestrationProposal(
                      stopped,
                      proposalId,
                      completeOrchestrationProposal(
                        proposalDraft,
                        "",
                        controlOutcome.error,
                      ),
                    )
                  : stopped;
              }),
            );
            const ended = sessionsRef.current.find((s) => s.id === sessionId);
            if (ended?.startedBy) postHandbackRef.current(ended, "failed");
          }
        })
        .finally(() => {
          editedResend?.reject();
          if (editedResend) editedResends.finish(sessionId);
          options?.onSettled?.(
            turnGen.current.get(sessionId) !== gen
              ? { status: "cancelled", text: controlText }
              : controlOutcome,
          );
        });
      const releaseLimitHolds = () => {
        const moved = moveHolds.current.has(sessionId);
        const chat = sessionsRef.current.find((s) => s.id === sessionId);
        // A handoff to the other account dropped the runtime and left its
        // queue on the chat, paused (`takeOverMovedQueue`). A new runtime
        // takes the queue over, so it alone sends it. It takes it as the
        // window left it: a follow-up queued during the continue goes on, a
        // row being edited or held for another chat waits.
        const runtime =
          runtimeFor(sessionId) ??
          (moved && chat?.queuedMessages?.length && runtimeEligible(chat)
            ? adoptWindowQueue(chat, runtimeHooks, !mergingBack.current.has(sessionId))
            : undefined);
        moveHolds.current.delete(sessionId);
        runtime?.dispatch({ type: "queue.release", owner: "failure" });
        if (moved) runtime?.dispatch({ type: "queue.release", owner: "stop" });
      };
      // A continue may have waited for an outstanding steer. Release only
      // once it starts, so it runs first and a new failure holds the queue again.
      if (options?.resumeFromLimit || monoLeavesLimit) releaseLimitHolds();
      return true;
    },
    [
      keepSavedBranch,
      sessionState,
      applyProjectLocationChange,
      countLateTurnCost,
      dismissNoticesForContinuedSession,
      enqueueHarnessEvent,
      enqueueTurnEvent,
      flushHarnessEvents,
    ],
  );
  submitAfterProjectSyncRef.current = submitSession;

  // Slot 3: code rewind and merge back. Dismissing the bar keeps the notes.
  const onRewindCode = useCallback(
    async (sessionId: string, blockId: string): Promise<void> => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      if (!session) throw new Error("This chat is gone.");
      if (session.busy) throw new Error("Stop the running turn first.");
      const block = session.blocks.find((entry) => entry.id === blockId);
      const turnId = block?.checkpointTurnId;
      const messageNumber = userMessageNumber(session.blocks, blockId);
      if (!turnId || messageNumber === undefined) {
        throw new Error("No snapshot was taken before this message.");
      }
      const ownWorktree =
        !!session.worktreeCwd && !!session.branch?.startsWith("mc/");
      let result;
      try {
        result = await rewindSessionCode(
          sessionId,
          sessionWorkCwd(session),
          turnId,
          ownWorktree,
        );
      } catch (error) {
        throw nameRewindBlockers(error, (id) => {
          const other = sessionsRef.current.find((entry) => entry.id === id);
          return other && sessionDisplayTitle(other.title, other.harness);
        });
      }
      setSessions((prev) =>
        prev.map((entry) =>
          entry.id === sessionId
            ? {
                ...entry,
                ...afterRewind(entry, {
                  undoId: result.undoId,
                  messageNumber,
                  files: result.files.length,
                }),
              }
            : entry,
        ),
      );
      notifyGitChanged();
    },
    [],
  );

  const onUndoRewind = useCallback(
    async (sessionId: string, undoId?: string): Promise<void> => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      const id = undoId ?? session?.codeRewind?.undoId;
      if (!session || !id) return;
      if (session.busy) throw new Error("Stop the running turn first.");
      const cwd = sessionWorkCwd(session);
      const turnId = rewindTurnId(sessionId, cwd, id);
      const block =
        turnId &&
        session.blocks.find(
          (entry) => entry.role === "user" && entry.checkpointTurnId === turnId,
        );
      const messageNumber = block
        ? userMessageNumber(session.blocks, block.id)
        : session.codeRewind?.undoId === id
          ? session.codeRewind.messageNumber
          : undefined;
      try {
        await undoRewind(sessionId, cwd, id);
      } catch (error) {
        const refusal = nameRewindBlockers(error, (id) => {
          const other = sessionsRef.current.find((entry) => entry.id === id);
          return other && sessionDisplayTitle(other.title, other.harness);
        });
        // The agent hears about a refused undo too, with its next message.
        setSessions((prev) =>
          prev.map((entry) =>
            entry.id === sessionId
              ? {
                  ...entry,
                  ...afterUndoRefused(entry, id, messageNumber, refusal.message),
                }
              : entry,
          ),
        );
        throw refusal;
      }
      setSessions((prev) =>
        prev.map((entry) =>
          entry.id === sessionId
            ? { ...entry, ...afterUndo(entry, id, messageNumber) }
            : entry,
        ),
      );
      notifyGitChanged();
    },
    [],
  );

  const onDismissRewind = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((entry) =>
        entry.id === sessionId
          ? {
              ...entry,
              codeRewind: undefined,
              pendingRewindNotes: pendingRewindNotes(entry),
            }
          : entry,
      ),
    );
  }, []);

  const getChatsToAsk = useCallback(
    // The menu is synchronous. Until an owner sends its copy we cannot
    // offer that chat as idle.
    (chatIds: string[]) => chatsToAsk(chatIds, sessionsRef.current.flatMap((session) => {
      if (!viewsChat(session.id)) {
        return session;
      }
      const copy = viewedChatState(session.id) as Session | undefined;
      return copy?.id === session.id ? copy : [];
    })),
    [],
  );

  const mergeBackNow = useCallback(
    async (
      sessionId: string,
      session: Session,
      worktreeCwd: string,
      mergeTarget: string,
      tidy?: boolean,
    ): Promise<MergeResult> => {
      // This chat's own provider process still runs in the worktree; stop it
      // so the merge can remove the folder. The next message starts it again
      // in the project folder.
      const hadRuntime = !!runtimeFor(sessionId);
      await disposeRuntime(sessionId, false);
      // The dropped runtime can no longer clear its own send marker, and one
      // left behind would read as a turn the window still runs. A send the
      // window made itself clears its own.
      if (hadRuntime) {
        updateSessionState(sessionsRef, setSessions, (prev) =>
          prev.map((entry) =>
            entry.id === sessionId && entry.sendingQueuedMessageId !== undefined
              ? { ...entry, sendingQueuedMessageId: undefined }
              : entry,
          ),
        );
      }
      await Promise.all(
        sessionChildHarnesses(session).map((harness) =>
          stopHarnessSession(harness, sessionId).catch(() => undefined),
        ),
      );
      const merge = tidy ? mergeForTidy : mergeWorktreeBack;
      const result = await merge(
        session.cwd,
        worktreeCwd,
        mergeTarget,
        sessionDisplayTitle(session.title, session.harness),
        sessionId,
      );
      if (result.status === "blocked" && result.reason) {
        const ids = blockingChatIds(result.reason);
        return {
          ...result,
          askChats: ids.length ? getChatsToAsk(ids) : undefined,
          reason: nameBlockingChats(result.reason, (id) => {
            const other = sessionsRef.current.find((entry) => entry.id === id);
            return other && sessionDisplayTitle(other.title, other.harness);
          }),
        };
      }
      if (result.status === "merged" || result.status === "nothing") {
        // The merge row unmounts with the worktree, so say it in the chat.
        const branch = session.branch ?? "the branch";
        const done =
          result.status === "merged"
            ? `Merged ${branch} into ${mergeTarget}.`
            : `Nothing to merge from ${branch}.`;
        enqueueHarnessEvent(sessionId, {
          type: "status",
          text: result.removed
            ? `${done} Worktree removed; this chat now works in the project folder.`
            : `${done} The worktree was kept: ${result.reason ?? "it could not be removed"}.`,
        });
        flushHarnessEvents();
      }
      if (result.removed) {
        const target = mergeTarget;
        setSessions((prev) =>
          prev.map((entry) =>
            entry.id === sessionId
              ? {
                  ...entry,
                  worktreeCwd: undefined,
                  branch: target,
                  workspaceMode: "current",
                  mergeTarget: undefined,
                  codeRewind: undefined,
                }
              : entry,
          ),
        );
      }
      return result;
    },
    [enqueueHarnessEvent, flushHarnessEvents, getChatsToAsk],
  );

  const onMergeBack = useCallback(
    async (
      sessionId: string,
      options?: { waitForTurn?: boolean; tidy?: boolean },
    ): Promise<MergeResult> => {
      const findSession = () =>
        sessionsRef.current.find((entry) => entry.id === sessionId);
      // The button offers to merge once the turn ends, so wait for it here
      // and re-read the chat afterwards: the turn may have moved it. Queued
      // follow-ups that will run count as part of the work, so a turn that
      // starts straight after this one is waited for too rather than cut off.
      if (options?.waitForTurn) {
        await waitUntilIdle(() => {
          const entry = findSession();
          if (!entry) return undefined;
          return (
            Boolean(entry.busy) ||
            (entry.queueStatus === "active" &&
              Boolean(entry.queuedMessages?.length))
          );
        });
      }
      const session = findSession();
      if (!session?.worktreeCwd || !session.mergeTarget) {
        throw new Error("This chat has no worktree to merge.");
      }
      if (session.busy) throw new Error("Wait for the turn to end first.");
      await flushSessionCheckpoint(sessionId);
      // Until the merge is over nothing starts from this chat's queue: a
      // follow-up would run in the folder being merged.
      mergingBack.current.add(sessionId);
      try {
        return await mergeBackNow(
          sessionId,
          session,
          session.worktreeCwd,
          session.mergeTarget,
          options?.tidy,
        );
      } finally {
        mergingBack.current.delete(sessionId);
        // A runtime a queue button made meanwhile was not released, and the
        // drain skipped this chat: both go on now. A queue that was held
        // before the merge (a restart waiting for Continue) stays held.
        if (session.queueStatus === "active") {
          runtimeFor(sessionId)?.dispatch({ type: "queue.release", owner: "quit" });
        }
        setQueueDispatchVersion((value) => value + 1);
      }
    },
    [mergeBackNow],
  );

  const onAskAgentToFixMerge = useCallback(
    (sessionId: string, conflicts: string[]) => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      const target = session?.mergeTarget ?? "the target branch";
      submitSession(
        sessionId,
        `Merging this branch into ${target} hit conflicts in: ${conflicts.join(", ")}. ` +
          `Merge ${target} into this branch, resolve the conflicts, run the tests, and commit.`,
      );
    },
    [submitSession],
  );
  const pendingCommitAsks = useRef(new Set<string>());
  const onAskChatsToCommit = useCallback(
    (action: "merge" | "rewind", chatIds: string[]) => {
      // A blocking chat may have closed or started a new turn since the refusal.
      const prompt = commitRequest(action);
      return askEachOnce(
        getChatsToAsk(chatIds),
        pendingCommitAsks.current,
        // An open pane answers before its owner does. Only count a send the
        // owner took, even when the pane is open here.
        (id) => viewsChat(id)
          ? relayToOwner(id, "onCommitRequest", [action]).then((taken) => taken === true)
          : submitSession(id, prompt),
      );
    },
    [getChatsToAsk, submitSession],
  );
  const submitSessionRef = useRef(submitSession);
  submitSessionRef.current = submitSession;
  prWatchSubmitRef.current = submitSession;
  const submitUserMessage = useCallback<Submit>((...args) => {
    const result = submitSessionRef.current(...args);
    // Remote sends have their own acceptance receipt from the host.
    if (!args[3]?.continuation && !elsewhereActions(args[0])) onMessageAcceptance(result);
    return result;
  }, []);
  // Interactive callers use the immediate result to clear their composer. The
  // queued-launch receiver uses submitSession to await the actual acceptance.
  const onSubmit = useCallback(
    (...args: Parameters<Submit>): boolean => {
      // Reject before async preparation can make the composer clear its draft.
      if (workspaceNavigation.isSwitching(args[0])) return false;
      const result = submitUserMessage(...args);
      if (typeof result === "boolean") return result;
      // Deferred errors have already been displayed by submitAfterProjectSync.
      void result.catch(() => undefined);
      return true;
    },
    [submitUserMessage],
  );

  const {
    postHandbackRef,
    markLeadHandoffRef,
    checkLeadNudgeRef,
    writeHolds,
    deliverHandback,
  } = useHandbacks({
    sessionsRef,
    setSessions,
    persistSession,
    loadedSessionCache,
    openingSessionIds,
    invalidateLoadedSession,
    submitSessionRef,
  });
  const { decideMonoBlockRef, appendToMono, decideMonoBlock } = useMonoWrites({
    sessionsRef,
    setSessions,
    persistSession,
  });

  useMonoHabits({
    clientToday,
    sessions: () => sessionsRef.current,
    // A habit's report goes into the Mono's chat, and its approvals are
    // answered there: the window that runs that chat runs its habits. Here
    // the habit stays due.
    open: async (id) => {
      if (viewsChat(id) || (await runsInAnotherWindow(id))) return undefined;
      const open = await ensureOpenSession(id);
      return open && !viewsChat(id) ? open : undefined;
    },
    add: (session) => {
      sessionsRef.current = [...sessionsRef.current, session];
      setSessions(sessionsRef.current);
    },
    run: (id, prompt) =>
      new Promise((resolve) => {
        void submitWithSettlement({
          submit: (onSettled) => submitSession(id, prompt, [], { onSettled }),
          onSettled: resolve,
          rejectionMessage: "The habit's run could not start.",
        });
      }),
    remove: async (id) => {
      const open = await stopSessionForRemoval(id);
      if (open)
        await Promise.all(
          sessionChildHarnesses(open).map((harness) =>
            forgetHarnessSession(harness, id),
          ),
        );
      await deleteSession(id, []);
      removeRunSource(id);
      sessionsRef.current = sessionsRef.current.filter(
        (session) => session.id !== id,
      );
      setSessions(sessionsRef.current);
    },
    post: (monoId, habit, text, name, artifacts, launches) =>
      appendToMono(
        monoId,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text,
          monoHabit: { id: habit.id, name: habit.name, at: Date.now() },
          ...(artifacts?.length ? { artifactCards: artifacts } : {}),
          ...(launches?.length ? { monoSpawnedSessions: launches } : {}),
        },
        (posted) => {
          monoReplies.noteReply(monoId);
          void announceSessionFinished(
            { ...posted, title: name },
            monoId === activeSessionIdRef.current,
          );
        },
      ),
    // The chat shows it like any approval, and the usual approval banner
    // fires for the Mono; the answer is routed back in onApproval.
    askApproval: (monoId, habit, runId, block) => {
      if (viewsChat(monoId)) {
        return;
      }
      const blockId = crypto.randomUUID();
      const requestId = relayApproval({
        monoId,
        runId,
        requestId: block.approval!.requestId,
        blockId,
      });
      appendToMono(monoId, {
        id: blockId,
        role: "approval",
        text: block.text,
        ...(block.tool ? { tool: block.tool } : {}),
        approval: { requestId },
        monoHabit: { id: habit.id, name: habit.name, at: Date.now() },
      });
    },
    endApprovals: (runId) => {
      for (const relay of dropRelays(runId))
        decideMonoBlock(relay.monoId, relay.blockId, "cancelled");
    },
  }, monosEnabled && startersReady);

  const automationSessionReservations = useRef(new Set<string>());
  const automationRecoveryRef = useRef<Promise<void> | null>(null);
  const automationRecoveryCutoffRef = useRef(Date.now());

  const launchAutomation = useCallback(
    async (
      automation: Automation,
      run: AutomationRun,
      reveal = false,
      prompt = run.prompt ?? automation.prompt,
      sourceWorkItem?: LinkedWorkItem,
    ) => {
      let reservationId: string | undefined;
      let releaseAfterSettle = false;
      const releaseReservation = () => {
        if (!reservationId) return;
        automationSessionReservations.current.delete(reservationId);
        reservationId = undefined;
      };
      try {
        const eventRun = run.trigger === "event";
        const linkedWorkItem =
          sourceWorkItem ?? linkedWorkItemFromAutomationEvent(run);
        let session =
          automation.reuseSession && automation.lastSessionId
            ? sessionsRef.current.find(
                (entry) =>
                  entry.id === automation.lastSessionId &&
                  !viewsChat(entry.id) &&
                  entry.harness === automation.harness &&
                  !entry.busy &&
                  !entry.worktreeRemoved &&
                  !automationSessionReservations.current.has(entry.id) &&
                  (automation.workspaceMode === "current"
                    ? entry.workspaceMode !== "worktree" &&
                      !entry.worktreeCwd &&
                      pathKey(entry.cwd) === pathKey(automation.cwd)
                    : automation.workspaceMode === "existing"
                      ? pathKey(sessionWorkCwd(entry)) ===
                        pathKey(automation.worktreeCwd ?? "")
                      : false),
              )
            : undefined;

        if (!session) {
          session = {
            ...newSession(
              automation.harness,
              automation.cwd,
              automation.model,
              automation.runtimeMode,
              automation.modelSettings,
            ),
            title: eventRun
              ? harnessLabel(automation.harness)
              : formatSessionTitle(automation.harness, automation.name),
            automationId: automation.id,
            ...(linkedWorkItem ? { linkedWorkItem } : {}),
            ...(automation.workspaceMode === "worktree"
              ? { workspaceMode: "worktree" as const, worktreeBase: "HEAD" }
              : automation.workspaceMode === "existing" &&
                  automation.worktreeCwd
                ? { worktreeCwd: automation.worktreeCwd }
                : {}),
          };
          const nextSessions = [...sessionsRef.current, session];
          sessionsRef.current = nextSessions;
          setSessions(nextSessions);
          const tab = newTab(session.id);
          appendTab(tab, automation.cwd);
          if (reveal) {
            setActiveTabId(tab.id);
            setComposerFocused(false);
          }
        } else {
          const stamped = {
            ...session,
            automationId: automation.id,
            model: automation.model,
            modelSettings: automation.modelSettings ?? {},
            runtimeMode: automation.runtimeMode,
            ...(linkedWorkItem ? { linkedWorkItem } : {}),
          };
          session = stamped;
          const nextSessions = sessionsRef.current.map((entry) =>
            entry.id === stamped.id ? stamped : entry,
          );
          sessionsRef.current = nextSessions;
          setSessions(nextSessions);
          if (reveal) {
            focusOpenSession(session.id);
          }
        }

        reservationId = session.id;
        automationSessionReservations.current.add(session.id);

        if (automation.sessionFolderId && looksLikeProject(automation.cwd)) {
          saveSessionFolders(
            automation.cwd,
            placeSessionInFolder(
              loadSessionFolders(automation.cwd),
              session.id,
              { kind: "existing", folderId: automation.sessionFolderId },
            ),
          );
        }

        if (reveal) {
          setSearchViewOpen(false);
          setInboxViewOpen(false);
          setNotesViewOpen(false);
          setAutomationsViewOpen(false);
          setLearnViewOpen(false);
          setPlayViewOpen(false);
          setSidebarTab("sessions", session.cwd);
        }

        await updateAutomationRun(run.id, "running", {
          sessionId: session.id,
        });
        // From here the settlement callback owns reservation cleanup, including
        // a rejected submission that never starts an agent turn.
        releaseAfterSettle = true;
        await submitWithSettlement({
          submit: (onSettled) =>
            submitSession(session.id, prompt, [], {
              refreshTitle: eventRun,
              onSettled,
            }),
          rejectionMessage:
            "The selected agent session could not start this run.",
          onSettled: (outcome) => {
            const status =
              outcome.status === "completed"
                ? "succeeded"
                : outcome.status === "cancelled"
                  ? "cancelled"
                  : "failed";
            void saveAutomationRunResult(
              run.id,
              status,
              {
                sessionId: session.id,
                ...(outcome.error ? { error: outcome.error } : {}),
              },
              {
                show: (text) => {
                  console.warn(text);
                  enqueueHarnessEvent(session.id, { type: "status", text });
                  flushHarnessEvents();
                },
              },
            ).finally(releaseReservation);
          },
        });
      } catch (reason: unknown) {
        await saveAutomationRunResult(
          run.id,
          "failed",
          { error: reason instanceof Error ? reason.message : String(reason) },
          {
            show: (text) => {
              console.warn(text);
              if (!reservationId) return;
              enqueueHarnessEvent(reservationId, { type: "status", text });
              flushHarnessEvents();
            },
          },
        );
        throw reason;
      } finally {
        if (!releaseAfterSettle) releaseReservation();
      }
    },
    [appendTab, focusOpenSession, submitSession],
  );

  const { queueMonoSessionCompletionRef, monoCompletionBatches } = useMonoReports({
    sessions,
    sessionsRef,
    setSessions,
    removingSessionIds,
    ensureOpenSession,
    unreadOpens,
    runtimeHooks,
    turnGen,
  });

  const launchQuickSession = useCallback(
    (
      launch: QuickLaunch,
      deliveryId: string,
      placement?: AppSessionPlacement,
      onSettled?: (outcome: ControlOutcome) => void,
      openTab?: boolean,
    ) =>
      acceptQuickLaunch(
        launch,
        deliveryId,
        {
          getSessions: () => sessionsRef.current,
          updateSessions: (update) => {
            sessionsRef.current = update(sessionsRef.current);
            // Compose with submission's queued transcript updates.
            setSessions(update);
          },
          appendTab,
          placeSession: (sessionId, target, cwd) => {
            const anchor = sessionsRef.current.find(
              (session) => session.id === target.besideSessionId,
            );
            const tab = tabsRef.current.find((entry) =>
              leafIds(entry.layout).includes(target.besideSessionId),
            );
            if (!anchor || !sameProjectPath(anchor.cwd, cwd) || !tab)
              throw new Error(
                "The target session must be open in this project",
              );
            const nextTabs = tabsRef.current.map((entry) =>
              entry.id === tab.id
                ? {
                    ...entry,
                    layout: splitPane(
                      entry.layout,
                      target.besideSessionId,
                      target.direction,
                      sessionId,
                    ),
                    focusedId: launch.reveal ? sessionId : entry.focusedId,
                    diffFocused: launch.reveal ? false : entry.diffFocused,
                  }
                : entry,
            );
            tabsRef.current = nextTabs;
            setTabs(nextTabs);
            return tab.id;
          },
          setProjectCwd,
          setRecents,
          revealTab: (id, cwd) => {
            setActiveTabId(id);
            setComposerFocused(false);
            setSearchViewOpen(false);
            setInboxViewOpen(false);
            setNotesViewOpen(false);
            setAutomationsViewOpen(false);
            setLearnViewOpen(false);
            setPlayViewOpen(false);
            setSidebarTab("sessions", cwd);
          },
          submit: (id, text, attachments, options) =>
            onSettled
              ? submitWithSettlement({
                  submit: (settle) =>
                    submitSession(id, text, attachments, {
                      ...options,
                      appRequestId: deliveryId,
                      onSettled: settle,
                    }),
                  onSettled,
                  rejectionMessage: "The monitored session could not start.",
                })
              : submitSession(id, text, attachments, options),
          saveDraft: (id, prompt, attachments, requestId) =>
            flushSync(() => onSaveDraft(id, prompt, attachments, requestId)),
        },
        placement,
        openTab,
      ),
    [appendTab, submitSession, onSaveDraft],
  );
  useQuickComposerLaunches(async (launch, id) => {
    await launchQuickSession(launch, id);
    if (!launch.draft) onMessageAcceptance(true);
  });
  const launchQuickSessionRef = useRef(launchQuickSession);
  launchQuickSessionRef.current = launchQuickSession;
  useRunpodSetupChat(
    useCallback(() => {
      const isCurrent = workspaceNavigation.cancel();
      const rail = projectRailItems(recents, localFolderFor(projectCwd));
      void (async () => {
        const { cwd, harness, model, ...account } = await chooseRunpodSetupAgent({
          projectCwd: localFolderFor(projectCwd),
          projects: rail.map((project) => project.path),
        }, {
          loadOperatorPolicy,
          windowProjectClient,
          loadRoleCatalogs,
          windowPickForRole,
          defaultSessionChoice,
          supportsProviderAccounts,
          autoAccountPick,
          selectedProviderAccountId,
          homeDir,
        });
        if (!isCurrent()) return;
        openChatDraft({
          ...newSession(harness, cwd, model, "full-access"),
          ...account,
          composerSeed: RUNPOD_SEED,
        });
      })().catch((error: unknown) => {
        if (!isCurrent()) return;
        report(error, "runpod.setup-chat");
        void message(String(error), { title: "Could not start Runpod setup", kind: "error" });
      });
    }, [openChatDraft, projectCwd, recents, workspaceNavigation.cancel]),
  );
  // Slot 13: Start picked on project home or a chat's Ready card opens each
  // item as a background tab, exactly as sessions.start would have.
  useEffect(() => {
    setReadyStarter(async (item) => {
      const id = readySessionId(item);
      const leadId = item.launch.sessionPatch?.startedBy;
      const lead = leadId
        ? sessionsRef.current.find((s) => s.id === leadId) ?? (await readSession(leadId))
        : undefined;
      const launch = await checkedReadyLaunch(item, lead?.cwd);
      const existing = sessionsRef.current.find((s) => s.id === id);
      if (
        existing &&
        (existing.cwd !== launch.cwd ||
          (launch.worktreeCwd && existing.worktreeCwd !== launch.worktreeCwd) ||
          existing.harness !== launch.harness ||
          existing.runtimeMode !== launch.runtimeMode)
      )
        throw new Error("The existing session no longer matches this launch.");
      // Acceptance is idempotent per delivery ID, so a retry after a
      // rejected submission submits again instead of skipping.
      // A start a Mono parked reports back to it, as sessions.start would.
      const monoId =
        item.notifyMonoId && isMonoSession(item.notifyMonoId)
          ? item.notifyMonoId
          : undefined;
      let onSettled:
        | (((outcome: ControlOutcome) => void) & {
            accept: () => void;
            discard: () => void;
          })
        | undefined;
      if (monoId) {
        const settle = monoCompletionBatches.current!.watch(
          { monoId, turn: turnGen.current.get(monoId) ?? 0 },
          id,
          id,
          { awaitAcceptance: true },
        );
        onSettled = Object.assign(
          (outcome: ControlOutcome) =>
            settle(
              monoSessionCompletionResult({
                requestId: id,
                sessionId: id,
                project: item.launch.cwd,
                prompt: item.launch.prompt,
                outcome,
                session: sessionsRef.current.find(
                  (session) => session.id === id,
                ),
              }),
            ),
          { accept: settle.accept, discard: settle.discard },
        );
      }
      try {
        await launchQuickSessionRef.current(
          launch,
          id,
          undefined,
          onSettled,
          true,
        );
        onSettled?.accept();
      } catch (error) {
        onSettled?.discard();
        throw error;
      }
      markReadyStarted(item.id, id, Date.now());
      if (item.launch.sessionPatch?.startedBy)
        markLeadHandoffRef.current(item.launch.sessionPatch.startedBy);
      return id;
    });
    return () => setReadyStarter(null);
  }, []);
  // Slot 6: keep plans and usage of every account warm, so Auto picks at once.
  useEffect(() => {
    let stopped = false;
    let stopHealth: (() => void) | undefined;
    const refresh = async (force: boolean) => {
      await primeAccountCandidates(undefined, force).catch(() => {});
      if (stopped) return;
      // Starting the loop also runs its first check.
      if (!stopHealth) stopHealth = startHealthLoop();
      else await recheckHealth().catch(() => {});
    };
    void refresh(false);
    const stopTimer = powerTimer(() => void refresh(true), 5 * 60_000, "poll");
    return () => {
      stopped = true;
      stopTimer();
      stopHealth?.();
    };
  }, []);
  const saveDraftRef = useRef(onSaveDraft);
  saveDraftRef.current = onSaveDraft;
  const ensureOpenSessionRef = useRef(ensureOpenSession);
  ensureOpenSessionRef.current = ensureOpenSession;

  useMobileWorkspace({
    sessions,
    command: useMobileCommands({
      sessionsRef,
      setSessions,
      submitUserMessage,
      onRenameHistorySession,
      ensureOpenSessionRef,
      onRemoveHistorySession,
      openMonoChat,
      mobileUsagePending,
      mobileUsageActions,
      onModelChange,
      onModelSettingsChange,
      onRuntimeModeChange,
      late: () => ({ onStop, onQuestionInteraction, onQuestionReply }),
    }),
  });

  const appReceipts = useRef(
    new Map<string, { signature: string; promise: Promise<unknown> }>(),
  );

  const ensureAutomationRecovery = useCallback(() => {
    if (!automationRecoveryRef.current) {
      const recovery = (async () => {
        const pending = await recoverAutomationRuns(
          automationRecoveryCutoffRef.current,
        );
        for (const item of pending) {
          await launchAutomation(
            item.automation,
            item.run,
            false,
            item.run.prompt ?? item.automation.prompt,
          ).catch(() => undefined);
        }
      })();
      automationRecoveryRef.current = recovery.catch((error: unknown) => {
        automationRecoveryRef.current = null;
        throw error;
      });
    }
    return automationRecoveryRef.current;
  }, [launchAutomation]);

  useEffect(() => {
    if (!automationsFeatureOn) return;
    let disposed = false;
    let evaluating = false;
    const evaluate = async () => {
      if (disposed || evaluating) return;
      evaluating = true;
      try {
        await ensureAutomationRecovery();
        const due = await claimDueAutomations();
        for (const item of due) {
          if (disposed) break;
          void launchAutomation(item.automation, item.run).catch(
            () => undefined,
          );
        }
      } catch {
        // Scheduling retries on the next tick; individual claimed runs record
        // launch failures in launchAutomation.
      } finally {
        evaluating = false;
      }
    };
    void evaluate();
    const timer = window.setInterval(() => void evaluate(), 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void evaluate();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [automationsFeatureOn, ensureAutomationRecovery, launchAutomation]);

  const onInboxAppeared = useCallback(
    (items: Parameters<typeof claimInboxAutomationRuns>[0]) => {
      if (!automationsFeatureOn) return;
      void ensureAutomationRecovery()
        .then(() => claimInboxAutomationRuns(items))
        .then((due) => {
          for (const item of due) {
            void launchAutomation(
              item.automation,
              item.run,
              false,
              item.prompt,
              item.linkedWorkItem,
            ).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    },
    [automationsFeatureOn, ensureAutomationRecovery, launchAutomation],
  );

  useEffect(() => {
    if (inboxFeatureOn) return;
    setInboxViewOpen(false);
  }, [inboxFeatureOn]);

  useEffect(() => {
    if (automationsFeatureOn) return;
    setAutomationsViewOpen(false);
  }, [automationsFeatureOn]);

  const onUpdatePlan = useCallback(
    (sessionId: string, blockId: string, text: string) => {
      setSessions((prev) =>
        prev.map((session) => {
          if (runsElsewhere(session)) return session;
          if (session.id !== sessionId || session.busy) return session;
          return {
            ...session,
            blocks: session.blocks.map((block) => {
              if (
                block.id !== blockId ||
                block.role !== "plan" ||
                block.plan?.status === "streaming" ||
                block.plan?.status === "building" ||
                block.plan?.status === "built"
              ) {
                return block;
              }
              const originalText = block.plan?.originalText ?? block.text;
              return {
                ...block,
                text,
                plan: {
                  ...(block.plan ?? { status: "ready" as const }),
                  status: "ready" as const,
                  originalText,
                  edited: text !== originalText,
                },
              };
            }),
          };
        }),
      );
    },
    [],
  );

  const onBuildPlan = useCallback(
    (sessionId: string, blockId: string, target?: PlanBuildTarget) => {
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      if (session && runsElsewhere(session)) {
        buildRemotePlan(sessionId, blockId, target);
        return;
      }
      const block = session?.blocks.find((entry) => entry.id === blockId);
      if (
        !session ||
        session.busy ||
        block?.role !== "plan" ||
        !!block.orchestration ||
        !block.text.trim() ||
        block.plan?.status === "streaming" ||
        block.plan?.status === "building" ||
        block.plan?.status === "built"
      ) {
        return;
      }
      if (target && session.modelSettings) {
        saveLastModelSettings(session.modelSettings, "fill");
      }
      onSubmit(sessionId, "Build approved plan", [], {
        intent: "build",
        planBlockId: blockId,
        buildTarget: target,
      });
    },
    [onSubmit],
  );

  const {
    queueRuntime,
    onMoveQueuedMessage,
    onRuntimeQueueRemoved,
    onDeleteQueuedMessage,
    onQueuedMessageEditingChange,
    onEditQueuedMessage,
    onSteerQueuedMessage,
    dispatchWindowQueue,
  } = useChatQueue({
    sessions,
    sessionsRef,
    setSessions,
    sessionState,
    queueDispatchVersion,
    continueRefused,
    mergingBack,
    runtimeHooks,
    runtimeSubmitOptions,
    submitUserMessage,
  });
  const archivePhoneProject = useCallback(
    (path: string) => {
      const files = filesInWorkspaceTabs(filterTabsForProject(tabsRef.current, sessionsRef.current, path));
      for (const dock of projectTerminalsRef.current) {
        if (sameProjectPath(dock.projectPath, path)) files.push(...dock.pane.files);
      }
      return archiveFromPhone(path, [...sessionState.snapshot(), ...windowRuns.values()], onRemoveProject, {
        files, dirtyFiles: dirtyFilesRef.current, reports: fileActivity.current,
      });
    },
    [sessionState, windowRuns, onRemoveProject],
  );
  const updatePhoneSession = useCallback(
    async (id: string, patch: UpdateSessionCommand["patch"], check?: () => void) => {
      const failed = { accepted: false, error: "Could not save the change on the Mac" };
      if ("title" in patch) {
        return await onRenameHistorySession(id, patch.title, check) ? { accepted: true } : failed;
      }
      const session = viewsChat(id) ? await chatAsRun(id, sessionState.session(id)) : sessionState.session(id) ?? await peekSession(id).catch(() => null);
      if (!session || session.id !== id) return failed;
      check?.();
      if ("pinned" in patch) {
        if (!await onPinHistorySession(id, patch.pinned, check)) return failed;
      } else {
        if ([session, windowRuns.get(id)].some(chat => chat && runningOnMac(chat))) {
          return { accepted: false, error: "This chat is still running. Stop it first" };
        }
        const result = await archiveSelected([id], () => onArchiveHistorySession(id, true, { quiet: true, saved: session, check }));
        if (result.kept) return { accepted: false, error: result.reasons[id] };
      }
      // The native flag setters also return success when the record disappeared.
      const rows = await listSessionsByProject(session.cwd).catch(() => []);
      const row = rows.find(item => item.id === id);
      return row && ("pinned" in patch ? !!row.pinned === patch.pinned : row.archived) ? { accepted: true } : failed;
    },
    [sessionState, windowRuns, onRenameHistorySession, onPinHistorySession, onArchiveHistorySession],
  );
  const phoneRail = useMemo(
    () => [...collectRailProjects(recents, localFolderFor(projectCwd), []).values()],
    [recents, projectCwd],
  );
  usePhoneHub(sessionState, history, phoneRail, loadedProjects, !windowTransfer, dispatchWindowQueue, archivePhoneProject,
    updatePhoneSession, onRuntimeQueueRemoved, reportedSessions, runSourceRemoved);

  const { onResumeQueue } = useResumeQueue({ queueRuntime });

  const { onUsageLimitDismiss, onUsageLimitResumeAtReset } = useUsageLimitNotice({ sessionsRef, setSessions });

  const handoffStarting = useRef(new Map<string, Promise<void>>());
  const { onUsageLimitResume, usageLimitSwitching } = useUsageLimit({
    sessionsRef,
    setSessions,
    tabsRef,
    openSessionIds,
    handoffStarting,
    armedResumes,
    recoveredLimits,
    queueRuntime,
    onUsageLimitDismiss,
    onUsageLimitResumeAtReset,
    submitSession,
    mobileUsageActions,
    late: () => ({ autoHandoffTried }),
  });
  const onStopRef = useRef<
    ((sessionId: string, managed?: boolean) => unknown) | null
  >(null);
  const { stopLimitedTurn } = useStopLimitedTurn({
    sessionsRef,
    queuePausedByUser,
    movingChats,
    stoppingToMove,
    onStopRef,
    moveHolds,
  });
  const { holdQueue, releaseQueue } = useQueueHolds({ queueRuntime, sessionsRef, setSessions });
  const {
    autoHandoffTried,
    pendingContinue,
    continueKeys,
    onFreshHandoff,
    freshHandoffControls,
  } = useFreshHandoff({
    sessions,
    sessionsRef,
    setSessions,
    operatorPolicyRef,
    handoffStarting,
    turnGen,
    moveHolds,
    stopLimitedTurn,
    holdQueue,
    releaseQueue,
    queueRuntime,
    onDeleteQueuedMessage,
    launchQuickSessionRef,
    activeSessionIdRef,
    searchViewOpenRef,
    inboxViewOpenRef,
    notesViewOpenRef,
    automationsViewOpenRef,
    learnViewOpenRef,
    playViewOpenRef,
    enqueueHarnessEvent,
    flushHarnessEvents,
    ensureOpenSession,
    setSidebarTab,
    onSelectHistorySession,
  });

  const { onUsageLimitAccountChange } = useUsageLimitEffects({
    sessions,
    sessionsRef,
    setSessions,
    usageLimitSwitching,
    enqueueHarnessEvent,
    flushHarnessEvents,
    queuePausedByUser,
    stopLimitedTurn,
    moveHolds,
    onUsageLimitResume,
    usageLimitAccountChangeRef,
    armedResumes,
    loadingResumes,
    loadedSessionCache,
    ensureOpenSession,
    openingSessionIds,
    recoveredLimits,
    usageResumingRef,
  });

  const openSessionBeside = useCallback(
    (
      sourceId: string,
      session: Session,
      cwd: string,
      focusComposer = false,
    ) => {
      const nextSessions = [...sessionsRef.current, session];
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);

      const tab = tabsRef.current.find((entry) =>
        leafIds(entry.layout).includes(sourceId),
      );
      if (tab) {
        const nextTabs = tabsRef.current.map((entry) =>
          entry.id === tab.id
            ? {
                ...entry,
                layout: splitPane(entry.layout, sourceId, "right", session.id),
                focusedId: session.id,
                diffFocused: false,
              }
            : entry,
        );
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        if (tab.id !== activeTabIdRef.current) setActiveTabId(tab.id);
      } else {
        const nextTab = newTab(session.id);
        appendTab(nextTab, cwd);
        setActiveTabId(nextTab.id);
      }

      setProjectTerminalFocused(false);
      setComposerFocused(focusComposer);
    },
    [appendTab],
  );

  const onSecondOpinion = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sourceId,
      );
      if (!source || source.worktreeRemoved) return;
      const { harness, model, modelSettings } = target;
      const cwd = sessionWorkCwd(source);
      const from = harnessForTurn(source.blocks, turn, source.harness);
      const request = buildSecondOpinionRequest({
        from,
        to: harness,
        turn,
        cwd,
      });
      const session = {
        ...newSession(harness, source.cwd, model, source.runtimeMode),
        worktreeCwd: source.worktreeCwd,
        branch: source.branch,
        modelSettings: mergeModelSettings(
          resolveModel(harness, model),
          modelSettings,
        ),
        title: formatSessionTitle(harness, SECOND_OPINION_TITLE),
      };
      openSessionBeside(sourceId, session, source.cwd);
      onSubmit(session.id, request.prompt, [], request.options);
    },
    [onSubmit, openSessionBeside],
  );
  const updateBtwThread = useCallback(
    (
      sessionId: string,
      userBlockId: string,
      threadId: string,
      update: (thread: BtwThread | undefined) => BtwThread | undefined,
    ): Session | undefined => {
      const previous = sessionsRef.current;
      let updatedSession: Session | undefined;
      const next = previous.map((session) => {
        if (session.id !== sessionId) return session;
        const blockIndex = session.blocks.findIndex(
          (block) => block.id === userBlockId && block.role === "user",
        );
        if (blockIndex < 0) return session;
        const block = session.blocks[blockIndex];
        const current = block.btwThreads?.find(
          (thread) => thread.id === threadId,
        );
        const nextThread = update(current);
        if (!nextThread) return session;
        const nextBlock = current
          ? replaceBtwThread(block, nextThread)
          : {
              ...block,
              btwThreads: [...(block.btwThreads ?? []), nextThread],
            };
        const blocks = session.blocks.slice();
        blocks[blockIndex] = nextBlock;
        updatedSession = { ...session, blocks };
        return updatedSession;
      });
      if (!updatedSession) return undefined;
      sessionsRef.current = next;
      setSessions(next);
      persistSession(updatedSession);
      return updatedSession;
    },
    [persistSession],
  );

  const removeBtwThread = useCallback(
    (
      sessionId: string,
      userBlockId: string,
      threadId: string,
    ): Session | undefined => {
      const previous = sessionsRef.current;
      let updatedSession: Session | undefined;
      const next = previous.map((session) => {
        if (session.id !== sessionId) return session;
        const blockIndex = session.blocks.findIndex(
          (block) => block.id === userBlockId && block.role === "user",
        );
        if (blockIndex < 0) return session;
        const block = session.blocks[blockIndex];
        const threads = block.btwThreads ?? [];
        if (!threads.some((thread) => thread.id === threadId)) return session;
        const nextThreads = threads.filter((thread) => thread.id !== threadId);
        const nextBlock = {
          ...block,
          btwThreads: nextThreads.length > 0 ? nextThreads : undefined,
        };
        const blocks = session.blocks.slice();
        blocks[blockIndex] = nextBlock;
        updatedSession = { ...session, blocks };
        return updatedSession;
      });
      if (!updatedSession) return undefined;
      sessionsRef.current = next;
      setSessions(next);
      persistSession(updatedSession);
      return updatedSession;
    },
    [persistSession],
  );

  const runBtwRequest = useCallback(
    (input: {
      sessionId: string;
      userBlockId: string;
      source: Session;
      thread: BtwThread;
      harness: HarnessId;
    }) => {
      const harness = input.harness;
      if (!supportsBtwHarness(harness)) return;
      const cwd = sessionWorkCwd(input.source);
      const model = nativeModelId(
        input.thread.model ?? input.source.model,
      ).trim();
      if (!cwd || cwd === "~") {
        updateBtwThread(
          input.sessionId,
          input.userBlockId,
          input.thread.id,
          (thread) =>
            thread
              ? {
                  ...thread,
                  status: "error",
                  updatedAt: Date.now(),
                  error:
                    "A project working directory is required for this question.",
                }
              : undefined,
        );
        return;
      }
      if (!model && harness === "codex") {
        updateBtwThread(
          input.sessionId,
          input.userBlockId,
          input.thread.id,
          (thread) =>
            thread
              ? {
                  ...thread,
                  status: "error",
                  updatedAt: Date.now(),
                  error: "The selected Codex model is unavailable.",
                }
              : undefined,
        );
        return;
      }

      const accountError =
        supportsProviderAccounts(harness) && !remoteProjectFor(input.source.cwd)
          ? accountStartError(
              harness,
              input.source.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID,
              input.source.cwd,
            )
          : undefined;
      if (accountError) {
        updateBtwThread(
          input.sessionId,
          input.userBlockId,
          input.thread.id,
          (thread) =>
            thread
              ? {
                  ...thread,
                  status: "error",
                  updatedAt: Date.now(),
                  error: accountError,
                }
              : undefined,
        );
        return;
      }

      let prompt: string;
      try {
        prompt = buildBtwPrompt({
          blocks: input.source.blocks,
          thread: input.thread,
          cwd,
        });
      } catch (error) {
        updateBtwThread(
          input.sessionId,
          input.userBlockId,
          input.thread.id,
          (thread) =>
            thread
              ? {
                  ...thread,
                  status: "error",
                  updatedAt: Date.now(),
                  error:
                    error instanceof Error
                      ? error.message
                      : "The completed turn is no longer available.",
                }
              : undefined,
        );
        return;
      }

      const key = `${input.sessionId}:${input.thread.id}`;
      btwRequestsRef.current.get(key)?.controller.abort();
      const controller = new AbortController();
      btwRequestsRef.current.set(key, {
        sessionId: input.sessionId,
        controller,
      });

      const userMessageId =
        input.thread.messages[input.thread.messages.length - 1]?.id ??
        input.thread.id;
      const responseModel = model || input.source.model;

      void runHarnessTextPrompt({
        harness,
        cwd,
        providerAccountId: input.source.providerAccountId,
        model: model || undefined,
        modelSettings: input.thread.modelSettings ?? input.source.modelSettings,
        ephemeral: false,
        codexStore:
          isMonoSession(input.source.id) || isPastMonoChat(input.source.id)
            ? "mono"
            : undefined,
        threadId: input.thread.providerThreadId,
        onThreadId: (providerThreadId) => {
          if (controller.signal.aborted) return;
          updateBtwThread(
            input.sessionId,
            input.userBlockId,
            input.thread.id,
            (thread) =>
              thread && thread.providerThreadId !== providerThreadId
                ? {
                    ...thread,
                    providerThreadId,
                    updatedAt: Date.now(),
                  }
                : thread,
          );
        },
        onEvent: (event) => {
          if (controller.signal.aborted) return;
          const config =
            harness === "codex" && event.type === "session.configChanged"
              ? event
              : undefined;
          updateBtwThread(
            input.sessionId,
            input.userBlockId,
            input.thread.id,
            (thread) =>
              thread?.status === "running"
                ? {
                    ...thread,
                    ...(config?.model && thread.model === input.thread.model
                      ? {
                          model: config.model,
                          modelSettings: {
                            ...thread.modelSettings,
                            ...withoutStaleEffort(
                              config,
                              input.thread.modelSettings,
                              thread.modelSettings,
                            ).modelSettings,
                          },
                        }
                      : {}),
                    updatedAt: Date.now(),
                    pendingBlocks: applyBtwHarnessEvent(
                      thread.pendingBlocks ?? [],
                      event,
                      harness,
                      responseModel,
                      userMessageId,
                    ),
                  }
                : undefined,
          );
        },
        intent: "plan",
        prompt,
        signal: controller.signal,
      })
        .then((output) => {
          if (controller.signal.aborted) return;
          const text = output.trim();
          if (!text) {
            throw new Error(
              `${harnessTitle(harness)} returned an empty side answer.`,
            );
          }
          updateBtwThread(
            input.sessionId,
            input.userBlockId,
            input.thread.id,
            (thread) => {
              if (!thread) return undefined;
              const pendingBlocks = thread.pendingBlocks ?? [];
              const blocks =
                pendingBlocks.length > 0
                  ? sealBtwResponseBlocks(
                      pendingBlocks,
                      harness,
                      responseModel,
                      userMessageId,
                    )
                  : undefined;
              return {
                ...thread,
                status: "ready",
                updatedAt: Date.now(),
                pendingBlocks: undefined,
                messages: [
                  ...thread.messages,
                  {
                    id: crypto.randomUUID(),
                    role: "assistant",
                    text,
                    createdAt: Date.now(),
                    ...(blocks?.length ? { blocks } : {}),
                  },
                ],
                error: undefined,
              };
            },
          );
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          const message =
            error instanceof Error
              ? error.message
              : `${harnessTitle(harness)} could not answer this side question.`;
          updateBtwThread(
            input.sessionId,
            input.userBlockId,
            input.thread.id,
            (thread) =>
              thread
                ? {
                    ...thread,
                    status: "error",
                    updatedAt: Date.now(),
                    pendingBlocks: undefined,
                    error: message,
                  }
                : undefined,
          );
        })
        .finally(() => {
          if (btwRequestsRef.current.get(key)?.controller === controller) {
            btwRequestsRef.current.delete(key);
          }
        });
    },
    [updateBtwThread],
  );

  const onBtwSubmit = useCallback(
    (
      sessionId: string,
      turn: Block[],
      threadId: string,
      messageId: string,
      text: string,
      model?: string,
      modelSettings?: Record<string, string>,
    ) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const sourceUserId = turn.find((block) => block.role === "user")?.id;
      const sourceEndBlockId = turn[turn.length - 1]?.id;
      const turnHarness = source
        ? harnessForTurn(source.blocks, turn, source.harness)
        : undefined;
      const turnModel = turn.find((block) => block.role === "user")?.turnModel
        ?.id;
      const sourceBlockEarly = source?.blocks.find(
        (block) => block.id === sourceUserId && block.role === "user",
      );
      const existingEarly = sourceBlockEarly?.btwThreads?.find(
        (thread) => thread.id === threadId,
      );
      const requestHarness = source
        ? supportsBtwHarness(turnHarness)
          ? turnHarness
          : (existingEarly?.harness ??
            btwTurnHarness(source.blocks, turn, source.harness))
        : undefined;
      if (
        !source ||
        !supportsBtwHarness(requestHarness) ||
        source.worktreeRemoved ||
        !sourceUserId ||
        !sourceEndBlockId
      ) {
        return false;
      }
      const sourceBlock = sourceBlockEarly;
      if (!sourceBlock) return false;
      const existing = existingEarly;
      const selectedModel =
        model?.trim() ||
        existing?.model ||
        turnModel ||
        nativeModelId(source.model).trim();
      const selectedModelSettings =
        modelSettings ??
        existing?.modelSettings ??
        preferredModelSettings(
          resolveModel(requestHarness!, selectedModel || source.model),
          source.modelSettings,
        );
      if (existing?.status === "running") return false;
      if (existing && existing.sourceEndBlockId !== sourceEndBlockId) {
        return false;
      }
      const now = Date.now();
      const thread: BtwThread = existing
        ? {
            ...existing,
            harness: existing.harness ?? turnHarness,
            model: selectedModel || undefined,
            modelSettings: selectedModelSettings,
            status: "running",
            updatedAt: now,
            error: undefined,
            pendingBlocks: [],
            messages: [
              ...existing.messages,
              { id: messageId, role: "user", text, createdAt: now },
            ],
          }
        : {
            id: threadId,
            sourceEndBlockId,
            createdAt: now,
            updatedAt: now,
            status: "running",
            pendingBlocks: [],
            harness: requestHarness,
            ...(selectedModel ? { model: selectedModel } : {}),
            modelSettings: selectedModelSettings,
            messages: [{ id: messageId, role: "user", text, createdAt: now }],
          };
      const updated = updateBtwThread(
        sessionId,
        sourceUserId,
        threadId,
        () => thread,
      );
      if (!updated) return false;
      runBtwRequest({
        sessionId,
        userBlockId: sourceUserId,
        source,
        thread,
        harness: thread.harness ?? requestHarness!,
      });
      return true;
    },
    [runBtwRequest, updateBtwThread],
  );

  const onBtwModelChange = useCallback(
    (
      sessionId: string,
      turn: Block[],
      threadId: string,
      model: string,
      modelSettings: Record<string, string>,
    ) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const sourceUserId = turn.find((block) => block.role === "user")?.id;
      const turnHarness = source
        ? harnessForTurn(source.blocks, turn, source.harness)
        : undefined;
      const nextModel = model.trim();
      const sourceBlock = source?.blocks.find(
        (block) => block.id === sourceUserId && block.role === "user",
      );
      const threadHarness = source
        ? (sourceBlock?.btwThreads?.find((thread) => thread.id === threadId)
            ?.harness ??
          btwTurnHarness(source.blocks, turn, source.harness) ??
          turnHarness)
        : undefined;
      if (
        !source ||
        !supportsBtwHarness(threadHarness) ||
        source.worktreeRemoved ||
        !sourceUserId ||
        !nextModel
      ) {
        return;
      }
      updateBtwThread(sessionId, sourceUserId, threadId, (thread) =>
        thread
          ? {
              ...thread,
              model: nextModel,
              modelSettings,
              updatedAt: Date.now(),
            }
          : undefined,
      );
    },
    [updateBtwThread],
  );

  const onBtwDelete = useCallback(
    (sessionId: string, turn: Block[], threadId: string) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const sourceUserId = turn.find((block) => block.role === "user")?.id;
      const turnHarness = source
        ? harnessForTurn(source.blocks, turn, source.harness)
        : undefined;
      const sourceBlock = source?.blocks.find(
        (block) => block.id === sourceUserId && block.role === "user",
      );
      const threadHarness = source
        ? (sourceBlock?.btwThreads?.find((thread) => thread.id === threadId)
            ?.harness ??
          btwTurnHarness(source.blocks, turn, source.harness) ??
          turnHarness)
        : undefined;
      if (
        !source ||
        !supportsBtwHarness(threadHarness) ||
        source.worktreeRemoved ||
        !sourceUserId
      ) {
        return;
      }
      const requestKey = `${sessionId}:${threadId}`;
      btwRequestsRef.current.get(requestKey)?.controller.abort();
      btwRequestsRef.current.delete(requestKey);
      removeBtwThread(sessionId, sourceUserId, threadId);
    },
    [removeBtwThread],
  );

  // Stopping keeps whatever the side answer had streamed, like stopping a
  // main turn, and leaves the thread ready for the next question.
  const onBtwStop = useCallback(
    (sessionId: string, turn: Block[], threadId: string) => {
      const sourceUserId = turn.find((block) => block.role === "user")?.id;
      if (!sourceUserId) return;
      const key = `${sessionId}:${threadId}`;
      btwRequestsRef.current.get(key)?.controller.abort();
      btwRequestsRef.current.delete(key);
      updateBtwThread(sessionId, sourceUserId, threadId, (thread) => {
        if (!thread || thread.status !== "running") return thread;
        const harness = thread.harness;
        const userMessageId =
          thread.messages[thread.messages.length - 1]?.id ?? thread.id;
        const pending = thread.pendingBlocks ?? [];
        const blocks =
          pending.length > 0 && harness
            ? sealBtwResponseBlocks(
                pending,
                harness,
                thread.model ?? "",
                userMessageId,
              )
            : [];
        const text = blocks
          .filter((block) => block.role === "assistant")
          .map((block) => block.text)
          .join("\n\n")
          .trim();
        const now = Date.now();
        return {
          ...thread,
          status: "ready",
          updatedAt: now,
          pendingBlocks: undefined,
          error: undefined,
          messages: blocks.length
            ? [
                ...thread.messages,
                {
                  id: crypto.randomUUID(),
                  role: "assistant",
                  text,
                  createdAt: now,
                  blocks,
                },
              ]
            : thread.messages,
        };
      });
    },
    [updateBtwThread],
  );

  const onBtwRetry = useCallback(
    (sessionId: string, turn: Block[], threadId: string) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const sourceUserId = turn.find((block) => block.role === "user")?.id;
      const turnHarness = source
        ? harnessForTurn(source.blocks, turn, source.harness)
        : undefined;
      const sourceBlock = source?.blocks.find(
        (block) => block.id === sourceUserId && block.role === "user",
      );
      const existing = sourceBlock?.btwThreads?.find(
        (thread) => thread.id === threadId,
      );
      const threadHarness = source
        ? (existing?.harness ??
          btwTurnHarness(source.blocks, turn, source.harness) ??
          turnHarness)
        : undefined;
      if (
        !source ||
        !supportsBtwHarness(threadHarness) ||
        source.worktreeRemoved ||
        !sourceUserId
      ) {
        return;
      }
      if (!sourceBlock || !existing || existing.status !== "error") return;
      const thread: BtwThread = {
        ...existing,
        status: "running",
        updatedAt: Date.now(),
        error: undefined,
        pendingBlocks: [],
      };
      const updated = updateBtwThread(
        sessionId,
        sourceUserId,
        threadId,
        () => thread,
      );
      if (!updated) return;
      runBtwRequest({
        sessionId,
        userBlockId: sourceUserId,
        source: updated,
        thread,
        harness: thread.harness ?? threadHarness!,
      });
    },
    [runBtwRequest, updateBtwThread],
  );

  const onHandoff = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sourceId,
      );
      if (!source || source.worktreeRemoved) return;
      const { harness, model, modelSettings } = target;
      const cwd = sessionWorkCwd(source);
      const from = harnessForTurn(source.blocks, turn, source.harness);
      const sliced = sessionThroughTurn(source, turn);
      const userRequest = turnUserRequest(turn);
      const files = turnEditedFiles(sliced.blocks, cwd);
      const display = sessionDisplayTitle(source.title, source.harness);
      const session = {
        ...newSession(harness, source.cwd, model, source.runtimeMode),
        worktreeCwd: source.worktreeCwd,
        branch: source.branch,
        modelSettings: mergeModelSettings(
          resolveModel(harness, model),
          modelSettings,
        ),
        title: formatSessionTitle(
          harness,
          display === "New session" ? HANDOFF_TITLE : display,
        ),
        handoffCard: buildHandoffComposerCard({
          from,
          to: harness,
          brief: buildDeterministicHandoff(sliced),
          userRequest,
          files,
        }),
      };
      openSessionBeside(sourceId, session, source.cwd, true);
    },
    [openSessionBeside],
  );

  useCutOffTurns({
    sessions,
    sessionsRef,
    adoptedCutOff,
    continueRefused,
    setQueueDispatchVersion,
    workspaceNavigation,
    submitSession,
  });

  const { compactTurn, onCompactContext } = useCompaction({
    sessionsRef,
    setSessions,
    turnGen,
    enqueueHarnessEvent,
    enqueueTurnEvent,
    flushHarnessEvents,
    queueRuntime,
  });

  const { localCancels, cancelLocalTurn } = useLocalTurnCancel({
    sessionsRef,
    setSessions,
    turnGen,
    flushHarnessEvents,
    movingChats,
    postHandbackRef,
    late: () => ({ nudgeWorkspace }),
  });

  // Slot 11a: a reply's Effort line sets the next turn's effort (not saved
  // as the default), and a reply that stopped to ask for more is sent on.
  const { noteStop: noteEffortStop } = useEffortAsks(
    sessions,
    (sessionId, change) => {
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (current && !current.pendingSwitch)
        applyLiveSettings(withEffortChange(current, change));
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? withEffortChange(s, change) : s)),
      );
    },
    (sessionId, text, intent) => {
      const target = sessionsRef.current.find((s) => s.id === sessionId);
      if (target && !takesSendOn(target)) {
        console.info(`[effort] ${sessionId}: managed or remote, not sending on`);
        return;
      }
      onSubmit(sessionId, text, [], { intent, continuation: true });
    },
    (sessionId, message) => {
      const target = sessionsRef.current.find((s) => s.id === sessionId);
      if (!target || !takesSendOn(target)) {
        return;
      }
      const runtime = chatRuntime(sessionId, target);
      if (runtime) {
        runtime.dispatch({ type: "queue.first", message });
        return;
      }
      updateSessionState(sessionsRef, setSessions, (prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? { ...s, queuedMessages: [message, ...(s.queuedMessages ?? [])] }
            : s,
        ),
      );
    },
    (session) => {
      const ending = chatRuntime(session.id, session)?.snapshot().lastEnding;
      return !!ending && ending.status !== "completed";
    },
  );

  const { onStop } = useTurnStop({
    sessionsRef,
    movingChats,
    moveHolds,
    stoppingToMove,
    noteEffortStop,
    cancelLocalTurn,
    onStopRef,
  });
  const sleep = useSleepChatDeps(sessionsRef, engineChatsRef, onStop);

  useEffect(() => {
    if (playDockOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      const focusedBusySessionId = () => {
        if (learnViewOpenRef.current || playViewOpenRef.current) return;
        const agentId = monoViewIdRef.current;
        if (agentId) {
          return sessionsRef.current.find((session) => session.id === agentId)
            ?.busy
            ? agentId
            : undefined;
        }
        return focusedBusyAgentSessionId(
          activeTabIdRef.current,
          tabsRef.current,
          sessionsRef.current,
          projectTerminalFocusedRef.current,
        );
      };
      const target = event.target instanceof Element ? event.target : null;
      const inTerminal = Boolean(target?.closest(".monocode-terminal"));
      const activeTabId = activeTabIdRef.current;
      const sessionId = focusedBusySessionId();
      if (
        !sessionId ||
        !shouldStopFocusedTurnOnEscape(event, {
          inTerminal,
          focusedSessionBusy: true,
        })
      ) {
        return;
      }

      // Other surfaces (drag/reorder included) can claim Escape later in the
      // same keydown dispatch. Defer the destructive stop until every handler
      // has had a chance to preventDefault, then verify focus did not move.
      deferUnhandledEscape(event, () => {
        const stillFocusedSessionId = focusedBusySessionId();
        if (
          activeTabIdRef.current !== activeTabId ||
          stillFocusedSessionId !== sessionId
        ) {
          return;
        }
        onStop(sessionId);
      });
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [onStop, playDockOpen]);

  useContinueElsewhere({
    sessions,
    sessionsRef,
    operatorPolicyRef,
    pendingContinue,
    continueKeys,
    holdQueue,
    releaseQueue,
    localCancels,
    enqueueHarnessEvent,
    flushHarnessEvents,
    onFreshHandoff,
    onStop,
  });

  const { onApproval, onQuestionReply } = useChatAnswers({ sessionsRef, decideMonoBlockRef });

  const { runtimeRestoreChecked } = useRestoreCutOffTurns({
    sessions,
    sessionsRef,
    setSessions,
    runtimeHooks,
  });

  const { releaseMovedRuntime } = useReleaseMovedRuntime({
    sessions,
    sessionsRef,
    setSessions,
    setQueueDispatchVersion,
    moveHolds,
    outgoingStops,
    leaveOutgoingRuntime,
  });

  useTurnHooks({
    sessionsRef,
    setSessions,
    runtimeHooksRef,
    runtimeSubmitOptions,
    runtimeFailedRequest,
    turnsToFinish,
    runtimeStartAccepted,
    runtimeSyncSendId,
    outgoingStops,
    moveHolds,
    movingChats,
    postHandbackRef,
    activeSessionIdRef,
    compactTurn,
    submitSession,
    userTurnCards,
    flushHarnessEvents,
    cancelLocalTurn,
    releaseMovedRuntime,
    applyLiveSettings,
    enqueueHarnessEvent,
    late: () => ({
      nudgeWorkspace,
      nudgeOpenEditors,
      trackSessionEdits,
      linkOpenedPr: (sessionId, event) =>
        linkOpenedPrRef.current(sessionId, event),
    }),
  });

  const { onQuestionInteraction } = useQuestionInteraction({ sessionsRef });

  const onOpenApprovalSession = useCallback(
    (sessionId: string) => {
      const engineChat = engineChatsRef.current.find((chat) => chat.id === sessionId);
      if (engineChat && !sessionsRef.current.some((session) => session.id === sessionId)) {
        setSettingsOpen(false);
        onSelectRemoteSession(engineChat.project, sessionId);
        return;
      }
      const parentId =
        sessionsRef.current.find((session) => session.id === sessionId)
          ?.orchestrationLeadId ?? orchestrator.forSession(sessionId)?.leadId;
      if (parentId && parentId !== sessionId) {
        setInspectedWorkerId(sessionId);
        if (!focusOpenSession(parentId)) void onSelectHistorySession(parentId);
      } else if (!focusOpenSession(sessionId)) {
        void onSelectHistorySession(sessionId);
      }
    },
    [focusOpenSession, onSelectHistorySession, onSelectRemoteSession],
  );

  useEffect(() => {
    setSessions((prev) => attachOrchestrationWorkers(prev, orchestrationRuns));
  }, [orchestrationRuns]);

  useEffect(() => {
    const next = consolidateOrchestrationTabs(
      tabs,
      activeTabId,
      orchestrationRuns,
    );
    if (next.tabs !== tabs) setTabs(next.tabs);
    if (next.activeTabId !== activeTabId) setActiveTabId(next.activeTabId);
  }, [tabs, activeTabId, orchestrationRuns]);

  useLayoutEffect(() => {
    orchestrator.bind({
      session: (id) => sessionsRef.current.find((session) => session.id === id),
      sessions: () => sessionsRef.current,
      choices: () =>
        everyHarness().filter(isHarnessAvailable).map((harness) => ({
          harness,
          models: modelsFor(harness).map(({ id, name }) => ({ id, name })),
        })),
      // Slot 8b: Settings → Models and roles, read fresh for each pick.
      modelRoles: async (run, review) => {
        const policy = await loadOperatorPolicy({ fresh: true });
        const cwd = orchestrationProjectCwd(run);
        await loadRoleCatalogs(policy, cwd).catch(() => undefined);
        return windowModelRoles(policy, cwd, await windowProjectClient(policy, cwd, orchestrationCheckoutCwd(run)), review);
      },
      // Read the file fresh, like Rust: a broken policy fails verify, not skips it.
      verifyCommand: async (run) =>
        operatorVerifyCommand(
          await loadOperatorPolicy({ fresh: true }),
          orchestrationProjectCwd(run),
          (path) => invoke<string>("operator_path_canonical", { path }),
        ),
      // Rust reads the command from the policy file; the window never sends one.
      runVerify: (run, task, _command, signal) =>
        runOperatorVerify(
          orchestrationProjectCwd(run),
          task.workspace?.checkoutCwd ?? orchestrationCheckoutCwd(run),
          crypto.randomUUID(),
          signal,
        ),
      // The worker's recorded checkpoint is what integration applies, so the
      // reviewer sees exactly that change, in a shared checkout too.
      taskDiff: async (run, task) => {
        const cwd =
          task.workspace?.checkoutCwd ?? orchestrationCheckoutCwd(run);
        await flushSessionCheckpoint(task.sessionId);
        const { files } = await sessionCheckpointStatus(task.sessionId, cwd);
        // Budget by the patch the reviewer reads, not the two full files.
        let diff = "";
        for (const file of files) {
          if (diff.length >= TASK_PATCH_LIMIT) break;
          const change = await sessionCheckpointFileDiff(
            task.sessionId,
            cwd,
            file.relative,
          );
          diff += formatTaskPatch([change], TASK_PATCH_LIMIT - diff.length);
        }
        return { diff, files: files.map((file) => file.relative) };
      },
      runReview: (run, task, reviewer, prompt, signal) =>
        runHarnessTextPrompt({
          harness: reviewer.harness,
          providerAccountId: supportsAccountProfiles(reviewer.harness)
            ? autoAccountPick(reviewer.harness, "review", [], orchestrationProjectCwd(run))?.id
            : undefined,
          cwd: task.workspace?.checkoutCwd ?? orchestrationCheckoutCwd(run),
          model: nativeModelId(reviewer.model),
          prompt,
          intent: "plan",
          ephemeral: true,
          signal,
          timeoutMs: 10 * 60_000,
        }),
      createWorker: async (run, task) => {
        const projectCwd = orchestrationProjectCwd(run);
        const leadCheckoutCwd = orchestrationCheckoutCwd(run);
        const lead = sessionsRef.current.find(
          (session) => session.id === run.leadId,
        );
        if (!lead) throw new Error("Lead session is unavailable");
        const workspace =
          task.workspacePolicy === "shared"
            ? workspaceIdentity(projectCwd, leadCheckoutCwd)
            : task.workspace
              ? await listWorktrees(leadCheckoutCwd).then((listed) => {
                  const tree = listed.worktrees.find(
                    (entry) =>
                      pathKey(entry.path) ===
                      pathKey(task.workspace!.checkoutCwd),
                  );
                  if (!tree)
                    throw new Error(
                      "This worker's retained worktree is missing. Its saved changes cannot be retried automatically.",
                    );
                  return workspaceIdentity(
                    projectCwd,
                    tree.path,
                    tree.branch ?? task.workspace!.branch,
                  );
                })
              : await createOrchestrationWorktree(
                  leadCheckoutCwd,
                  orchestrationWorktreeBranchName(task.id),
                ).then((tree) =>
                  workspaceIdentity(
                    projectCwd,
                    tree.path,
                    tree.branch ?? undefined,
                  ),
                );
        const checkoutCwd = workspace.checkoutCwd;
        const scratchDir = await invoke<string>("control_attach_worker", {
          leadId: run.leadId,
          sessionId: task.sessionId,
        });
        const existing = sessionsRef.current.find(
          (session) => session.id === task.sessionId,
        );
        if (existing) {
          if (
            existing.harness !== task.harness ||
            existing.model !== task.model ||
            !sameProjectPath(existing.cwd, projectCwd) ||
            (!existing.worktreeRemoved &&
              !sameProjectPath(sessionWorkCwd(existing), checkoutCwd))
          )
            throw new Error(
              "This worker's configuration changed. Restore its approved harness, model and project before retrying.",
            );
          // The lead's runtime mode governs its agents, including across a
          // change mid-run: auto stays auto, supervised asks the lead.
          const synced = {
            ...existing,
            cwd: projectCwd,
            worktreeCwd: sameProjectPath(projectCwd, checkoutCwd)
              ? undefined
              : checkoutCwd,
            branch: workspace.branch,
            worktreeRemoved: false,
            runtimeMode: lead.runtimeMode,
            orchestrationLeadId: run.leadId,
          };
          await upsertSession(synced);
          const next = sessionsRef.current.map((session) =>
            session.id === synced.id ? synced : session,
          );
          sessionsRef.current = next;
          setSessions(next);
          return { scratchDir, workspace };
        }
        const restored = await getSession(task.sessionId);
        if (
          restored &&
          (restored.harness !== task.harness || restored.model !== task.model)
        )
          throw new Error(
            "The saved worker no longer matches its approved model. Create a new assignment.",
          );
        const fresh = {
          ...newSession(task.harness, projectCwd, task.model, lead.runtimeMode),
          ...(sameProjectPath(projectCwd, checkoutCwd)
            ? {}
            : { worktreeCwd: checkoutCwd, branch: workspace.branch }),
          ...(task.modelSettings
            ? {
                modelSettings: mergeModelSettings(
                  resolveModel(task.harness, task.model),
                  task.modelSettings,
                ),
              }
            : {}),
        };
        const base = restored
          ? {
              ...restored,
              busy: false,
              cwd: projectCwd,
              worktreeCwd: sameProjectPath(projectCwd, checkoutCwd)
                ? undefined
                : checkoutCwd,
              branch: sameProjectPath(projectCwd, checkoutCwd)
                ? undefined
                : workspace.branch,
              worktreeRemoved: false,
              runtimeMode: lead.runtimeMode,
            }
          : {
              ...fresh,
              id: task.sessionId,
              title: task.title,
            };
        const worker = { ...base, orchestrationLeadId: run.leadId };
        if (worker.providerSessionId)
          bindHarnessSession(
            worker.harness,
            worker.id,
            worker.providerSessionId,
            sessionWorkCwd(worker),
            worker.providerAccountId,
            worker.blocks,
          );
        await upsertSession(worker);
        const next = [...sessionsRef.current, worker];
        sessionsRef.current = next;
        setSessions(next);
        // Workers belong to the lead's agent panel; no workspace tab is created.
        return { scratchDir, workspace };
      },
      integrateWorker: async (run, task) => {
        const fromCwd = task.workspace?.checkoutCwd;
        if (!fromCwd)
          throw new Error("This worker's isolated checkout is unavailable");
        const session = sessionsRef.current.find(
          (entry) => entry.id === task.sessionId,
        );
        if (session)
          await Promise.all(
            sessionChildHarnesses(session).map((harness) =>
              stopHarnessSession(harness, task.sessionId),
            ),
          );
        await invoke("harness_kill", { sessionId: task.sessionId });
        await invoke("control_turn_finished", { sessionId: task.sessionId });
        await flushSessionCheckpoint(task.sessionId);
        const listed = await listWorktrees(orchestrationCheckoutCwd(run));
        const workerTree = listed.worktrees.find((tree) =>
          sameProjectPath(tree.path, fromCwd),
        );
        const leadTree = listed.worktrees.find((tree) =>
          sameProjectPath(tree.path, orchestrationCheckoutCwd(run)),
        );
        if (!workerTree || !leadTree)
          throw new Error(
            "The worker or lead checkout is no longer registered. The worker worktree was kept.",
          );
        if (workerTree.head !== leadTree.head)
          throw new Error(
            "The worker or lead branch moved while this task was running. The worker worktree was kept for manual review.",
          );
        return applySessionCheckpoint(
          task.sessionId,
          fromCwd,
          orchestrationCheckoutCwd(run),
        );
      },
      cleanupWorker: async (run, task, onlyIfUnchanged) => {
        const workspace = task.workspace;
        if (!workspace || workspace.kind !== "worktree") return true;
        const path = workspace.checkoutCwd;
        await flushSessionCheckpoint(task.sessionId);
        const listed = await listWorktrees(orchestrationCheckoutCwd(run));
        const exists = listed.worktrees.some(
          (tree) => pathKey(tree.path) === pathKey(path),
        );
        if (!exists && onlyIfUnchanged) return false;
        const workerTree = listed.worktrees.find(
          (tree) => pathKey(tree.path) === pathKey(path),
        );
        const leadTree = listed.worktrees.find((tree) =>
          sameProjectPath(tree.path, orchestrationCheckoutCwd(run)),
        );
        if (
          exists &&
          (!workerTree || !leadTree || workerTree.head !== leadTree.head)
        ) {
          if (onlyIfUnchanged) return false;
          throw new Error(
            "The worker or lead branch moved before cleanup. The worker worktree was kept for manual review.",
          );
        }
        if (onlyIfUnchanged) {
          const safe = await sessionCheckpointCleanupSafe(task.sessionId, path);
          if (!safe) return false;
        } else if (exists) {
          // Re-verify immediately before destructive cleanup. The operation is
          // idempotent, so this also finishes a partially applied integration.
          await applySessionCheckpoint(
            task.sessionId,
            path,
            orchestrationCheckoutCwd(run),
          );
        }

        if (exists) {
          onStop(task.sessionId, true);
          const session = sessionsRef.current.find(
            (entry) => entry.id === task.sessionId,
          );
          if (session) {
            await Promise.all(
              sessionChildHarnesses(session).map((harness) =>
                stopHarnessSession(harness, task.sessionId),
              ),
            );
          }
          await invoke("harness_kill", { sessionId: task.sessionId });
          await invoke("control_turn_finished", {
            sessionId: task.sessionId,
          });
          await flushSessionWrites();
          checkOpenWorktreeFiles(path);
          const removed = await removeOrchestrationWorktree(
            orchestrationCheckoutCwd(run),
            path,
          );
          const affected = new Set([task.sessionId, ...removed.sessionIds]);
          sessionsRef.current = sessionsRef.current.map((session) =>
            affected.has(session.id)
              ? detachSessionWorktree(session, removed.projectCwd, path)
              : session,
          );
          setSessions(sessionsRef.current);
          const detachSummary = (entry: SessionSummary) =>
            affected.has(entry.id)
              ? detachSessionWorktree(entry, removed.projectCwd, path)
              : entry;
          setHistory((current) => current.map(detachSummary));
          setStoredLinkedSessions((current) => current.map(detachSummary));
          if (session)
            await Promise.allSettled(
              sessionChildHarnesses(session).map((harness) =>
                forgetHarnessSession(harness, task.sessionId),
              ),
            );
        } else {
          const detached = sessionsRef.current.find(
            (entry) => entry.id === task.sessionId,
          );
          if (detached && !detached.worktreeRemoved) {
            const next = detachSessionWorktree(
              detached,
              orchestrationProjectCwd(run),
              path,
            );
            sessionsRef.current = sessionsRef.current.map((entry) =>
              entry.id === task.sessionId ? next : entry,
            );
            setSessions(sessionsRef.current);
            if (shouldPersistSession(next)) await upsertSession(next);
          }
        }
        if (workspace.branch)
          await removeOrchestrationBranch(
            orchestrationCheckoutCwd(run),
            workspace.branch,
          );
        await forgetSessionCheckpoint(task.sessionId);
        notifyReviewChanged(task.sessionId);
        return true;
      },
      submit: (id, text, done) => {
        void submitWithSettlement({
          submit: (onSettled) => {
            let acceptance: SubmissionAcceptance = false;
            // Commit an immediate turn before another scheduler update. A
            // deferred submission flushes its own turn after synchronization.
            flushSync(() => {
              acceptance = submitSession(id, text, [], {
                managed: true,
                onSettled,
              });
            });
            return acceptance;
          },
          onSettled: done,
          rejectionMessage:
            "The selected agent session could not accept this turn.",
        }).catch(console.error);
      },
      steer: async (id, text) => {
        flushHarnessEvents();
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (!session) throw new Error("This agent is no longer available");
        if (!session.busy)
          throw new Error(
            "This agent is not running a turn; send it a fresh one with message.",
          );
        if (
          !isLiveHarness(session.harness) ||
          !canSteerHarness(session.harness)
        )
          throw new Error(
            `${session.harness} cannot take guidance mid-turn. Wait for the turn to finish, then use message.`,
          );
        // Record it on the worker before dispatch, so its own transcript shows
        // why it changed course even if the harness call then fails.
        const next = sessionsRef.current.map((entry) =>
          entry.id === id ? appendSteerUser(entry, text) : entry,
        );
        sessionsRef.current = next;
        setSessions(next);
        // The runtime owns the worker's turn: guidance joins it or is
        // refused. It never waits in the queue or starts a turn, because a
        // worker's turns are the Operator's to start and check.
        const runtime = chatRuntime(id, session);
        if (runtime) {
          await runtime.guide(guidanceMessage(text)).catch((error: unknown) => {
            throw guidanceError(error, session.harness);
          });
          return;
        }
        await steerHarnessTurn({
          harness: session.harness,
          sessionId: id,
          cwd: sessionWorkCwd(session),
          model: session.model,
          modelSettings: session.modelSettings,
          text: withEffortStay(session, text),
        });
      },
      // The runtime passes an answer on once, and only for its live turn.
      respondApproval: (id, requestId, decision) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (!session) return;
        const runtime = chatRuntime(id, session);
        if (!runtime) {
          respondHarnessApproval(session.harness, id, requestId, decision);
          return;
        }
        settleRequest(runtime.dispatch({ type: "approve", requestId, decision }), () =>
          respondHarnessApproval(session.harness, id, requestId, decision),
        );
      },
      answerQuestion: (id, requestId, reply) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (!session) return;
        const runtime = chatRuntime(id, session);
        if (!runtime) {
          respondHarnessQuestion(session.harness, id, requestId, reply);
          return;
        }
        settleRequest(runtime.dispatch({ type: "answer", requestId, reply }), () =>
          respondHarnessQuestion(session.harness, id, requestId, reply),
        );
      },
      elsewhere: runsInAnotherWindow,
      stop: async (id) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        const stopped = onStop(id, true);
        try {
          if (session)
            await Promise.all(
              sessionChildHarnesses(session).map((harness) =>
                stopHarnessSession(harness, id),
              ),
            );
        } finally {
          // Also reap processes left behind by a renderer reload, before the
          // corresponding session has been restored in this window.
          await invoke("harness_kill", { sessionId: id });
          await invoke("control_turn_finished", { sessionId: id });
        }
        // Only an idle runtime starts the Operator's next turn at once; until
        // then it would wait in the queue. The kill above ends the turn, so
        // this is short, and it never holds the Operator up for long.
        await Promise.race([
          Promise.resolve(stopped).catch(console.error),
          new Promise((done) => setTimeout(done, STOP_KILL_AFTER_MS + 2000)),
        ]);
      },
    });
  }, [checkOpenWorktreeFiles, submitSession, onStop, flushHarnessEvents]);

  useEffect(() => {
    orchestrator.sync();
  }, [sessions]);

  const stopSessionRef = useRef(onStop);
  stopSessionRef.current = onStop;
  const removeSessionRef = useRef(onRemoveHistorySession);
  removeSessionRef.current = onRemoveHistorySession;

  useEffect(() => {
    const listening = listenInThisWindow<{
      id: string;
      namespace: string;
      sessionId: string;
      requestId: string;
      action: string;
      input: Record<string, unknown>;
      mcpCaller?: McpCaller;
      receiptOnly?: boolean;
    }>("monocode-control-request", ({ payload }) => {
      const handle = async () => {
        if (payload.namespace === "control") {
          return orchestrator.handle(
            payload.sessionId,
            payload.requestId,
            payload.action,
            payload.input,
          );
        }
        // Learning has no project, so an outside agent's Learn call skips
        // the made-up session below. Rust already checked its switch, token
        // and Learning setting; runMcpLearnCall checks the setting again.
        if (
          payload.namespace === "mcp" &&
          payload.mcpCaller &&
          isLearnAction(payload.action)
        ) {
          return runMcpLearnCall(payload.mcpCaller, payload, {
            policy: () => loadOperatorPolicy({ fresh: true }),
            canonical: (path) =>
              invoke<string>("operator_path_canonical", { path }),
            receipts: appReceipts.current,
            receiptLimit: 256,
            run: async (action, input) => {
              const { handleLearnAction, appLearnDeps } = await import(
                "../features/learning/model/learnAgent"
              );
              return handleLearnAction(action, input, appLearnDeps);
            },
          });
        }
        // An outside agent over MCP: Rust already checked its switch, token
        // and level. No session stands behind it, so one is made up for this
        // call, in the project it named, after the client walls.
        const mcpCall =
          payload.namespace === "mcp" && payload.mcpCaller
            ? resolveMcpCall(payload.mcpCaller, payload.action, payload.input)
            : null;
        if (payload.namespace !== "app" && !mcpCall)
          throw new Error("Unknown CLI namespace");
        if (mcpCall && payload.mcpCaller) {
          const denial = await mcpWallDenial(
            await loadOperatorPolicy({ fresh: true }),
            payload.mcpCaller,
            mcpCall.cwd,
            (path) => invoke<string>("operator_path_canonical", { path }),
          );
          if (denial) throw new Error(denial);
          payload.input = mcpCall.input;
        }
        const runReport = payload.namespace === "app" && payload.action === "runs.report";
        const source =
          mcpCall && payload.mcpCaller
            ? {
                ...newDefaultSession(mcpCall.cwd, mcpCall.runtimeMode),
                ...mcpSource(payload.mcpCaller, mcpCall.cwd, mcpCall.runtimeMode),
              }
            : runReport
              ? await runReportSource(payload.sessionId)
              : sessionsRef.current.find(
                  (session) => session.id === payload.sessionId,
                );
        if (
          !source ||
          (runReport && (
            removedRunSessionIds.current.has(source.id) ||
            removingSessionIds.current.has(source.id) ||
            purgingProjects.current.has(pathKey(source.cwd)) ||
            historyRef.current.some((row) => row.id === source.id && row.archived)
          )) ||
          source.inboxAsk ||
          source.orchestrationLeadId ||
          orchestrator.run(source.id)
        )
          throw new Error("This session cannot use the Clupiler app CLI");
        // A watched Mono's last turn here may be older than the artifact.
        // Wait before checking receipts so two retries cannot both get past.
        const sourceChat = isMonoSession(source.id) && viewsChat(source.id)
          ? await chatAsRun(source.id, source)
          : source;
        const key = `${source.id}:${payload.requestId}`;
        const signature = JSON.stringify([payload.action, payload.input]);
        // Recheck access even if a habit retries after a policy change.
        const freshRead = isChatAction(payload.action) || isFreshRead(payload.action, isHabitRun(source.id));
        const previous = appReceipts.current.get(key);
        if (previous) {
          if (previous.signature !== signature)
            throw new Error("Request ID was already used with different input");
          // A list retry keeps its signature but must recheck project access
          // before Rust merges live activity into the authorized rows.
          if (!freshRead && payload.action !== "sessions.list") return previous.promise;
        }
        if (payload.receiptOnly)
          throw new Error("The request receipt is unavailable. Check the session before retrying.");
        const sourceMono =
          monoForSession(source.id) ?? findMono(habitRunMono(source.id) ?? "");
        const canAccessProject = (cwd: string) =>
          canAccessAgentAppProject(source, cwd, sourceMono?.projects);
        // A normal session may also reach other projects the Operator policy
        // allows; handleAgentApp checks the same rule first, so this is the
        // second lock. Monos and habit runs keep their project list.
        const normalSource =
          !sourceMono && !isHabitRun(source.id) && !source.id.startsWith("mcp-");
        // Read the policy file once per request: another window may have
        // just changed it, and a file that fails to parse blocks the call.
        const canonicalPath = (path: string) =>
          invoke<string>("operator_path_canonical", { path });
        // Rules and client folders also apply at their real location.
        let requestPolicy: Promise<OperatorPolicy> | undefined;
        const policyNow = () =>
          (requestPolicy ??= loadOperatorPolicy({ fresh: true }).then(
            (policy) => withCanonicalPaths(policy, canonicalPath),
          ));
        // Monos, habit runs, inbox asks and leads never reach across projects.
        const canCommunicate = async (target: Session) => {
          if (canAccessProject(target.cwd)) return true;
          if (
            !normalSource ||
            target.inboxAsk ||
            target.orchestrationLeadId ||
            isMonoSession(target.id) ||
            isPastMonoChat(target.id) ||
            isHabitRun(target.id)
          )
            return false;
          const policy = await policyNow();
          const [realSource, realTarget] = await Promise.all([
            canonicalPath(source.cwd),
            canonicalPath(target.cwd),
          ]);
          return (
            operatorReach(policy, source.cwd, target.cwd) === null &&
            operatorReach(policy, realSource, realTarget) === null
          );
        };
        const knownProjects = () => [
          ...loadRecents().map((project) => project.path),
          ...loadPinnedProjects(),
          ...listMonos().flatMap((mono) => mono.projects),
        ];
        const sourceTurn = turnGen.current.get(source.id) ?? 0;
        const sourceTurns = sourceChat && isMonoSession(source.id)
          ? groupMonoTurns(sourceChat.blocks)
          : [];
        const sourceTurnId = sourceTurns[sourceTurns.length - 1]?.[0]?.id;
        const checkSourceTurn = () => {
          if (!sourceChat || (viewsChat(source.id) && isMonoSession(source.id) && !sourceTurnId)) {
            throw new Error("This session runs in another window that has not answered yet. Try again in a moment.");
          }
        };
        const rememberSession = (entry: MonoSpawnedSession) => {
          // A habit run is thrown away when it ends; its launches go on the
          // report it posts to the Mono's chat instead.
          if (isHabitRun(source.id)) {
            noteHabitRunLaunch(source.id, entry);
            return;
          }
          if (sourceTurnId) {
            rememberMonoLaunch(sessionState, source.id, sourceTurnId, entry);
          }
        };
        const monitorCompletion = (
          monoId: string,
          sessionId: string,
          requestId: string,
          project: string,
          prompt: string,
        ) => {
          const settle = monoCompletionBatches.current!.watch(
            { monoId, turn: sourceTurn },
            requestId,
            sessionId,
            { awaitAcceptance: true },
          );
          return Object.assign(
            (outcome: ControlOutcome) =>
              settle(
                monoSessionCompletionResult({
                  requestId,
                  sessionId,
                  project,
                  prompt,
                  outcome,
                  session: sessionsRef.current.find(
                    (session) => session.id === sessionId,
                  ),
                }),
              ),
            { accept: settle.accept, discard: settle.discard },
          );
        };
        const dismissCompletion = (sessionId: string) => {
          if (!isMonoSession(source.id)) return;
          monoCompletionBatches.current!.dismissSession(source.id, sessionId);
          const runtime = chatRuntime(
            source.id,
            sessionsRef.current.find((session) => session.id === source.id),
          );
          if (runtime) {
            for (const command of monoCompletionDismissals(
              runtime.snapshot().queue,
              sessionId,
            ))
              runtime.dispatch(command);
            return;
          }
          flushSync(() =>
            setSessions((previous) =>
              previous.map((session) =>
                session.id === source.id
                  ? dismissQueuedMonoSessionCompletion(session, sessionId)
                  : session,
              ),
            ),
          );
        };
        let monoChats: Set<string | undefined> | undefined;
        // Project access is checked before opening the chat for a send or a draft.
        const checkedProjects = new Map<string, string>();
        const promise = handleAgentApp(
          source,
          payload.requestId,
          payload.action,
          // Rust applies this filter after merging turns from other windows.
          // Keep the original request in the receipt signature above.
          payload.namespace === "app" && payload.action === "sessions.list" && payload.input.workingOnly === true
            ? { ...payload.input, workingOnly: false }
            : payload.input,
          {
            policy: policyNow,
            chatSummaries: async (since, sessionId) => {
              const rows = await invoke<ChatSummary[]>("session_chat_summaries", { since, sessionId });
              if (!sessionId) monoChats = new Set(listMonos().map((mono) => mono.sessionId));
              const live = new Map(sessionsRef.current.map((session) => [session.id, session]));
              return rows.filter((row) => {
                const current = live.get(row.id);
                return !orchestrator.run(row.id) && (!current || (
                  !current.inboxAsk && !current.orchestrationLeadId && !current.ephemeral &&
                  current.cwd === row.cwd && current.worktreeCwd === (row.worktreeCwd ?? undefined)
                ));
              });
            },
            chatSession: async (id) =>
              sessionsRef.current.find((session) => session.id === id) ?? peekSession(id),
            quotaUntil: (harness, cwd, model) => harnessQuotaUntil(harness, Date.now(), cwd, model),
            loadModelCatalogs: loadRoleCatalogs,
            projects: async () => knownProjects(),
            // projects.create: a new, empty folder; create_path refuses one
            // that exists.
            createFolder: async (path) => {
              const cut = path.lastIndexOf("/");
              await createPath(path.slice(0, cut) || "/", path.slice(cut + 1), true);
            },
            canonical: canonicalPath,
            // Slot 13: the Ready to start list and the checklist pane.
            suggest: (item) => addReadyItem(
              sourceMono ? { ...item, fromMonoId: sourceMono.id } : item,
            ),
            bugs: {
              source: () => findAppSource(knownProjects()),
              items: readyItems,
              add: addReadyItem,
              take: takeReadyItem,
            },
            reportRun: (id, op) => reportRun(id, op, source),
            checklist: (sessionId, op) => {
              // Through the event queue, like the checklist tool, then flush
              // so back-to-back calls each see the list the last one left.
              harnessEvents.flushSession(sessionId);
              const problem = checklistOpProblem(
                sessionsRef.current.find((session) => session.id === sessionId)
                  ?.checklist ?? EMPTY_CHECKLIST,
                op,
              );
              // A move or heading call that cannot apply is an error the
              // agent sees, not a list handed back unchanged.
              if (problem) throw new Error(problem);
              enqueueHarnessEvent(sessionId, { type: "checklist.op", op });
              harnessEvents.flushSession(sessionId);
              return (
                sessionsRef.current.find((session) => session.id === sessionId)
                  ?.checklist ?? EMPTY_CHECKLIST
              );
            },
            progress: (sessionId, op) => {
              // Through the event queue, like the checklist tool, then flush
              // so back-to-back calls each see the goals the last one left.
              harnessEvents.flushSession(sessionId);
              const problem = progressOpProblem(
                sessionsRef.current.find((session) => session.id === sessionId)
                  ?.progress,
                op,
              );
              if (problem) throw new Error(problem);
              enqueueHarnessEvent(sessionId, { type: "progress.op", op });
              harnessEvents.flushSession(sessionId);
              return sessionsRef.current.find(
                (session) => session.id === sessionId,
              )?.progress;
            },
            start: async (launch, id, placement, notifyMonoId) => {
              checkSourceTurn();
              const rememberLaunch = () => {
                const created = (viewsChat(id) ? open : sessionsRef.current.find((session) => session.id === id)) ?? existing;
                rememberSession({
                  sessionId: id,
                  cwd: created?.cwd ?? launch.cwd,
                  title: created?.title ?? launch.prompt.trim().slice(0, 300),
                  harness: created?.harness ?? launch.harness,
                  model:
                    created?.model ??
                    resolveModel(launch.harness, launch.model).id,
                });
              };
              const open = await chatAsRun(id, sessionsRef.current.find((session) => session.id === id));
              if (!open && viewsChat(id)) throw new Error(NO_OWNER_COPY);
              const stored = open ? null : await getSession(id);
              const existing = open ?? stored;
              const previous = existing?.blocks.find(
                (block) => block.appRequestId === id,
              );
              if (previous) {
                if (
                  previous.text !== launch.prompt ||
                  (!launch.draft && !!previous.draft)
                )
                  throw new Error(
                    "Request ID was already used for another session launch",
                  );
                rememberLaunch();
                return;
              }
              if (
                existing?.blocks.some(
                  (block) => block.role === "user" && !block.draft,
                )
              ) {
                rememberLaunch();
                return;
              }
              if (existing && sessionDraftBlock(existing))
                throw new Error("Session ID already has a different draft");
              const onSettled = notifyMonoId
                ? monitorCompletion(
                    notifyMonoId,
                    id,
                    id,
                    launch.cwd,
                    launch.prompt,
                  )
                : undefined;
              try {
                // Mono launches wait in the sidebar until opened. Regular
                // sessions open a background tab in the tab bar without
                // stealing focus unless reveal:true or a split was requested.
                await launchQuickSessionRef.current(
                  launch,
                  id,
                  placement,
                  onSettled,
                  !!placement ||
                    (!isMonoSession(source.id) && !launch.sidebarHidden),
                );
                rememberLaunch();
                onSettled?.accept();
                if (launch.sessionPatch?.startedBy)
                  markLeadHandoffRef.current(launch.sessionPatch.startedBy);
              } catch (error) {
                onSettled?.discard();
                throw error;
              }
            },
            sessions: async (cwd): Promise<AppSessionListing[]> => {
              const stored = await listSessionsByProject(cwd);
              const { workingIds } = sessionActivity(
                activitySnapshot(chatsAsRun(sessionsRef.current), windowRuns.values()),
                Date.now(),
              );
              const byId = new Map<string, AppSessionListing>();
              for (const session of stored) {
                if (session.orchestrationLeadId) continue;
                byId.set(session.id, {
                  id: session.id,
                  title: session.title,
                  harness: session.harness,
                  model: session.model,
                  busy: false,
                  working: workingIds.has(session.id),
                  hasDraft: !!session.draft,
                  archived: !!session.archived,
                });
              }
              for (const session of chatsAsRun(sessionsRef.current)) {
                if (
                  session.orchestrationLeadId ||
                  isHabitRun(session.id) ||
                  !sameProjectPath(session.cwd, cwd)
                )
                  continue;
                byId.set(session.id, {
                  id: session.id,
                  title: session.title,
                  harness: session.harness,
                  model: session.model,
                  busy: !!session.busy,
                  working: workingIds.has(session.id),
                  hasDraft: !!sessionDraftBlock(session),
                  archived: byId.get(session.id)?.archived ?? false,
                  ...(session.inboxAsk ? { inboxAsk: true } : {}),
                });
              }
              return [...byId.values()];
            },
            session: async (id) => {
              const target = await sessionForAppRead(
                id, sessionsRef.current.find((session) => session.id === id),
              );
              if (!target || target.orchestrationLeadId || !(await canCommunicate(target))) {
                return null;
              }
              if (!checkedProjects.has(id)) {
                checkedProjects.set(id, target.cwd);
              }
              return target;
            },
            readConversation: async (session, options) => {
              // A Mono reading its own chat comes straight here.
              const target = await sessionForAppRead(session.id, session);
              const ownMono = source.id === session.id && isMonoSession(source.id);
              if (!target || (!ownMono && !sameProjectPath(target.cwd, session.cwd))) {
                throw new Error("Session was not found in this project");
              }
              return isMonoSession(target.id)
                ? readMonoConversation(target, options)
                : sessionConversationPage(target, options);
            },
            send: async (id, prompt, requestId, notifyMonoId) => {
              checkSourceTurn();
              const { target, previous } = await appMessageTarget(
                id, await ensureOpenSessionRef.current(id), prompt, requestId, canCommunicate,
                checkedProjects.get(id),
              );
              const rememberFollowUp = () => {
                const current = viewsChat(id)
                  ? target
                  : sessionsRef.current.find((session) => session.id === id) ?? target;
                rememberSession({
                  sessionId: id,
                  cwd: current.cwd,
                  title: current.title,
                  harness: current.harness,
                  model: current.model,
                });
              };
              if (previous) {
                if (previous.draft)
                  throw new Error("Request ID belongs to an unsent draft");
                rememberFollowUp();
                return { alreadySubmitted: true };
              }
              if (notifyMonoId && viewsChat(id)) {
                throw new Error(
                  "A monitored follow-up has to be sent from the window that runs this session.",
                );
              }
              const habitTurn = requireDelegationMode(
                source,
                target,
                isHabitRun(source.id),
              );
              const onSettled = notifyMonoId
                ? monitorCompletion(
                    notifyMonoId,
                    id,
                    requestId,
                    target.cwd,
                    prompt,
                  )
                : undefined;
              const accepted = onSettled
                ? await submitWithSettlement({
                    submit: (onSettled) =>
                      submitSessionRef.current(id, prompt, [], {
                        appRequestId: requestId,
                        habitTurn,
                        onSettled,
                      }),
                    onSettled,
                    rejectionMessage:
                      "The monitored follow-up could not start.",
                  })
                : await submitSessionRef.current(id, prompt, [], {
                    appRequestId: requestId,
                    habitTurn,
                    ...(viewsChat(id) ? {
                      appTarget: { cwd: target.cwd, supervisedMcp: mcpCall?.runtimeMode === "supervised" },
                    } : {}),
                  });
              if (!accepted) {
                onSettled?.discard();
                throw new Error("Session could not accept the follow-up");
              }
              rememberFollowUp();
              onSettled?.accept();
              return { alreadySubmitted: false };
            },
            draft: async (id, prompt, requestId) => {
              const { target, previous } = await appMessageTarget(
                id, await ensureOpenSessionRef.current(id), prompt, requestId, canCommunicate,
                checkedProjects.get(id),
              );
              if (previous) {
                return { alreadySaved: true, draft: previous.draft };
              }
              const saved = viewsChat(id)
                ? await acceptance(elsewhereActions(id, target.cwd)?.saveDraft(prompt, [], requestId))
                : flushSync(() => saveDraftRef.current(id, prompt, [], requestId));
              if (!saved) throw new Error("Session could not accept a draft");
              return { alreadySaved: false, draft: true };
            },
            stop: async (id) => {
              if (
                removingSessionIds.current.has(id) ||
                switchingWorktrees.current.has(id)
              )
                throw new Error(
                  "Session is being removed or changing worktrees",
                );
              const target = sessionsRef.current.find(
                (session) => session.id === id,
              );
              if (!target) {
                dismissCompletion(id);
                return;
              }
              if (
                target.orchestrationLeadId ||
                !canAccessProject(target.cwd) ||
                isMonoSession(id) ||
                isHabitRun(id)
              )
                throw new Error("Session is unavailable in this project");
              await flushSync(() => stopSessionRef.current(id));
              flushHarnessEvents();
              dismissCompletion(id);
            },
            remove: async (id, mode) => {
              const target = await ensureOpenSessionRef.current(id);
              if (
                !target ||
                target.orchestrationLeadId ||
                !canAccessProject(target.cwd) ||
                isMonoSession(id) ||
                isHabitRun(id)
              )
                throw new Error("Session is unavailable in this project");
              const removed = await removeSessionRef.current(
                id,
                mode,
                true,
                "cli",
              );
              if (!removed)
                throw new Error(
                  `Session could not be ${mode === "archive" ? "archived" : "deleted"}; another session operation is in progress`,
                );
              dismissCompletion(id);
            },
            worktrees: (cwd) => listWorktrees(cwd),
            createWorktree: (cwd, branch, base, existing) =>
              createWorktree(cwd, branch, base, existing),
            notes: () => invoke("notes_list"),
            note: (id) => invoke("notes_get", { id }),
            saveNote: async (note) => {
              const saved = await upsertNote(note);
              window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
              return saved;
            },
            artifacts: () => invoke("artifacts_list"),
            artifact: getArtifact,
            saveArtifact,
            postArtifact: (sessionId, card) =>
              postArtifactCard(sessionState, sessionId, card, sourceTurnId),
            isMono: (id) => monoChats?.has(id) ?? isMonoSession(id),
            isHabitRun: (id) => isHabitRun(id),
            monos: {
              enabled: loadMonosEnabled,
              prepare: (monoId) => prepareMono(monoId, source),
            },
            monoOf: (id) => {
              const mono =
                monoForSession(id) ?? findMono(habitRunMono(id) ?? "");
              return (
                mono && {
                  id: mono.id,
                  projects: mono.projects,
                  showStartedSessionsInSidebar:
                    mono.showStartedSessionsInSidebar,
                  ...(mono.useSidebarFolders
                    ? {
                        folder: {
                          name: monoLook(mono).name,
                          color: mono.color,
                        },
                      }
                    : {}),
                }
              );
            },
            habits: { load: loadHabits, update: updateHabits },
            agentFiles: (monoId) => loadMonoFiles(monoId),
            readAgentFile: (monoId, path) => readAgentFile(monoId, path),
            writeAgentFile: (monoId, path, text, hash) =>
              writeAgentFile(monoId, path, text, hash),
          },
        );
        if (freshRead) return promise;
        appReceipts.current.set(key, { signature, promise });
        void promise.catch(() => {
          if (appReceipts.current.get(key)?.promise === promise)
            appReceipts.current.delete(key);
        });
        if (appReceipts.current.size > 256) {
          const first = appReceipts.current.keys().next().value;
          if (first) appReceipts.current.delete(first);
        }
        return promise;
      };
      void handle()
        .then(
          (result) =>
            invoke("control_reply", {
              id: payload.id,
              response: { ok: true, result },
            }),
          (error: unknown) =>
            invoke("control_reply", {
              id: payload.id,
              response: {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              },
            }),
        )
        .catch(console.error);
    });
    return () => {
      void listening.then((unlisten) => unlisten());
    };
  }, []);

  const confirmingOrchestration = useRef(new Set<string>());
  const queueWorkerPanes = useCallback(
    (workers: OrchestrationWorkerDetail[]) => {
      // Finished workers are not open; load stored transcripts before the
      // tabs appear so the pane does not flash the empty state.
      void prepareOrchestrationWorkerDetails(workers, {
        openLead: async (leadId) => {
          if (!focusOpenSession(leadId)) await onSelectHistorySession(leadId);
        },
        openWorker: ensureOpenSession,
        hasSession: (id) =>
          sessionsRef.current.some((session) => session.id === id),
      })
        .then((request) => {
          if (request?.workers.length) setWorkerDetailRequest(request);
        })
        .catch(console.error);
    },
    [ensureOpenSession, focusOpenSession, onSelectHistorySession],
  );
  const onOpenWorkerDetails = useCallback(
    (worker: OrchestrationWorkerDetail) => {
      setInspectedWorkerId(worker.sessionId);
      queueWorkerPanes([worker]);
    },
    [queueWorkerPanes],
  );
  useEffect(() => {
    if (!workerDetailRequest) return;
    const { leadId, workers } = workerDetailRequest;
    const tab = tabs.find((entry) => leafIds(entry.layout).includes(leadId));
    if (!tab) {
      // Still opening: this runs again on the commit that lands the lead. If
      // the lead never arrived at all, drop the request rather than let it
      // fire against some later tab change.
      if (!sessionsRef.current.some((entry) => entry.id === leadId)) {
        setWorkerDetailRequest(null);
      }
      return;
    }
    setWorkerDetailRequest(null);
    // Every agent of a run shares one pane, the way files do: `openEditorTab`
    // focuses an open tab, adds to the pane already beside the lead, or splits
    // one off when there is none.
    const cwd =
      sessionsRef.current.find((entry) => entry.id === leadId)?.cwd ??
      projectCwdRef.current;
    const files = workers.map((worker) =>
      newAgentTab(worker.title, cwd, {
        sessionId: worker.sessionId,
        leadId,
        harness: worker.harness,
      }),
    );
    setTabs((prev) =>
      prev.map((entry) => {
        if (entry.id !== tab.id) return entry;
        const opened = files.reduce(
          (next, file) => openEditorTab(next, file),
          entry,
        );
        // Leave the first worker focused so View agents lands on the start
        // of the run rather than the last tab added.
        return files[0] ? openEditorTab(opened, files[0]) : opened;
      }),
    );
    setActiveTabId(tab.id);
    setComposerFocused(false);
  }, [tabs, workerDetailRequest]);
  const orchestrationWorkers = useMemo(
    () => ({
      selectedId: inspectedWorkerId,
      inspect: setInspectedWorkerId,
      openDetails: onOpenWorkerDetails,
    }),
    [inspectedWorkerId, onOpenWorkerDetails],
  );
  const updateOrchestrationCard = useCallback(
    (leadId: string, blockId: string, proposal: OrchestrationProposal) => {
      const next = sessionsRef.current.map((session) =>
        session.id === leadId
          ? withOrchestrationProposal(session, blockId, proposal)
          : session,
      );
      sessionsRef.current = next;
      setSessions(next);
      return next.find((session) => session.id === leadId);
    },
    [],
  );
  const orchestrationActions = useMemo(
    () => ({
      open: onOpenApprovalSession,
      openAgents: queueWorkerPanes,
      update: (
        leadId: string,
        blockId: string,
        edited: OrchestrationProposal,
      ) => {
        const session = sessionsRef.current.find(
          (entry) => entry.id === leadId,
        );
        const proposal = session?.blocks.find(
          (block) => block.id === blockId,
        )?.orchestration;
        if (
          !session ||
          session.busy ||
          // The window that runs the chat holds the real card.
          runsElsewhere(session) ||
          proposal?.status !== "ready" ||
          confirmingOrchestration.current.has(leadId)
        )
          return;
        // Keep the discovered catalog authoritative while allowing task and parallelism edits.
        const settings = validateOrchestrationSettings({
          ...proposal.settings,
          maxWorkers: edited.settings.maxWorkers,
        });
        updateOrchestrationCard(leadId, blockId, {
          ...proposal,
          settings,
          tasks: edited.tasks,
        });
      },
      confirm: async (leadId: string, blockId: string) => {
        if (confirmingOrchestration.current.has(leadId)) return;
        confirmingOrchestration.current.add(leadId);
        let proposal: OrchestrationProposal | undefined;
        try {
          await orchestrator.hydrate(leadId);
          const session = sessionsRef.current.find(
            (entry) => entry.id === leadId,
          );
          if (session && runsElsewhere(session)) {
            throw new Error(RUNS_IN_ANOTHER_WINDOW);
          }
          proposal = session?.blocks.find(
            (block) => block.id === blockId,
          )?.orchestration;
          if (!session || session.busy || proposal?.status !== "ready")
            throw new Error(
              "Wait for the proposal to finish before confirming.",
            );
          if (
            session.harness !== proposal.author.harness ||
            session.model !== proposal.author.model
          )
            throw new Error(
              "The lead model has changed. Switch back to the model shown on this card, or generate a new proposal.",
            );
          const starting = updateOrchestrationCard(leadId, blockId, {
            ...proposal,
            status: "starting",
          })!;
          // Save the edited card before anything can execute.
          await upsertSession(starting);
          await orchestrator.startApproved(leadId, blockId, proposal);
          updateOrchestrationCard(leadId, blockId, {
            ...proposal,
            status: "approved",
          });
        } catch (error) {
          if (proposal)
            updateOrchestrationCard(leadId, blockId, {
              ...proposal,
              status: "ready",
            });
          throw error;
        } finally {
          confirmingOrchestration.current.delete(leadId);
        }
      },
      retry: (leadId: string, blockId: string) => {
        const session = sessionsRef.current.find(
          (entry) => entry.id === leadId,
        );
        const proposal = session?.blocks.find(
          (block) => block.id === blockId,
        )?.orchestration;
        if (!session || session.busy || !proposal || runsElsewhere(session)) return;
        onSubmit(leadId, proposal.request, [], {
          intent: "orchestrate",
          orchestrationRetry: proposal,
        });
      },
    }),
    [
      onOpenApprovalSession,
      queueWorkerPanes,
      onSubmit,
      updateOrchestrationCard,
    ],
  );

  const orderedTitleTabs: TitleTab[] = orderByIds(
    [
      ...deckProjectTabs.map((tab) =>
        toTitleTab(
          tab,
          sessions,
          dirtyFiles,
          unseenFinishedIds,
          needs.bySession,
          engineWork,
        ),
      ),
      ...(insetLayout
        ? openAppViews
            .filter((view) => view !== "notes" || notesUiEnabled)
            .filter((view) => view !== "inbox" || inboxFeatureOn)
            .filter((view) => view !== "automations" || automationsFeatureOn)
            .filter((view) => view !== "learn" || learnFeatureOn)
            .filter((view) => view !== "play" || gamesFeatureOn)
            .map((view): TitleTab => ({
              id: appViewTabId(view),
              appView: view,
              project: "",
              title: APP_VIEW_LABELS[view],
              more: [],
              sessionCount: 0,
              harnesses: [],
              busyHarnesses: [],
              waitingHarnesses: [],
              files: [],
            }))
        : []),
      ...shownMonoTabs.flatMap((monoId): TitleTab[] => {
        const mono = findMono(monoId);
        // Like the sidebar's Monos, a Mono's tab shows in the projects it
        // works on; it keeps its place for when the project comes back.
        if (!mono || !monoWorksOn(mono, sidebarCwd)) return [];
        const look = monoLook(mono);
        const session = mono.sessionId
          ? sessions.find((entry) => entry.id === mono.sessionId)
          : undefined;
        return [
          {
            id: monoTabId(monoId),
            mono: {
              mascot: look.mascot,
              color: look.color,
              status: session ? monoDisplayState(session).status : "idle",
            },
            project: "",
            title: look.name,
            more: [],
            sessionCount: 0,
            harnesses: [],
            busyHarnesses: [],
            waitingHarnesses: [],
            files: [],
          },
        ];
      }),
    ],
    insetLayout ? titleTabOrder : [],
  );
  // Like a browser, a Mono or app tab can be the only tab. The project's lone
  // blank session tab stays underneath, out of the strip, until closing the
  // last of them shows it again.
  const shownViewTabId = settingsOpen
    ? undefined
    : monoCovers
      ? monoViewTabId
      : activeAppView
        ? appViewTabId(activeAppView)
        : undefined;
  const placeholderTab =
    insetLayout &&
    shownViewTabId &&
    orderedTitleTabs.some((tab) => tab.id === shownViewTabId) &&
    deckProjectTabs.length === 1 &&
    isBlankWorkspaceTab(deckProjectTabs[0], sessions)
      ? deckProjectTabs[0].id
      : undefined;
  const nextTitleTabs = placeholderTab
    ? orderedTitleTabs.filter((tab) => tab.id !== placeholderTab)
    : orderedTitleTabs;
  tabProjectsRef.current = new Map(
    nextTitleTabs.map((tab) => [tab.id, tab.project]),
  );
  const titleTabsRef = useRef(nextTitleTabs);
  if (!titleTabsEqual(titleTabsRef.current, nextTitleTabs)) {
    titleTabsRef.current = nextTitleTabs;
  }
  const titleTabs = titleTabsRef.current;

  // `history` now spans every visited project; consumers that expect the
  // current project only get this slice.
  const projectHistory = useMemo(
    () => history.filter((entry) => sameProjectPath(entry.cwd, sidebarCwd)),
    [history, sidebarCwd],
  );

  const sidebarHistoryRows = useMemo(
    () =>
      historyWithLiveSessions(
        history,
        // A habit's hidden run is never one of the project's chats.
        promptableSessions,
        sidebarCwd,
        {
          ...(projectBranches?.current
            ? { branch: projectBranches.current }
            : {}),
          ...(sidebarCwd && sidebarCwd !== "~"
            ? { repo: projectName(sidebarCwd) }
            : {}),
        },
        orchestrationRuns,
      ),
    [
      history,
      projectBranches,
      promptableSessions,
      sidebarCwd,
      orchestrationRuns,
    ],
  );
  const sidebarHistory = useStableValue(
    sidebarHistoryRows,
    sameSessionSummaries,
  );
  const {
    unseen: inboxUnseen,
    linkedSessionUpdateIds,
    linkedSessionUpdates,
  } = useInboxActivity(recents, sidebarCwd, sidebarHistory, {
    onAppeared: onInboxAppeared,
    scopeProject: appViewScope,
  });
  linkedSessionUpdatesRef.current = linkedSessionUpdates;
  const inboxRelatedSessions = useMemo(() => {
    const byId = new Map<string, SessionSummary>();
    for (const session of storedLinkedSessions) byId.set(session.id, session);
    for (const session of history) {
      if (session.linkedWorkItem) byId.set(session.id, session);
    }
    for (const session of sessions) {
      if (session.inboxAsk || !session.linkedWorkItem) continue;
      const current = byId.get(session.id);
      const summary = summaryFromSession(session);
      byId.set(
        session.id,
        current
          ? {
              ...current,
              harness: summary.harness,
              model: summary.model,
              runtimeMode: summary.runtimeMode,
              title: summary.title,
              cwd: summary.cwd,
              linkedWorkItem: summary.linkedWorkItem,
            }
          : summary,
      );
    }
    return [...byId.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
  }, [history, sessions, storedLinkedSessions]);
  const repairSessions = useMemo(
    () => ciRepairSessions(history, sessions),
    [history, sessions],
  );
  const openProjectSessionRows = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            !session.inboxAsk &&
            !session.ephemeral &&
            !session.orchestrationLeadId &&
            sameProjectPath(session.cwd, sidebarCwd),
        )
        .map((session) =>
          summaryFromSession(session, {
            ...(projectBranches?.current
              ? { branch: projectBranches.current }
              : {}),
            ...(sidebarCwd && sidebarCwd !== "~"
              ? { repo: projectName(sidebarCwd) }
              : {}),
          }),
        ),
    [projectBranches, sessions, sidebarCwd],
  );
  const openProjectSessions = useStableValue(
    openProjectSessionRows,
    sameSessionSummaries,
  );

  const onToggleSessionSidebar = useCallback(() => {
    setSessionSidebarOpen((open) => {
      const next = !open;
      saveSessionSidebarOpen(next);
      return next;
    });
  }, []);

  // The inset layout has no project rail, so its sidebar takes the primary
  // toggle.
  const onToggleSidebar = useCallback(() => {
    if (insetLayout) {
      onToggleSessionSidebar();
      return;
    }
    setProjectRailOpen((open) => {
      const next = !open;
      saveProjectRailOpen(next);
      return next;
    });
  }, [insetLayout, onToggleSessionSidebar]);

  // The inset layout's sidebar already answers the primary toggle, so the
  // session sidebar's shortcut takes the right panel instead.
  const rightPanelToggleRef = useRef<(() => void) | null>(null);
  const onToggleSessionSidebarShortcut = useCallback(() => {
    if (insetLayout) {
      rightPanelToggleRef.current?.();
      return;
    }
    onToggleSessionSidebar();
  }, [insetLayout, onToggleSessionSidebar]);

  const onToggleProjectRail = useCallback(() => {
    setProjectRailOpen((open) => {
      const next = !open;
      saveProjectRailOpen(next);
      return next;
    });
  }, []);

  const openFilePicker = useCallback((query: string) => {
    workspaceNavigation.cancel();
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setLearnViewOpen(false);
    setPlayViewOpen(false);
    setFilePickerInitialQuery(query);
    setFilePickerResetToken((token) => token + 1);
    setFilePickerOpen(true);
  }, [workspaceNavigation.cancel]);
  const onGoToFile = useCallback(() => openFilePicker(""), [openFilePicker]);
  const onOpenCommandPalette = useCallback(() => openFilePicker(">"), [openFilePicker]);
  const onReload = useCallback(() => {
    void (async () => {
      if (!(await confirmReload(dirtyFilesRef.current.size > 0))) return;
      window.location.reload();
    })();
  }, []);

  const onFindInProject = useCallback(() => {
    workspaceNavigation.cancel();
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setLearnViewOpen(false);
    setPlayViewOpen(false);
    setSidebarTab("files");
    setFilesSearchOpen(true);
    setSearchFocusToken((token) => token + 1);
  }, [workspaceNavigation.cancel]);

  const onOpenSearch = useCallback(() => {
    workspaceNavigation.cancel();
    startTransition(() => {
      // With the Mono closed in the same commit, no frame shows the
      // workspace tab between the two views.
      closeMonoView();
      rememberAppView("search");
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setSearchViewOpen(true);
      setSearchViewFocusToken((token) => token + 1);
    });
  }, []);

  const onLeaveSearch = useCallback(() => {
    setSearchViewOpen(false);
  }, []);

  const onOpenInbox = useCallback(() => {
    if (!inboxFeatureOn) return;
    workspaceNavigation.cancel();
    startTransition(() => {
      closeMonoView();
      rememberAppView("inbox");
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setInboxViewOpen(true);
    });
  }, [inboxFeatureOn]);

  const onOpenLinkedWorkItem = useCallback(
    (item: LinkedWorkItem, sessionId: string) => {
      const request = linkedWorkItemPanelRequest.current + 1;
      linkedWorkItemPanelRequest.current = request;
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setInboxViewOpen(false);
      const cwd =
        sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd ??
        sidebarCwd;
      void onSelectHistorySession(sessionId).then(() => {
        if (linkedWorkItemPanelRequest.current !== request) return;
        if (!sessionsRef.current.some((session) => session.id === sessionId)) {
          return;
        }
        setLinkedWorkItemPanels((current) => {
          const next = new Map(current);
          // Reinsert the panel so it wins if this workspace tab contains
          // multiple sessions with remembered panels.
          next.delete(sessionId);
          next.set(sessionId, { item, sessionId, cwd });
          return next;
        });
      });
    },
    [history, onSelectHistorySession, sidebarCwd],
  );

  const onLeaveInbox = useCallback(() => {
    setInboxViewOpen(false);
  }, []);

  const onOpenInboxSession = useCallback(
    (sessionId: string) => {
      setInboxViewOpen(false);
      const cwd =
        sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd;
      setSidebarTab("sessions", cwd);
      void onSelectHistorySession(sessionId);
    },
    [history, onSelectHistorySession],
  );

  const onRepairChecks = useCallback(
    async (item: InboxItem, request: CiRepairRequest, sessionId?: string) => {
      const cwd = item.projectPath;
      if (!cwd) throw new Error("Choose a local project for this PR first.");
      let session = sessionId ? await ensureOpenSession(sessionId) : undefined;
      if (sessionId && !session && !viewsChat(sessionId)) {
        throw new Error("Choose a chat from this project.");
      }
      if (sessionId) {
        session = await chatAsRun(sessionId, session ?? undefined);
        checkRepairChat(session, cwd, viewsChat(sessionId));
      } else {
        session = {
          ...newDefaultSession(cwd),
          title: `Fix CI #${item.number}: ${item.title}`,
          linkedWorkItem: linkedWorkItemFromInboxItem(item) ?? undefined,
        };
        const next = [...sessionsRef.current, session];
        sessionsRef.current = next;
        setSessions(next);
      }
      await requestCiRepair(session.id, cwd, request, onSubmit);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setSearchViewOpen(false);
      setSidebarTab("sessions", cwd);
      await onSelectHistorySession(session.id);
    },
    [
      ensureOpenSession,
      onSubmit,
      onSelectHistorySession,
      sessionDefaults?.runtimeMode,
    ],
  );

  const onOpenNotes = useCallback(() => {
    workspaceNavigation.cancel();
    if (!notesUiEnabled || !loadNotesEnabled()) return;
    startTransition(() => {
      closeMonoView();
      rememberAppView("notes");
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setNotesViewOpen(true);
    });
  }, [notesUiEnabled]);

  const onLeaveNotes = useCallback(() => {
    setNotesViewOpen(false);
  }, []);

  const onOpenAutomations = useCallback(() => {
    if (!automationsFeatureOn) return;
    workspaceNavigation.cancel();
    startTransition(() => {
      closeMonoView();
      rememberAppView("automations");
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setAutomationsViewOpen(true);
    });
  }, [automationsFeatureOn]);

  const onLeaveAutomations = useCallback(() => {
    setAutomationsViewOpen(false);
  }, []);

  const openLearningView = useCallback((view: "learn" | "play") => {
    if (!(view === "learn" ? learnFeatureOn : gamesFeatureOn)) return;
    workspaceNavigation.cancel();
    startTransition(() => {
      closeMonoView();
      rememberAppView(view);
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(view === "learn");
      setPlayViewOpen(view === "play");
    });
  }, [learnFeatureOn, gamesFeatureOn, workspaceNavigation.cancel, closeMonoView, rememberAppView]);

  const onOpenLearn = useCallback(() => openLearningView("learn"), [openLearningView]);
  const onOpenPlay = useCallback(() => openLearningView("play"), [openLearningView]);
  const onLeaveLearn = useCallback(() => setLearnViewOpen(false), []);
  const onLeavePlay = useCallback(() => setPlayViewOpen(false), []);

  const onOpenAutomationSession = useCallback(
    async (sessionId: string) => {
      const session = await ensureOpenSession(sessionId);
      if (!session)
        throw new Error("This conversation is no longer available.");
      setAutomationsViewOpen(false);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      setSettingsOpen(false);
      setFilePickerOpen(false);
      setSidebarTab("sessions", session.cwd);
      setProjectCwd(session.cwd);
      setRecents(rememberRailProject(session.cwd));
      await onSelectHistorySession(sessionId);
    },
    [ensureOpenSession, onSelectHistorySession],
  );

  const openSettings = useCallback(
    (section?: SettingsSectionId, anchor?: SettingsAnchor) => {
      workspaceNavigation.cancel();
      if (!settingsOpenRef.current) {
        settingsReturnViewRef.current = {
          search: searchViewOpenRef.current,
          inbox: inboxViewOpenRef.current,
          notes: notesViewOpenRef.current,
          automations: automationsViewOpenRef.current,
          learn: learnViewOpenRef.current,
          play: playViewOpenRef.current,
        };
      }
      startTransition(() => {
        setFilePickerOpen(false);
        setSearchViewOpen(false);
        setInboxViewOpen(false);
        setNotesViewOpen(false);
        setAutomationsViewOpen(false);
        setLearnViewOpen(false);
        setPlayViewOpen(false);
        if (section) {
          setSettingsSection(section);
          saveSettingsSection(section);
        }
        setSettingsAnchor(anchor ?? null);
        setSettingsProject(null);
        setNotificationProjectPath(null);
        setSettingsOpen(true);
      });
    },
    [],
  );

  const onOpenSettings = useCallback(() => openSettings(), [openSettings]);
  useEffect(() => {
    const openConnections = (event: Event) =>
      openSettings("connections", (event as CustomEvent<string>).detail);
    window.addEventListener(OPEN_CONNECTIONS_EVENT, openConnections);
    return () =>
      window.removeEventListener(OPEN_CONNECTIONS_EVENT, openConnections);
  }, [openSettings]);
  const [remoteProjectDialogOpen, setRemoteProjectDialogOpen] = useState(false);
  useEffect(() => {
    const open = () => setRemoteProjectDialogOpen(true);
    window.addEventListener(OPEN_REMOTE_PROJECT_EVENT, open);
    return () => window.removeEventListener(OPEN_REMOTE_PROJECT_EVENT, open);
  }, []);

  useEffect(() => {
    const onOpenProject = (event: Event) => {
      openSettings("projects");
      setSettingsProject({ path: (event as CustomEvent<string>).detail });
    };
    window.addEventListener(OPEN_PROJECT_SETTINGS_EVENT, onOpenProject);
    return () =>
      window.removeEventListener(OPEN_PROJECT_SETTINGS_EVENT, onOpenProject);
  }, [openSettings]);

  useEffect(() => {
    const onOpenMcp = () => openSettings("mcp");
    window.addEventListener("monocode:open-mcp-settings", onOpenMcp);
    return () =>
      window.removeEventListener("monocode:open-mcp-settings", onOpenMcp);
  }, [openSettings]);

  useEffect(() => {
    const onOpenProviders = () => openSettings("model-providers");
    window.addEventListener(OPEN_MODEL_PROVIDERS_EVENT, onOpenProviders);
    return () =>
      window.removeEventListener(OPEN_MODEL_PROVIDERS_EVENT, onOpenProviders);
  }, [openSettings]);

  useEffect(() => {
    const onOpenAgents = () => openSettings("added-agents");
    window.addEventListener(OPEN_ADDED_AGENTS_EVENT, onOpenAgents);
    return () =>
      window.removeEventListener(OPEN_ADDED_AGENTS_EVENT, onOpenAgents);
  }, [openSettings]);

  const onOpenNotificationSettings = useCallback(
    (path?: string) => {
      openSettings("notifications", "project-notifications");
      setNotificationProjectPath(path ?? null);
      setNotificationSettingsRequest((request) => request + 1);
    },
    [openSettings],
  );

  const onOpenInboxIntegrations = useCallback(
    (source: ConnectableInboxSource) => openSettings("inbox", source),
    [openSettings],
  );

  const onCloseSettings = useCallback(() => {
    const returnView = settingsReturnViewRef.current;
    setSearchViewOpen(returnView.search);
    setInboxViewOpen(returnView.inbox);
    // loadNotesEnabled() also checks the Notes feature switch.
    setNotesViewOpen(returnView.notes && loadNotesEnabled());
    setAutomationsViewOpen(returnView.automations);
    setLearnViewOpen(returnView.learn && isFeatureOn("learn"));
    setPlayViewOpen(returnView.play && isFeatureOn("games"));
    setSettingsOpen(false);
  }, []);

  const onSelectSettingsSection = useCallback((section: SettingsSectionId) => {
    setSettingsSection(section);
    saveSettingsSection(section);
  }, []);

  // The page name in the sidebar always leads to the page itself, so it also
  // leaves an open project.
  const onPickSettingsPage = useCallback((section: SettingsSectionId) => {
    setSettingsProject({ path: null });
    onSelectSettingsSection(section);
  }, [onSelectSettingsSection]);

  const onOpenArchivedSession = useCallback(
    (sessionId: string) => {
      setSettingsOpen(false);
      void onSelectHistorySession(sessionId);
    },
    [onSelectHistorySession],
  );

  const onRailBack = useCallback(() => {
    if (settingsOpen) {
      onCloseSettings();
      return;
    }
    if (searchViewOpen) {
      setSearchViewOpen(false);
      return;
    }
    if (inboxViewOpen) {
      setInboxViewOpen(false);
      return;
    }
    if (notesViewOpen) {
      setNotesViewOpen(false);
      return;
    }
    if (automationsViewOpen) {
      setAutomationsViewOpen(false);
      return;
    }
    if (learnViewOpen) {
      setLearnViewOpen(false);
      return;
    }
    if (playViewOpen) {
      setPlayViewOpen(false);
      return;
    }
    if (monoViewIdRef.current) {
      closeMonoView();
      setComposerFocused(true);
      return;
    }
    onVisitBack();
  }, [
    onCloseSettings,
    onVisitBack,
    closeMonoView,
    searchViewOpen,
    settingsOpen,
    inboxViewOpen,
    notesViewOpen,
    automationsViewOpen,
    learnViewOpen,
    playViewOpen,
  ]);

  const onRailForward = useCallback(() => {
    setSearchViewOpen(false);
    setSettingsOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setLearnViewOpen(false);
    setPlayViewOpen(false);
    onVisitForward();
  }, [onVisitForward]);

  useEffect(() => {
    if (sidebarTab === "inbox") setSidebarTab("sessions");
  }, [sidebarTab]);

  useEffect(() => {
    if (!dockVisible) setProjectTerminalFocused(false);
  }, [dockVisible]);

  const openFilePaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const tab of tabs) {
      for (const pane of tab.editorPanes) {
        for (const file of pane.files) {
          if (!isFilesystemTab(file) || seen.has(file.path)) continue;
          seen.add(file.path);
          paths.push(file.path);
        }
      }
    }
    return paths;
  }, [tabs]);

  useEffect(() => {
    void invoke("set_traffic_lights_visible", { visible: true }).catch(
      () => {},
    );
  }, []);

  const onSessionNavigationOrder = useCallback(
    (
      ids: readonly string[],
      remoteProjectOf: (id: string) => string | undefined,
    ) => {
      sessionNavigationIdsRef.current = ids;
      remoteProjectOfListedRef.current = remoteProjectOf;
    },
    [],
  );

  const onNavigateSessionList = useCallback(
    (delta: number, inCurrentTab = false) => {
      const activeWorkspace = tabsRef.current.find(
        (entry) => entry.id === activeTabIdRef.current,
      );
      if (!activeWorkspace || activeWorkspace.diffFocused) return;
      const current = sessionsRef.current.find(
        (session) => session.id === activeWorkspace.focusedId,
      );
      if (!current) return;
      const currentIsRemote = isRemoteProjectPath(current.cwd);
      const navigationId = currentIsRemote
        ? remoteSessionFor(current.id)
        : current.id;
      if (!navigationId) return;

      const next = adjacentItemId(
        sessionNavigationIdsRef.current,
        navigationId,
        delta,
      );
      if (!next || next === navigationId) return;
      // A folder's list mixes this app's chats with ones its engine runs, such
      // as those started on a phone, so the next chat decides how it opens.
      const remoteProject = remoteProjectOfListedRef.current(next);
      const activeTabId = activeWorkspace.id;
      const focusedId = current.id;
      const swapIn = (sessionId: string) => {
        const wasOpen = openSessionIds(tabsRef.current).has(sessionId);
        setTabs(
          (prev) =>
            switchSessionInTab(prev, activeTabId, focusedId, sessionId) ?? prev,
        );
        // A host chat's shell has no use outside a tab. The chat stays listed.
        if (currentIsRemote && !wasOpen) {
          moveComposerDraft(focusedId, hostChatDraftKey(navigationId));
          rememberRemoteSession(focusedId);
          rememberRemotePendingWorktree(focusedId);
          lastRemoteSnapshot.current.delete(focusedId);
          setSessions((prev) => prev.filter((entry) => entry.id !== focusedId));
        }
        setComposerFocused(true);
      };
      if (remoteProject) {
        if (!inCurrentTab) {
          onSelectRemoteSession(remoteProject, next);
        } else {
          const open = findRemoteSessionTab(
            tabsRef.current,
            sessionsRef.current,
            remoteProject,
            next,
          );
          if (open) {
            swapIn(open.shellId);
            return;
          }
          const shell = newDefaultSession(remoteProject);
          moveComposerDraft(hostChatDraftKey(next), shell.id);
          rememberRemoteSession(shell.id, next);
          setSessions((prev) => [...prev, shell]);
          swapIn(shell.id);
        }
        return;
      }
      // Stepping gives no hover to warm the transcript, so load the one a
      // further step away once this switch has its own session.
      const prefetchAhead = () => {
        const ahead = adjacentItemId(
          sessionNavigationIdsRef.current,
          next,
          delta,
        );
        if (
          ahead &&
          ahead !== current.id &&
          !remoteProjectOfListedRef.current(ahead)
        )
          onPrefetchHistorySession(ahead);
      };
      if (!inCurrentTab) {
        void onSelectHistorySession(next).then(prefetchAhead);
        return;
      }
      void ensureOpenSession(next).then((session) => {
        prefetchAhead();
        if (!session || session.inboxAsk) return;
        if (activeTabIdRef.current !== activeTabId) return;
        const currentTab = tabsRef.current.find(
          (tab) => tab.id === activeTabId,
        );
        if (currentTab?.focusedId !== focusedId) return;
        swapIn(next);
        const linkedUpdate = linkedSessionUpdatesRef.current.get(next);
        if (linkedUpdate) revealLinkedSessionUpdate(next, linkedUpdate);
      });
    },
    [
      ensureOpenSession,
      onPrefetchHistorySession,
      onSelectHistorySession,
      onSelectRemoteSession,
      revealLinkedSessionUpdate,
    ],
  );

  const onNavigateProjectList = useCallback(
    (delta: number) => {
      const current = normalizeProjectPath(
        localFolderFor(projectCwdRef.current),
      );
      const ids = projectRailItems(loadRecents(), current).map(
        (project) => project.path,
      );
      const next = adjacentItemId(ids, current, delta);
      if (!next || sameProjectPath(next, current)) return;
      noteProjectStep(next, delta);
      onSelectProject(next);
    },
    [onSelectProject],
  );

  const onSelectTitleTab = useCallback(
    (id: string) => {
      const monoId = monoForTab(id);
      if (monoId) {
        void onOpenMono(monoId);
        return;
      }
      const view = appViewForTab(id);
      if (view) {
        const open = {
          search: onOpenSearch,
          inbox: onOpenInbox,
          notes: onOpenNotes,
          automations: onOpenAutomations,
          learn: onOpenLearn,
          play: onOpenPlay,
        };
        open[view]();
        return;
      }
      setSearchViewOpen(false);
      setSettingsOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setLearnViewOpen(false);
      setPlayViewOpen(false);
      activateTab(id);
    },
    [
      activateTab,
      onOpenMono,
      onOpenSearch,
      onOpenInbox,
      onOpenNotes,
      onOpenAutomations,
      onOpenLearn,
      onOpenPlay,
    ],
  );

  displayedTabNavigation.current = {
    tabs: insetLayout ? titleTabs : [],
    activeId: settingsOpen
      ? ""
      : monoCovers
        ? (monoViewTabId ?? "")
        : activeAppView
          ? appViewTabId(activeAppView)
          : activeTabId,
    select: onSelectTitleTab,
  };

  const onCloseAppView = useCallback((view: AppView, selectNeighbor = true) => {
    const navigation = displayedTabNavigation.current;
    const nextId = selectNeighbor
      ? nextDisplayedTabAfterClose(
          navigation.tabs,
          navigation.activeId,
          appViewTabId(view),
        )
      : undefined;
    startTransition(() => {
      setOpenAppViews((current) => current.filter((entry) => entry !== view));
      setTitleTabOrder((current) =>
        current.filter((id) => id !== appViewTabId(view)),
      );
      if (view === "search") setSearchViewOpen(false);
      if (view === "inbox") setInboxViewOpen(false);
      if (view === "notes") setNotesViewOpen(false);
      if (view === "automations") setAutomationsViewOpen(false);
      if (view === "learn") setLearnViewOpen(false);
      if (view === "play") setPlayViewOpen(false);
      if (nextId) navigation.select?.(nextId);
    });
  }, []);
  /** Closing a Mono's tab puts its view away when it is the one shown. */
  const onCloseMonoTab = useCallback(
    (monoId: string, selectNeighbor = true) => {
      const navigation = displayedTabNavigation.current;
      const id = monoTabId(monoId);
      const showing = navigation.activeId === id;
      const nextId =
        selectNeighbor && showing
          ? nextDisplayedTabAfterClose(navigation.tabs, navigation.activeId, id)
          : undefined;
      startTransition(() => {
        setOpenMonoTabs((current) =>
          current.filter((entry) => entry !== monoId),
        );
        setTitleTabOrder((current) => current.filter((entry) => entry !== id));
        if (nextId) navigation.select?.(nextId);
        else if (showing) closeMonoView();
      });
    },
    [closeMonoView],
  );
  const closeViewTab = useCallback(
    (id: string, selectNeighbor?: boolean) => {
      const view = appViewForTab(id);
      if (view) onCloseAppView(view, selectNeighbor);
      const monoId = monoForTab(id);
      if (monoId) onCloseMonoTab(monoId, selectNeighbor);
    },
    [onCloseAppView, onCloseMonoTab],
  );
  const onCloseDisplayedTab = useCallback(
    (id: string) => {
      if (isViewTab(id)) closeViewTab(id);
      else onCloseTitleTab(id);
    },
    [closeViewTab, onCloseTitleTab],
  );
  const onCloseDisplayedTabs = useCallback(
    (ids: string[], fallbackId: string) => {
      const navigation = displayedTabNavigation.current;
      const closing = new Set(ids);
      const workspaceIds = ids.filter((id) => !isViewTab(id));
      startTransition(() => {
        for (const id of ids) {
          if (isViewTab(id)) closeViewTab(id, false);
        }
        if (workspaceIds.length > 0) {
          // Kept from a view tab, the workspace beneath falls back to one of
          // this project's shown tabs that stays open; with none left, Close
          // All keeps a blank one rather than reaching into another project.
          const workspaceFallback = isViewTab(fallbackId)
            ? [
                activeTabIdRef.current,
                ...navigation.tabs.map((tab) => tab.id),
              ].find(
                (id) =>
                  !closing.has(id) &&
                  !isViewTab(id) &&
                  navigation.tabs.some((tab) => tab.id === id),
              )
            : fallbackId;
          if (workspaceFallback) onCloseTabs(workspaceIds, workspaceFallback);
          else onCloseEveryTab(workspaceIds);
        }
        if (closing.has(navigation.activeId)) navigation.select?.(fallbackId);
      });
    },
    [closeViewTab, onCloseTabs, onCloseEveryTab],
  );
  const onCloseAllDisplayedTabs = useCallback(
    (ids: readonly string[]) => {
      startTransition(() => {
        for (const id of ids) {
          if (isViewTab(id)) closeViewTab(id, false);
        }
        onCloseEveryTab(ids.filter((id) => !isViewTab(id)));
      });
    },
    [closeViewTab, onCloseEveryTab],
  );
  const onReorderDisplayedTabs = useCallback(
    (ids: string[], movedId?: string) => {
      setTitleTabOrder((current) =>
        mergeOrderedSubset(
          current.map((id) => ({ id })),
          ids.map((id) => ({ id })),
        ).map((tab) => tab.id),
      );
      onReorderTabs(
        ids.filter((id) => !isViewTab(id)),
        isViewTab(movedId ?? "") ? undefined : movedId,
      );
    },
    [onReorderTabs],
  );
  const onCloseVisibleTab = useCallback(() => {
    if (insetLayout && monoCovers && monoViewTabId) closeViewTab(monoViewTabId);
    else if (insetLayout && activeAppView) onCloseAppView(activeAppView);
    else onCloseFocused();
  }, [
    insetLayout,
    monoCovers,
    monoViewTabId,
    activeAppView,
    closeViewTab,
    onCloseAppView,
    onCloseFocused,
  ]);
  const onCycleVisibleTab = useCallback(
    (delta: number) => {
      if (!insetLayout) {
        (delta > 0 ? onNext : onPrev)();
        return;
      }
      const current =
        monoCovers && monoViewTabId
          ? monoViewTabId
          : activeAppView
            ? appViewTabId(activeAppView)
            : activeTabId;
      const index = titleTabs.findIndex((tab) => tab.id === current);
      const next =
        titleTabs[(index + delta + titleTabs.length) % titleTabs.length];
      if (next) onSelectTitleTab(next.id);
    },
    [
      insetLayout,
      monoCovers,
      monoViewTabId,
      activeAppView,
      activeTabId,
      titleTabs,
      onSelectTitleTab,
      onNext,
      onPrev,
    ],
  );
  const onActivateVisibleTab = useCallback(
    (slot: number) => {
      if (!insetLayout) {
        onActivate(slot);
        return;
      }
      const tab = slot < 0 ? titleTabs[titleTabs.length - 1] : titleTabs[slot];
      if (tab) onSelectTitleTab(tab.id);
    },
    [insetLayout, titleTabs, onSelectTitleTab, onActivate],
  );

  // The inset layout's shortcuts close every kind of title tab, like its
  // tab menu.
  const onCloseOtherVisibleTabs = useCallback(() => {
    if (!insetLayout) {
      onCloseOtherTabs();
      return;
    }
    const { tabs: shown, activeId } = displayedTabNavigation.current;
    if (!shown.some((tab) => tab.id === activeId)) return;
    onCloseDisplayedTabs(
      shown.filter((tab) => tab.id !== activeId).map((tab) => tab.id),
      activeId,
    );
  }, [insetLayout, onCloseOtherTabs, onCloseDisplayedTabs]);
  const onCloseAllVisibleTabs = useCallback(() => {
    if (!insetLayout) {
      onCloseAllTabs();
      return;
    }
    onCloseAllDisplayedTabs(
      displayedTabNavigation.current.tabs.map((tab) => tab.id),
    );
  }, [insetLayout, onCloseAllTabs, onCloseAllDisplayedTabs]);

  const actions = useRef({
    onNewFocused,
    onArchiveFocusedSession,
    onCloseOtherTabs: onCloseOtherVisibleTabs,
    onCloseAllTabs: onCloseAllVisibleTabs,
    onCloseFocused: onCloseVisibleTab,
    onNext: () => onCycleVisibleTab(1),
    onPrev: () => onCycleVisibleTab(-1),
    onVisitBack,
    onVisitForward,
    onActivate: onActivateVisibleTab,
    onSplit,
    onFocusDir,
    onToggleSidebar,
    onToggleSessionSidebar: onToggleSessionSidebarShortcut,
    onToggleMono,
    onGoToFile,
    onOpenCommandPalette,
    onReload,
    onFindInProject,
    onOpenSearch,
    onOpenInbox,
    onOpenNotes,
    pickProject,
    onNewTerminal,
    onNewTerminalTab,
    onToggleProjectTerminal,
    onNavigateSessionList,
    onNavigateProjectList,
    openSettings,
    onOpenApprovalSession,
  });
  actions.current = {
    onNewFocused,
    onArchiveFocusedSession,
    onCloseOtherTabs: onCloseOtherVisibleTabs,
    onCloseAllTabs: onCloseAllVisibleTabs,
    onCloseFocused: onCloseVisibleTab,
    onNext: () => onCycleVisibleTab(1),
    onPrev: () => onCycleVisibleTab(-1),
    onVisitBack,
    onVisitForward,
    onActivate: onActivateVisibleTab,
    onSplit,
    onFocusDir,
    onToggleSidebar,
    onToggleSessionSidebar: onToggleSessionSidebarShortcut,
    onToggleMono,
    onGoToFile,
    onOpenCommandPalette,
    onReload,
    onFindInProject,
    onOpenSearch,
    onOpenInbox,
    onOpenNotes,
    pickProject,
    onNewTerminal,
    onNewTerminalTab,
    onToggleProjectTerminal,
    onNavigateSessionList,
    onNavigateProjectList,
    openSettings,
    onOpenApprovalSession,
  };

  const debounce = useRef({ name: "", at: 0 });
  const run = useCallback((name: string, fn: () => void) => {
    const now = performance.now();
    if (name === debounce.current.name && now - debounce.current.at < 80)
      return;
    debounce.current = { name, at: now };
    fn();
  }, []);

  useEffect(() => {
    if (!IS_MAC) return;
    void invoke("autosave_set_enabled", { enabled: loadAutosave() }).catch(
      console.error,
    );
    void invoke("keybindings_set_overrides", {
      overrides: loadKeybindingOverrides(),
    }).catch(console.error);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The Quick Composer recorder owns the next key combination, including
      // bindings that the workspace would normally handle in capture phase.
      // It records only while focused, so check the focused element: a
      // document-wide query walked the whole DOM on every keystroke.
      if (
        document.activeElement?.getAttribute(
          "data-shortcut-recorder-active",
        ) === "true"
      )
        return;
      // Never act on a chord while an IME is composing: tabCommand and the
      // editor guards already do, and the app shortcut resolver does too, so
      // this keeps the whole handler consistent for whatever is added next.
      if (e.isComposing) return;
      const customCommand = matchCustomKeybinding(e);
      const pressed = (command: string, defaultMatch: boolean) =>
        keybindingPressed(command, e, defaultMatch);
      // A rebound zoom chord may be Option-only, so it is resolved outside the
      // Cmd/Ctrl guard that only the browser-standard defaults need.
      const zoom = resolveZoomKeybinding(e);
      // An image preview under the pointer zooms the image instead; its own
      // listener runs next.
      if (zoom && document.querySelector("[data-image-zoom]")) return;
      if (zoom) {
        e.preventDefault();
        e.stopPropagation();
        if (zoom === "zoom-in") {
          const next = saveUiScale(zoomInUiScale(loadUiScale()));
          void applyUiScale(next);
        } else if (zoom === "zoom-out") {
          const next = saveUiScale(zoomOutUiScale(loadUiScale()));
          void applyUiScale(next);
        } else {
          saveUiScale(UI_SCALE_DEFAULT);
          void applyUiScale(UI_SCALE_DEFAULT);
        }
        return;
      }
      const cmd = customCommand
        ? tabCommandForKeybinding(customCommand, e)
        : tabCommand(e);
      if (cmd && pressed(tabCommandKeybinding(cmd), !customCommand)) {
        if (cmd === "archive-session") {
          if (e.repeat) return;
          actions.current.onArchiveFocusedSession(e);
          return;
        }
        const target = e.target instanceof Element ? e.target : null;
        const listNavigation =
          cmd === "prev-session" ||
          cmd === "next-session" ||
          cmd === "prev-session-in-tab" ||
          cmd === "next-session-in-tab" ||
          cmd === "prev-project" ||
          cmd === "next-project";
        if (listNavigation) {
          const blockedTarget = Boolean(
            target?.closest(
              'input, textarea, select, [contenteditable="true"], .cm-editor, .monocode-terminal, [role="dialog"], [data-model-picker], [data-file-picker], [data-branch-picker], [data-skill-picker], [data-mention-picker], [data-app-search]',
            ),
          );
          const emptyComposerTarget = Boolean(
            target?.matches('textarea[data-composer-empty="true"]'),
          );
          const surfaceOpen =
            searchViewOpenRef.current ||
            inboxViewOpenRef.current ||
            notesViewOpenRef.current ||
            automationsViewOpenRef.current ||
            learnViewOpenRef.current ||
            playViewOpenRef.current ||
            settingsOpenRef.current ||
            filePickerOpenRef.current ||
            Boolean(whatsNewVersionRef.current);
          if (
            !shouldHandleListNavigation({
              blockedTarget,
              emptyComposerTarget,
              surfaceOpen,
            })
          ) {
            return;
          }
        }
        if (
          target?.closest(".monocode-terminal") &&
          e.ctrlKey &&
          !e.metaKey &&
          (cmd === "back" ||
            cmd === "forward" ||
            /Mac|iPhone|iPad/.test(navigator.platform))
        ) {
          return;
        }
        if (
          (cmd === "split-right" || cmd === "split-down") &&
          target?.closest(".cm-editor")
        ) {
          return;
        }
        const inPicker =
          target &&
          target.closest(
            "[data-model-picker], [data-file-picker], [data-branch-picker], [data-skill-picker], [data-mention-picker], [data-app-search]",
          );
        if (
          inPicker &&
          typeof cmd === "object" &&
          "activate" in cmd &&
          !(insetLayoutRef.current && target?.closest("[data-app-search]"))
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const a = actions.current;
        if (cmd === "new") run("new", a.onNewFocused);
        else if (cmd === "close-others")
          run("close-others", a.onCloseOtherTabs);
        else if (cmd === "close-all") run("close-all", a.onCloseAllTabs);
        else if (cmd === "close") run("close", a.onCloseFocused);
        else if (cmd === "next") run("next", a.onNext);
        else if (cmd === "prev") run("prev", a.onPrev);
        else if (cmd === "cycle-next") run("next", a.onNext);
        else if (cmd === "cycle-prev") run("prev", a.onPrev);
        else if (cmd === "back") run("back", a.onVisitBack);
        else if (cmd === "forward") run("forward", a.onVisitForward);
        else if (cmd === "split-right")
          run("split-right", () => a.onSplit("right"));
        else if (cmd === "split-down")
          run("split-down", () => a.onSplit("down"));
        else if (cmd === "new-terminal") run("new-terminal", a.onNewTerminal);
        else if (cmd === "new-terminal-tab")
          run("new-terminal-tab", a.onNewTerminalTab);
        else if (cmd === "toggle-terminal")
          run("toggle-terminal", a.onToggleProjectTerminal);
        else if (cmd === "prev-session")
          run("prev-session", () => a.onNavigateSessionList(-1));
        else if (cmd === "next-session")
          run("next-session", () => a.onNavigateSessionList(1));
        else if (cmd === "prev-session-in-tab")
          run("prev-session-in-tab", () => a.onNavigateSessionList(-1, true));
        else if (cmd === "next-session-in-tab")
          run("next-session-in-tab", () => a.onNavigateSessionList(1, true));
        else if (cmd === "prev-project")
          run("prev-project", () => a.onNavigateProjectList(-1));
        else if (cmd === "next-project")
          run("next-project", () => a.onNavigateProjectList(1));
        else if (typeof cmd === "object" && "focus" in cmd)
          run(`focus-${cmd.focus}`, () => a.onFocusDir(cmd.focus));
        else if (typeof cmd === "object" && "activate" in cmd)
          run(`activate-${cmd.activate}`, () => a.onActivate(cmd.activate));
        return;
      }
      if (
        !searchViewOpenRef.current &&
        !inboxViewOpenRef.current &&
        !notesViewOpenRef.current &&
        !automationsViewOpenRef.current &&
        !learnViewOpenRef.current &&
        !playViewOpenRef.current &&
        !(
          e.target instanceof Element &&
          e.target.closest("[data-session-drop], [data-agent-tab]")
        ) &&
        handleEditorFindKey(e)
      ) {
        e.stopPropagation();
        return;
      }
      const shortcut = resolveAppShortcut(e);
      if (shortcut) {
        if (
          shortcut === "App: Search" &&
          e.target instanceof Element &&
          e.target.closest(".monocode-terminal") &&
          e.ctrlKey &&
          !e.metaKey
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const a = actions.current;
        if (shortcut === "App: New Window")
          run("new_window", () => void invoke("open_new_window"));
        else if (shortcut === "App: Open Project")
          run("open_project", () => void a.pickProject());
        else if (shortcut === "App: Toggle Sidebar")
          run("toggle_sidebar", a.onToggleSidebar);
        else if (shortcut === "App: Toggle Session Sidebar")
          run("toggle_session_sidebar", a.onToggleSessionSidebar);
        else if (shortcut === "App: Toggle Mono")
          run("toggle_mono", a.onToggleMono);
        else if (shortcut === "App: Go to File")
          run("go_to_file", a.onGoToFile);
        else if (shortcut === "App: Command Palette")
          run("open_command_palette", a.onOpenCommandPalette);
        else if (shortcut === "View: Reload") run("reload", a.onReload);
        else if (shortcut === "App: Search") run("open_search", a.onOpenSearch);
        else if (shortcut === "App: Settings")
          run("open_settings", () => a.openSettings());
        else if (shortcut === "App: Find in Files")
          run("find_in_project", a.onFindInProject);
        else if (shortcut === "App: Machine health" && !e.repeat) { toggleHealthPanel(); }
        return;
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [run]);

  useEffect(() => {
    const unlisten: Array<Promise<() => void>> = [
      listen("new_tab", () => run("new", actions.current.onNewFocused)),
      listen("close_other_tabs", () =>
        run("close-others", actions.current.onCloseOtherTabs),
      ),
      listen("close_all_tabs", () =>
        run("close-all", actions.current.onCloseAllTabs),
      ),
      listen("close_tab", () => run("close", actions.current.onCloseFocused)),
      listen<boolean>("toggle_autosave", ({ payload }) => {
        const saved = saveAutosave(payload);
        if (saved !== payload && IS_MAC) {
          void invoke("autosave_set_enabled", { enabled: saved });
        }
      }),
      listen("next_tab", () => run("next", actions.current.onNext)),
      listen("prev_tab", () => run("prev", actions.current.onPrev)),
      listen("back_tab", () => run("back", actions.current.onVisitBack)),
      listen("forward_tab", () =>
        run("forward", actions.current.onVisitForward),
      ),
      listen("split_right", () =>
        run("split-right", () => actions.current.onSplit("right")),
      ),
      listen("split_down", () =>
        run("split-down", () => actions.current.onSplit("down")),
      ),
      listen("new_terminal", () =>
        run("new-terminal", actions.current.onNewTerminal),
      ),
      listen("new_terminal_tab", () =>
        run("new-terminal-tab", actions.current.onNewTerminalTab),
      ),
      listen("toggle_terminal", () =>
        run("toggle-terminal", actions.current.onToggleProjectTerminal),
      ),
      listen("focus_left", () =>
        run("focus-left", () => actions.current.onFocusDir("left")),
      ),
      listen("focus_right", () =>
        run("focus-right", () => actions.current.onFocusDir("right")),
      ),
      listen("focus_up", () =>
        run("focus-up", () => actions.current.onFocusDir("up")),
      ),
      listen("focus_down", () =>
        run("focus-down", () => actions.current.onFocusDir("down")),
      ),
      listen("toggle_sidebar", () =>
        run("toggle_sidebar", actions.current.onToggleSidebar),
      ),
      listen("toggle_session_sidebar", () =>
        run("toggle_session_sidebar", actions.current.onToggleSessionSidebar),
      ),
      listen("open_project", () => {
        void actions.current.pickProject();
      }),
      listen("go_to_file", () => run("go_to_file", actions.current.onGoToFile)),
      listen("open_command_palette", () =>
        run("open_command_palette", actions.current.onOpenCommandPalette),
      ),
      listen("reload", () => run("reload", actions.current.onReload)),
      listen("open_search", () => actions.current.onOpenSearch()),
      listen("open_inbox", () => actions.current.onOpenInbox()),
      listen("open_notes", () => actions.current.onOpenNotes()),
      listen("open_settings", () => actions.current.openSettings()),
      getCurrentWindow().listen("check_for_updates", () => {
        void runUpdateFlow(true);
      }),
      listen("sidebar_opacity", () => {
        actions.current.openSettings("appearance");
      }),
      listen("find_in_project", () => actions.current.onFindInProject()),
      listen("find", () => {
        openFindInActiveEditor();
      }),
      listen("open_model_picker", () => {
        window.dispatchEvent(new Event("open_model_picker"));
      }),
      // Every window hears the click. What belongs to no window needs just one workspace.
      listen<string>(NOTIFICATION_CLICK_EVENT, async ({ payload: sessionId }) => {
        const win = getCurrentWindow();
        const health = isHealthNotification(sessionId);
        const own = sessionsRef.current.some((s) => s.id === sessionId);
        // A chat the engine runs is known to every window too.
        if (health || (!own && engineChatsRef.current.some((chat) => chat.id === sessionId))) {
          // If the window list can't be read, only the main window acts, so two never do.
          const windows = await getAllWindows().catch(() => (win.label === "main" ? [win] : []));
          const labels = windows.map((w) => w.label).sort();
          const target = labels.find((id) => id === "main" || id.startsWith("window-"))
            ?? labels.find((id) => id.startsWith("quick-session-"));
          if (win.label !== target) return;
          await win.show().catch(() => {});
        } else if (!own) return;
        // Windows leaves a minimized window minimized when it is only focused.
        void win
          .unminimize()
          .then(() => win.setFocus())
          .catch(() => {});
        if (health) actions.current.openSettings("providers", "account-reminders");
        else actions.current.onOpenApprovalSession(sessionId);
      }),
      listen("zoom_in", () => {
        const next = zoomInUiScale(loadUiScale());
        saveUiScale(next);
        void applyUiScale(next);
      }),
      listen("zoom_out", () => {
        const next = zoomOutUiScale(loadUiScale());
        saveUiScale(next);
        void applyUiScale(next);
      }),
      listen("zoom_reset", () => {
        saveUiScale(UI_SCALE_DEFAULT);
        void applyUiScale(UI_SCALE_DEFAULT);
      }),
    ];
    return () => {
      void Promise.all(unlisten).then((fns) => fns.forEach((fn) => fn()));
    };
  }, [run]);

  const dockGridRef = useRef<HTMLDivElement>(null);
  const dockDragSize = useRef<number | null>(null);
  const paintDockSize = useCallback((size: number) => {
    const dock = findProjectTerminal(
      projectTerminalsRef.current,
      projectCwdRef.current,
    );
    const el = dockGridRef.current;
    if (!dock || !el || monoViewIdRef.current) return;
    dockDragSize.current = size;
    applyDockGridStyle(el, dock.side, size);
  }, []);
  const commitDockSize = useCallback(
    (size: number) => {
      dockDragSize.current = null;
      onProjectTerminalSize(size);
    },
    [onProjectTerminalSize],
  );
  const dockWasOpen = useRef<{ path: string; open: boolean } | null>(null);
  const dockAnimation = useRef<{ key: string; stop: () => void } | null>(
    null,
  );
  // The project whose dock stays rendered while it slides shut.
  const [dockClosing, setDockClosing] = useState<string | null>(null);
  const dockClosingShown =
    dockClosing != null &&
    !monoCovers &&
    !!currentProjectDock &&
    !currentProjectDock.open &&
    sameProjectPath(dockClosing, projectCwd);
  useLayoutEffect(() => {
    if (monoCovers) dockDragSize.current = null;
    if (dockDragSize.current != null) return;
    const el = dockGridRef.current;
    if (!el) return;
    const dock = currentProjectDock;
    const open = dockVisible && !monoCovers && !!dock;
    const side = dock && (open || dockClosingShown) ? dock.side : null;
    const size = dock?.size ?? 0;
    // Only a dock opening or closing in place slides; a project switch or a
    // mono covering the workspace shows or hides it at once.
    const previous = dockWasOpen.current;
    const inPlace = !!previous && sameProjectPath(previous.path, projectCwd);
    dockWasOpen.current = { path: projectCwd, open };
    const key = side ? `${open ? "open" : "close"}:${side}:${size}` : "";
    // Unrelated dock updates, like a terminal retitling itself, leave a
    // running slide alone.
    if (inPlace && dockAnimation.current?.key === key) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const animates =
      insetLayout && !reduceMotion && typeof el.animate === "function";
    // Render the dock once more so it can slide out; the grid keeps its
    // track until then.
    if (
      animates &&
      inPlace &&
      previous.open &&
      !open &&
      dock &&
      !monoCovers
    ) {
      setDockClosing(projectCwd);
      return;
    }
    const host = el.querySelector<HTMLElement>(":scope > [data-dock-shown]");
    const vertical = side ? isVerticalDock(side) : true;
    // A reversal mid-slide starts from wherever the track currently is.
    const current = host
      ? vertical
        ? host.getBoundingClientRect().height
        : host.getBoundingClientRect().width
      : 0;
    const reversing = !!dockAnimation.current;
    dockAnimation.current?.stop();
    dockAnimation.current = null;
    applyDockGridStyle(el, side, size);
    const opening = open && inPlace && (!previous.open || reversing);
    const closing = !open && !!side;
    if (!side || !animates || !(opening || closing)) return;
    const section = host?.firstElementChild;
    if (!host || !(section instanceof HTMLElement)) return;
    // The terminal keeps its full size and rides the moving edge, so it fits
    // once instead of on every frame.
    const property = vertical ? "gridTemplateRows" : "gridTemplateColumns";
    const leading = side === "top" || side === "left";
    host.style.display = "flex";
    host.style.flexDirection = vertical ? "column" : "row";
    host.style.justifyContent = leading ? "flex-end" : "flex-start";
    section.style.flexShrink = "0";
    if (vertical) section.style.height = `${size}px`;
    else section.style.width = `${size}px`;
    const track = (px: number) =>
      leading ? `${px}px minmax(0, 1fr)` : `minmax(0, 1fr) ${px}px`;
    const from = reversing ? current : opening ? 0 : size;
    const endTransition = beginLayoutTransition();
    const animation = el.animate(
      [{ [property]: track(from) }, { [property]: track(opening ? size : 0) }],
      {
        duration: opening ? 240 : 200,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: "forwards",
      },
    );
    // Mounting the terminal can hold up the next frame; the slide starts
    // once that frame is out, not partway through.
    animation.pause();
    const start = requestAnimationFrame(() => animation.play());
    const stop = () => {
      cancelAnimationFrame(start);
      animation.onfinish = null;
      animation.cancel();
      host.style.display = "";
      host.style.flexDirection = "";
      host.style.justifyContent = "";
      section.style.flexShrink = "";
      section.style.height = "";
      section.style.width = "";
      endTransition();
      if (dockAnimation.current?.stop === stop) dockAnimation.current = null;
      if (closing) setDockClosing(null);
    };
    // A closed dock holds its last frame until it is no longer rendered.
    animation.onfinish = opening ? stop : () => setDockClosing(null);
    dockAnimation.current = { key, stop };
  }, [
    currentProjectDock,
    dockVisible,
    dockClosingShown,
    monoCovers,
    insetLayout,
    projectCwd,
  ]);
  useEffect(() => () => dockAnimation.current?.stop(), []);

  const lastRemoteSnapshot = useRef(new Map<string, HostSession>());
  const onRemoteSnapshot = useCallback(
    (shellId: string, snapshot?: HostSession) => {
      if (!snapshot) {
        lastRemoteSnapshot.current.delete(shellId);
        setSessions((current) =>
          current.map((entry) =>
            entry.id === shellId
              ? {
                  ...entry,
                  title: "New remote session",
                  blocks: [],
                  busy: false,
                }
              : entry,
          ),
        );
        return;
      }
      if (lastRemoteSnapshot.current.get(shellId) === snapshot) return;
      lastRemoteSnapshot.current.set(shellId, snapshot);
      setSessions((current) => {
        const shell = current.find((entry) => entry.id === shellId);
        if (!shell) return current;
        const project = remoteProjectFor(shell.cwd);
        if (!project) return current;
        const next = mirrorRemoteIdentity(shell, snapshot, project);
        return next === shell
          ? current
          : current.map((entry) => (entry.id === shellId ? next : entry));
      });
    },
    [],
  );

  const onManageWorktrees = useCallback(
    () => openSettings("worktrees"),
    [openSettings],
  );

  useFloatingMono(sessions, monosSnap, monosEnabled, {
    open: (monoId) =>
      ensureMonoSession(monoId, {
        home: homeDir,
        load: openMonoChat,
        create: newDefaultSession,
        replaced: moveComposerDraft,
        add: (created) => {
          sessionsRef.current = [...sessionsRef.current, created];
          setSessions(sessionsRef.current);
        },
      }),
    submit: onSubmit,
    stop: onStop,
    approval: onApproval,
    question: onQuestionReply,
    questionInteraction: onQuestionInteraction,
    reveal: async (monoId) => {
      await onOpenMono(monoId);
    },
    openArtifact: async (monoId, id) => {
      await onOpenMono(monoId);
      const sessionId = findMono(monoId)?.sessionId;
      if (sessionId) onOpenMonoArtifact(sessionId, id);
    },
    openFile: onOpenFile,
    resume: onUsageLimitResume,
    create: () => createMono().id,
  });

  const sessionPaneProps = {
    workspaceSwitchingSessionId: workspaceNavigation.pending
      ? active?.id
      : undefined,
    recents,
    hideProjectPicker: true,
    onFocus: onFocusPane,
    onClose: onClosePane,
    onCwdChange,
    onBranchChange,
    onWorktreeChange: onComposerWorktreeChange,
    onRemoteSnapshot,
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
    freshHandoff: freshHandoffControls,
    onUsageLimitResume,
    onUsageLimitResumeAtReset,
    onUsageLimitDismiss,
    onUsageLimitAccountChange,
    onInboxCardDismiss,
    onLinkedWorkItemUpdateCardDismiss,
    onNoteCardDismiss,
    onHandoffCardDismiss,
    onChecklistToggle,
    onChecklistReorder,
    onOpenLinkedWorkItem,
    onArchiveSession: onArchiveHistorySession,
    onDeleteSession: onDeleteHistorySession,
    onApproval,
    onQuestionReply,
    onQuestionInteraction,
    onOpenFile,
    onOpenDiff,
    onOpenPlan,
    onBuildPlan,
    onSecondOpinion,
    onHandoff,
    onBtwSubmit,
    onBtwRetry,
    onBtwDelete,
    onBtwStop,
    onBtwModelChange,
    onNewTerminal: onNewTerminalInSession,
    onAddToTerminal,
  };

  useAppChatOwnership({
    sessions,
    sessionState,
    sessionsRef,
    setSessions,
    sessionPaneProps,
    submitUserMessage,
    deliverHandback,
    queueMonoSessionCompletionRef,
    windowClosing,
    openingSessionIds,
    writeHolds,
    runtimeRestoreChecked,
    sawInFlight,
    tabsRef,
    inFlightSyncKey,
    ensureOpenSessionRef,
    invalidateLoadedSession,
    loadStoredSession,
    deletedElsewhere,
    onRemoveHistorySession,
    windowRuns,
    adoptedCutOff,
    lastPersisted,
  });

  // Renames, mascot picks and new projects show up on the rail.
  const monoViewMono = monoViewId ? monoForSession(monoViewId) : undefined;
  const selectedMonoActivity = resolveMonoActivity(
    monoActivity,
    monoViewSession,
  );
  // The chat marks the turn whose activity the overview is showing.
  const monoActivityShownTurnId =
    monoOverviewOpen && monoOverviewTab === "activity"
      ? selectedMonoActivity?.turnId
      : undefined;
  const monoViewBlocks = monoViewSession?.blocks;
  const monoViewBusy = !!monoViewSession?.busy;
  const monoViewCwd = monoViewSession ? sessionWorkCwd(monoViewSession) : "";
  const monoEditedPaths = useMemo(
    () =>
      monoViewBlocks && !monoViewBusy
        ? sessionEditPaths(monoViewBlocks)
        : undefined,
    [monoViewBlocks, monoViewBusy],
  );
  // The session's changes, on the overview's tab instead of under a message.
  const monoChangeTotals = useSessionChangeTotals(
    monoViewSession?.id ?? "",
    monoViewCwd,
    {
      enabled: !monoViewSession?.worktreeRemoved,
      busy: monoViewBusy,
      editedPaths: monoEditedPaths,
    },
  );
  const monoLaunches = useMemo(
    () => (monoViewBlocks ? monoSpawnedSessions(monoViewBlocks) : []),
    [monoViewBlocks],
  );
  const monoDocuments = useMemo(
    () => (monoViewBlocks ? artifactCards(monoViewBlocks) : []),
    [monoViewBlocks],
  );
  const monoActivityView =
    monoViewSession && selectedMonoActivity ? (
      <MonoActivityView
        key={selectedMonoActivity.turnId}
        blocks={selectedMonoActivity.blocks}
        live={selectedMonoActivity.live}
        cwd={sessionWorkCwd(monoViewSession)}
        onApproval={
          monoViewSession.worktreeRemoved
            ? undefined
            : (requestId, decision) =>
                onApproval(monoViewSession.id, requestId, decision)
        }
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    ) : null;
  // Status for the cards of the sessions the open Mono launched, rebuilt only
  // when one changes state or title. A detached chat can still have a run.
  // A card names its session as the sidebar does. One that is not open has
  // its saved title fetched, rather than the prompt it was launched with, so
  // opening it does not rename the card.
  const [storedLaunchTitles, setStoredLaunchTitles] = useState<
    ReadonlyMap<string, string>
  >(() => new Map());
  const unopenedLaunchesKey = JSON.stringify(
    monoLaunches.flatMap((launch) =>
      storedLaunchTitles.has(launch.sessionId) ||
      sessions.some((entry) => entry.id === launch.sessionId)
        ? []
        : [launch.sessionId],
    ),
  );
  useEffect(() => {
    const ids: string[] = JSON.parse(unopenedLaunchesKey);
    if (ids.length === 0) return;
    let current = true;
    void Promise.all(ids.map((id) => getSession(id).catch(() => null))).then(
      (stored) => {
        if (!current) return;
        setStoredLaunchTitles((previous) => {
          const next = new Map(previous);
          stored.forEach((session, index) =>
            next.set(ids[index], session?.title ?? ""),
          );
          return next;
        });
      },
    );
    return () => {
      current = false;
    };
  }, [unopenedLaunchesKey]);
  const monoLaunchesKey = JSON.stringify(
    monoLaunches.map((launch) => {
      const live = sessions.find((entry) => entry.id === launch.sessionId);
      const state = live && launchedSessionState(live);
      return live
        ? [
            launch.sessionId,
            // A lead at rest shows what its workers do: waiting, or still working.
            state !== "waiting" && state !== "done"
              ? state
              : waitingSessionIds.has(live.id)
                ? "waiting"
                : busySessionIds.has(live.id)
                  ? "working"
                  : state,
            live.title,
          ]
        : [
            launch.sessionId,
            waitingSessionIds.has(launch.sessionId)
              ? "waiting"
              : busySessionIds.has(launch.sessionId) ? "working" : "done",
            storedLaunchTitles.get(launch.sessionId) || launch.title,
          ];
    }),
  );
  const monoLaunchedSessions = useMemo(
    () =>
      new Map<string, LaunchedSessionView>(
        (
          JSON.parse(monoLaunchesKey) as [
            string,
            LaunchedSessionState,
            string,
          ][]
        ).map(([id, state, title]) => [id, { state, title }]),
      ),
    [monoLaunchesKey],
  );
  const monoShownSessionPane = shownMonoSessionId
    ? sessions.find((session) => session.id === shownMonoSessionId)
    : undefined;
  const monoShownSessionActive =
    !!monoShownSessionPane && monoShownSessionFocused;
  const monoShownSessionView = monoShownSessionPane
    ? {
        sessionId: monoShownSessionPane.id,
        title: sessionDisplayTitle(
          monoShownSessionPane.title,
          monoShownSessionPane.harness,
        ),
        pane: (
          <SessionPane
            {...sessionPaneProps}
            session={monoShownSessionPane}
            // The Mono view covers the workspace, so a review opens
            // beside the chat rather than in a hidden tab.
            onOpenDiff={onOpenMonoDiff}
            // The Mono runs this session; handing it off or asking for a
            // second opinion belongs in its own tab.
            onSecondOpinion={undefined}
            onHandoff={undefined}
            // It may run in another project than the terminal on show.
            onAddToTerminal={undefined}
            visible={monoCovers}
            focused={monoShownSessionActive && !projectTerminalFocused}
            inSplit={false}
            addToChatTarget={false}
            composerFocused={
              monoShownSessionActive &&
              composerFocused &&
              !projectTerminalFocused
            }
            composerFocusToken={composerFocusToken}
          />
        ),
      }
    : undefined;
  const monoOverviewPanel =
    monoViewMono && monoViewSession ? (
      <MonoOverview
        key={monoViewMono.id}
        open={monoOverviewOpen}
        monoId={monoViewMono.id}
        cwd={monoViewSession.cwd}
        agent={monoLook(monoViewMono)}
        state={monoState(monoViewSession)}
        launches={monoLaunches}
        sessions={sessions}
        workingIds={busySessionIds}
        waitingIds={waitingSessionIds}
        history={history}
        documents={monoDocuments}
        activity={monoActivityView}
        changes={{
          sessionId: monoViewSession.id,
          cwd: monoViewCwd,
          totals: monoChangeTotals,
          request: monoChangesRequest,
          textHarness: monoViewSession.harness,
          textModel: chatTextModel(monoViewSession),
          projects: monoViewMono.projects,
        }}
        tab={monoOverviewTab}
        onTabChange={setMonoOverviewTab}
        onOpenSession={(sessionId) =>
          showMonoLaunchedSession(monoViewSession.id, sessionId)
        }
        shownSession={monoShownSessionView}
        // Back lands on every session it started.
        onBackFromSession={() => {
          setMonoShownSession(null);
          setMonoShownSessionFocused(false);
        }}
        onOpenSessionInWorkspace={onOpenMonoLaunchedSession}
        onOpenDocument={(id) => {
          setMonoShownSession(null);
          setMonoOverviewDocument(id);
        }}
        shownDocumentId={monoOverviewDocument ?? undefined}
        onBackFromDocument={() => setMonoOverviewDocument(null)}
        onOpenFile={onOpenFile}
        onClose={() => setMonoOverviewOpen(false)}
        windowControls={monoCovers && !IS_MAC ? <WindowControls /> : undefined}
      />
    ) : null;
  const monoSettingsDialog =
    monoCovers &&
    monoViewMono &&
    monoViewSession &&
    monoSettingsFor === monoViewMono.id ? (
      <MonoSettingsDialog
        key={monoViewMono.id}
        monoId={monoViewMono.id}
        agent={monoLook(monoViewMono)}
        status={monoState(monoViewSession).status}
        cwd={monoViewSession.cwd}
        harness={monoViewSession.harness}
        model={monoViewSession.model}
        modelSettings={monoViewSession.modelSettings}
        runtimeMode={monoViewSession.runtimeMode}
        busy={!!monoViewSession.busy}
        onModelChange={(harness, model) =>
          onModelChange(monoViewSession.id, harness, model)
        }
        onModelSettingsChange={(settings) =>
          onModelSettingsChange(monoViewSession.id, settings)
        }
        onRuntimeModeChange={(mode) =>
          onRuntimeModeChange(monoViewSession.id, mode)
        }
        onReset={() => onResetMono(monoViewSession.id)}
        onNewChat={() => onResetMono(monoViewSession.id, true)}
        onOpenPastChat={(sessionId) => {
          setMonoSettingsFor(null);
          closeMonoView();
          void onSelectHistorySession(sessionId);
        }}
        onClose={() => setMonoSettingsFor(null)}
      />
    ) : null;
  const monoRailState = useMemo(() => {
    const states = new Map<string, MonoState>();
    const unseen = new Map<string, number>();
    for (const mono of listMonos()) {
      const session = mono.sessionId
        ? sessions.find((entry) => entry.id === mono.sessionId)
        : undefined;
      if (session) states.set(mono.id, monoDisplayState(session));
      const count = mono.sessionId
        ? monoReplies.counts.get(mono.sessionId)
        : undefined;
      if (count) unseen.set(mono.id, count);
    }
    return { states, unseen };
    // The roster is read through its snapshot.
  }, [monosSnap, sessions, monoReplies.counts]);
  const monoRail = useStableValue(monoRailState);
  const usedProjectPaths = useStableValue(activity.projectPaths);
  const busyProjectPaths = useStableValue(activity.activeProjectPaths);
  useProjectUseTracking(usedProjectPaths, recents);
  const onOpenRailMono = useCallback(
    (monoId: string) => void onOpenMono(monoId),
    [onOpenMono],
  );
  const onDeleteRailMono = useCallback(
    (monoId: string) => void onDeleteMono(monoId),
    [onDeleteMono],
  );
  // The memoized sidebar only skips a streamed batch if this keeps identity.
  const sidebarMonos = useMemo(
    () =>
      monosEnabled
        ? {
            activeId: monoViewMono?.id,
            states: monoRail.states,
            unseenCounts: monoRail.unseen,
            onOpen: onOpenRailMono,
            onCreate: onCreateMono,
            onDelete: onDeleteRailMono,
          }
        : undefined,
    [
      monosEnabled,
      monoViewMono?.id,
      monoRail,
      onOpenRailMono,
      onCreateMono,
      onDeleteRailMono,
    ],
  );
  const onDismissUpdate = useCallback(() => setUpdateNotice(null), []);

  const chromeSurfaceOpen =
    searchViewOpen ||
    settingsOpen ||
    inboxViewOpen ||
    notesViewOpen ||
    automationsViewOpen ||
    learnViewOpen ||
    playViewOpen;
  const compactProjectRail = collapsedProjectRailMode === "compact";
  const compactRailActive = compactProjectRail && !projectRailOpen;
  const compactTitleNavigation =
    IS_MAC && compactRailActive && !chromeSurfaceOpen;
  const compactTitleBar = compactTitleNavigation && !monoCovers;
  // The inset layout keeps its tabs across the top of the window at all
  // times, with the rail and the card below them.
  const titleBarSpansWindow = insetLayout || compactTitleBar;
  const titleBarInBody = !insetLayout && !compactTitleBar;
  // Matches when the sidebar portals Explorer or Changes into the panel.
  const insetRightPanelShown =
    insetLayout &&
    (rightPanelOpen || rightPanelClosing) &&
    !settingsOpen &&
    !monoCovers &&
    !activeAppView &&
    looksLikeProject(sidebarCwd);
  // The right panel grows from the card's edge and pushes the workspace. Its
  // own contents keep their full width and ride its edge.
  // A reversal mid-slide starts from wherever the width currently is.
  useLayoutEffect(() => {
    const toggled = rightPanelWasOpen.current !== rightPanelOpen;
    rightPanelWasOpen.current = rightPanelOpen;
    const pane = rightPanelRef.current;
    const content = pane?.firstElementChild;
    if (!toggled || !pane || !(content instanceof HTMLElement)) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const animate =
      insetRightPanelShown && typeof pane.animate === "function" && !reduceMotion;
    const current = pane.getBoundingClientRect().width;
    const from = rightPanelAnimation.current || !rightPanelOpen ? current : 0;
    rightPanelAnimation.current?.cancel();
    rightPanelAnimation.current = null;
    endRightPanelTransition.current?.();
    endRightPanelTransition.current = null;
    if (!animate) {
      content.style.width = "";
      if (!rightPanelOpen) setRightPanelClosing(false);
      return;
    }
    // The committed width; a running slide only overrides it. Only the
    // width is pinned: the column still stretches the contents to full
    // height, so the panel's scrolling content stays put while it slides.
    const full = parseFloat(pane.style.width) || pane.offsetWidth;
    content.style.width = `${full}px`;
    endRightPanelTransition.current = beginLayoutTransition();
    const animation = pane.animate(
      [{ width: `${from}px` }, { width: `${rightPanelOpen ? full : 0}px` }],
      {
        duration: rightPanelOpen ? 240 : 200,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: "forwards",
      },
    );
    rightPanelAnimation.current = animation;
    animation.onfinish = () => {
      if (rightPanelAnimation.current !== animation) return;
      if (rightPanelOpen) {
        animation.cancel();
        rightPanelAnimation.current = null;
        endRightPanelTransition.current?.();
        endRightPanelTransition.current = null;
        content.style.width = "";
      } else {
        setRightPanelClosing(false);
      }
    };
  }, [rightPanelOpen]);
  // A slid-out panel holds its last frame until it is hidden, in the same
  // commit, so it never flashes back in place.
  useLayoutEffect(() => {
    if (rightPanelClosing || rightPanelOpen) return;
    rightPanelAnimation.current?.cancel();
    rightPanelAnimation.current = null;
    endRightPanelTransition.current?.();
    endRightPanelTransition.current = null;
    const content = rightPanelRef.current?.firstElementChild;
    if (content instanceof HTMLElement) {
      content.style.width = "";
    }
  }, [rightPanelClosing, rightPanelOpen]);
  // The same shared stats the sidebar's Changes tab reads, so the toggle
  // that opens it can carry its dot.
  const showRightPanelToggle =
    insetLayout && !settingsOpen && looksLikeProject(sidebarCwd);
  rightPanelToggleRef.current =
    showRightPanelToggle && !(monoCovers && monoViewMono) && !activeAppView
      ? onToggleRightPanel
      : null;
  const rightPanelChanges = useProjectDiffStats(
    gitCwd || sidebarCwd,
    showRightPanelToggle && isLocalProject(sidebarCwd),
  );
  const onToggleMonoOverview = () => setMonoOverviewOpen(!monoOverviewOpen);
  const onOpenMonoViewSettings = monoViewMono
    ? () => setMonoSettingsFor(monoViewMono.id)
    : undefined;
  // A new session takes over from a Mono in view.
  const onNewFromTitleBar = () => {
    if (monoViewIdRef.current) closeMonoView();
    onNew();
  };
  const needsSlot = useMovableControls();
  const workspaceTitleBar = (
    <TitleBar
      needsCount={needs.count}
      needsControls={needsSlot.slot}
      onTogglePlayDock={gamesFeatureOn ? togglePlayDock : undefined}
      playDockOpen={playDockOpen}
      agentsBusy={gamesFeatureOn && busySessionIds.size > 0}
      // A Mono in full view stands apart from the project's tabs, except
      // in the inset layout, where it is one of them.
      tabs={monoCovers && !insetLayout ? NO_TITLE_TABS : titleTabs}
      content={
        insetLayout && settingsOpen ? (
          <div
            ref={setSettingsHeaderHost}
            data-settings-title
            className="flex h-full min-w-0 flex-1"
          />
        ) : undefined
      }
      mono={
        monoCovers && monoViewMono && monoViewSession
          ? { look: monoLook(monoViewMono), state: monoDisplayState(monoViewSession) }
          : undefined
      }
      // The inset layout keeps these in the Mono's pane, under its tab.
      onToggleMonoOverview={
        monoCovers && !insetLayout ? onToggleMonoOverview : undefined
      }
      monoOverviewOpen={monoOverviewOpen}
      onOpenMonoSettings={
        monoCovers && !insetLayout ? onOpenMonoViewSettings : undefined
      }
      hideWindowControls={monoCovers && monoOverviewOpen && !!monoOverviewPanel}
      activeId={
        monoViewSession
          ? insetLayout
            ? (monoViewTabId ?? "")
            : ""
          : insetLayout && activeAppView
            ? appViewTabId(activeAppView)
            : activeTabId
      }
      cwd={sidebarCwd}
      projectRailOpen={projectRailOpen}
      sessionSidebarOpen={sessionSidebarOpen}
      compactRail={!insetLayout && compactTitleNavigation}
      inset={insetLayout}
      rightPanelOpen={rightPanelOpen}
      onToggleRightPanel={
        showRightPanelToggle ? onToggleRightPanel : undefined
      }
      rightPanelDot={(rightPanelChanges?.files ?? 0) > 0}
      rightPanelUnavailable={!!activeAppView}
      canGoBack={!!monoViewId || tabVisitNav.canBack}
      canGoForward={tabVisitNav.canForward}
      onGoBack={onRailBack}
      onGoForward={onRailForward}
      onToggleSidebar={onToggleSidebar}
      onToggleSessionSidebar={onToggleSessionSidebar}
      onSelect={onSelectTitleTab}
      onNewTerminal={onNewTerminal}
      onNewSession={
        insetLayout && !settingsOpen && looksLikeProject(sidebarCwd)
          ? onNewFromTitleBar
          : undefined
      }
      onOpenSettings={onOpenSettings}
      onOpenInbox={inboxFeatureOn ? onOpenInbox : undefined}
      onOpenNotes={notesUiEnabled ? onOpenNotes : undefined}
      onClose={onCloseDisplayedTab}
      onCloseMany={onCloseDisplayedTabs}
      onCloseAll={onCloseAllDisplayedTabs}
      sleep={sleep}
      onArchiveTab={onArchiveTitleTab}
      onDeleteTab={onDeleteTitleTab}
      onReorder={onReorderDisplayedTabs}
      onPlaceOnPane={onPlaceTabOnPane}
      onPinFile={onPinFile}
      recents={recents}
      onSelectProject={onSelectProject}
    />
  );

  // Slot 5: the top strip's bell and Tidy. Kept stable through streaming so
  // they skip text-only batches.
  const lookupSession = useCallback(
    (sessionId: string) => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      if (session) return session;
      const chat = engineChatsRef.current.find((entry) => entry.id === sessionId);
      return chat && engineChatSession(chat);
    },
    [],
  );
  // Slot 13b: project home's sections (under a new chat's composer and in
  // the dialog) open sessions and start chats through these.
  useEffect(
    () =>
      registerProjectHomeActions({
        openSession: onOpenApprovalSession,
        newChat: onNewChatWithPrompt,
        lookupSession,
      }),
    [lookupSession, onNewChatWithPrompt, onOpenApprovalSession],
  );
  useEffect(() => {
    notifyProjectHomeSessionsChanged();
  }, [sessions, engineChats]);
  const needsSessionIds = useMemo(
    () => new Set(needs.bySession.keys()),
    [needs.bySession],
  );
  const tidyProjectPaths = useMemo(
    () => recents.map((recent) => recent.path),
    [recents],
  );
  const liveChats = useMemo(() => chatsInUse(sessions, tabs), [sessions, tabs]);
  const tidyOpenIds = useMemo(() => openSessionIds(tabs), [tabs]);
  useEffect(() => connectRunpodChats({
    open: (id) => (tidyOpenIds.has(id) || id === monoViewId || id === shownMonoSessionId) &&
      sessionsRef.current.some((s) => s.id === id && !isRemoteProjectPath(s.cwd) && !s.worktreeRemoved && !s.pendingSwitch),
    submit: (...args) => submitSessionRef.current(...args),
  }), [tidyOpenIds, monoViewId, shownMonoSessionId, sessions.length,
    sessions.filter((s) => s.pendingSwitch || s.worktreeRemoved).length]);
  const needsControls = useMemo(
    () => (
      <>
        <NeedsYouControl
          items={needs.items}
          count={needs.count}
          doneIds={listedFinishedIds}
          lookup={lookupSession}
          onOpenSession={onOpenApprovalSession}
          onClear={onClearNeedsList}
        />
        <TidyControl
          projectPaths={tidyProjectPaths}
          activeSessionId={activeSessionId}
          busySessionIds={busySessionIds}
          needsSessionIds={needsSessionIds}
          openSessionIds={tidyOpenIds}
          checkFolderUse={(path, exceptId, ids) => {
            checkOpenWorktreeFiles(path);
            if (ids?.some((id) => openingSessionIds.current.has(id)) ||
                sessionsRef.current.some((s) => s.id !== exceptId && !s.worktreeRemoved &&
                isEqualOrInside(sessionWorkCwd(s), path)) ||
                [...switchingWorktrees.current.values()].some((cwd) => isEqualOrInside(cwd, path))) {
              throw new Error("another open chat uses it");
            }
          }}
          onArchive={onArchiveHistorySession}
          onOpenSession={onOpenApprovalSession}
        />
      </>
    ),
    [
      needs.items,
      needs.count,
      listedFinishedIds,
      lookupSession,
      onOpenApprovalSession,
      onClearNeedsList,
      tidyProjectPaths,
      activeSessionId,
      busySessionIds,
      needsSessionIds,
      tidyOpenIds,
      checkOpenWorktreeFiles,
      onArchiveHistorySession,
    ],
  );

  const SessionSidebar = learnFeatureOn ? LearnSidebar : Sidebar;
  const sessionSidebar = (
    <SessionSidebar
      needsBySession={needs.bySession}
      needsControls={needsSlot.slot}
      cwd={sidebarCwd}
      gitCwd={gitCwd}
      worktreeTabStats={worktreeTabStats}
      onSelectWorkspace={onSelectWorkspace}
      workspaceSwitchPending={
        workspaceNavigation.pending?.project === sidebarCwd
      }
      workspaceSwitchError={
        workspaceNavigation.error?.project === sidebarCwd
          ? workspaceNavigation.error.message
          : undefined
      }
      explorerRootLabel={explorerRootLabel}
      open={sessionSidebarOpen}
      tab={insetLayout ? "sessions" : sidebarTab}
      onTabChange={setSidebarTab}
      rightPanel={
        insetLayout && !settingsOpen && !monoCovers
          ? {
              host: rightPanelHost,
              open: rightPanelOpen || rightPanelClosing,
              tab: rightPanelTab,
              onTabChange: showRightPanel,
            }
          : undefined
      }
      filesSearchOpen={filesSearchOpen}
      onFilesSearchOpenChange={setFilesSearchOpen}
      onOpenFilesSearch={onFindInProject}
      searchFocusToken={searchFocusToken}
      sessions={sidebarHistory}
      busySessionIds={busySessionIds}
      waitingSessionIds={waitingSessionIds}
      approvalSessionIds={approvalSessionIds}
      activeSessionId={activeSessionId}
      status={historyFailed ? "error" : "idle"}
      pending={historyPending}
      onSelectSession={onSelectHistorySession}
      onSelectRemoteSession={onSelectRemoteSession}
      onRemoteSessionDeleted={onRemoteSessionDeleted}
      onPrefetchSession={onPrefetchHistorySession}
      onSessionNavigationOrder={onSessionNavigationOrder}
      onPlaceSessionOnPane={onPlaceSessionOnPane}
      onRenameSession={onRenameHistorySession}
      sleep={sleep}
      onArchiveSession={onArchiveHistorySession}
      onArchiveSessions={onArchiveHistorySessions}
      onPinSession={onPinHistorySession}
      onPinSessions={onPinHistorySessions}
      onSetSessionLinkedWorkItem={onSetHistorySessionLinkedWorkItem}
      reminders={remindersFeatureOn ? sessionReminders.reminders : []}
      onSetReminders={
        remindersFeatureOn ? sessionReminders.schedule : undefined
      }
      onCancelReminders={
        remindersFeatureOn ? sessionReminders.cancel : undefined
      }
      onDeleteSession={onDeleteHistorySession}
      onDeleteSessions={onDeleteHistorySessions}
      onOpenFile={onOpenFile}
      onOpenTerminal={onOpenTerminal}
      onFileMoved={onFileMoved}
      onFileDeleted={onFileDeleted}
      canGoBack={
        !!monoViewId ||
        tabVisitNav.canBack ||
        chromeSurfaceOpen
      }
      canGoForward={tabVisitNav.canForward}
      onGoBack={onRailBack}
      onGoForward={onRailForward}
      onOpenDiff={onOpenWorkingTreeDiff}
      onOpenAllChanges={onOpenAllChanges}
      onOpenCommit={onOpenCommit}
      selectedDiffPath={activeTab ? selectedChangePath(activeTab, gitCwd) : undefined}
      selectedDiffKind={activeTab ? selectedChangeKind(activeTab) : undefined}
      selectedCommitSha={activeTab ? selectedCommitSha(activeTab) : undefined}
      textHarness={pickTextHarness(active?.harness)}
      textModel={chatTextModel(active, active?.cwd)}
      recents={recents}
      busyProjectPaths={busyProjectPaths}
      onSelectProject={onSelectProject}
      onOpenProject={pickProject}
      onRemoveProject={onRemoveProjectAsked}
      monos={sidebarMonos}
      monoViewActive={monoCovers}
      onNew={onNew}
      openSessions={openProjectSessions}
      onNewTerminal={onNewTerminal}
      onSearch={onOpenSearch}
      onOpenInbox={inboxFeatureOn ? onOpenInbox : undefined}
      onOpenInboxItem={onOpenLinkedWorkItem}
      onOpenNotes={notesUiEnabled ? onOpenNotes : undefined}
      onOpenAutomations={
        automationsFeatureOn ? onOpenAutomations : undefined
      }
      onOpenLearn={learnFeatureOn ? onOpenLearn : undefined}
      onOpenRunpod={requestRunpodChat}
      onOpenPlay={gamesFeatureOn ? onOpenPlay : undefined}
      onGoToFile={onGoToFile}
      searchActive={searchViewOpen}
      inboxActive={inboxViewOpen}
      notesActive={notesViewOpen}
      automationsActive={automationsViewOpen}
      learnActive={learnViewOpen}
      playActive={playViewOpen}
      notesEnabled={notesUiEnabled}
      // The inset layout has no project rail: the sidebar header's menu
      // switches projects.
      projectRailOpen={!insetLayout && projectRailOpen}
      compactProjectRail={!insetLayout && compactProjectRail}
      titleBarAbove={insetLayout || compactTitleBar}
      inset={insetLayout}
      onToggleProjectRail={onToggleProjectRail}
      unseenFinishedIds={listedFinishedIds}
      inboxUnseen={inboxUnseen}
      linkedSessionUpdateIds={linkedSessionUpdateIds}
      settingsOpen={settingsOpen}
      settingsSection={settingsSection}
      onOpenSettings={onOpenSettings}
      onOpenNotificationSettings={onOpenNotificationSettings}
      onSelectSettingsSection={onPickSettingsPage}
      onCloseSettings={onCloseSettings}
      updateNotice={updateNotice}
      onOpenWhatsNew={onOpenWhatsNew}
      onDismissUpdate={onDismissUpdate}
    />
  );

  // Messages walls go by project folder, never a worktree path.
  useEffect(() => {
    setMessageProjectResolver(
      (id) => sessionsRef.current.find((s) => s.id === id)?.cwd,
    );
    setMessageReceiverResolver((name, senderId) =>
      peerReceiver(sessionsRef.current, name, senderId),
    );
  }, []);
  // Renewed when saved chats load, not on every streamed token of an open one.
  const messageSessions = useCallback(
    () => [...sessionsRef.current, ...history],
    [history],
  );
  const messagesSendToAll = useMemo(
    () =>
      sendToAllAdapter(
        () => chatsAsRun(sessionsRef.current),
        {
          isMono: isMonoSession,
          isOrchestration: (s) =>
            !!s.orchestrationLeadId || !!orchestrator.run(s.id),
        },
        (id, text, requestId) => viewsChat(id) ? ownerTook(id, text, [], { appRequestId: requestId })
          : submitUserMessage(id, text, [], { appRequestId: requestId }),
        async (target, from) => {
          const origin = from ?? projectCwdRef.current;
          const walled = "Another project's walls keep it out";
          const access = await loadProjectAccess(target.cwd, origin, target.worktreeCwd);
          if (access.denial) {
            return walled;
          }
          // A client chat (by project or checkout) only hears from that same client project.
          if (access.client && (target.cwd !== origin || !origin || !(await loadProjectAccess(origin)).client)) {
            return walled;
          }
          return undefined;
        },
      ),
    [submitUserMessage],
  );
  const usageFooter =
    (chromeSurfaceOpen && !(insetLayout && activeAppView)) ||
    (monoCovers && !insetLayout) ? null : (
      <UsageFooter
        pressureSlot={setPressureChipHost}
        providers={usageProviders}
        session={usageSession}
        project={usageSource?.cwd ?? projectCwd}
        accountPicker={!usageRemote}
        onSelectAccount={onSelectProviderAccount}
        onManageAccounts={() => openSettings("providers", "provider-accounts")}
        onOpenRunpodChat={onOpenApprovalSession}
        // A Mono in full view has no terminal of its own.
        terminals={monoCovers ? undefined : runningTerminals}
        terminalOpen={!monoCovers && runningTerminalOpen}
        onToggleTerminal={onToggleRunningTerminal}
        onNewTerminal={
          !monoCovers && isLocalProject(projectCwd) ? onNewTerminal : undefined
        }
        onToggleProjectTerminal={
          !monoCovers && isLocalProject(projectCwd)
            ? onToggleProjectTerminal
            : undefined
        }
        projectTerminalActive={
          !monoCovers &&
          !!currentProjectDock &&
          currentProjectDock.pane.files.length > 0
        }
        projectTerminalOpen={!monoCovers && !!currentProjectDock?.open}
        inset={insetLayout}
        messages={
          <MessagesChip
            variant={insetLayout ? "inset" : "footer"}
            project={projectCwd}
            sendToAll={messagesSendToAll}
            sessions={messageSessions}
          />
        }
      />
    );

  return (
    <HealthSignInProvider>
    <SessionStateContext.Provider value={sessionState}>
    <OrchestrationActions.Provider value={orchestrationActions}>
      <OrchestrationWorkers.Provider value={orchestrationWorkers}>
        <div
          className={`workspace-background flex h-full flex-col text-content ${
            insetLayout
              ? "inset-shell inset-outer"
              : HAS_NATIVE_GLASS
                ? "bg-background-base/[var(--window-background-opacity)]"
                : "bg-background-base"
          }`}
        >
          {needsSlot.mount(needsControls)}
          {titleBarSpansWindow ? workspaceTitleBar : null}
          {/* The Play dock pushes the app over, so the composer stays usable beside it. */}
          <div
            className={`flex min-h-0 min-w-0 flex-1 ${
              gamesFeatureOn && playDockOpen ? "min-[900px]:pr-[360px]" : ""
            }`}
          >
            {insetLayout ? (
              <div
                ref={setInsetRailHost}
                className="inset-rail-host flex h-full shrink-0"
              >
                {sessionSidebar}
              </div>
            ) : null}
            {/* `contents` keeps the classic layout's flat row; the inset
                layout stacks the tabs, the card and the footer. */}
            <div
              className={
                insetLayout
                  ? "flex min-h-0 min-w-0 flex-1 flex-col"
                  : "contents"
              }
            >
              <div
                className={
                  insetLayout
                    ? "inset-card mr-1.5 flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[10px] border border-stroke"
                    : "contents"
                }
              >
                {insetLayout ? null : sessionSidebar}

                <div
                  className={`flex min-h-0 min-w-0 flex-1 flex-col${
                    insetLayout ? "" : " body-glass"
                  }`}
                >
                  <div
                    className={
                      chromeSurfaceOpen
                        ? "hidden"
                        : "flex min-h-0 min-w-0 flex-1 flex-col"
                    }
                    aria-hidden={chromeSurfaceOpen}
                    inert={chromeSurfaceOpen || undefined}
                  >
                    {!IS_MAC ? (
                      <MenuBar
                        onNew={onNew}
                        onNewTerminal={onNewTerminal}
                        onToggleTerminal={onToggleProjectTerminal}
                        onGoToFile={onGoToFile}
                        onToggleSidebar={onToggleSidebar}
                        onToggleSessionSidebar={
                          onToggleSessionSidebarShortcut
                        }
                        onShowSourceControl={onToggleChanges}
                        onCloseCurrentTab={
                          activeTabId
                            ? () => onCloseTab(activeTabId)
                            : undefined
                        }
                        onCloseOtherTabs={onCloseOtherTabs}
                        onCloseAllTabs={onCloseAllTabs}
                        onPickProject={pickProject}
                        onFindInProject={onFindInProject}
                        onSearch={onOpenSearch}
                        onOpenInbox={onOpenInbox}
                        onOpenNotes={notesEnabled ? onOpenNotes : undefined}
                        onZoomIn={() => {
                          const next = saveUiScale(
                            zoomInUiScale(loadUiScale()),
                          );
                          void applyUiScale(next);
                        }}
                        onZoomOut={() => {
                          const next = saveUiScale(
                            zoomOutUiScale(loadUiScale()),
                          );
                          void applyUiScale(next);
                        }}
                        onZoomReset={() => {
                          saveUiScale(UI_SCALE_DEFAULT);
                          void applyUiScale(UI_SCALE_DEFAULT);
                        }}
                      />
                    ) : null}
                    <div className="flex min-h-0 min-w-0 flex-1">
                      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                        {titleBarInBody ? workspaceTitleBar : null}

                        <main className="relative flex min-h-0 min-w-0 flex-1">
                          <div
                            ref={dockGridRef}
                            className="grid h-full min-h-0 min-w-0 flex-1"
                          >
                            {projectTerminals.map((dock) => {
                              const show =
                                (dock.open || dockClosingShown) &&
                                !monoCovers &&
                                sameProjectPath(dock.projectPath, projectCwd);
                              return (
                                <div
                                  key={dock.projectPath}
                                  className={
                                    show
                                      ? "h-full min-h-0 min-w-0 w-full overflow-hidden"
                                      : "hidden"
                                  }
                                  style={
                                    show ? { gridArea: "dock" } : undefined
                                  }
                                  aria-hidden={!show}
                                  data-dock-shown={show ? "" : undefined}
                                >
                                  <ProjectTerminalDock
                                    dock={dock}
                                    focused={show && projectTerminalFocused}
                                    onFocus={focusProjectTerminal}
                                    onHide={onHideProjectTerminal}
                                    onSideChange={onProjectTerminalSide}
                                    onSizePaint={paintDockSize}
                                    onSizeCommit={commitDockSize}
                                    onAddTerminal={onNewTerminal}
                                    onSelectTerminal={onSelectProjectTerminal}
                                    onCloseTerminal={onCloseProjectTerminal}
                                    onCloseOtherTerminals={
                                      onCloseOtherProjectTerminals
                                    }
                                    onReorderTerminals={
                                      onReorderProjectTerminals
                                    }
                                    onTerminalMetaChange={onTerminalMetaChange}
                                  />
                                </div>
                              );
                            })}
                            <div
                              className="relative flex min-h-0 min-w-0 flex-row"
                              style={{ gridArea: "main" }}
                            >
                              <div className="relative min-h-0 min-w-0 flex-1">
                                {tabs.map((tab) => (
                                  <div
                                    key={tab.id}
                                    data-workspace-tab={tab.id}
                                    aria-hidden={
                                      tab.id !== activeTabId || monoCovers
                                    }
                                    className={
                                      tab.id === activeTabId && !monoCovers
                                        ? "absolute inset-0 flex h-full min-h-0 flex-col"
                                        : "hidden"
                                    }
                                  >
                                    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                                      <PaneTree
                                        {...sessionPaneProps}
                                        onOpenMono={onOpenMono}
                                        visible={
                                          tab.id === activeTabId &&
                                          !inboxViewOpen &&
                                          !monoCovers
                                        }
                                        layout={tab.layout}
                                        sessions={sessions}
                                        editorPanes={[
                                          ...tab.editorPanes,
                                          ...(tab.terminalPanes ?? []),
                                        ]}
                                        dirtyFileIds={dirtyFiles}
                                        fileErrorCounts={fileErrorCounts}
                                        focusedId={
                                          tab.id === activeTabId &&
                                          !monoViewId &&
                                          !inboxViewOpen &&
                                          !tab.diffFocused &&
                                          !projectTerminalFocused
                                            ? tab.focusedId
                                            : ""
                                        }
                                        addToChatSessionId={
                                          tab.id === activeTabId
                                            ? active?.id
                                            : undefined
                                        }
                                        composerFocused={
                                          composerFocused &&
                                          !projectTerminalFocused &&
                                          !monoViewId
                                        }
                                        composerFocusToken={composerFocusToken}
                                        onSelectFile={onSelectFileSurface}
                                        onCloseFile={onCloseFile}
                                        onCloseOtherFiles={onCloseOtherFiles}
                                        onPinFile={onPinFile}
                                        onReorderFiles={onReorderFiles}
                                        onFileDirtyChange={onFileDirtyChange}
                                        onFileErrorCountChange={
                                          onFileErrorCountChange
                                        }
                                        transcriptPool={transcriptPool}
                                        onRatio={(splitId, index, ratio) =>
                                          onRatio(tab.id, splitId, index, ratio)
                                        }
                                        editorNavigation={editorNavigation}
                                        onUpdatePlan={onUpdatePlan}
                                        onMovePane={onMovePane}
                                        onDetachPane={onDetachPane}
                                        onTerminalMetaChange={
                                          onTerminalMetaChange
                                        }
                                      />
                                    </div>
                                  </div>
                                ))}
                                {sessions
                                  .filter((session) =>
                                    isMonoSession(session.id),
                                  )
                                  .map((session) => {
                                    const visible = monoViewId === session.id;
                                    return (
                                      <div
                                        key={session.id}
                                        data-mono-view={session.id}
                                        aria-hidden={!visible}
                                        inert={!visible || undefined}
                                        className={
                                          visible
                                            ? "absolute inset-0 flex h-full min-h-0 flex-col"
                                            : "hidden"
                                        }
                                      >
                                        {insetLayout &&
                                        visible &&
                                        monoViewMono ? (
                                          <MonoViewActions
                                            name={monoLook(monoViewMono).name}
                                            overviewOpen={monoOverviewOpen}
                                            onToggleOverview={
                                              onToggleMonoOverview
                                            }
                                            onOpenSettings={
                                              onOpenMonoViewSettings
                                            }
                                            // The overview header's row, so both share a centre line.
                                            className="absolute right-2.5 top-0 z-10 h-10"
                                          />
                                        ) : null}
                                        <SessionPane
                                          {...sessionPaneProps}
                                          session={session}
                                          visible={visible}
                                          focused={
                                            visible &&
                                            !projectTerminalFocused &&
                                            !monoShownSessionActive
                                          }
                                          inSplit={false}
                                          addToChatTarget={visible}
                                          composerFocused={
                                            visible &&
                                            composerFocused &&
                                            !projectTerminalFocused &&
                                            !monoShownSessionActive
                                          }
                                          composerFocusToken={
                                            composerFocusToken
                                          }
                                          onShowMonoActivity={
                                            onShowMonoActivity
                                          }
                                          onOpenArtifact={onOpenMonoArtifact}
                                          onOpenDiff={onOpenMonoDiff}
                                          onCommitChanges={onCommitMonoChanges}
                                          monoActivityTurnId={
                                            monoActivityShownTurnId
                                          }
                                          onOpenMonoSession={onOpenMonoSession}
                                          monoLaunchedSessions={
                                            visible
                                              ? monoLaunchedSessions
                                              : undefined
                                          }
                                          openMonoSessionId={shownMonoSessionId}
                                          // The inset footer stays under a
                                          // Mono and shows its usage.
                                          monoComposerUsage={!insetLayout}
                                        />
                                      </div>
                                    );
                                  })}
                              </div>
                            </div>
                          </div>
                          {[...linkedWorkItemPanels.values()].map((panel) => (
                            <LinkedWorkItemPanel
                              repairSessions={repairSessions}
                              onRepairChecks={onRepairChecks}
                              onOpenSession={(sessionId) => {
                                closeLinkedWorkItemPanel(panel.sessionId);
                                onOpenInboxSession(sessionId);
                              }}
                              key={panel.sessionId}
                              target={panel.item}
                              cwd={panel.cwd}
                              recents={recents}
                              visible={
                                !searchViewOpen &&
                                !settingsOpen &&
                                !inboxViewOpen &&
                                !notesViewOpen &&
                                !automationsViewOpen &&
                                !learnViewOpen &&
                                !playViewOpen &&
                                !monoViewId &&
                                activeLinkedWorkItemPanel?.sessionId ===
                                  panel.sessionId
                              }
                              onClose={() =>
                                closeLinkedWorkItemPanel(panel.sessionId)
                              }
                            />
                          ))}
                        </main>
                      </div>
                      {monoCovers ? monoOverviewPanel : null}
                      {monoSettingsDialog}
                    </div>
                  </div>
                  {searchViewOpen ||
                  (insetLayout && openAppViews.includes("search")) ? (
                    <AppViewSurface active={searchViewOpen}>
                      <SearchView
                        tabbed={insetLayout}
                        open={searchViewOpen}
                        cwd={gitCwd}
                        recents={recents}
                        history={projectHistory}
                        sessions={sessions.filter((session) => !session.inboxAsk)}
                        focusToken={searchViewFocusToken}
                        besideRail={
                          insetLayout || projectRailOpen || compactProjectRail
                        }
                        compactRail={!insetLayout && compactRailActive}
                        onClose={onLeaveSearch}
                        onToggleSidebar={onToggleSidebar}
                        onOpenFile={onOpenFile}
                        onOpenSession={(sessionId, blockId, query) => {
                          if (blockId)
                            requestTranscriptJump(sessionId, blockId, query);
                          void onSelectHistorySession(sessionId);
                        }}
                        onOpenProject={onSelectProject}
                      />
                    </AppViewSurface>
                  ) : null}
                  <div className="hidden" aria-hidden>
                    {sessions
                      .filter((session) => session.inboxAsk)
                      .map((session) => {
                        const visible =
                          (inboxViewOpen || !!memoryAsk) &&
                          inboxAskPortal?.sessionId === session.id;
                        return (
                          <SessionSurface
                            key={session.id}
                            host={visible ? inboxAskPortal.host : undefined}
                          >
                            <SessionPane
                              {...sessionPaneProps}
                              session={session}
                              visible={visible}
                              focused={visible}
                              inSplit={false}
                              composerFocused={composerFocused}
                              composerFocusToken={composerFocusToken}
                            />
                          </SessionSurface>
                        );
                      })}
                  </div>
                  {inboxFeatureOn &&
                  (inboxViewOpen ||
                    (insetLayout && openAppViews.includes("inbox"))) ? (
                    <AppViewSurface active={inboxViewOpen}>
                      <InboxView
                        tabbed={insetLayout}
                        active={inboxViewOpen}
                        cwd={sidebarCwd}
                        scopeProject={appViewScope}
                        recents={recents}
                        besideRail={
                          insetLayout || projectRailOpen || compactProjectRail
                        }
                        compactRail={!insetLayout && compactRailActive}
                        onClose={onLeaveInbox}
                        onToggleSidebar={onToggleSidebar}
                        onStart={onStartInboxItem}
                        onAsk={onAskInboxItem}
                        onAskRestart={onRestartInboxAsk}
                        onAskMount={setInboxAskPortal}
                        sessions={inboxRelatedSessions}
                        repairSessions={repairSessions}
                        onRepairChecks={onRepairChecks}
                        onOpenSession={onOpenInboxSession}
                        onOpenIntegrations={onOpenInboxIntegrations}
                      />
                    </AppViewSurface>
                  ) : null}
                  {notesUiEnabled &&
                  (notesViewOpen ||
                    (insetLayout && openAppViews.includes("notes"))) ? (
                    <AppViewSurface active={notesViewOpen}>
                      <NotesView
                        tabbed={insetLayout}
                        active={notesViewOpen}
                        besideRail={
                          insetLayout || projectRailOpen || compactProjectRail
                        }
                        compactRail={!insetLayout && compactRailActive}
                        cwd={projectCwd}
                        scopeProject={appViewScope}
                        recents={recents}
                        onClose={onLeaveNotes}
                        onToggleSidebar={onToggleSidebar}
                      />
                    </AppViewSurface>
                  ) : null}
                  {automationsFeatureOn &&
                  (automationsViewOpen ||
                    (insetLayout && openAppViews.includes("automations"))) ? (
                    <AppViewSurface active={automationsViewOpen}>
                      <AutomationsView
                        tabbed={insetLayout}
                        besideRail={
                          insetLayout || projectRailOpen || compactProjectRail
                        }
                        compactRail={!insetLayout && compactRailActive}
                        cwd={projectCwd}
                        scopeProject={appViewScope}
                        recents={recents}
                        onClose={onLeaveAutomations}
                        onToggleSidebar={onToggleSidebar}
                        onLaunch={(automation, run) =>
                          launchAutomation(automation, run, true)
                        }
                        onOpenSession={onOpenAutomationSession}
                        onOpenMono={monosEnabled ? async (monoId) => {
                          await onOpenMono(monoId);
                          if (monoViewIdRef.current !== findMono(monoId)?.sessionId) return;
                          setMonoShownSession(null);
                          setMonoOverviewDocument(null);
                          setMonoOverviewTab("habits");
                          setMonoOverviewOpen(true);
                        } : undefined}
                      />
                    </AppViewSurface>
                  ) : null}
                  {learnFeatureOn &&
                  (learnViewOpen ||
                    (insetLayout && openAppViews.includes("learn"))) ? (
                    <AppViewSurface active={learnViewOpen}>
                      <LearnView
                        tabbed={insetLayout}
                        active={learnViewOpen && !playDockOpen}
                        besideRail={
                          insetLayout || projectRailOpen || compactProjectRail
                        }
                        compactRail={!insetLayout && compactRailActive}
                        onClose={onLeaveLearn}
                        onToggleSidebar={onToggleSidebar}
                      />
                    </AppViewSurface>
                  ) : null}
                  {gamesFeatureOn &&
                  (playViewOpen ||
                    (insetLayout && openAppViews.includes("play"))) ? (
                    <AppViewSurface active={playViewOpen}>
                      <PlayView
                        tabbed={insetLayout}
                        active={playViewOpen && !playDockOpen}
                        besideRail={
                          insetLayout || projectRailOpen || compactProjectRail
                        }
                        compactRail={!insetLayout && compactRailActive}
                        onClose={onLeavePlay}
                        onToggleSidebar={onToggleSidebar}
                      />
                    </AppViewSurface>
                  ) : null}
                  {settingsOpen ? (
                    <SettingsView
                      section={settingsSection}
                      onShowSetup={() => {
                        showOnboarding();
                        setSettingsOpen(false);
                        onNewChatWithPrompt(isLocalProject(sidebarCwd) ? sidebarCwd : "~", "");
                      }}
                      anchor={settingsAnchor}
                      notificationProjectPath={notificationProjectPath}
                      notificationSettingsRequest={notificationSettingsRequest}
                      projectRequest={settingsProject}
                      recents={recents}
                      cwd={sidebarCwd}
                      sessions={sidebarHistory}
                      liveSessions={liveChats}
                      onRemoveWorktree={onRemoveWorktree}
                      onCheckWorktreeRemoval={onCheckWorktreeRemoval}
                      onDeleteWorktreeSessions={onDeleteWorktreeSessions}
                      besideRail
                      headerHost={insetLayout ? settingsHeaderHost : undefined}
                      onClose={onCloseSettings}
                      onReload={onReload}
                      onSelectSection={onSelectSettingsSection}
                      onOpenSession={onOpenArchivedSession}
                      onArchiveSession={onArchiveHistorySession}
                      onDeleteSession={onDeleteHistorySession}
                      onRestoreProject={onRestoreProject}
                      onArchiveProject={(path) =>
                        void onRemoveProjectAsked(path, { purgeData: false })
                      }
                      onDeleteProject={(path) =>
                        void onRemoveProjectAsked(path, { purgeData: true })
                      }
                      onOpenWhatsNew={onOpenWhatsNew}
                      collapsedProjectRailMode={collapsedProjectRailMode}
                      onCollapsedProjectRailModeChange={
                        setCollapsedProjectRailMode
                      }
                      projectRailSort={projectRailSort}
                      onProjectRailSortChange={setProjectRailSort}
                    />
                  ) : null}
                  {insetLayout ? null : usageFooter}
                </div>
                {insetLayout ? (
                  // Part of the card: the project tools beside the
                  // workspace, behind a hairline.
                  <div
                    ref={setRightPanelRef}
                    inert={rightPanelClosing || undefined}
                    className={
                      insetRightPanelShown
                        ? "relative flex h-full shrink-0 flex-col overflow-hidden border-l border-stroke"
                        : "hidden"
                    }
                  >
                    <div
                      ref={setRightPanelHost}
                      aria-label="Project tools"
                      className="flex min-h-0 flex-1 flex-col"
                    />
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="Resize right sidebar"
                      aria-valuenow={rightPanelResize.width}
                      aria-valuemin={RIGHT_PANEL_WIDTH_MIN}
                      aria-valuemax={RIGHT_PANEL_WIDTH_MAX}
                      className={`absolute inset-y-0 -left-px z-10 w-1.5 cursor-col-resize touch-none ${
                        rightPanelResize.dragging
                          ? "bg-content/15"
                          : "hover:bg-content/10"
                      }`}
                      onPointerDown={rightPanelResize.onPointerDown}
                      onDoubleClick={rightPanelResize.onDoubleClick}
                    />
                  </div>
                ) : null}
              </div>
              {insetLayout
                ? (usageFooter ??
                  // Settings has no footer, so the card runs down to the same
                  // gutter as its right edge.
                  <div
                    className={`${settingsOpen ? "h-1.5" : "h-[30px]"} shrink-0`}
                  />)
                : null}
            </div>
          </div>

          {gamesFeatureOn && playDockOpen && (
            <GamesDock
              busy={busyTurnIds.size > 0}
              belowMenu={!IS_MAC && titleBarInBody && !chromeSurfaceOpen}
              onClose={closePlayDock}
            />
          )}
          {filePickerOpen ? (
            <FilePicker
              key={filePickerResetToken}
              open
              cwd={filesCwd}
              openPaths={openFilePaths}
              initialQuery={filePickerInitialQuery}
              onOpenFile={onOpenFile}
              onRunAction={onReload}
              onClose={() => setFilePickerOpen(false)}
            />
          ) : null}

          {unmergedDialog && (
            <CloseUnmergedDialog
              open
              branch={unmergedDialog.branch}
              target={unmergedDialog.target}
              ahead={unmergedDialog.status.ahead}
              dirty={unmergedDialog.status.dirty}
              onMerge={() => {
                unmergedDialog.resolve("merge");
                setUnmergedDialog(undefined);
              }}
              onKeep={() => {
                unmergedDialog.resolve("keep");
                setUnmergedDialog(undefined);
              }}
              onDiscard={() => {
                unmergedDialog.resolve("discard");
                setUnmergedDialog(undefined);
              }}
              onCancel={() => {
                unmergedDialog.resolve("cancel");
                setUnmergedDialog(undefined);
              }}
            />
          )}
          {sessionDeleteDialog && (
            <DeleteSessionDialog
              title={sessionDeleteDialog.title}
              unusedWorktree={sessionDeleteDialog.unusedWorktree}
              onClose={(choice) => {
                sessionDeleteDialog.resolve(choice);
                setSessionDeleteDialog(undefined);
              }}
            />
          )}
          <RunpodProgressSlot
            footerHidden={usageFooter === null}
            onOpenChat={onOpenApprovalSession}
          />
          <HarnessUpdateNotice onHeightChange={setHarnessUpdateHeight} />
          <AccountHealthNotice
            bottomOffset={42 + (harnessUpdateHeight ? harnessUpdateHeight + 8 : 0)}
            onOpenSettings={(section) => openSettings(
              section === "agents" ? "projects" : section,
              section === "providers" ? "provider-accounts" : undefined,
            )}
          />
          <NewLayoutNotice
            topOffset={
              12 + (reminderNoticesHeight ? reminderNoticesHeight + 8 : 0)
            }
            onHeightChange={setNewLayoutNoticeHeight}
          />
          <HealthPanel sessions={liveChats} sleep={sleep}
            inboxAskId={inboxAskPortal?.sessionId} onOpenInbox={onOpenInbox}
            monoViewId={monoViewId} onFocusPane={onFocusPane} onOpenChat={onOpenApprovalSession}
            onNavigate={() => {
              setFilePickerOpen(false);
              setSettingsOpen(false);
              setComposerFocusToken((token) => token + 1);
            }}
          />
          <MachineHealthNotices
            store={sessionState} sleep={sleep}
            onStop={onStop} onOpenChat={onOpenApprovalSession}
            onOpenSettings={openSettings} onShowAsk={setMemoryAsk}
            onPressureChange={transcriptPool.setResourcePressure}
            chipHost={pressureChipHost}
            insetChip={insetLayout}
          />
          {smokeLedgerOn ? (
            <NeedsSmokeLedger
              ledger={needs.ledger}
              version={needs.ledgerVersion}
            />
          ) : null}
          <ApprovalToasts
            notices={hiddenApprovalToasts}
            topOffset={
              12 +
              (reminderNoticesHeight ? reminderNoticesHeight + 8 : 0) +
              (newLayoutNoticeHeight ? newLayoutNoticeHeight + 8 : 0)
            }
            onFocusSession={onOpenApprovalSession}
            onApproval={onApproval}
          />
          {remindersFeatureOn ? (
            <ReminderNotices
              reminders={sessionReminders.due}
              error={sessionReminders.error}
              onOpen={sessionReminders.open}
              onSnooze={sessionReminders.schedule}
              onDismiss={sessionReminders.cancel}
              onRetry={sessionReminders.refresh}
              onOpenSettings={() => openSettings("notifications", "notifications")}
              onHeightChange={setReminderNoticesHeight}
            />
          ) : null}
          <ProjectHomeHost
            onOpenMono={onOpenMono}
            liveSessions={liveChats}
            onOpenSession={onOpenApprovalSession}
            onNewChat={onNewChatWithPrompt}
          />
          {onboarding && (
            <Suspense fallback={null}>
              <SetupSentence
                open={!!active && !chromeSurfaceOpen && !monoCovers &&
                  activeTab?.focusedId === active.id && !isRemoteProjectPath(active.cwd) &&
                  !monoForSession(active.id) && !active.inboxAsk && !active.ephemeral &&
                  !active.blocks.length && !active.worktreeRemoved && !isPastMonoChat(active.id)}
                sessionId={active?.id ?? ""}
                cwd={active?.cwd ?? "~"}
                selected={active?.harness ?? "claude"}
                accountId={active?.providerAccountId}
                onPickProject={pickProject}
                onRuntimeModeChange={mode => active && onRuntimeModeChange(active.id, mode)}
                onChoose={(id, model) => active && onModelChange(active.id, id, model, model === chosenModelId(id, active.cwd))}
                onFocusComposer={() => {
                  setProjectTerminalFocused(false);
                  setComposerFocused(true);
                  setComposerFocusToken(token => token + 1);
                }}
              />
            </Suspense>
          )}
          <MoveInOffer onReload={onReload} />
          {whatsNewVersion ? (
            <WhatsNewDialog
              version={whatsNewVersion}
              onClose={() => setWhatsNewVersion(null)}
            />
          ) : null}
          {remoteProjectDialogOpen ? (
            <AddRemoteProjectDialog
              onCancel={() => setRemoteProjectDialogOpen(false)}
              onOpen={(key) => {
                setRemoteProjectDialogOpen(false);
                onSelectProject(key);
              }}
            />
          ) : null}
          {providerSignInRequest ? (
            <ProviderSignInDialog
              key={providerSignInRequest.key}
              harness={providerSignInRequest.harness}
              onClose={() => setProviderSignInRequest(null)}
            />
          ) : null}
        </div>
        <TranscriptPoolOutlet pool={transcriptPool} />
      </OrchestrationWorkers.Provider>
    </OrchestrationActions.Provider>
    </SessionStateContext.Provider>
    </HealthSignInProvider>
  );
}
/** The listed host chat a tab shows; none for this app's own chats. */
function hostChatOf(session: Session) {
  const hostId = isRemoteProjectPath(session.cwd)
    ? remoteSessionFor(session.id)
    : undefined;
  return hostId ? cachedRemoteSessionSummary(session.cwd, hostId) : undefined;
}

function conversationTitle(session: Session): string {
  const remote = hostChatOf(session);
  const title = sessionDisplayTitle(
    remote?.title ?? session.title,
    remote?.harness ?? session.harness,
  );
  return title === "New session" ? "" : title;
}

function lastUserBlockId(session: Session): string | undefined {
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    if (session.blocks[i]?.role === "user") return session.blocks[i]?.id;
  }
  return undefined;
}

function providerSignInRequestKey(session: Session): string {
  const lastBlockId = session.blocks[session.blocks.length - 1]?.id;
  return `${session.id}:${lastUserBlockId(session) ?? lastBlockId ?? "auth"}`;
}

function selectedChangePath(
  tab: WorkspaceTab,
  gitCwd?: string,
): string | undefined {
  const file = focusedFileTab(tab);
  if (!file || !isFilesystemTab(file) || !file.review) return undefined;
  return displayPath(file.path, gitCwd || file.cwd);
}

function selectedChangeKind(tab: WorkspaceTab): GitFileDiffKind | undefined {
  const file = focusedFileTab(tab);
  return file?.review ? file.changeKind : undefined;
}

function selectedCommitSha(tab: WorkspaceTab): string | undefined {
  const focused = focusedFileTab(tab);
  if (focused && isCommitTab(focused)) return focused.commit.sha;
  for (const pane of tab.editorPanes) {
    const file = pane.files.find((entry) => entry.id === pane.activeFileId);
    if (file && isCommitTab(file)) return file.commit.sha;
  }
}

function isBlankWorkspaceTab(tab: WorkspaceTab, sessions: Session[]): boolean {
  if (tab.editorPanes.some((pane) => pane.files.length > 0)) return false;
  if ((tab.terminalPanes ?? []).some((pane) => pane.files.length > 0))
    return false;
  const ids = leafIds(tab.layout);
  if (ids.length !== 1) return false;
  if (remoteSessionFor(ids[0]) || remotePendingWorktree(ids[0])) return false;
  return isBlankSession(sessions.find((entry) => entry.id === ids[0]));
}

function toTitleTab(
  tab: WorkspaceTab,
  sessions: Session[],
  dirtyFiles: Set<string>,
  unseenFinishedIds: ReadonlySet<string>,
  needsBySession: ReadonlyMap<string, NeedsKind>,
  engineWork: Pick<EngineChatWork, "doneIds" | "tabs" | "working" | "waitingTabs">,
): TitleTab {
  const paneIds = leafIds(tab.layout);
  const multiPane = paneIds.length > 1;
  const tabSessions = paneIds
    .map((id) => sessions.find((session) => session.id === id))
    .filter((session): session is Session => session != null);
  const sessionFocused = tabSessions.some(
    (session) => session.id === tab.focusedId,
  );
  const fileFocused =
    !sessionFocused &&
    (tab.editorPanes.some((pane) => pane.id === tab.focusedId) ||
      (tab.terminalPanes ?? []).some((pane) => pane.id === tab.focusedId));
  const focused =
    sessions.find((session) => session.id === tab.focusedId) ?? tabSessions[0];

  const seen = new Set<HarnessId>();
  const harnesses: HarnessId[] = [];
  const doneSeen = new Set<HarnessId>();
  const doneHarnesses: HarnessId[] = [];
  const ordered = focused
    ? [focused, ...tabSessions.filter((session) => session.id !== focused.id)]
    : tabSessions;
  let needs: NeedsKind | undefined;
  for (const session of ordered) {
    const kind = needsBySession.get(session.id);
    if (
      kind &&
      (!needs || NEEDS_KINDS.indexOf(kind) < NEEDS_KINDS.indexOf(needs))
    ) {
      needs = kind;
    }
    const chatId = engineWork.tabs.get(session.id);
    const done = chatId ? engineWork.doneIds.has(chatId) : unseenFinishedIds.has(session.id);
    if (done && !doneSeen.has(session.harness)) {
      doneSeen.add(session.harness);
      doneHarnesses.push(session.harness);
    }
    if (seen.has(session.harness)) continue;
    seen.add(session.harness);
    harnesses.push(session.harness);
  }

  const files: string[] = [];
  const seenKeys = new Set<string>();
  const pushFile = (file: FilePaneTab) => {
    const key = file.terminal
      ? `terminal:${file.id}`
      : file.plan
        ? `plan:${file.plan.blockId}`
        : file.releaseNotes
          ? `release-notes:${file.releaseNotes.version}`
          : file.path;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    files.push(
      file.plan?.title?.trim() ||
        (file.releaseNotes
          ? releaseNotesTitle(file.releaseNotes.version)
          : file.terminal
            ? terminalTabLabel(file)
            : basename(file.path)),
    );
  };
  const focusedPane =
    tab.editorPanes.find((pane) => pane.id === tab.focusedId) ??
    (tab.terminalPanes ?? []).find((pane) => pane.id === tab.focusedId);
  const otherPanes = [
    ...tab.editorPanes.filter((pane) => pane.id !== focusedPane?.id),
    ...(tab.terminalPanes ?? []).filter((pane) => pane.id !== focusedPane?.id),
  ];
  const panes = focusedPane ? [focusedPane, ...otherPanes] : otherPanes;
  for (const pane of panes) {
    const active = pane.files.find((file) => file.id === pane.activeFileId);
    if (active) pushFile(active);
  }
  for (const pane of panes) {
    for (const file of pane.files) pushFile(file);
  }

  const more = tabSessions
    .filter((session) => session.id !== focused?.id)
    .map(conversationTitle)
    .filter(Boolean);

  const hasTerminal = (tab.terminalPanes ?? []).some((pane) =>
    pane.files.some(isTerminalTab),
  );
  const focusedFile = focusedFileTab(tab);
  const busyHarnesses = workingHarnesses(ordered, needsBySession, Date.now(), engineWork.working);

  return {
    id: tab.id,
    project: focused
      ? projectName(localFolderFor(focused.cwd))
      : focusedFile
        ? projectName(focusedFile.projectCwd ?? focusedFile.cwd)
        : "~",
    title: focused ? conversationTitle(focused) : "",
    startedOnPhone: !!focused && hostChatOf(focused)?.startedOn === "phone",
    more,
    sessionCount: tabSessions.length,
    sessionIds: tabSessions.map((session) => session.id),
    harnesses,
    busyHarnesses,
    waitingHarnesses: waitingHarnesses(
      ordered,
      needsBySession,
      busyHarnesses,
      Date.now(),
      engineWork.working,
      engineWork.waitingTabs,
    ),
    doneHarnesses,
    needs,
    files,
    multiPane,
    fileFocused,
    blank: isBlankWorkspaceTab(tab, sessions),
    dirty: tab.editorPanes.some((pane) =>
      pane.files.some(
        (file) => isFilesystemTab(file) && dirtyFiles.has(file.id),
      ),
    ),
    terminal: hasTerminal && harnesses.length === 0,
    previewFileId: previewWorkspaceFile(tab)?.id,
    groupId: tab.groupId,
  };
}

function dropOpenFiles(
  tab: WorkspaceTab,
  shouldDrop: (path: string) => boolean,
): WorkspaceTab {
  let layout = tab.layout;
  let focusedId = tab.focusedId;
  const editorPanes: EditorPane[] = [];
  for (const pane of tab.editorPanes) {
    const files = pane.files.filter(
      (file) => !isFilesystemTab(file) || !shouldDrop(file.path),
    );
    if (files.length === 0) {
      const sibling = siblingLeafId(layout, pane.id);
      const withoutPane = removePane(layout, pane.id);
      if (withoutPane) {
        layout = withoutPane;
        if (focusedId === pane.id)
          focusedId = sibling ?? firstLeafId(withoutPane);
      }
      continue;
    }
    editorPanes.push({
      ...pane,
      files,
      activeFileId: files.some((file) => file.id === pane.activeFileId)
        ? pane.activeFileId
        : files[0].id,
    });
  }
  return { ...tab, layout, focusedId, editorPanes };
}

function nudgeWorkspace(cwd?: string) {
  invalidateProjectFiles(cwd);
  notifyDirsChanged();
}

function nudgeOpenEditors(event: HarnessEvent, cwd: string) {
  if (event.type !== "tool.updated") return;
  const completed = event.status === "completed" || event.status === "success";

  const kind = event.kind?.trim().toLowerCase();
  if (kind === "execute" || event.preview?.kind === "shell") {
    if (!completed) return;
    nudgeWatchedFiles();
    window.setTimeout(() => nudgeWatchedFiles(), 150);
    notifyGitChanged({ cwd });
    nudgeWorkspace(cwd);
    window.setTimeout(() => nudgeWorkspace(cwd), 150);
    return;
  }

  if (!isEditTool(event.kind, event.title, event.preview)) return;
  const resolved = [
    ...(event.paths ?? []),
    ...(event.preview?.path ? [event.preview.path] : []),
  ]
    .map((path) => resolveWorkspacePath(path, cwd) ?? path)
    .filter((path, index, paths) => paths.indexOf(path) === index);
  if (completed) {
    // A successful edit is authoritative. Reload it even if a startup race or
    // coarse filesystem timestamp makes the mtime appear unchanged.
    invalidateWatchedFiles(resolved.length > 0 ? resolved : undefined);
  } else if (resolved.length > 0) {
    nudgeWatchedFiles(resolved);
  }
  if (completed) {
    window.setTimeout(
      () => nudgeWatchedFiles(resolved.length > 0 ? resolved : undefined),
      150,
    );
    notifyGitChanged({ cwd });
    nudgeWorkspace(cwd);
  }
}

function sameSettings(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}
