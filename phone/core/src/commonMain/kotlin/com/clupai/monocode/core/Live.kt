package com.clupai.monocode.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

/** What the phone knows about its link to the host. */
sealed interface Link
{
    data object Connecting : Link
    data object Online : Link
    /** Retrying; [message] says why ("Can't reach the host", ...). */
    data class Offline(val message: String) : Link
    /** Token revoked or wrong. Loops stop; the user must pair again. */
    data object Unauthorized : Link
}

/**
 * Keeps one session current while it is open.
 * - [start]: emits [initial] (from disk) at once if given, then `sync(id, null)` (or `sync(id, initial.revision)`),
 *   then loops `watch(known={id: revision}, listRevision=null on the first call then the last one, bootId=last)`;
 *   when the watch reports a change for this id (or a new bootId), `sync(id, revision)` and [applySync].
 *   On [SyncBaseMismatch], take a snapshot. `revision == -1` means deleted: emit null and stop.
 * - Network errors: [link] = Offline, retry after 1, 2, 4, 8, then every 15 s. Unauthorized: [link] = Unauthorized,
 *   stop. Success: Online.
 * - [stop] cancels the loop. [refresh] wakes the loop for an immediate sync (after a command).
 */
class LiveSession(
    private val client: HostClient,
    val sessionId: String,
    private val scope: CoroutineScope,
    private val refreshMachines: () -> Unit = {},
)
{
    private val current = MutableStateFlow<HostSession?>(null)
    private val connection = MutableStateFlow<Link>(Link.Connecting)
    private val refreshes = Channel<Unit>(Channel.CONFLATED)
    private var job: Job? = null

    val state: StateFlow<HostSession?> = current.asStateFlow()
    val link: StateFlow<Link> = connection.asStateFlow()

    fun start(initial: HostSession? = null): Unit
    {
        if (job?.isActive == true) {
            return
        }
        while (refreshes.tryReceive().isSuccess) {
            // A new start always performs its own initial sync.
        }
        current.value = initial
        connection.value = Link.Connecting
        job = scope.launch {
            var listRevision: Long? = null
            var bootId: String? = null
            var needsSync = true
            var failures = 0
            while (currentCoroutineContext().isActive) {
                try {
                    if (needsSync) {
                        val known = current.value
                        val sync = client.sync(sessionId, known?.revision)
                        current.value = try {
                            applySync(known, sync)
                        } catch (_: SyncBaseMismatch) {
                            try {
                                applySync(null, client.sync(sessionId, null))
                            } catch (error: SyncBaseMismatch) {
                                throw HostError.Network("Invalid snapshot from the host", error)
                            }
                        }
                        needsSync = false
                        connection.value = Link.Online
                        failures = 0
                    }
                    val result = watchOrRefresh(refreshes) {
                        client.watch(mapOf(sessionId to current.value!!.revision), listRevision, bootId)
                    }
                    if (result == null) {
                        needsSync = true
                        continue
                    }
                    val change = result.changed.firstOrNull { it.id == sessionId }
                    connection.value = Link.Online
                    failures = 0
                    if (change?.revision == -1L) {
                        current.value = null
                        return@launch
                    }
                    needsSync = change != null || bootId != null && bootId != result.bootId
                    if (result.listRevision != listRevision || result.bootId != bootId || result.timedOut) {
                        refreshMachines()
                    }
                    listRevision = result.listRevision
                    bootId = result.bootId
                } catch (error: HostError) {
                    if (error is HostError.Unauthorized) {
                        connection.value = Link.Unauthorized
                        return@launch
                    }
                    if (error is HostError.Remote && error.message == "Session not found on this machine") {
                        current.value = null
                        connection.value = Link.Online
                        return@launch
                    }
                    connection.value = Link.Offline(error.message ?: "Can't reach the host")
                    val retryMs = retryDelay(failures)
                    failures = (failures + 1).coerceAtMost(4)
                    val refreshed = withTimeoutOrNull(retryMs) {
                        refreshes.receive()
                        true
                    }
                    if (refreshed == true) {
                        needsSync = true
                    }
                }
            }
        }
    }

    fun refresh(): Unit
    {
        if (job?.isActive == true) {
            refreshes.trySend(Unit)
        }
    }

    fun stop(): Unit
    {
        job?.cancel()
        job = null
    }
}

/**
 * Keeps one project's session list current while it is shown.
 * Loop: `sessions(projectId)`, then `watch(known = every listed id -> revision, listRevision)`; refetch the list
 * whenever listRevision or bootId changes or any known session changed. Same retry and [link] rules as
 * [LiveSession]. Archived sessions are dropped; order is pinned first, then `updatedAt` newest first.
 */
class LiveSessionList(
    private val client: HostClient,
    val projectId: String,
    private val scope: CoroutineScope,
    private val refreshMachines: () -> Unit = {},
)
{
    private val current = MutableStateFlow<List<SessionSummary>?>(null)
    private val connection = MutableStateFlow<Link>(Link.Connecting)
    private var job: Job? = null

    val state: StateFlow<List<SessionSummary>?> = current.asStateFlow()
    val link: StateFlow<Link> = connection.asStateFlow()

    fun start(initial: List<SessionSummary>? = null): Unit
    {
        if (job?.isActive == true) {
            return
        }
        current.value = initial?.let { visibleSessions(it) }
        connection.value = Link.Connecting
        job = scope.launch {
            var known = emptyMap<String, Long>()
            var listRevision: Long? = null
            var bootId: String? = null
            var needsList = true
            var failures = 0
            while (currentCoroutineContext().isActive) {
                try {
                    if (needsList) {
                        val rows = client.sessions(projectId)
                        known = rows.associate { it.id to it.revision }
                        current.value = visibleSessions(rows)
                        needsList = false
                        connection.value = Link.Online
                        failures = 0
                    }
                    val result = watchSessionList(client, known, listRevision, bootId)
                    needsList = result.listRevision != listRevision || result.bootId != bootId ||
                        result.changed.any { it.id in known } || known.size > 500 && result.timedOut
                    if (result.listRevision != listRevision || result.bootId != bootId || result.timedOut) {
                        refreshMachines()
                    }
                    listRevision = result.listRevision
                    bootId = result.bootId
                    connection.value = Link.Online
                    failures = 0
                } catch (error: HostError) {
                    if (error is HostError.Unauthorized) {
                        connection.value = Link.Unauthorized
                        return@launch
                    }
                    connection.value = Link.Offline(error.message ?: "Can't reach the host")
                    val retryMs = retryDelay(failures)
                    failures = (failures + 1).coerceAtMost(4)
                    delay(retryMs)
                }
            }
        }
    }

    fun stop(): Unit
    {
        job?.cancel()
        job = null
    }

    private fun visibleSessions(rows: List<SessionSummary>): List<SessionSummary>
    {
        return rows.filterNot { it.archived }
            .sortedWith(compareByDescending<SessionSummary> { it.pinned }.thenByDescending { it.updatedAt })
    }
}

internal fun retryDelay(failures: Int): Long
{
    return when (failures) {
        0 -> 1_000L
        1 -> 2_000L
        2 -> 4_000L
        3 -> 8_000L
        else -> 15_000L
    }
}

internal suspend fun watchOrRefresh(refreshes: Channel<Unit>, watch: suspend () -> WatchResult): WatchResult?
{
    return coroutineScope {
        val pending = async { watch() }
        try {
            select {
                refreshes.onReceive { null }
                pending.onAwait { it }
            }
        } finally {
            pending.cancelAndJoin()
        }
    }
}

private suspend fun watchSessionList(
    client: HostClient,
    known: Map<String, Long>,
    listRevision: Long?,
    bootId: String?,
): WatchResult
{
    if (known.size <= 500) {
        return client.watch(known, listRevision, bootId)
    }
    // The host accepts at most 500 known ids per request. Any group can wake the list.
    return coroutineScope {
        val watches = known.entries.chunked(500).map { entries ->
            async { client.watch(entries.associate { it.key to it.value }, listRevision, bootId) }
        }
        try {
            select {
                watches.forEach { pending -> pending.onAwait { it } }
            }
        } finally {
            watches.forEach { it.cancel() }
        }
    }
}
