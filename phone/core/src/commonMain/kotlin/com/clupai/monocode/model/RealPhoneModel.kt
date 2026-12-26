package com.clupai.monocode.model

import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.DiskCache
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.IconCache
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.LiveSession
import com.clupai.monocode.core.LiveSessionList
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.NewSessionPicker
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.deleteContents
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.LearnStore
import com.clupai.monocode.core.learn.LearnSync
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.relay.ConnectCode
import com.clupai.monocode.core.relay.RelayPairing
import com.clupai.monocode.core.relay.join
import com.clupai.monocode.core.relay.newPhoneKey
import kotlin.concurrent.Volatile
import kotlin.uuid.Uuid
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.serialization.Serializable

internal typealias SavedPairing = Pair<Pairing, HostDescriptor>

/** More machines than one person has. */
private const val MAX_CODES = 32

/** [id] is also the name of its cache folder. */
@Serializable
private data class SavedMachine(val id: String, val pairing: Pairing, val host: HostDescriptor? = null)
{
    /** What a hub calls itself beats the name this phone gave the pairing. */
    val label: String get() = host?.name?.ifBlank { null } ?: pairing.name.ifBlank { "Machine" }
}

/**
 * The app's one [PhoneModel]. It owns the machines, the disk cache and at most one live loop: the open project's
 * session list or the open chat. One machine is on screen; the others hold no connection, unless [chatsFirst]: then the
 * first screen lists every machine's chats and each keeps its list current. Loops run only while the app is in front
 * ([resume] / [pause]), so a closed app holds none at all.
 */
class RealPhoneModel(
    store: PhoneStore,
    cacheRoot: String,
    private val phoneName: String = "Phone",
    chatsFirst: Boolean = false,
) : PhoneModel
{
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val prefs = store
    /**
     * One cache folder per pairing: a write from the old pairing's loops that is still running when the pairing
     * changes lands in the old folder, never the new one. Loops capture the cache they started with.
     */
    private val cacheRoot = Path(cacheRoot)
    @Volatile private var cacheId = prefs.get("cacheId") ?: NO_CACHE
    @Volatile private var cache = DiskCache(cachePath(cacheId))

    /**
     * Every cache write and prune runs here, one at a time. A write for a forgotten machine is dropped, and
     * a folder only appears through a write, so a prune can never race a write or delete the current folder.
     */
    private val cacheThread = Dispatchers.IO.limitedParallelism(1)
    private val saves = LatestSaves(scope)
    internal val projectIcons = ProjectIcons(scope, cacheThread, IconCache(Path(this.cacheRoot, ICONS)))
    override val icons = projectIcons.icons

    private fun cachePath(id: String): String = Path(cacheRoot, id).toString()

    /** Swaps to a cache folder; call on the main thread. Old loops' writes are dropped from then on. */
    private fun useCache(id: String)
    {
        recallModel?.close()
        recallModel = null
        recallJob?.cancel()
        recall.value = RecallState()
        projectActivity = ProjectActivity()
        sending.clear()
        pendingReplies.value = emptySet()
        // Pairing the same host again keeps its folder, and its model names.
        if (id != cacheId) {
            catalogMemory.clear()
        }
        cacheId = id
        cache = DiskCache(cachePath(id))
    }

    private val board = if (chatsFirst) {
        ChatBoard(
            scope,
            read = { id ->
                val saved = withContext(cacheThread) { DiskCache(cachePath(id)).chats() }
                projectIcons.listed(id, saved?.projects.orEmpty())
                saved
            },
            save = { id, chats ->
                withContext(cacheThread) {
                    if (id in kept) {
                        runCatching { DiskCache(cachePath(id)).putChats(chats) }
                    }
                }
            },
            failed = { notice.value = it },
            offered = ::takeMachines,
            // Another machine may have a new code of it, passed over while this one still seemed to work.
            refused = { id -> clients.keys.filter { it != id }.forEach(::takeMachines) },
            listed = { machine, rows, reconnected ->
                projectIcons.listed(machine.id, rows, machine.client, reconnected)
            },
        )
    } else {
        null
    }
    override val feed: StateFlow<Feed> = board?.state ?: MutableStateFlow(Feed())
    private val home: Screen = if (chatsFirst) Screen.Chats else Screen.Projects
    /** Where back leads from an open chat or Recall. */
    private var under = home
    /** One per machine, so its list and its open chat share a connection. */
    private val clients = mutableMapOf<String, HostClient>()

    /** The machines that aren't on screen. The one that is lives in [pairing], [host] and [cacheId]. */
    private var others = emptyList<SavedMachine>()
    /** Cache folders a prune must leave alone. */
    @Volatile private var kept = setOf(cacheId)
    private var client: HostClient? = null
    private var recallModel: RecallModel? = null
    // Keep observers attached when the per-pairing RecallModel changes.
    private var recallJob: Job? = null
    override val recall = MutableStateFlow(RecallState())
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
    private val catalogMemory = mutableMapOf<String, ModelCatalog>()
    private var startJob: Job? = null

    /** The machine and project the New session sheet is for. */
    private class SheetTarget(
        val machineId: String,
        val client: HostClient,
        val cache: DiskCache,
        val project: HostProject,
        var providers: List<String>,
        /** What the person picked on this sheet, also before it moved here from another project. Never a default. */
        var picked: NewSessionPick? = null,
    )

    private var sheet: SheetTarget? = null
    /** The first message typed for no project in particular. It belongs to no machine, so it has a folder of its own. */
    /** Those on a page or with a step under way, by machine and folder. */
    private val openChanges = mutableMapOf<Pair<String, WorkFolder>, ChangesModel>()
    /** What isn't about one chat: a new one's first message, and what is written for commits. */
    private val newChatDraft = lazy { Drafts(scope, cacheThread, Path(cacheRoot, NEW_CHAT)) {} }
    /**
     * Creates on the open sheet that got no answer -> their command id, keyed by host, project and pick, so a retry is
     * answered once. Cleared when the sheet closes.
     */
    private val unanswered = mutableMapOf<Triple<HostClient, String, NewSessionPick>, String>()
    /** Bumped by every pair attempt and by unpair, so a slow older attempt can't commit. */
    private var pairAttempt = 0
    /** The last code tried, and the key made for it. */
    private var codeKey: Pair<ConnectCode, String>? = null
    /** The app is in front. */
    private val awake = MutableStateFlow(false)
    /** Machines whose codes for other machines are being used now, true when they said so again meanwhile. */
    private val bringing = mutableMapOf<String, Boolean>()
    /** The key made for each code passed on, kept until it works: the answer to the first try may have been lost. */
    private val passedKeys = LinkedHashMap<ConnectCode, String>()
    /** Replaced in tests. */
    internal var codeRetryMs = 20_000L
    internal var enter: suspend (ConnectCode, String) -> Pairing = { code, key ->
        val joined = retrying { join(code, phoneName, key) }
        Pairing(joined.pairing.relay, "", joined.name, joined.pairing)
    }
    internal var meet: suspend (ConnectCode, String) -> SavedPairing = { code, key ->
        val pairing = enter(code, key)
        pairing to retrying { HostClient(pairing).describe() }
    }
    /** Whether a machine no longer knows this phone: removed there, or along with the one that passes its code on. */
    internal var refuses: (String) -> Boolean = { id ->
        board?.state?.value?.machines?.any { it.id == id && it.link is Link.Unauthorized } == true
    }

    override val screen = MutableStateFlow<Screen>(Screen.Pair)
    override val pairing = MutableStateFlow<Pairing?>(null)
    override val host = MutableStateFlow<HostDescriptor?>(null)
    override val machines = MutableStateFlow<List<PhoneMachine>>(emptyList())
    override val link = MutableStateFlow<Link>(Link.Connecting)
    override val projects = MutableStateFlow<List<HostProject>?>(null)
    override val sessions = MutableStateFlow<List<SessionSummary>?>(null)
    override val session = MutableStateFlow<HostSession?>(null)
    override val notice = MutableStateFlow<String?>(null)
    override val pairingBusy = MutableStateFlow(false)
    override val unsent = MutableStateFlow<Map<String, Unsent>>(emptyMap())
    /** One per machine used since the app opened: a message still on its way to one outlives a switch to another. */
    private val draftsOf = mutableMapOf<String, Drafts>()
    private val drafts: Drafts get() = draftsFor(cacheId)
    override val newSession = MutableStateFlow<NewSessionState?>(null)
    override val pendingReplies = MutableStateFlow<Set<ReplyKey>>(emptySet())
    private val sending = mutableSetOf<ReplyKey>()

    init {
        val saved = prefs.get("pairing")?.let {
            runCatching { HostJson.decodeFromString(Pairing.serializer(), it) }.getOrNull()
        }
        if (saved != null) {
            if (prefs.get("cacheId") == null) {
                // Paired by an older build: give this pairing its own folder.
                val id = Uuid.random().toString()
                save(mapOf("cacheId" to id))
                useCache(id)
            }
            others = prefs.get("others")?.let {
                runCatching { HostJson.decodeFromString<List<SavedMachine>>(it) }.getOrNull()
            }.orEmpty()
            pairing.value = saved
            unsent.value = drafts.unsent
            client = HostClient(saved)
            host.value = prefs.get("host")?.let {
                runCatching { HostJson.decodeFromString(HostDescriptor.serializer(), it) }.getOrNull()
            }
            if (board == null) {
                projects.value = cache.projects()
            }
            screen.value = home
        }
        showMachines()
        if (board != null) {
            scope.launch {
                board.state.collect {
                    val first = projects.value == null
                    projects.value = board.projects(cacheId)
                    if (first && projects.value != null) {
                        warmCatalogMemory()
                    }
                }
            }
            scope.launch { screen.collect { board.looking(cacheId, (it as? Screen.Chat)?.sessionId) } }
        } else {
            if (saved != null) {
                projectIcons.listed(cacheId, projects.value.orEmpty())
                for (machine in others) {
                    scope.launch {
                        val rows = withContext(cacheThread) { DiskCache(cachePath(machine.id)).projects() }
                        projectIcons.listed(machine.id, rows.orEmpty())
                    }
                }
            }
            warmCatalogMemory()
        }
        pruneCaches()
    }

    private fun draftsFor(id: String): Drafts
    {
        return draftsOf.getOrPut(id) {
            Drafts(scope, cacheThread, Path(cacheRoot, id).takeIf { id != NO_CACHE }) { changed ->
                if (draftsOf[cacheId] === changed) {
                    unsent.value = changed.unsent
                }
            }
        }
    }

    /** The machine on screen, as it is saved while another one is. */
    private fun current(): SavedMachine? = pairing.value?.let { SavedMachine(cacheId, it, host.value) }

    private fun clientFor(machine: SavedMachine): HostClient
    {
        return clients[machine.id]?.takeIf { it.pairing == machine.pairing }
            ?: HostClient(machine.pairing).also { made -> clients.put(machine.id, made)?.rest() }
    }

    /** Call after any change to [client], [pairing], [host] or [others]. */
    private fun showMachines()
    {
        val shown = current()
        kept = (others.map { it.id } + cacheId).toSet()
        projectIcons.keep(kept - NO_CACHE)
        client?.let { now -> clients.put(cacheId, now)?.takeIf { it !== now }?.rest() }
        (clients.keys - kept).forEach { clients.remove(it)?.rest() }
        board?.show((others + listOfNotNull(shown)).map { BoardMachine(it.id, it.label, clientFor(it)) })
        machines.value = (others + listOfNotNull(shown))
            .map { PhoneMachine(it.id, it.label, it.pairing.baseUrl.substringAfter("://"), it === shown) }
            .sortedWith(compareBy({ it.name.lowercase() }, { it.id }))
    }

    private fun warmCatalogMemory()
    {
        val ids = (projects.value ?: return).map { it.id }
        val store = cache
        val folder = cacheId
        scope.launch {
            val loaded = withContext(cacheThread) {
                ids.mapNotNull { id ->
                    runCatching { store.catalog(id) }.getOrNull()?.let { id to it }
                }
            }
            if (folder != cacheId) {
                return@launch
            }
            for ((id, catalog) in loaded) {
                // The host may have answered while the disk was read.
                if (id !in catalogMemory) {
                    catalogMemory[id] = catalog
                }
            }
        }
    }

    override fun modelDisplayName(projectId: String, harness: String, modelId: String?): String
    {
        // Projects on one host share their models, so any catalog beats a guess from the id.
        val known = (listOfNotNull(catalogMemory[projectId]) + catalogMemory.values)
            .firstOrNull { catalog -> catalog.models[harness]?.any { it.id == modelId } == true }
        return modelDisplayName(known, harness, modelId)
    }

    private fun rememberCatalog(projectId: String, catalog: ModelCatalog)
    {
        catalogMemory[projectId] = catalog
    }

    /** Deletes every cache folder (and any file from older builds) that belongs to no machine. */
    private fun pruneCaches()
    {
        scope.launch {
            withContext(cacheThread) {
                runCatching {
                    val folders = kept + NEW_CHAT
                    deleteContents(cacheRoot, keep = if (NO_CACHE in folders) folders else folders + ICONS)
                }
            }
        }
    }

    private fun save(values: Map<String, String?>): Boolean
    {
        return try {
            prefs.put(values)
            true
        } catch (_: Exception) {
            notice.value = "Couldn't save the pairing."
            false
        }
    }

    /** The activity came to the front. */
    fun resume()
    {
        awake.value = true
        projectIcons.resume()
        projectActivity = ProjectActivity()
        if (screen.value != Screen.Recall) {
            client?.let { recallFor(it).resume() }
        }
        board?.start()
        startLoops()
    }

    /** The activity left the front. Every connection closes. */
    fun pause() = pause(null)

    fun pause(onPaused: (() -> Unit)?)
    {
        awake.value = false
        projectIcons.pause()
        recallModel?.pause()
        stopLoops()
        board?.stop()
        clients.values.forEach { it.rest() }
        if (newChatDraft.isInitialized()) {
            newChatDraft.value.flush()
        }
        val saved = scope.launch {
            saves.flush()
            board?.flush()
            // Also wait for a save that was already being written.
            withContext(cacheThread) {}
        }
        drafts.flush(onPaused?.let { done ->
            {
                scope.launch {
                    saved.join()
                    done()
                }
            }
        })
    }

    /** `monocode://pair?url=...&token=...&name=...` */
    fun pairFromLink(url: String?, token: String?, name: String?)
    {
        if (url.isNullOrBlank() || token.isNullOrBlank()) {
            notice.value = "That pairing link is missing the address or token."
            return
        }
        if (!links.receive(Pairing(url, token, name ?: "Phone"))) {
            notice.value = "That pairing link has an invalid host address."
        }
    }

    /** `monocode://connect?v=1&r=...&i=...&m=...&s=...&n=...` (relay/PROTOCOL.md section 2), percent-decoded. */
    fun connectFromLink(
        version: String?,
        relay: String?,
        room: String?,
        machineKey: String?,
        secret: String?,
        name: String?,
    )
    {
        val code = ConnectCode.of(version, relay, room, machineKey, secret, name)
        if (code == null) {
            notice.value = "That code isn't complete. Scan it again, or show a new one on the machine."
            return
        }
        links.receive(code, ::connect)
    }

    private fun connect(code: ConnectCode)
    {
        // One key for every try of a code: the machine then knows a retry by it, and doesn't call the code used.
        // And one key per machine: the others know this phone there by it, and remove it there too.
        val key = codeKey?.takeIf { it.first == code }?.second ?: saved(code)?.pairing?.relay?.phoneKey ?: newPhoneKey()
        codeKey = code to key
        attempt({ it }) { enter(code, key) }
    }

    /**
     * One scan is enough for all of the person's machines: the scanned one passes on the codes of the others, sealed, and
     * the phone connects to each without leaving the screen it is on. A code that fails is left to run out; the computer
     * that made it makes another.
     */
    private fun takeMachines(from: String)
    {
        if (from in bringing) {
            bringing[from] = true
            return
        }
        bringing[from] = false
        scope.launch {
            try {
                do {
                    bringing[from] = false
                    val failed = takeCodes(from)
                    if (failed) {
                        delay(codeRetryMs)
                    }
                    // The next list after coming back says again that there are codes.
                } while (awake.value && (failed || bringing[from] == true))
            } catch (_: HostError) {
                // Its next list says again that there are codes.
            } finally {
                bringing.remove(from)
            }
        }
    }

    /** Whether a code that still counts didn't work. */
    private suspend fun takeCodes(from: String): Boolean
    {
        val host = clients[from] ?: return false
        val codes = host.machineCodes().mapNotNull(ConnectCode::parse).take(MAX_CODES)
        val have = mutableListOf<RelayPairing>()
        val added = mutableListOf<String>()
        var failed = false
        for (code in codes) {
            val known = saved(code)
            if (known != null && !refuses(known.id)) {
                have += listOfNotNull(known.pairing.relay).filter { it.device.isNotEmpty() }
                continue
            }
            while (passedKeys.size >= MAX_CODES) {
                passedKeys.remove(passedKeys.keys.first())
            }
            val (pairing, described) = try {
                meet(code, passedKeys.getOrPut(code) { newPhoneKey() })
            } catch (_: HostError) {
                failed = true
                continue
            }
            // Removed or scanned by hand while this one was under way.
            if (clients[from] !== host) {
                break
            }
            val now = saved(code)
            if (now != null && !refuses(now.id)) {
                have += listOfNotNull(now.pairing.relay)
            } else {
                val machine = SavedMachine(now?.id ?: Uuid.random().toString(), pairing, described)
                if (!keep(machine)) {
                    break
                }
                added += machine.label
                have += listOfNotNull(pairing.relay)
            }
            // Only now: the same key gets in again when saving failed.
            passedKeys.remove(code)
        }
        if (added.isNotEmpty()) {
            notice.value = "${added.joinToString(" and ")} ${if (added.size == 1) "is" else "are"} connected too."
        }
        if (have.isNotEmpty()) {
            host.machineCodes(have)
        }
        return failed
    }

    /** The machine a code leads to, when this phone has it. */
    private fun saved(code: ConnectCode): SavedMachine?
    {
        return (others + listOfNotNull(current())).firstOrNull { it.pairing.relay?.machineKey == code.machineKey }
    }

    /** Adds a machine beside the one on screen, or gives one the phone has its new pairing. False when it isn't saved. */
    private fun keep(machine: SavedMachine): Boolean
    {
        if (machine.id == cacheId) {
            return show(machine, others, clientFor(machine), screen.value)
        }
        val known = others.any { it.id == machine.id }
        val rest = if (known) others.map { if (it.id == machine.id) machine else it } else others + machine
        if (!save(mapOf("others" to HostJson.encodeToString(rest)))) {
            return false
        }
        others = rest
        showMachines()
        return true
    }

    /** A lost connection during the first contact is worth another try before bothering the person. */
    private suspend fun <T> retrying(run: suspend () -> T): T
    {
        for (wait in listOf(1_000L, 3_000L)) {
            try {
                return run()
            } catch (_: HostError.Network) {
                delay(wait)
            }
        }
        return run()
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
        attempt({ "Can't reach $url. Is it on, and can this phone reach it?" }) { candidate }
    }

    /** Makes contact, then puts the machine on screen: a new one beside the others, or in place of its older pairing. */
    private fun attempt(unreachable: (String) -> String, prepare: suspend () -> Pairing)
    {
        pairJob?.cancel()
        val attempt = ++pairAttempt
        pairingBusy.value = true
        pairJob = scope.launch {
            try {
                val candidate = prepare()
                val next = HostClient(candidate)
                val described = if (candidate.relay == null) next.describe() else retrying { next.describe() }
                if (attempt != pairAttempt) {
                    return@launch
                }
                val again = others.firstOrNull { sameRecallHost(it.pairing, it.host, candidate, described) }
                if (again != null || pairing.value?.let { sameAddress(it, candidate) } == false) {
                    val machine = SavedMachine(again?.id ?: Uuid.random().toString(), candidate, described)
                    show(machine, others.filter { it !== again } + listOfNotNull(current()), next)
                    return@launch
                }
                val renew = sameRecallHost(pairing.value, host.value, candidate, described)
                if (!canChangePairing(renew)) {
                    // Said out loud, or the page would close as if it had worked.
                    notice.value = "Nothing changed. Your answers are still here."
                    return@launch
                }
                // Commit before switching caches. If the Keychain is locked, keep the old pairing intact.
                val newCacheId = if (renew) cacheId else Uuid.random().toString()
                val values = mapOf(
                    "pairing" to HostJson.encodeToString(Pairing.serializer(), candidate),
                    "host" to HostJson.encodeToString(HostDescriptor.serializer(), described),
                    "cacheId" to newCacheId,
                )
                if (!save(values)) {
                    return@launch
                }
                stopLoops()
                dropNewSession()
                unanswered.clear()
                val own = drafts
                own.reset(Path(cacheRoot, newCacheId))
                draftsOf.remove(cacheId)
                draftsOf[newCacheId] = own
                useCache(newCacheId)
                unsent.value = emptyMap()
                client = next
                pairing.value = candidate
                host.value = described
                showMachines()
                projects.value = board?.projects(newCacheId)
                if (board == null && !renew) {
                    projectIcons.listed(newCacheId, emptyList())
                }
                screen.value = home
                if (awake.value && renew) {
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
                    is HostError.Network -> unreachable(error.message.orEmpty())
                    is HostError.Remote -> "The host said: ${error.message}"
                }
            } finally {
                if (attempt == pairAttempt) {
                    pairingBusy.value = false
                }
            }
        }
    }

    override fun openMachine(id: String)
    {
        switchTo(id, home)
    }

    /** False when it isn't one of the phone's machines, or couldn't be saved. */
    private fun switchTo(id: String, at: Screen): Boolean
    {
        if (id == cacheId && client != null) {
            return true
        }
        val next = others.firstOrNull { it.id == id } ?: return false
        // A pairing attempt that ends later would pull the screen away again.
        pairJob?.cancel()
        pairAttempt++
        pairingBusy.value = false
        return show(next, others.filter { it !== next } + listOfNotNull(current()), clientFor(next), at)
    }

    /** Puts [machine] on screen and keeps [rest] beside it. Nothing changes when that can't be saved. */
    private fun show(
        machine: SavedMachine,
        rest: List<SavedMachine>,
        next: HostClient,
        at: Screen = home,
    ): Boolean
    {
        val saved = save(mapOf(
            "pairing" to HostJson.encodeToString(Pairing.serializer(), machine.pairing),
            "host" to machine.host?.let { HostJson.encodeToString(HostDescriptor.serializer(), it) },
            "cacheId" to machine.id,
            "others" to HostJson.encodeToString(rest).takeIf { rest.isNotEmpty() },
        ))
        if (!saved) {
            return false
        }
        dropNewSession()
        stopLoops()
        if (board == null) {
            projectIcons.disconnect(cacheId)
            client?.rest()
        }
        others = rest
        useCache(machine.id)
        unsent.value = drafts.unsent
        client = next
        pairing.value = machine.pairing
        host.value = machine.host
        showMachines()
        link.value = Link.Connecting
        projects.value = if (board == null) cache.projects() else board.projects(cacheId)
        if (board == null) {
            projectIcons.listed(cacheId, projects.value.orEmpty())
        }
        sessions.value = null
        session.value = null
        screen.value = at
        warmCatalogMemory()
        if (awake.value) {
            recallFor(next).resume()
        }
        startLoops()
        pruneCaches()
        return true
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
        val left = draftsOf[cacheId]
        val next = machines.value.firstOrNull { !it.current }?.let { shown -> others.first { it.id == shown.id } }
        if (next != null) {
            if (show(next, others.filter { it !== next }, clientFor(next))) {
                left?.reset(null)
                draftsOf.values.remove(left)
            }
            return
        }
        try {
            prefs.clear()
        } catch (_: Exception) {
            notice.value = "Couldn't remove the pairing."
            return
        }
        dropNewSession()
        unanswered.clear()
        stopLoops()
        left?.reset(null)
        draftsOf.clear()
        newChatDraft.value.reset(Path(cacheRoot, NEW_CHAT))
        useCache(NO_CACHE)
        unsent.value = emptyMap()
        client = null
        pairing.value = null
        host.value = null
        showMachines()
        pruneCaches()
        projects.value = null
        sessions.value = null
        session.value = null
        screen.value = Screen.Pair
    }

    private fun recallFor(current: HostClient): RecallModel
    {
        recallModel?.let { return it }
        val store = LearnStore(cachePath(cacheId))
        val sync = LearnSync(current, store)
        return RecallModel(cacheThread, store, sync::sync) { message ->
            scope.launch {
                if (client === current) {
                    notice.value = message
                }
            }
        }.also { model ->
            recallModel = model
            recallJob = scope.launch { model.state.collect { recall.value = it } }
        }
    }

    override fun openRecall()
    {
        val from = screen.value
        if (from != Screen.Projects && from != Screen.Chats || client == null) {
            return
        }
        under = from
        dropNewSession()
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

    override fun openTab(tab: Screen)
    {
        val from = screen.value
        if (board == null || tab != Screen.Chats && tab != Screen.Projects || from == tab || from == Screen.Pair) {
            return
        }
        dropNewSession()
        stopLoops()
        sessions.value = null
        session.value = null
        screen.value = tab
        startLoops()
    }

    override fun openChat(chat: FeedChat)
    {
        if (switchTo(chat.machineId, screen.value)) {
            openChat(chat.row.projectId, chat.row.id, chat.row.title)
        }
    }

    override fun openProject(project: FeedProject)
    {
        if (switchTo(project.machineId, screen.value)) {
            openProject(project.project)
        }
    }

    override fun approve(chat: FeedChat, decision: Decision)
    {
        board?.approve(chat, decision)
    }

    override fun answer(chat: FeedChat, answers: Map<String, List<String>>, custom: Map<String, String>)
    {
        board?.answer(chat, answers, custom)
    }

    override fun openProject(project: HostProject)
    {
        dropNewSession()
        stopLoops()
        sessions.value = cache.sessions(project.id)
        screen.value = Screen.Sessions(project)
        startLoops()
    }

    override fun openSession(summary: SessionSummary) = openChat(summary.projectId, summary.id, summary.title)

    private fun openChat(projectId: String, id: String, title: String)
    {
        if (screen.value !is Screen.Chat) {
            under = screen.value
        }
        dropNewSession()
        stopLoops()
        session.value = cache.session(id)
        screen.value = Screen.Chat(projectId, id, title)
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
                val from = under
                val project = when {
                    board == null -> projects.value?.firstOrNull { it.id == current.projectId }
                    else -> (from as? Screen.Sessions)?.project
                }
                if (project == null) {
                    stopLoops()
                    screen.value = if (from is Screen.Sessions) Screen.Projects else from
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
                screen.value = if (current == Screen.Recall) under else Screen.Projects
                startLoops()
                return true
            }
            else -> return false
        }
    }

    override fun refresh()
    {
        when (screen.value) {
            Screen.Chats -> board?.refresh()
            is Screen.Projects -> {
                if (board != null) {
                    board.refresh()
                } else {
                    projectActivity = ProjectActivity()
                    loadProjects()
                }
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
        val current = client ?: return
        val commandId = HostClient.newCommandId()
        val own = drafts
        // On disk first, so an ended app can bring it back. A full disk must not stop the send, nor does a switch to
        // another machine.
        own.sending(commandId, id, text) {
            command("Couldn't send", current, onFailed = { own.finish(commandId, refused = true) }) { host ->
                host.send(id, text, commandId)
                own.finish(commandId, refused = false)
            }
        }
    }

    private fun composerDrafts(sessionId: String): Drafts = if (sessionId == NEW_CHAT) newChatDraft.value else drafts

    override fun draft(sessionId: String): String = composerDrafts(sessionId).draft(sessionId)

    override fun picks(sessionId: String): DraftPicks = composerDrafts(sessionId).picks(sessionId)

    override fun saveDraft(sessionId: String, text: String)
    {
        composerDrafts(sessionId).save(sessionId, text)
    }

    override fun takeUnsent(sessionId: String): String?
    {
        return drafts.take(sessionId)
    }

    override fun stop(runId: String)
    {
        val id = openSessionId() ?: return
        command("Couldn't stop") { it.cancel(id, runId) }
    }

    override fun approve(runId: String, requestId: Int, decision: Decision)
    {
        reply(ReplyKey(runId, requestId, question = false), "Couldn't answer the approval") { host, id ->
            host.approve(id, runId, requestId, decision)
        }
    }

    override fun answer(runId: String, requestId: Int, answers: Map<String, List<String>>, custom: Map<String, String>)
    {
        reply(ReplyKey(runId, requestId, question = true), "Couldn't send the answer") { host, id ->
            host.answer(id, runId, requestId, answers, custom)
        }
    }

    override fun skipQuestion(runId: String, requestId: Int)
    {
        reply(ReplyKey(runId, requestId, question = true), "Couldn't skip the question") { host, id ->
            host.skipQuestion(id, runId, requestId)
        }
    }

    private fun reply(key: ReplyKey, failure: String, send: suspend (HostClient, String) -> Unit)
    {
        val id = openSessionId() ?: return
        if (key in pendingReplies.value) {
            return
        }
        sending.add(key)
        pendingReplies.value += key
        command(failure, onFailed = {
            sending.remove(key)
            pendingReplies.value -= key
        }) { host ->
            send(host, id)
            if (client === host) {
                sending.remove(key)
                reconcileReplies(session.value)
            }
        }
    }

    // A receipt can arrive before the watch removes the card, or vice versa.
    private fun reconcileReplies(chat: HostSession?)
    {
        if (pendingReplies.value.isEmpty()) {
            return
        }
        pendingReplies.value = pendingReplies.value.filterTo(mutableSetOf()) { key ->
            key in sending || (chat != null && chat.runId == key.runId &&
                if (key.question) {
                    chat.meta.pendingQuestion?.requestId == key.requestId
                } else {
                    chat.blocks.any { it.approval?.requestId == key.requestId && it.approval.decided == null }
                })
        }
    }

    override fun showNotice(message: String)
    {
        notice.value = message
    }

    override fun dismissNotice()
    {
        notice.value = null
    }

    /** Session labels can use the last catalog without opening a sheet or contacting the host. */
    suspend fun cachedCatalog(projectId: String): ModelCatalog?
    {
        val store = cache
        val catalog = withContext(cacheThread) { runCatching { store.catalog(projectId) }.getOrNull() }
        if (store === cache && catalog != null) {
            rememberCatalog(projectId, catalog)
        }
        return if (store === cache) catalog else null
    }

    override fun openNewSession()
    {
        val open = sheet
        if (newSession.value != null && open != null) {
            loadSheet(open)
            return
        }
        val current = client ?: return
        val project = (screen.value as? Screen.Sessions)?.project ?: return
        val target = SheetTarget(cacheId, current, cache, project, host.value?.providers.orEmpty())
        newSession.value = NewSessionState(loading = true, draftKey = "new-session:${project.id}")
        loadSheet(target)
    }

    override fun openNewChat(project: FeedProject?)
    {
        if (board == null || newSession.value?.starting == true) {
            return
        }
        if (project == null && feed.value.machines.any { !it.loaded && it.link == Link.Connecting }) {
            notice.value = "Projects are still loading."
            return
        }
        val all = feed.value.projects
        val wanted = project ?: all.firstOrNull { !it.offline } ?: all.firstOrNull()
        if (wanted == null) {
            notice.value = "Add a project on your computer first."
            return
        }
        val open = sheet
        if (newSession.value != null && open?.machineId == wanted.machineId &&
            open.project.id == wanted.project.id) {
            return
        }
        val here = wanted.machineId == cacheId
        val away = others.firstOrNull { it.id == wanted.machineId }
        val current = if (here) client else away?.let { clientFor(it) }
        if (current == null) {
            return
        }
        val picked = open?.picked
        dropNewSession()
        newSession.value = NewSessionState(loading = true, draftKey = NEW_CHAT, project = wanted)
        loadSheet(SheetTarget(
            wanted.machineId,
            current,
            if (here) cache else DiskCache(cachePath(wanted.machineId)),
            wanted.project,
            (if (here) host.value else away?.host)?.providers.orEmpty(),
            picked,
        ))
    }

    /** What is shown and picked stays while a fresh list is on its way. */
    private fun loadSheet(target: SheetTarget)
    {
        sheet = target
        catalogJob?.cancel()
        newSession.update { it?.copy(loading = true, loadError = null) }
        catalogJob = scope.launch {
            val (cached, last) = withContext(cacheThread) {
                runCatching { target.cache.catalog(target.project.id) }.getOrNull() to
                    (target.picked ?: runCatching { target.cache.lastPick() }.getOrNull())
            }
            if (sheet !== target) {
                return@launch
            }
            if (cached != null && newSession.value?.catalog == null) {
                showCatalog(target, cached, last)
            }
            try {
                // A pairing made by an older build listed only Claude and Codex; ask again so every harness shows.
                val described = target.client.describe()
                val fresh = target.client.models(target.project.id)
                if (!isActive || sheet !== target) {
                    return@launch
                }
                target.providers = described.providers
                keepHost(target, described)
                // Keep what the user already picked on the cached list when the fresh list still allows it.
                showCatalog(target, fresh, newSession.value?.pick ?: last)
                newSession.update { it?.copy(loading = false, loadError = null) }
                saveSheet(target) { it.putCatalog(target.project.id, fresh) }
            } catch (error: HostError) {
                if (!isActive || sheet !== target) {
                    return@launch
                }
                if (error is HostError.Unauthorized && client === target.client) {
                    link.value = Link.Unauthorized
                }
                newSession.update { it?.copy(loading = false, loadError = "Couldn't load models: ${error.message}") }
            }
        }
    }

    private fun keepHost(target: SheetTarget, described: HostDescriptor)
    {
        if (target.machineId == cacheId) {
            host.value = described
            runCatching {
                prefs.put(mapOf("host" to HostJson.encodeToString(HostDescriptor.serializer(), described)))
            }
        } else {
            others = others.map { if (it.id == target.machineId) it.copy(host = described) else it }
            runCatching { prefs.put(mapOf("others" to HostJson.encodeToString(others))) }
        }
        showMachines()
    }

    /** Like [saveQuietly], for a machine that may not be on screen. */
    private suspend fun saveSheet(target: SheetTarget, write: (DiskCache) -> Unit)
    {
        withContext(cacheThread) {
            if (target.machineId in kept) {
                runCatching { write(target.cache) }
            }
        }
    }

    private fun isUnanswered(target: SheetTarget, pick: NewSessionPick?): Boolean =
        pick != null && Triple(target.client, target.project.id, pick) in unanswered

    /** Shows [catalog]. While a start runs the pick stays as sent; a failed start reconciles it with the catalog. */
    private fun showCatalog(target: SheetTarget, catalog: ModelCatalog, last: NewSessionPick?)
    {
        if (target.machineId == cacheId) {
            rememberCatalog(target.project.id, catalog)
        }
        newSession.update {
            it?.copy(
                catalog = catalog,
                harnesses = NewSessionPicker.harnesses(target.providers, catalog),
                // While a start runs, or one got no answer, the pick stays exactly as sent so a retry matches it.
                pick = if (it.starting || isUnanswered(target, it.pick)) {
                    it.pick
                } else {
                    NewSessionPicker.initial(target.providers, catalog, last)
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
            val providers = sheet?.providers.orEmpty()
            if (it == null || it.starting || catalog == null ||
                NewSessionPicker.initial(providers, catalog, pick) != pick) {
                it
            } else {
                sheet?.picked = pick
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
        sheet = null
        newSession.value = null
    }

    override fun startNewSession(firstMessage: String)
    {
        val target = sheet ?: return
        val project = target.project
        val state = newSession.value ?: return
        val pick = state.pick ?: return
        if (state.starting) {
            return
        }
        newSession.value = state.copy(starting = true, error = null)
        // Same project and pick as an earlier tap that got no answer: same command id, so the host answers it once.
        val key = Triple(target.client, project.id, pick)
        val commandId = unanswered.getOrPut(key) { HostClient.newCommandId() }
        startJob = scope.launch {
            val receipt = try {
                target.client.create(project.id, pick, commandId)
            } catch (error: HostError) {
                // A cancelled start (navigation, pairing) may still see its failure; the sheet is no longer its own.
                if (!isActive || sheet !== target) {
                    return@launch
                }
                if (error is HostError.Unauthorized && client === target.client) {
                    link.value = Link.Unauthorized
                }
                val refused = error is HostError.Remote && !error.unsure
                if (refused) {
                    // A refusal is final: nothing was created, so the next try is a new command.
                    unanswered.remove(key)
                }
                newSession.update {
                    it?.copy(
                        starting = false,
                        error = "Couldn't start: ${error.message}",
                        // Only a refusal re-fits the pick to the fresh list (null when nothing is offered any more).
                        // After a lost answer the pick stays, so a retry sends the same command id.
                        pick = it.catalog.let { catalog ->
                            if (!refused || catalog == null) {
                                it.pick
                            } else {
                                NewSessionPicker.initial(target.providers, catalog, it.pick)
                            }
                        },
                    )
                }
                return@launch
            }
            if (!isActive || sheet !== target) {
                return@launch
            }
            // Back leads to the project it was started from, or to the tab.
            val from = screen.value
            val elsewhere = target.client !== client || (from as? Screen.Sessions)?.project?.id != project.id
            under = if (from is Screen.Sessions && elsewhere) Screen.Projects else from
            dropNewSession()
            if (!switchTo(target.machineId, under)) {
                return@launch
            }
            saveDraft(state.draftKey, "")
            stopLoops()
            session.value = null
            screen.value = Screen.Chat(project.id, receipt.sessionId, "New session")
            startLoops()
            if (firstMessage.isNotBlank()) {
                send(firstMessage)
            }
            // Its own job, so leaving the new chat at once can't cancel the save.
            scope.launch { saveSheet(target) { it.putLastPick(pick) } }
        }
    }

    private fun openSessionId(): String? = (screen.value as? Screen.Chat)?.sessionId

    private fun command(
        failure: String,
        current: HostClient? = client,
        onFailed: () -> Unit = {},
        run: suspend (HostClient) -> Unit,
    )
    {
        if (current == null) {
            onFailed()
            return
        }
        scope.launch {
            try {
                run(current)
                if (client === current) {
                    liveChat?.refresh()
                }
            } catch (error: HostError) {
                onFailed()
                if (client !== current) {
                    return@launch
                }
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

    override fun changes(machineId: String, projectId: String, cwd: String?): ChangesModel?
    {
        val client = clients[machineId] ?: return null
        val folder = WorkFolder(projectId, cwd)
        openChanges[machineId to folder]?.takeIf { it.host === client }?.let {
            it.open()
            return it
        }
        return ChangesModel(client, scope, folder, ChangesKept(machineId, folder))
            .also { openChanges[machineId to folder] = it }
    }

    private inner class ChangesKept(private val machineId: String, private val folder: WorkFolder) : ChangesKeeper
    {
        private val draft = "commit:$machineId:${folder.projectId}:${folder.cwd.orEmpty()}"

        override var message: String
            get() = newChatDraft.value.draft(draft)
            set(text) = newChatDraft.value.save(draft, text)

        override fun over(model: ChangesModel)
        {
            // The machine may have been connected anew since, with another one in this place.
            if (openChanges[machineId to folder] === model) {
                openChanges.remove(machineId to folder)
            }
        }

        override fun failed(said: String)
        {
            notice.value = said
        }
    }

    override fun files(machineId: String, projectId: String, cwd: String?): FilesModel? =
        clients[machineId]?.let { FilesModel(it, scope, WorkFolder(projectId, cwd)) }

    override fun terminal(machineId: String, projectId: String, cwd: String?): TerminalModel? =
        clients[machineId]?.let { TerminalModel(it, scope, WorkFolder(projectId, cwd), awake) { said -> notice.value = said } }

    override fun newProject(machineId: String): NewProjectModel?
    {
        return clients[machineId]?.let { client ->
            NewProjectModel(client, scope, awake) { project ->
                val machine = feed.value.machines.find { it.id == machineId }
                FeedProject(machineId, machine?.name.orEmpty(), project, offline = false, needsYou = 0, working = 0,
                    rights = ProjectRights(files = true, edit = true, terminal = true))
            }
        }
    }

    /** A full disk or a vanished folder must not crash the app; the cache is only a head start. */
    private suspend fun saveQuietly(store: DiskCache, id: String, write: (DiskCache) -> Unit)
    {
        withContext(cacheThread) {
            // A queued snapshot still belongs to its machine after switching, but never after forgetting it.
            if (id in kept) {
                runCatching { write(store) }
            }
        }
    }

    /** Reuse the open screen's watch. Only the live session owns the link and command errors here. */
    private fun refreshMachines()
    {
        if (!awake.value || board != null || projectsJob?.isActive == true ||
            projects.value.orEmpty().none { it.machine != null }) {
            return
        }
        loadProjects()
    }

    /** Without a board, a chat can be the only watch to see a disconnect before the next project list. */
    private fun showLink(next: Link)
    {
        if (board == null && next is Link.Offline) {
            projectIcons.disconnect(cacheId)
        }
        link.value = next
    }

    private fun loadProjects()
    {
        val current = client ?: return
        val store = cache
        val id = cacheId
        val activity = projectActivity
        val onProjects = screen.value == Screen.Projects
        projectsJob?.cancel()
        projectsJob = scope.launch {
            if (onProjects) {
                link.value = Link.Connecting
            }
            fun listed(rows: List<HostProject>)
            {
                if (isActive && client === current) {
                    projectIcons.listed(id, rows, current)
                }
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
                    saveQuietly(store, id) { it.putProjects(rows) }
                }
            }
            if (onProjects) {
                val watchEmpty = host.value?.capabilities?.contains("sessions.watch") == true
                watchProjects(failed = { error ->
                    if (isActive && client === current) {
                        showLink(when (error) {
                            is HostError.Unauthorized -> Link.Unauthorized
                            else -> Link.Offline(error.message ?: "Can't reach the host")
                        })
                    }
                }) { onHealthy ->
                    activity.watch(current, watchEmpty, onHealthy, ::listed, ::publish)
                }
            } else {
                try {
                    publish(activity.sorted(current.projects().also(::listed)))
                } catch (error: HostError) {
                    println("Could not refresh project machines")
                }
            }
        }
    }

    private fun startLoops()
    {
        val current = client ?: return
        val store = cache
        val id = cacheId
        if (!awake.value) {
            return
        }
        when (val now = screen.value) {
            Screen.Pair, Screen.Chats -> Unit
            Screen.Projects -> if (board == null) loadProjects()
            Screen.Recall -> recallFor(current).open()
            is Screen.Sessions -> {
                val live = LiveSessionList(current, now.project.id, scope, ::refreshMachines)
                liveList = live
                live.start(sessions.value)
                mirror = scope.launch {
                    launch { live.link.collect(::showLink) }
                    launch {
                        live.state.collect { rows ->
                            if (rows != null && rows != sessions.value) {
                                saves.offer("$id/list/${now.project.id}") {
                                    saveQuietly(store, id) { it.putSessions(now.project.id, rows) }
                                }
                            }
                            sessions.value = rows
                            if (rows != null) {
                                projectActivity.record(now.project.id, rows)
                            }
                        }
                    }
                }
            }
            is Screen.Chat -> {
                val live = LiveSession(current, now.sessionId, scope, ::refreshMachines)
                liveChat = live
                live.start(session.value)
                mirror = scope.launch {
                    launch { live.link.collect(::showLink) }
                    launch {
                        live.state.collect { chat ->
                            if (chat != null && chat !== session.value) {
                                saves.offer("$id/chat/${now.sessionId}") {
                                    saveQuietly(store, id) { it.putSession(chat) }
                                }
                            }
                            session.value = chat
                            reconcileReplies(chat)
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
        /** The draft key of a sheet that can move between projects. */
        const val NEW_CHAT = "new-chat"
        const val ICONS = "icons"
    }
}
