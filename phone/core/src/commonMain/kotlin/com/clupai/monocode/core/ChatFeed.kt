package com.clupai.monocode.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable

/** One machine's chats as the phone last had them, in the machine's order. */
@Serializable
data class MachineChats(
    val projects: List<HostProject> = emptyList(),
    val chats: List<ChatRow> = emptyList(),
    /** Chats that were working when the phone last looked, have stopped since, and weren't opened after that. */
    val finished: Set<String> = emptySet(),
    /** What the phone may do there: [PhoneRight]. */
    val rights: Set<String> = emptySet(),
)

/**
 * Keeps one machine's list of chats current: `chats.list`, then `sessions.watch` with the chats that are working or
 * waiting, then the list again whenever something changed. A working chat changes with every word, so only its line
 * waits [LINE_PAUSE_MS]; anything else in the list arrives at once. Same retry and [link] rules as [LiveSession].
 */
class ChatFeed(
    private val client: HostClient,
    private val scope: CoroutineScope,
    saved: MachineChats? = null,
    /** Every live list, even one equal to the last. The flag marks the first list on a connection. */
    private val listed: (List<HostProject>, Boolean) -> Unit = { _, _ -> },
    /** The machine has codes of other machines for this phone. Told again with every list until they are used. */
    private val offered: () -> Unit = {},
)
{
    private val current = MutableStateFlow(saved)
    private val connection = MutableStateFlow<Link>(Link.Connecting)
    private val old = MutableStateFlow(false)
    private val refreshes = Channel<Unit>(Channel.CONFLATED)
    private var job: Job? = null
    /** The chat on screen: whatever happens in it is seen. */
    private var open: String? = null

    /** Null until the first list ever arrives. */
    val state: StateFlow<MachineChats?> = current.asStateFlow()
    val link: StateFlow<Link> = connection.asStateFlow()
    /** The machine's MonoCode is too old to have this list. */
    val outdated: StateFlow<Boolean> = old.asStateFlow()

    internal fun restore(saved: MachineChats)
    {
        val seen = open
        current.compareAndSet(null, if (seen == null) saved else saved.copy(finished = saved.finished - seen))
    }

    fun start()
    {
        if (job?.isActive == true) {
            return
        }
        connection.value = Link.Connecting
        job = scope.launch {
            var bootId: String? = null
            var listRevision: Long? = null
            var needsList = true
            var paused = false
            var failures = 0
            while (isActive) {
                try {
                    if (needsList) {
                        val answer = client.chats(current.value?.chats.orEmpty().associate { it.id to it.revision })
                        current.update { merge(it, answer) }
                        listed(answer.projects, connection.value != Link.Online || answer.bootId != bootId)
                        bootId = answer.bootId
                        listRevision = answer.listRevision
                        needsList = false
                        paused = true
                        old.value = false
                        if (answer.offers) {
                            offered()
                        }
                    }
                    val moving = current.value?.chats.orEmpty().filter { it.running || it.needsInput }
                        .associate { it.id to it.revision }
                    val pausing = paused && moving.isNotEmpty()
                    connection.value = Link.Online
                    val result = watchOrRefresh(refreshes) {
                        if (pausing) {
                            client.watch(emptyMap(), listRevision, bootId, LINE_PAUSE_MS)
                        } else {
                            client.watch(moving, listRevision, bootId)
                        }
                    }
                    paused = false
                    // Not after the list alone: a watch that fails every time would ask for it without a pause.
                    failures = 0
                    needsList = result == null || result.listRevision != listRevision || result.bootId != bootId ||
                        result.changed.isNotEmpty()
                } catch (error: HostError) {
                    if (error is HostError.Unauthorized) {
                        connection.value = Link.Unauthorized
                        return@launch
                    }
                    if (needsList && error is HostError.Remote && error.message in UNKNOWN_METHOD) {
                        old.value = true
                        connection.value = Link.Online
                        return@launch
                    }
                    connection.value = Link.Offline(error.message ?: "Can't reach the host")
                    val wait = retryDelay(failures)
                    failures = (failures + 1).coerceAtMost(4)
                    withTimeoutOrNull(wait) { refreshes.receive() }
                    needsList = true
                }
            }
        }
    }

    /** Asks again now, also when it was waiting to try again. */
    fun refresh()
    {
        if (job?.isActive == true) {
            refreshes.trySend(Unit)
        } else if (job != null && connection.value !is Link.Unauthorized) {
            start()
        }
    }

    fun stop()
    {
        job?.cancel()
        job = null
    }

    /** The chat on screen, or null when none of this machine's is. */
    fun show(chatId: String?)
    {
        open = chatId
        if (chatId != null) {
            current.update { it?.copy(finished = it.finished - chatId) }
        }
    }

    private fun merge(before: MachineChats?, answer: ChatsAnswer): MachineChats
    {
        val had = before?.chats.orEmpty().associateBy { it.id }
        val fresh = answer.chats.associateBy { it.id }
        val chats = answer.ids.mapNotNull { fresh[it] ?: had[it] }
        val finished = chats.filter {
            it.id != open && !it.running && (had[it.id]?.running == true || it.id in before?.finished.orEmpty())
        }
        return MachineChats(answer.projects, chats, finished.mapTo(mutableSetOf()) { it.id }, answer.rights)
    }

    companion object
    {
        const val LINE_PAUSE_MS = 2_000L
        /** What a machine without this list answers. The second is for a phone, whose methods are all listed there. */
        internal val UNKNOWN_METHOD = setOf("Unsupported host method", "This can only be done on the computer")
    }
}
