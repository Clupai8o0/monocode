package com.clupai.monocode.model

import com.clupai.monocode.core.ChatFeed
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.IconCache
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** List callbacks only update the work to do. One consumer reads disk first, then asks for one PNG at a time. */
internal class ProjectIcons(
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val cache: IconCache,
)
{
    private class Machine
    {
        /** Hash to one project allowed to request it. Null until this machine's disk read finishes. */
        var projects: Map<String, String>? = null
        var client: HostClient? = null
        var unsupported = false
        val failed = mutableMapOf<String, TimeMark>()
        val pending = mutableSetOf<String>()
        var request: Job? = null
        /** When it was last served, so one that keeps timing out can't hold up the others. */
        var turn = 0L

        fun disconnect()
        {
            request?.cancel()
            client = null
            pending.clear()
            unsupported = false
        }
    }

    internal var failedAt: () -> TimeMark = TimeSource.Monotonic::markNow
    private val current = MutableStateFlow<Map<String, ByteArray>>(emptyMap())
    val icons = current.asStateFlow()
    private val machines = mutableMapOf<String, Machine>()
    private val changed = Channel<Unit>(Channel.CONFLATED)
    private var dirty = false
    private var awake = false
    private var turns = 0L

    init {
        scope.launch {
            for (event in changed) {
                if (dirty) {
                    dirty = false
                    restore()
                }
                if (!awake || dirty) {
                    continue
                }
                val machine = machines.values.filter { it.pending.isNotEmpty() }.minByOrNull { it.turn } ?: continue
                machine.turn = ++turns
                val hash = machine.pending.first()
                machine.pending.remove(hash)
                if (hash !in current.value) {
                    // Cancelling a machine or putting the phone away must leave the consumer alive.
                    val request = launch { fetch(machine, hash) }
                    machine.request = request
                    request.join()
                    machine.request = null
                }
                changed.trySend(Unit)
            }
        }
    }

    fun keep(ids: Set<String>)
    {
        if (ids == machines.keys) {
            return
        }
        for (id in machines.keys - ids) {
            machines.remove(id)?.disconnect()
        }
        for (id in ids) {
            machines.getOrPut(id) { Machine() }
        }
        if (ids.isEmpty()) {
            current.value = emptyMap()
        }
        dirty = true
        changed.trySend(Unit)
    }

    fun resume()
    {
        awake = true
    }

    fun pause()
    {
        awake = false
        machines.values.forEach { it.disconnect() }
    }

    fun disconnect(id: String)
    {
        machines[id]?.disconnect()
    }

    /** A null client is a disk list. Only a fresh answer can trigger a request, even when the list is unchanged. */
    fun listed(id: String, rows: List<HostProject>, client: HostClient? = null, reconnected: Boolean = false)
    {
        val machine = machines[id] ?: return
        if (client == null && machine.projects != null) {
            return
        }
        val projects = buildMap {
            for (row in rows) {
                row.look?.icon?.let { put(it, row.id) }
            }
        }
        if (machine.projects != projects) {
            machine.projects = projects
            machine.pending.retainAll(projects.keys)
            dirty = true
        }
        if (client != null && awake) {
            if (reconnected || client !== machine.client) {
                machine.disconnect()
                machine.client = client
            }
            if (!machine.unsupported) {
                // Keep the cooldown even if a project briefly disappeared between lists.
                machine.failed.entries.removeAll { it.value.elapsedNow() >= 1.minutes }
                for (hash in projects.keys) {
                    if (hash !in current.value && hash !in machine.failed) {
                        machine.pending += hash
                    }
                }
            }
        }
        if (dirty || machine.pending.isNotEmpty()) {
            changed.trySend(Unit)
        }
    }

    private suspend fun restore()
    {
        val wanted = machines.values.flatMapTo(mutableSetOf()) { it.projects.orEmpty().keys }
        // A slow machine's saved projects may be the only ones that still use an icon.
        val ready = machines.values.all { it.projects != null }
        val missing = wanted - current.value.keys
        // A whole folder of logos must not queue ahead of a chat on the serial cache dispatcher.
        val found = withContext(Dispatchers.IO) {
            buildMap {
                for (hash in missing) {
                    runCatching { cache.read(hash) }.getOrNull()?.let { put(hash, it) }
                }
            }
        }
        if (!dirty) {
            current.value = current.value.filterKeys { !ready || it in wanted } + found
            if (ready) {
                withContext(io) { runCatching { cache.retain(wanted) } }
            }
        }
    }

    /** The Mac can name an icon before it has the picture, and a quiet list may never change again. */
    private fun retryLater(machine: Machine, hash: String)
    {
        scope.launch {
            delay(1.minutes)
            // Paused, forgotten and disconnected machines have no client. Their next list asks again.
            if (machine.client != null && !machine.unsupported && hash in machine.projects.orEmpty() &&
                hash !in current.value) {
                machine.failed.remove(hash)
                machine.pending += hash
                changed.trySend(Unit)
            }
        }
    }

    private suspend fun fetch(machine: Machine, hash: String)
    {
        val client = machine.client ?: return
        val project = machine.projects?.get(hash) ?: return
        val bytes = try {
            client.projectIcon(project, hash)
        } catch (error: HostError) {
            if (error is HostError.Unauthorized) {
                machine.pending.clear()
                machine.client = null
                return
            }
            if (error is HostError.Remote && error.message in ChatFeed.UNKNOWN_METHOD) {
                machine.unsupported = true
                machine.pending.clear()
                return
            }
            null
        }
        machine.pending.remove(hash)
        if (bytes == null) {
            machine.failed[hash] = failedAt()
            retryLater(machine, hash)
            return
        }
        if (hash !in machine.projects.orEmpty()) {
            return
        }
        machine.failed.remove(hash)
        // Pausing cancels network calls. A verified answer can finish its atomic write alongside the chat saves.
        machine.request = null
        withContext(io) { runCatching { cache.write(hash, bytes) } }
        if (machines.values.any { hash in it.projects.orEmpty() }) {
            current.value += hash to bytes
        }
    }
}
