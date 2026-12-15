package com.clupai.monocode

import android.content.Context
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.DiskCache
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.LiveSession
import com.clupai.monocode.core.LiveSessionList
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.ui.PhoneModel
import com.clupai.monocode.ui.Screen
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * The app's one [PhoneModel]. It owns the pairing, the disk cache and at most one live loop: the open project's
 * session list or the open chat. Loops run only while the app is in front ([resume] / [pause]), so a closed app
 * holds no connection.
 */
@OptIn(FlowPreview::class)
class RealPhoneModel(context: Context) : PhoneModel
{
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)
    private val cache = DiskCache(File(context.filesDir, "host-cache"))

    private var client: HostClient? = null
    private var liveList: LiveSessionList? = null
    private var liveChat: LiveSession? = null
    private var mirror: Job? = null
    private var foreground = false

    override val screen = MutableStateFlow<Screen>(Screen.Pair)
    override val pairing = MutableStateFlow<Pairing?>(null)
    override val host = MutableStateFlow<HostDescriptor?>(null)
    override val link = MutableStateFlow<Link>(Link.Connecting)
    override val projects = MutableStateFlow<List<HostProject>?>(null)
    override val sessions = MutableStateFlow<List<SessionSummary>?>(null)
    override val session = MutableStateFlow<HostSession?>(null)
    override val notice = MutableStateFlow<String?>(null)
    override val pairingBusy = MutableStateFlow(false)

    init {
        val saved = prefs.getString("pairing", null)?.let {
            runCatching { HostJson.decodeFromString(Pairing.serializer(), it) }.getOrNull()
        }
        if (saved != null) {
            pairing.value = saved
            client = HostClient(saved)
            host.value = prefs.getString("host", null)?.let {
                runCatching { HostJson.decodeFromString(HostDescriptor.serializer(), it) }.getOrNull()
            }
            // Drawn from disk before the first frame; the network refreshes it on resume.
            projects.value = cache.projects()
            screen.value = Screen.Projects
        }
    }

    /** The activity came to the front. */
    fun resume()
    {
        foreground = true
        startLoops()
    }

    /** The activity left the front. Every connection closes. */
    fun pause()
    {
        foreground = false
        stopLoops()
    }

    /** `monocode://pair?url=...&token=...&name=...` */
    fun pairFromLink(url: String?, token: String?, name: String?)
    {
        if (url.isNullOrBlank() || token.isNullOrBlank()) {
            notice.value = "That pairing link is missing the address or token."
            return
        }
        pair(url, token, name ?: "Phone")
    }

    override fun pair(baseUrl: String, token: String, name: String)
    {
        val url = baseUrl.trim().trimEnd('/')
        val candidate = Pairing(url, token.trim(), name.trim().ifEmpty { "Phone" })
        if (!Pairing.TOKEN.matches(candidate.token)) {
            notice.value = "That token isn't 43 characters of letters, digits, - or _."
            return
        }
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            notice.value = "The host address must start with https:// or http://."
            return
        }
        pairingBusy.value = true
        scope.launch {
            val next = HostClient(candidate)
            try {
                val described = next.describe()
                stopLoops()
                cache.clear()
                prefs.edit()
                    .putString("pairing", HostJson.encodeToString(Pairing.serializer(), candidate))
                    .putString("host", HostJson.encodeToString(HostDescriptor.serializer(), described))
                    .apply()
                client = next
                pairing.value = candidate
                host.value = described
                projects.value = null
                screen.value = Screen.Projects
                startLoops()
            } catch (error: HostError) {
                notice.value = when (error) {
                    is HostError.Unauthorized -> "The host refused that token. Pair again on the host."
                    is HostError.Network -> "Can't reach $url. Is the host running and on Tailscale?"
                    is HostError.Remote -> "The host said: ${error.message}"
                }
            } finally {
                pairingBusy.value = false
            }
        }
    }

    override fun unpair()
    {
        stopLoops()
        prefs.edit().clear().apply()
        scope.launch(Dispatchers.IO) { cache.clear() }
        client = null
        pairing.value = null
        host.value = null
        projects.value = null
        sessions.value = null
        session.value = null
        screen.value = Screen.Pair
    }

    override fun openProject(project: HostProject)
    {
        stopLoops()
        sessions.value = cache.sessions(project.id)
        screen.value = Screen.Sessions(project)
        startLoops()
    }

    override fun openSession(summary: SessionSummary)
    {
        stopLoops()
        session.value = cache.session(summary.id)
        screen.value = Screen.Chat(summary.projectId, summary.id, summary.title)
        startLoops()
    }

    override fun back(): Boolean
    {
        when (val current = screen.value) {
            is Screen.Chat -> {
                val project = projects.value?.firstOrNull { it.id == current.projectId }
                if (project == null) {
                    stopLoops()
                    screen.value = Screen.Projects
                    startLoops()
                } else {
                    openProject(project)
                }
                session.value = null
                return true
            }
            is Screen.Sessions -> {
                stopLoops()
                sessions.value = null
                screen.value = Screen.Projects
                startLoops()
                return true
            }
            else -> return false
        }
    }

    override fun refresh()
    {
        when (screen.value) {
            is Screen.Projects -> loadProjects()
            is Screen.Chat -> liveChat?.refresh()
            is Screen.Sessions -> {
                stopLoops()
                startLoops()
            }
            Screen.Pair -> Unit
        }
    }

    override fun send(text: String)
    {
        val id = openSessionId() ?: return
        if (text.isBlank()) {
            return
        }
        command("Couldn't send") { it.send(id, text) }
    }

    override fun stop()
    {
        val id = openSessionId() ?: return
        val runId = session.value?.runId ?: return
        command("Couldn't stop") { it.cancel(id, runId) }
    }

    override fun approve(requestId: Int, decision: Decision)
    {
        val id = openSessionId() ?: return
        val runId = session.value?.runId ?: return
        command("Couldn't answer the approval") { it.approve(id, runId, requestId, decision) }
    }

    override fun answer(requestId: Int, answers: Map<String, List<String>>, custom: Map<String, String>)
    {
        val id = openSessionId() ?: return
        val runId = session.value?.runId ?: return
        command("Couldn't send the answer") { it.answer(id, runId, requestId, answers, custom) }
    }

    override fun skipQuestion(requestId: Int)
    {
        val id = openSessionId() ?: return
        val runId = session.value?.runId ?: return
        command("Couldn't skip the question") { it.skipQuestion(id, runId, requestId) }
    }

    override fun dismissNotice()
    {
        notice.value = null
    }

    private fun openSessionId(): String? = (screen.value as? Screen.Chat)?.sessionId

    private fun command(failure: String, run: suspend (HostClient) -> Unit)
    {
        val current = client ?: return
        scope.launch {
            try {
                run(current)
                liveChat?.refresh()
            } catch (error: HostError) {
                if (error is HostError.Unauthorized) {
                    link.value = Link.Unauthorized
                }
                notice.value = "$failure: ${error.message}"
            }
        }
    }

    private fun loadProjects()
    {
        val current = client ?: return
        scope.launch {
            link.value = Link.Connecting
            try {
                val list = current.projects()
                projects.value = list
                link.value = Link.Online
                withContext(Dispatchers.IO) { cache.putProjects(list) }
            } catch (error: HostError) {
                link.value = when (error) {
                    is HostError.Unauthorized -> Link.Unauthorized
                    else -> Link.Offline(error.message ?: "Can't reach the host")
                }
            }
        }
    }

    private fun startLoops()
    {
        val current = client ?: return
        if (!foreground) {
            return
        }
        when (val now = screen.value) {
            Screen.Pair -> Unit
            Screen.Projects -> loadProjects()
            is Screen.Sessions -> {
                val live = LiveSessionList(current, now.project.id, scope)
                liveList = live
                live.start(sessions.value)
                mirror = scope.launch {
                    launch { live.link.collect { link.value = it } }
                    launch { live.state.collect { sessions.value = it } }
                    launch {
                        live.state.filterNotNull().debounce(500).collect {
                            withContext(Dispatchers.IO) { cache.putSessions(now.project.id, it) }
                        }
                    }
                }
            }
            is Screen.Chat -> {
                val live = LiveSession(current, now.sessionId, scope)
                liveChat = live
                live.start(session.value)
                mirror = scope.launch {
                    launch { live.link.collect { link.value = it } }
                    launch { live.state.collect { session.value = it } }
                    launch {
                        live.state.filterNotNull().debounce(1_000).collect {
                            withContext(Dispatchers.IO) { cache.putSession(it) }
                        }
                    }
                }
            }
        }
    }

    private fun stopLoops()
    {
        mirror?.cancel()
        mirror = null
        liveList?.stop()
        liveList = null
        liveChat?.stop()
        liveChat = null
    }
}
