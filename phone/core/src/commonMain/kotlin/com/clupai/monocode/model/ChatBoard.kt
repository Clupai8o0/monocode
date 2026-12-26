package com.clupai.monocode.model

import com.clupai.monocode.core.ChatFeed
import com.clupai.monocode.core.ChatRequest
import com.clupai.monocode.core.ChatRow
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.MachineChats
import com.clupai.monocode.core.PhoneRight
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Every machine's chats in one list. */
data class Feed(
    val needsYou: List<FeedChat> = emptyList(),
    /** In the order they started showing up here, newest first: they keep their place while they write. */
    val working: List<FeedChat> = emptyList(),
    val earlier: List<FeedChat> = emptyList(),
    val projects: List<FeedProject> = emptyList(),
    val machines: List<FeedMachine> = emptyList(),
)

data class FeedMachine(
    val id: String,
    val name: String,
    val link: Link,
    /** Its MonoCode has to be updated before its chats show here. */
    val outdated: Boolean,
    /** False until its chats were read once, now or on an earlier day. */
    val loaded: Boolean,
    /** The phone may add projects there. */
    val full: Boolean = false,
)

data class FeedChat(
    val machineId: String,
    /** Where it runs. For a machine that is seen through another one, not the one the phone talks to. */
    val machine: String,
    val project: HostProject?,
    val row: ChatRow,
    /** It stopped working and wasn't opened on this phone since. */
    val finished: Boolean,
    /** Nothing the phone sends arrives now. */
    val offline: Boolean,
    /** The answer to [ChatRow.request] is on its way. */
    val answering: Boolean,
)
{
    val id: String get() = "$machineId/${row.id}"
    /** It writes now. A machine that went off in the middle of a turn never says that the turn ended. */
    val working: Boolean get() = row.running && !offline
}

/** What the phone may do in a project, besides its chats. A machine seen through another one only shares those. */
data class ProjectRights(val files: Boolean = false, val edit: Boolean = false, val terminal: Boolean = false)

data class FeedProject(
    val machineId: String,
    val machine: String,
    val project: HostProject,
    val offline: Boolean,
    val needsYou: Int,
    val working: Int,
    val rights: ProjectRights = ProjectRights(),
)
{
    val id: String get() = "$machineId/${project.id}"
}

internal fun projectRights(project: HostProject, rights: Set<String>): ProjectRights
{
    if (project.id.startsWith("node:")) {
        return ProjectRights()
    }
    return ProjectRights(PhoneRight.FILES in rights, PhoneRight.EDIT in rights, PhoneRight.FULL in rights)
}

internal data class BoardMachine(val id: String, val name: String, val client: HostClient)

/** One pending snapshot per file. Closing a page stops new offers but leaves its last save with the model. */
internal class LatestSaves(private val scope: CoroutineScope)
{
    private val pending = mutableMapOf<String, (suspend () -> Unit)?>()

    fun offer(key: String, write: suspend () -> Unit)
    {
        if (key in pending) {
            pending[key] = write
            return
        }
        pending[key] = write
        scope.launch {
            try {
                while (true) {
                    val latest = pending[key] ?: break
                    pending[key] = null
                    // Count time spent writing towards the interval, without ever overlapping writes.
                    coroutineScope {
                        launch { delay(1_000) }
                        latest()
                    }
                }
            } finally {
                pending.remove(key)
            }
        }
    }

    /** Writes what is still waiting, without the pause between saves: the app may be closed next. */
    suspend fun flush()
    {
        for (key in pending.keys.toList()) {
            val latest = pending[key] ?: continue
            pending[key] = null
            latest()
        }
    }
}

/** Runs one [ChatFeed] per machine, joins them into a [Feed], and sends the answers given on its cards. Main thread only. */
internal class ChatBoard(
    private val scope: CoroutineScope,
    private val read: suspend (String) -> MachineChats?,
    private val save: suspend (String, MachineChats) -> Unit,
    private val failed: (String) -> Unit,
    /** This machine has codes of other machines. */
    private val offered: (String) -> Unit = {},
    /** This machine doesn't know the phone any more. */
    private val refused: (String) -> Unit = {},
    private val listed: (BoardMachine, List<HostProject>, Boolean) -> Unit = { _, _, _ -> },
)
{
    private class Entry(val machine: BoardMachine, val feed: ChatFeed, val jobs: Job)

    private data class Answer(val chat: String, val key: ReplyKey)

    private val current = MutableStateFlow(Feed())
    private val saves = LatestSaves(scope)
    val state: StateFlow<Feed> = current.asStateFlow()

    private var entries = emptyList<Entry>()
    /** Start each watch with its saved revisions, even if the app resumed during the read. */
    private val ready = mutableSetOf<ChatFeed>()
    private var running = false
    /** Answers from cards, true once the machine has them. They count until the chat stops asking. */
    private val answers = mutableMapOf<Answer, Boolean>()
    private var workingOrder = emptyList<String>()

    fun show(machines: List<BoardMachine>)
    {
        entries = machines.map { machine ->
            val before = entries.firstOrNull { it.machine.id == machine.id }
            if (before != null && before.machine.client === machine.client) {
                Entry(machine, before.feed, before.jobs)
            } else {
                open(machine, before?.feed?.state?.value)
            }
        }.also { next ->
            for (left in entries) {
                if (next.none { it.feed === left.feed }) {
                    ready.remove(left.feed)
                    left.jobs.cancel()
                    left.feed.stop()
                }
            }
        }
        join()
    }

    private fun open(machine: BoardMachine, saved: MachineChats?): Entry
    {
        val feed = ChatFeed(machine.client, scope, saved, listed = { rows, reconnected ->
            listed(machine, rows, reconnected)
        }) { offered(machine.id) }
        val jobs = scope.launch {
            if (saved == null) {
                read(machine.id)?.let(feed::restore)
            }
            ready += feed
            if (running) {
                feed.start()
            }
            launch {
                feed.state.collect { chats ->
                    join()
                    if (chats != null) {
                        saves.offer(machine.id) { save(machine.id, chats) }
                    }
                }
            }
            launch {
                feed.link.collect {
                    join()
                    if (it is Link.Unauthorized) {
                        refused(machine.id)
                    }
                }
            }
            launch { feed.outdated.collect { join() } }
        }
        return Entry(machine, feed, jobs)
    }

    fun start()
    {
        running = true
        ready.forEach { it.start() }
    }

    fun stop()
    {
        running = false
        entries.forEach { it.feed.stop() }
    }

    suspend fun flush() = saves.flush()

    fun refresh()
    {
        entries.forEach { it.feed.refresh() }
    }

    /** Which chat is on screen, so it doesn't count as one the person has yet to see. */
    fun looking(machineId: String, chatId: String?)
    {
        entries.forEach { it.feed.show(chatId.takeIf { _ -> it.machine.id == machineId }) }
    }

    /** Null until they were read once. */
    fun projects(machineId: String): List<HostProject>? =
        entries.firstOrNull { it.machine.id == machineId }?.feed?.state?.value?.projects

    fun approve(chat: FeedChat, decision: Decision)
    {
        reply(chat, "Couldn't answer the approval") { host, request ->
            host.approve(chat.row.id, request.runId, request.requestId, decision)
        }
    }

    fun answer(chat: FeedChat, chosen: Map<String, List<String>>, custom: Map<String, String>)
    {
        reply(chat, "Couldn't send the answer") { host, request ->
            host.answer(chat.row.id, request.runId, request.requestId, chosen, custom)
        }
    }

    private fun reply(chat: FeedChat, failure: String, send: suspend (HostClient, ChatRequest) -> Unit)
    {
        val entry = entries.firstOrNull { it.machine.id == chat.machineId } ?: return
        val request = chat.row.request ?: return
        val answer = Answer(chat.id, request.key)
        if (answer in answers) {
            return
        }
        answers[answer] = false
        join()
        scope.launch {
            try {
                send(entry.machine.client, request)
                answers[answer] = true
            } catch (error: HostError) {
                answers.remove(answer)
                failed("$failure: ${error.message}")
            }
            join()
            entry.feed.refresh()
        }
    }

    private fun join()
    {
        val chats = entries.flatMap { entry ->
            val list = entry.feed.state.value ?: return@flatMap emptyList()
            val offline = entry.offline
            val projects = list.projects.associateBy { it.id }
            list.chats.map { row ->
                val project = projects[row.projectId]
                FeedChat(
                    machineId = entry.machine.id,
                    machine = project?.machine?.name ?: entry.machine.name,
                    project = project,
                    row = row,
                    finished = row.id in list.finished,
                    offline = offline || project?.machine?.online == false,
                    answering = row.request?.let { Answer("${entry.machine.id}/${row.id}", it.key) in answers } == true,
                )
            }
        }
        answers.entries.removeAll { (answer, arrived) ->
            arrived && chats.none { it.id == answer.chat && it.row.request?.key == answer.key }
        }
        val (needsYou, others) = chats.sortedByDescending { it.row.updatedAt }.partition { it.row.needsInput }
        val (working, earlier) = others.partition { it.working }
        val place = workingOrder.withIndex().associate { (at, id) -> id to at }
        val inPlace = working.sortedBy { place[it.id] ?: -1 }
        workingOrder = inPlace.map { it.id }
        val byProject = chats.groupBy { it.machineId to it.row.projectId }
        current.value = Feed(
            needsYou = needsYou,
            working = inPlace,
            earlier = earlier,
            projects = entries.flatMap { entry ->
                val rights = entry.feed.state.value?.rights.orEmpty()
                entry.feed.state.value?.projects.orEmpty().map { project ->
                    val own = byProject[entry.machine.id to project.id].orEmpty()
                    FeedProject(
                        machineId = entry.machine.id,
                        machine = project.machine?.name ?: entry.machine.name,
                        project = project,
                        offline = entry.offline || project.machine?.online == false,
                        needsYou = own.count { it.row.needsInput },
                        working = own.count { it.working && !it.row.needsInput },
                        rights = projectRights(project, rights),
                    ) to (own.maxOfOrNull { it.row.updatedAt } ?: 0L)
                }
            }.sortedByDescending { it.second }.map { it.first },
            machines = entries.map {
                FeedMachine(it.machine.id, it.machine.name, it.feed.link.value, it.feed.outdated.value,
                    it.feed.state.value != null, PhoneRight.FULL in it.feed.state.value?.rights.orEmpty())
            },
        )
    }

    private val Entry.offline: Boolean get() = feed.link.value.let { it is Link.Offline || it is Link.Unauthorized }

    private val ChatRequest.key: ReplyKey get() = ReplyKey(runId, requestId, kind == "question")
}
