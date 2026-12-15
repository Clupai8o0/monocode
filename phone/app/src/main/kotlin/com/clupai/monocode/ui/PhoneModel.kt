package com.clupai.monocode.ui

import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.SessionSummary
import kotlinx.coroutines.flow.StateFlow

/** Where the app is. Back goes Chat -> Sessions -> Projects; Pair has no back. */
sealed interface Screen
{
    data object Pair : Screen
    data object Projects : Screen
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
    val pairing: StateFlow<Pairing?>
    val host: StateFlow<HostDescriptor?>
    /** The link for what is on screen now. */
    val link: StateFlow<Link>
    val projects: StateFlow<List<HostProject>?>
    /** The open project's sessions (Screen.Sessions), else null. */
    val sessions: StateFlow<List<SessionSummary>?>
    /** The open chat (Screen.Chat), else null. */
    val session: StateFlow<HostSession?>
    /** A short message for a snackbar, e.g. "Couldn't send: ...". Cleared by [dismissNotice]. */
    val notice: StateFlow<String?>
    /** True while a pair attempt is checking the host. */
    val pairingBusy: StateFlow<Boolean>

    fun pair(baseUrl: String, token: String, name: String)
    fun unpair()
    fun openProject(project: HostProject)
    fun openSession(summary: SessionSummary)
    /** Returns false when there is nowhere to go back to (the activity then finishes). */
    fun back(): Boolean
    fun refresh()

    /**
     * The composer text per session, kept while the user moves around so nothing typed is lost. Messages the host
     * didn't take wait in [unsent] until their chat is on screen, which merges them into its composer with
     * [takeUnsent]. Both are cleared when the pairing changes.
     */
    fun draft(sessionId: String): String
    fun saveDraft(sessionId: String, text: String)
    val unsent: StateFlow<Map<String, Unsent>>
    fun takeUnsent(sessionId: String): String?

    fun send(text: String)

    /*
     * The actions below carry the runId the screen showed when the user tapped, never the latest one, so a tap on
     * run A's card can't act on run B (request ids restart per run). The host refuses a stale runId.
     */
    fun stop(runId: String)
    fun approve(runId: String, requestId: Int, decision: Decision)
    /** [answers]: question id -> chosen option ids; [custom]: question id -> typed text. */
    fun answer(runId: String, requestId: Int, answers: Map<String, List<String>>, custom: Map<String, String>)
    fun skipQuestion(runId: String, requestId: Int)
    fun dismissNotice()
}

/** Refused text waiting for its chat. [serial] changes on every refusal, so the same text refused twice still shows. */
data class Unsent(val text: String, val serial: Long)
