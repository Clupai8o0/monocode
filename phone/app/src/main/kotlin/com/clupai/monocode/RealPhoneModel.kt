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
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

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
    /**
     * One cache folder per pairing: a write from the old pairing's loops that is still running when the pairing
     * changes lands in the old folder, never the new one. Loops capture the cache they started with.
     */
    private val cacheRoot = File(context.filesDir, "host-cache")
    private var cache = DiskCache(File(cacheRoot, prefs.getString("cacheId", null) ?: NO_CACHE))

    private var client: HostClient? = null
    private var liveList: LiveSessionList? = null
    private var liveChat: LiveSession? = null
    private var mirror: Job? = null
    private var projectsJob: Job? = null
    private var pairJob: Job? = null
    /** Bumped by every pair attempt and by unpair, so a slow older attempt can't commit. */
    private var pairAttempt = 0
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
    override val unsent = MutableStateFlow<Map<String, String>>(emptyMap())
    private val drafts = mutableMapOf<String, String>()

    init {
        val saved = prefs.getString("pairing", null)?.let {
            runCatching { HostJson.decodeFromString(Pairing.serializer(), it) }.getOrNull()
        }
        if (saved != null) {
            if (prefs.getString("cacheId", null) == null) {
                // Paired by an older build: give this pairing its own folder.
                val cacheId = UUID.randomUUID().toString()
                prefs.edit().putString("cacheId", cacheId).apply()
                cache = DiskCache(File(cacheRoot, cacheId))
            }
            pairing.value = saved
            client = HostClient(saved)
            host.value = prefs.getString("host", null)?.let {
                runCatching { HostJson.decodeFromString(HostDescriptor.serializer(), it) }.getOrNull()
            }
            // Drawn from disk before the first frame; the network refreshes it on resume.
            projects.value = cache.projects()
            screen.value = Screen.Projects
        }
        pruneCaches()
    }

    /** Deletes every cache folder (and any file from older builds) except the current pairing's. */
    private fun pruneCaches()
    {
        val keep = prefs.getString("cacheId", null)
        scope.launch {
            saveQuietly {
                cacheRoot.listFiles()?.filter { it.name != keep }?.forEach { it.deleteRecursively() }
            }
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
        pairJob?.cancel()
        val attempt = ++pairAttempt
        pairingBusy.value = true
        pairJob = scope.launch {
            val next = HostClient(candidate)
            try {
                val described = next.describe()
                if (attempt != pairAttempt) {
                    return@launch
                }
                // Nothing from here on suspends, so no other attempt or navigation can slip in between stopping
                // the old loops and starting the new ones. The clear is a few small files, so it runs inline.
                stopLoops()
                val cacheId = UUID.randomUUID().toString()
                cache = DiskCache(File(cacheRoot, cacheId))
                unsent.value = emptyMap()
                drafts.clear()
                prefs.edit()
                    .putString("pairing", HostJson.encodeToString(Pairing.serializer(), candidate))
                    .putString("host", HostJson.encodeToString(HostDescriptor.serializer(), described))
                    .putString("cacheId", cacheId)
                    .apply()
                client = next
                pairing.value = candidate
                host.value = described
                projects.value = null
                screen.value = Screen.Projects
                startLoops()
                pruneCaches()
            } catch (error: HostError) {
                if (attempt != pairAttempt) {
                    return@launch
                }
                notice.value = when (error) {
                    is HostError.Unauthorized -> "The host refused that token. Pair again on the host."
                    is HostError.Network -> "Can't reach $url. Is the host running and on Tailscale?"
                    is HostError.Remote -> "The host said: ${error.message}"
                }
            } finally {
                if (attempt == pairAttempt) {
                    pairingBusy.value = false
                }
            }
        }
    }

    override fun unpair()
    {
        pairJob?.cancel()
        pairAttempt++
        pairingBusy.value = false
        stopLoops()
        unsent.value = emptyMap()
        drafts.clear()
        prefs.edit().clear().apply()
        cache = DiskCache(File(cacheRoot, NO_CACHE))
        pruneCaches()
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
        command("Couldn't send", onFailed = { restoreUnsent(id, text) }) { it.send(id, text) }
    }

    /** Put a refused message back in the draft, ahead of anything typed since, so no text is ever dropped. */
    private fun restoreUnsent(sessionId: String, text: String)
    {
        val typed = drafts[sessionId]
        val merged = if (typed.isNullOrBlank()) text else "$text\n\n$typed"
        drafts[sessionId] = merged
        unsent.update { it + (sessionId to merged) }
    }

    override fun draft(sessionId: String): String = drafts[sessionId].orEmpty()

    override fun saveDraft(sessionId: String, text: String)
    {
        if (text.isEmpty()) {
            drafts.remove(sessionId)
        } else {
            drafts[sessionId] = text
        }
    }

    override fun takeUnsent(sessionId: String): String?
    {
        val text = unsent.value[sessionId] ?: return null
        unsent.update { it - sessionId }
        return text
    }

    override fun stop(runId: String)
    {
        val id = openSessionId() ?: return
        command("Couldn't stop") { it.cancel(id, runId) }
    }

    override fun approve(runId: String, requestId: Int, decision: Decision)
    {
        val id = openSessionId() ?: return
        command("Couldn't answer the approval") { it.approve(id, runId, requestId, decision) }
    }

    override fun answer(runId: String, requestId: Int, answers: Map<String, List<String>>, custom: Map<String, String>)
    {
        val id = openSessionId() ?: return
        command("Couldn't send the answer") { it.answer(id, runId, requestId, answers, custom) }
    }

    override fun skipQuestion(runId: String, requestId: Int)
    {
        val id = openSessionId() ?: return
        command("Couldn't skip the question") { it.skipQuestion(id, runId, requestId) }
    }

    override fun dismissNotice()
    {
        notice.value = null
    }

    private fun openSessionId(): String? = (screen.value as? Screen.Chat)?.sessionId

    private fun command(failure: String, onFailed: () -> Unit = {}, run: suspend (HostClient) -> Unit)
    {
        val current = client
        if (current == null) {
            onFailed()
            return
        }
        scope.launch {
            try {
                run(current)
                liveChat?.refresh()
            } catch (error: HostError) {
                if (client !== current) {
                    return@launch
                }
                onFailed()
                if (error is HostError.Unauthorized) {
                    link.value = Link.Unauthorized
                }
                notice.value = "$failure: ${error.message}"
            }
        }
    }

    /** A full disk or a vanished folder must not crash the app; the cache is only a head start. */
    private suspend fun saveQuietly(write: () -> Unit)
    {
        withContext(Dispatchers.IO) {
            runCatching { write() }
        }
    }

    private fun loadProjects()
    {
        val current = client ?: return
        val store = cache
        projectsJob?.cancel()
        projectsJob = scope.launch {
            link.value = Link.Connecting
            try {
                val list = current.projects()
                // A newer pairing or another screen may own the state by now.
                if (!isActive || client !== current || screen.value != Screen.Projects) {
                    return@launch
                }
                projects.value = list
                link.value = Link.Online
                saveQuietly { store.putProjects(list) }
            } catch (error: HostError) {
                if (!isActive || client !== current || screen.value != Screen.Projects) {
                    return@launch
                }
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
        val store = cache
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
                            saveQuietly { store.putSessions(now.project.id, it) }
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
                            saveQuietly { store.putSession(it) }
                        }
                    }
                }
            }
        }
    }

    private fun stopLoops()
    {
        projectsJob?.cancel()
        projectsJob = null
        mirror?.cancel()
        mirror = null
        liveList?.stop()
        liveList = null
        liveChat?.stop()
        liveChat = null
    }

    private companion object
    {
        /** Folder name used while unpaired; nothing is written there. */
        const val NO_CACHE = "none"
    }
}
