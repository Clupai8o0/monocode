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
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.NewSessionPicker
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.LearnStore
import com.clupai.monocode.core.learn.LearnSync
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.ui.NewSessionState
import com.clupai.monocode.ui.PhoneModel
import com.clupai.monocode.ui.RecallState
import com.clupai.monocode.ui.Screen
import com.clupai.monocode.ui.Unsent
import kotlinx.coroutines.CompletableDeferred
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
    @Volatile private var cacheId = prefs.getString("cacheId", null) ?: NO_CACHE
    @Volatile private var cache = DiskCache(File(cacheRoot, cacheId))
    /**
     * Every cache write and prune runs here, one at a time. A write whose cache is no longer current is dropped, and
     * a folder only appears through a write, so a prune can never race a write or delete the current folder.
     */
    private val cacheThread = Dispatchers.IO.limitedParallelism(1)

    /** Swaps to a cache folder; call on the main thread. Old loops' writes are dropped from then on. */
    private fun useCache(id: String)
    {
        recallModel?.close()
        recallModel = null
        projectActivity = ProjectActivity()
        cacheId = id
        cache = DiskCache(File(cacheRoot, id))
    }

    private var client: HostClient? = null
    private var recallModel: RecallModel? = null
    private val emptyRecall = MutableStateFlow(RecallState())
    override val recall: StateFlow<RecallState> get() = recallModel?.state ?: emptyRecall
    override val discardRecall = MutableStateFlow<((Boolean) -> Unit)?>(null)
    private var liveList: LiveSessionList? = null
    private var liveChat: LiveSession? = null
    private var mirror: Job? = null
    private var projectsJob: Job? = null
    private var projectActivity = ProjectActivity()
    private var pairJob: Job? = null
    private val links = PairingLinks(::pair)
    override val pairingConfirmation: StateFlow<PairingConfirmation?> = links.confirmation
    private var catalogJob: Job? = null
    private var startJob: Job? = null
    /**
     * Creates on the open sheet that got no answer -> their command id, keyed by host, project and pick, so a retry is
     * answered once. Cleared when the sheet closes.
     */
    private val unanswered = mutableMapOf<Triple<HostClient, String, NewSessionPick>, String>()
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
    override val unsent = MutableStateFlow<Map<String, Unsent>>(emptyMap())
    override val newSession = MutableStateFlow<NewSessionState?>(null)
    private var unsentSerial = 0L
    private val drafts = mutableMapOf<String, String>()

    init {
        val saved = prefs.getString("pairing", null)?.let {
            runCatching { HostJson.decodeFromString(Pairing.serializer(), it) }.getOrNull()
        }
        if (saved != null) {
            if (prefs.getString("cacheId", null) == null) {
                // Paired by an older build: give this pairing its own folder.
                val id = UUID.randomUUID().toString()
                prefs.edit().putString("cacheId", id).apply()
                useCache(id)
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
        scope.launch {
            withContext(cacheThread) {
                runCatching {
                    val keep = cacheId
                    cacheRoot.listFiles()?.filter { it.name != keep }?.forEach { it.deleteRecursively() }
                }
            }
        }
    }

    /** The activity came to the front. */
    fun resume()
    {
        foreground = true
        projectActivity = ProjectActivity()
        if (screen.value != Screen.Recall) {
            client?.let { recallFor(it).resume() }
        }
        startLoops()
    }

    /** The activity left the front. Every connection closes. */
    fun pause()
    {
        foreground = false
        recallModel?.pause()
        stopLoops()
    }

    /** `monocode://pair?url=...&token=...&name=...` */
    fun pairFromLink(url: String?, token: String?, name: String?)
    {
        if (url.isNullOrBlank() || token.isNullOrBlank()) {
            notice.value = "That pairing link is missing the address or token."
            return
        }
        if (!links.receive(pairing.value, Pairing(url, token, name ?: "Phone"))) {
            notice.value = "That pairing link has an invalid host address."
        }
    }

    override fun pair(baseUrl: String, token: String, name: String)
    {
        links.confirmation.value = null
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
                val renew = sameRecallHost(pairing.value, host.value, candidate, described)
                if (!canChangePairing(renew)) {
                    return@launch
                }
                // Nothing from here on suspends, so no other attempt or navigation can slip in between stopping
                // the old loops and starting the new ones. The clear is a few small files, so it runs inline.
                stopLoops()
                dropNewSession()
                unanswered.clear()
                val newCacheId = if (renew) cacheId else UUID.randomUUID().toString()
                useCache(newCacheId)
                unsent.value = emptyMap()
                drafts.clear()
                prefs.edit()
                    .putString("pairing", HostJson.encodeToString(Pairing.serializer(), candidate))
                    .putString("host", HostJson.encodeToString(HostDescriptor.serializer(), described))
                    .putString("cacheId", newCacheId)
                    .apply()
                client = next
                pairing.value = candidate
                host.value = described
                projects.value = null
                screen.value = Screen.Projects
                if (foreground && renew) {
                    recallFor(next).resume()
                }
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

    private suspend fun canChangePairing(renew: Boolean): Boolean
    {
        val current = client ?: return true
        if (!recallFor(current).needsDiscardConfirmation(renew)) {
            return true
        }
        val decision = CompletableDeferred<Boolean>()
        val respond: (Boolean) -> Unit = { decision.complete(it) }
        discardRecall.value = respond
        return try {
            decision.await()
        } finally {
            discardRecall.compareAndSet(respond, null)
        }
    }

    override fun unpair()
    {
        links.confirmation.value = null
        pairJob?.cancel()
        val attempt = ++pairAttempt
        pairingBusy.value = true
        pairJob = scope.launch {
            try {
                if (canChangePairing(renew = false)) {
                    clearPairing()
                }
            } finally {
                if (attempt == pairAttempt) {
                    pairingBusy.value = false
                }
            }
        }
    }

    private fun clearPairing()
    {
        dropNewSession()
        unanswered.clear()
        stopLoops()
        unsent.value = emptyMap()
        drafts.clear()
        prefs.edit().clear().apply()
        useCache(NO_CACHE)
        pruneCaches()
        client = null
        pairing.value = null
        host.value = null
        projects.value = null
        sessions.value = null
        session.value = null
        screen.value = Screen.Pair
    }

    private fun recallFor(current: HostClient): RecallModel
    {
        recallModel?.let { return it }
        val store = LearnStore(File(cacheRoot, cacheId))
        val sync = LearnSync(current, store)
        return RecallModel(cacheThread, store, sync::sync) { message ->
            scope.launch {
                if (client === current) {
                    notice.value = message
                }
            }
        }.also { recallModel = it }
    }

    override fun openRecall()
    {
        if (screen.value != Screen.Projects || client == null) {
            return
        }
        stopLoops()
        screen.value = Screen.Recall
        startLoops()
    }

    override fun answerRecall(item: ReviewItem, result: CardResult)
    {
        if (screen.value == Screen.Recall && !pairingBusy.value) {
            recallModel?.answer(item, result)
        }
    }

    override fun openProject(project: HostProject)
    {
        dropNewSession()
        stopLoops()
        sessions.value = cache.sessions(project.id)
        screen.value = Screen.Sessions(project)
        startLoops()
    }

    override fun openSession(summary: SessionSummary)
    {
        dropNewSession()
        stopLoops()
        session.value = cache.session(summary.id)
        screen.value = Screen.Chat(summary.projectId, summary.id, summary.title)
        startLoops()
    }

    override fun back(): Boolean
    {
        if (newSession.value != null) {
            closeNewSession()
            return true
        }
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
            is Screen.Sessions, Screen.Recall -> {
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
            is Screen.Projects -> {
                projectActivity = ProjectActivity()
                loadProjects()
            }
            Screen.Recall -> recallModel?.refresh()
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

    /** Keep a refused message until its chat merges it into the composer; several refusals pile up in order. */
    private fun restoreUnsent(sessionId: String, text: String)
    {
        unsent.update { pending ->
            val earlier = pending[sessionId]?.text
            pending + (sessionId to Unsent(if (earlier == null) text else "$earlier\n\n$text", ++unsentSerial))
        }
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
        val text = unsent.value[sessionId]?.text ?: return null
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

    override fun showNotice(message: String)
    {
        notice.value = message
    }

    override fun dismissNotice()
    {
        notice.value = null
    }

    override fun openNewSession()
    {
        val current = client ?: return
        val project = (screen.value as? Screen.Sessions)?.project ?: return
        val store = cache
        catalogJob?.cancel()
        // "Try again" on an open sheet keeps what is shown and picked.
        val open = newSession.value
        newSession.value = open?.copy(loading = true, loadError = null)
            ?: NewSessionState(loading = true, draftKey = newSessionDraftKey(project.id))
        catalogJob = scope.launch {
            val (cached, last) = withContext(cacheThread) {
                runCatching { store.catalog(project.id) }.getOrNull() to runCatching { store.lastPick() }.getOrNull()
            }
            if (!sheetOwnedBy(current, project) || store !== cache) {
                return@launch
            }
            if (cached != null && newSession.value?.catalog == null) {
                showCatalog(cached, last)
            }
            try {
                // A pairing made by an older build listed only Claude and Codex; ask again so every harness shows.
                val described = current.describe()
                val fresh = current.models(project.id)
                if (!isActive || !sheetOwnedBy(current, project)) {
                    return@launch
                }
                host.value = described
                prefs.edit().putString("host", HostJson.encodeToString(HostDescriptor.serializer(), described)).apply()
                // Keep what the user already picked on the cached list when the fresh list still allows it.
                showCatalog(fresh, newSession.value?.pick ?: last)
                newSession.update { it?.copy(loading = false, loadError = null) }
                saveQuietly(store) { it.putCatalog(project.id, fresh) }
            } catch (error: HostError) {
                if (!isActive || !sheetOwnedBy(current, project)) {
                    return@launch
                }
                if (error is HostError.Unauthorized) {
                    link.value = Link.Unauthorized
                }
                newSession.update { it?.copy(loading = false, loadError = "Couldn't load models: ${error.message}") }
            }
        }
    }

    private fun isUnanswered(pick: NewSessionPick?): Boolean
    {
        val current = client ?: return false
        val project = (screen.value as? Screen.Sessions)?.project ?: return false
        return pick != null && Triple(current, project.id, pick) in unanswered
    }

    private fun newSessionDraftKey(projectId: String): String = "new-session:$projectId"

    private fun sheetOwnedBy(current: HostClient, project: HostProject): Boolean =
        client === current && newSession.value != null && screen.value == Screen.Sessions(project)

    /** Shows [catalog]. While a start runs the pick stays as sent; a failed start reconciles it with the catalog. */
    private fun showCatalog(catalog: ModelCatalog, last: NewSessionPick?)
    {
        val providers = host.value?.providers.orEmpty()
        newSession.update {
            it?.copy(
                catalog = catalog,
                harnesses = NewSessionPicker.harnesses(providers, catalog),
                // While a start runs, or one got no answer, the pick stays exactly as sent so a retry matches it.
                pick = if (it.starting || isUnanswered(it.pick)) {
                    it.pick
                } else {
                    NewSessionPicker.initial(providers, catalog, last)
                },
            )
        }
    }

    override fun pickNewSession(pick: NewSessionPick)
    {
        newSession.update {
            // A click built from a list that has since refreshed may name a model or value that is gone. A valid pick
            // is one the rules would keep unchanged.
            val catalog = it?.catalog
            val providers = host.value?.providers.orEmpty()
            if (it == null || it.starting || catalog == null ||
                NewSessionPicker.initial(providers, catalog, pick) != pick) {
                it
            } else {
                it.copy(pick = pick)
            }
        }
    }

    /** Ignored while a start runs: the sheet stays up until the host answers, so its result has somewhere to go. */
    override fun closeNewSession()
    {
        if (newSession.value?.starting == true) {
            return
        }
        dropNewSession()
    }

    /** Closes the sheet whatever it is doing; for pairing changes and navigation. */
    private fun dropNewSession()
    {
        catalogJob?.cancel()
        catalogJob = null
        startJob?.cancel()
        startJob = null
        // A retry means tapping Start again on the same open sheet; a closed sheet's next Start is a new session.
        unanswered.clear()
        newSession.value = null
    }

    override fun startNewSession(firstMessage: String)
    {
        val current = client ?: return
        val project = (screen.value as? Screen.Sessions)?.project ?: return
        val state = newSession.value ?: return
        val pick = state.pick ?: return
        if (state.starting) {
            return
        }
        val store = cache
        newSession.value = state.copy(starting = true, error = null)
        // Same project and pick as an earlier tap that got no answer: same command id, so the host answers it once.
        val key = Triple(current, project.id, pick)
        val commandId = unanswered.getOrPut(key) { UUID.randomUUID().toString() }
        startJob = scope.launch {
            val receipt = try {
                current.create(project.id, pick, commandId)
            } catch (error: HostError) {
                // A cancelled start (navigation, pairing) may still see its failure; the sheet is no longer its own.
                if (!isActive || client !== current) {
                    return@launch
                }
                if (error is HostError.Unauthorized) {
                    link.value = Link.Unauthorized
                }
                if (error is HostError.Remote) {
                    // A refusal is final: nothing was created, so the next try is a new command.
                    unanswered.remove(key)
                }
                val providers = host.value?.providers.orEmpty()
                newSession.update {
                    it?.copy(
                        starting = false,
                        error = "Couldn't start: ${error.message}",
                        // Only a refusal re-fits the pick to the fresh list (null when nothing is offered any more).
                        // After a lost answer the pick stays, so a retry sends the same command id.
                        pick = it.catalog.let { catalog ->
                            if (error !is HostError.Remote || catalog == null) {
                                it.pick
                            } else {
                                NewSessionPicker.initial(providers, catalog, it.pick)
                            }
                        },
                    )
                }
                return@launch
            }
            unanswered.remove(key)
            if (!isActive || client !== current || screen.value != Screen.Sessions(project)) {
                return@launch
            }
            val id = receipt.sessionId
            saveDraft(newSessionDraftKey(project.id), "")
            catalogJob?.cancel()
            catalogJob = null
            newSession.value = null
            stopLoops()
            session.value = null
            screen.value = Screen.Chat(project.id, id, "New session")
            startLoops()
            if (firstMessage.isNotBlank()) {
                command("Couldn't send", onFailed = { restoreUnsent(id, firstMessage) }) { it.send(id, firstMessage) }
            }
            // Its own job, so leaving the new chat at once can't cancel the save.
            scope.launch { saveQuietly(store) { it.putLastPick(pick) } }
        }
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
                if (error is HostError.Remote && screen.value is Screen.Chat) {
                    refreshMachines()
                }
            }
        }
    }

    /** A full disk or a vanished folder must not crash the app; the cache is only a head start. */
    private suspend fun saveQuietly(store: DiskCache, write: (DiskCache) -> Unit)
    {
        withContext(cacheThread) {
            // A loop from an earlier pairing may still hold its old cache; its late writes are dropped.
            if (store === cache) {
                runCatching { write(store) }
            }
        }
    }

    /** Reuse the open screen's watch. Only the live session owns the link and command errors here. */
    private fun refreshMachines()
    {
        if (!foreground || projectsJob?.isActive == true || projects.value.orEmpty().none { it.machine != null }) {
            return
        }
        loadProjects()
    }

    private fun loadProjects()
    {
        val current = client ?: return
        val store = cache
        val activity = projectActivity
        val onProjects = screen.value == Screen.Projects
        projectsJob?.cancel()
        projectsJob = scope.launch {
            if (onProjects) {
                link.value = Link.Connecting
            }
            suspend fun publish(rows: List<HostProject>)
            {
                if (!isActive || client !== current) {
                    return
                }
                if (onProjects) {
                    link.value = Link.Online
                }
                if (projects.value != rows) {
                    projects.value = rows
                    saveQuietly(store) { it.putProjects(rows) }
                }
            }
            if (onProjects) {
                val watchEmpty = host.value?.capabilities?.contains("sessions.watch") == true
                watchProjects(failed = { error ->
                    if (isActive && client === current) {
                        link.value = when (error) {
                            is HostError.Unauthorized -> Link.Unauthorized
                            else -> Link.Offline(error.message ?: "Can't reach the host")
                        }
                    }
                }) { onHealthy ->
                    activity.watch(current, watchEmpty, onHealthy, ::publish)
                }
            } else {
                try {
                    publish(activity.sorted(current.projects()))
                } catch (error: HostError) {
                    System.err.println("Could not refresh project machines: ${error.message}")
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
            Screen.Recall -> recallFor(current).open()
            is Screen.Sessions -> {
                val live = LiveSessionList(current, now.project.id, scope, ::refreshMachines)
                liveList = live
                live.start(sessions.value)
                mirror = scope.launch {
                    launch { live.link.collect { link.value = it } }
                    launch {
                        live.state.collect { rows ->
                            sessions.value = rows
                            if (rows != null) {
                                projectActivity.record(now.project.id, rows)
                            }
                        }
                    }
                    launch {
                        live.state.filterNotNull().debounce(500).collect {
                            saveQuietly(store) { disk -> disk.putSessions(now.project.id, it) }
                        }
                    }
                }
            }
            is Screen.Chat -> {
                val live = LiveSession(current, now.sessionId, scope, ::refreshMachines)
                liveChat = live
                live.start(session.value)
                mirror = scope.launch {
                    launch { live.link.collect { link.value = it } }
                    launch { live.state.collect { session.value = it } }
                    launch {
                        live.state.filterNotNull().debounce(1_000).collect {
                            saveQuietly(store) { disk -> disk.putSession(it) }
                        }
                    }
                }
            }
        }
    }

    private fun stopLoops()
    {
        if (screen.value == Screen.Recall) {
            recallModel?.hide()
        }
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
