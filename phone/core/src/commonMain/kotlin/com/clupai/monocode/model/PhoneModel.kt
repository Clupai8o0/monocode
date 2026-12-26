package com.clupai.monocode.model

import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.CourseOutline
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.learn.ReviewQueue
import kotlinx.coroutines.flow.StateFlow

/**
 * Back goes Chat -> where it was opened -> Projects, or Recall -> where it was opened. Pair has no back. Chats and
 * Projects lie next to each other: [PhoneModel.openTab] goes from one to the other.
 */
sealed interface Screen
{
    data object Pair : Screen
    data object Chats : Screen
    data object Projects : Screen
    data object Recall : Screen
    data class Sessions(val project: HostProject) : Screen
    data class Chat(val projectId: String, val sessionId: String, val title: String) : Screen
}

/**
 * Everything the screens read and do. Screens never call the host directly.
 * Lists and sessions are null until the first value (from disk or network) arrives.
 * Every action returns at once; failures show up in [notice].
 */
interface PhoneModel
{
    val screen: StateFlow<Screen>
    /** How this phone reaches the machine on screen. */
    val pairing: StateFlow<Pairing?>
    /** Every machine this phone is connected to, by name. One of them is on screen. */
    val machines: StateFlow<List<PhoneMachine>>
    val pairingConfirmation: StateFlow<PairingConfirmation?>
    val host: StateFlow<HostDescriptor?>
    /** The link for what is on screen now. */
    val link: StateFlow<Link>
    val projects: StateFlow<List<HostProject>?>
    /** Verified project PNGs, keyed by the hash in the look and shared across machines. */
    val icons: StateFlow<Map<String, ByteArray>>
    /** The open project's sessions (Screen.Sessions), else null. */
    val sessions: StateFlow<List<SessionSummary>?>
    /** The open chat (Screen.Chat), else null. */
    val session: StateFlow<HostSession?>
    /** A short message for a snackbar, e.g. "Couldn't send: ...". Cleared by [dismissNotice]. */
    val notice: StateFlow<String?>
    /** True while a pair attempt is checking the host. */
    val pairingBusy: StateFlow<Boolean>

    /** Every machine's chats and projects. Stays empty on a phone that shows one machine at a time. */
    val feed: StateFlow<Feed>
    /** Screen.Chats or Screen.Projects. */
    fun openTab(tab: Screen)
    /** Opens it on its own machine. */
    fun openChat(chat: FeedChat)
    fun openProject(project: FeedProject)
    /** Answers what [chat] showed as waiting; the host refuses it when that is no longer what waits. */
    fun approve(chat: FeedChat, decision: Decision)
    fun answer(chat: FeedChat, answers: Map<String, List<String>>, custom: Map<String, String>)

    fun pair(baseUrl: String, token: String, name: String)
    /** Forgets the machine on screen and everything saved for it, then shows the next one. */
    fun unpair()
    fun openMachine(id: String)
    fun openProject(project: HostProject)
    fun openSession(summary: SessionSummary)
    /** Returns false when there is nowhere to go back to (the activity then finishes). */
    fun back(): Boolean
    fun refresh()

    val recall: StateFlow<RecallState>
    /** Non-null while a change of pairing would discard answers that only exist on this phone. */
    val discardRecall: StateFlow<((Boolean) -> Unit)?>
    fun openRecall()
    /** Carry the displayed card so a stale tap cannot mark the next card. */
    fun answerRecall(item: ReviewItem, result: CardResult)

    /**
     * The composer text per session, kept while the user moves around so nothing typed is lost. Messages the host
     * didn't take wait in [unsent] until their chat is on screen, which merges them into its composer with
     * [takeUnsent]. Both are cleared when the pairing changes.
     */
    fun draft(sessionId: String): String
    fun picks(sessionId: String): DraftPicks
    fun saveDraft(sessionId: String, text: String)
    val unsent: StateFlow<Map<String, Unsent>>
    fun takeUnsent(sessionId: String): String?

    fun send(text: String)

    /*
     * The actions below carry the runId the screen showed when the user tapped, never the latest one, so a tap on
     * run A's card can't act on run B (request ids restart per run). The host refuses a stale runId.
     */
    fun stop(runId: String)
    val pendingReplies: StateFlow<Set<ReplyKey>>
    fun approve(runId: String, requestId: Int, decision: Decision)
    /** [answers]: question id -> chosen option ids; [custom]: question id -> typed text. */
    fun answer(runId: String, requestId: Int, answers: Map<String, List<String>>, custom: Map<String, String>)
    fun skipQuestion(runId: String, requestId: Int)
    fun showNotice(message: String)
    fun dismissNotice()

    /** The New session sheet; null when it is closed. */
    val newSession: StateFlow<NewSessionState?>
    /**
     * Opens the sheet for a project on any machine, or moves the open one there; null takes the project used last. Its
     * machine comes on screen once a chat was started. Does nothing on a phone that shows one machine at a time.
     */
    fun openNewChat(project: FeedProject?)
    /**
     * Opens the sheet for the project of Screen.Sessions on the cached catalog and last pick at once, then loads a fresh
     * catalog. On an open sheet it is "Try again".
     */
    fun openNewSession()
    /** The sheet computes picks with NewSessionPicker and hands them here. */
    fun pickNewSession(pick: NewSessionPick)
    /** Ignored while [NewSessionState.starting]. */
    fun closeNewSession()
    /**
     * Creates a session with the current pick in the open project, closes the sheet, opens the new chat and sends
     * [firstMessage] when it isn't blank. On failure the sheet stays open with [NewSessionState.error] set; a retry of
     * the same pick reuses the command id, so a create whose answer was lost isn't started twice. The sheet can't be
     * closed while the create runs.
     */
    fun startNewSession(firstMessage: String)

    /*
     * What a screen for one project's folder reads and does, or with [cwd] for the copy of it that a chat works in. Null
     * when the machine is gone. Each screen makes its own and closes it when it goes. What the phone may do there is in
     * [FeedProject.rights] and [FeedMachine.full].
     */
    fun changes(machineId: String, projectId: String, cwd: String?): ChangesModel?
    fun files(machineId: String, projectId: String, cwd: String?): FilesModel?
    fun terminal(machineId: String, projectId: String, cwd: String?): TerminalModel?
    fun newProject(machineId: String): NewProjectModel?

    /** Reads the last in-memory catalog for [projectId]; never touches disk or the network. */
    fun modelDisplayName(projectId: String, harness: String, modelId: String?): String
}

/** [detail] tells two machines with one name apart. */
data class PhoneMachine(val id: String, val name: String, val detail: String, val current: Boolean)

/**
 * What the New session sheet shows. [catalog] is null until the first one (cached or fresh) arrives; [loading] is true
 * while a fresh one is on its way. [harnesses] is what NewSessionPicker.harnesses offers for [catalog].
 * [loadError] is why the fresh catalog failed; [error] is why the last start failed. [starting] is true while the
 * create call runs.
 */
data class NewSessionState(
    val catalog: ModelCatalog? = null,
    val harnesses: List<String> = emptyList(),
    val pick: NewSessionPick? = null,
    val loading: Boolean = false,
    val starting: Boolean = false,
    val error: String? = null,
    val loadError: String? = null,
    /** Key for the first-message text in draft()/saveDraft(), so it survives the sheet closing. */
    val draftKey: String = "",
    /** What [PhoneModel.openNewChat] opened it for. */
    val project: FeedProject? = null,
)

/** Refused text waiting for its chat. [serial] changes on every refusal, so the same text refused twice still shows. */
data class Unsent(val text: String, val serial: Long)

data class ReplyKey(val runId: String, val requestId: Int, val question: Boolean)

data class RecallState(
    val queue: ReviewQueue? = null,
    val pending: Int = 0,
    val offline: Boolean = false,
    val refreshing: Boolean = false,
    val courses: List<CourseOutline> = emptyList(),
)
