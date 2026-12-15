package com.clupai.monocode.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow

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
class LiveSession(private val client: HostClient, val sessionId: String, private val scope: CoroutineScope)
{
    val state: StateFlow<HostSession?> get() = TODO()
    val link: StateFlow<Link> get() = TODO()

    fun start(initial: HostSession? = null): Unit = TODO()
    fun refresh(): Unit = TODO()
    fun stop(): Unit = TODO()
}

/**
 * Keeps one project's session list current while it is shown.
 * Loop: `sessions(projectId)`, then `watch(known = every listed id -> revision, listRevision)`; refetch the list
 * whenever listRevision or bootId changes or any known session changed. Same retry and [link] rules as
 * [LiveSession]. Archived sessions are dropped; order is pinned first, then `updatedAt` newest first.
 */
class LiveSessionList(private val client: HostClient, val projectId: String, private val scope: CoroutineScope)
{
    val state: StateFlow<List<SessionSummary>?> get() = TODO()
    val link: StateFlow<Link> get() = TODO()

    fun start(initial: List<SessionSummary>? = null): Unit = TODO()
    fun stop(): Unit = TODO()
}
