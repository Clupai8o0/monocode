package com.clupai.monocode.model

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.MachineFolder
import com.clupai.monocode.core.ProjectCopy
import com.clupai.monocode.core.ProjectSources
import com.clupai.monocode.core.browse
import com.clupai.monocode.core.copyProject
import com.clupai.monocode.core.createProject
import com.clupai.monocode.core.openFolder
import com.clupai.monocode.core.projectCopies
import com.clupai.monocode.core.projectSources
import com.clupai.monocode.core.retryDelay
import com.clupai.monocode.core.stopCopy
import com.clupai.monocode.core.untilAnswered
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

data class NewProjectState(
    /** Null until they were read. */
    val sources: ProjectSources? = null,
    /** Why they can't be read. */
    val problem: String? = null,
    /** The folder on screen while the person looks for one on the machine. */
    val folder: MachineFolder? = null,
    /** On their way to the machine, and those that didn't get there. */
    val copies: List<ProjectCopy> = emptyList(),
    /** Something was asked of the machine. */
    val busy: Boolean = false,
    /** Why the last thing asked for didn't work. */
    val error: String? = null,
    /** It is there now. The sheet closes and opens it. */
    val made: FeedProject? = null,
)

/**
 * A new project on one machine: a copy of a repository, a folder that is there already, or an empty one. A copy goes on
 * when the sheet is closed. Main thread only.
 */
class NewProjectModel internal constructor(
    private val host: HostClient,
    parent: CoroutineScope,
    private val awake: StateFlow<Boolean>,
    private val giveUp: Duration = 45.seconds,
    private val asRow: (HostProject) -> FeedProject,
)
{
    private val job = Job(parent.coroutineContext[Job])
    private val scope = parent + job
    private val current = MutableStateFlow(NewProjectState())
    val state: StateFlow<NewProjectState> = current.asStateFlow()
    private var watching: Job? = null
    /** Seen on their way on this sheet. One that was done before isn't what the person waits for. */
    private val waited = mutableSetOf<String>()

    fun load()
    {
        scope.launch {
            try {
                val sources = host.projectSources()
                current.update { it.copy(sources = sources, problem = null) }
            } catch (error: HostError) {
                current.update { it.copy(problem = inWords(error)) }
            }
        }
        watch()
    }

    /** [from] is "owner/name" or a link. */
    fun copy(from: String)
    {
        val folder = current.value.sources?.folder ?: return
        ask {
            val command = HostClient.newCommandId()
            val copy = try {
                untilAnswered(giveUp) { host.copyProject(from.trim(), folder, command) }
            } catch (error: HostError) {
                if (error.unsure) {
                    // It may be on its way all the same, and shows as soon as the machine is back.
                    watch()
                }
                throw error
            }
            // One that failed has been read by now.
            waited.retainAll(current.value.copies.filter { it.running }.mapTo(mutableSetOf()) { it.id })
            waited += copy.id
            take(current.value.copies.filter { it.id != copy.id } + copy)
            watch()
        }
    }

    fun stop(id: String)
    {
        ask {
            waited -= id
            take(host.stopCopy(id))
        }
    }

    fun create(name: String)
    {
        val folder = current.value.sources?.folder ?: return
        ask {
            val command = HostClient.newCommandId()
            made(untilAnswered(giveUp) { host.createProject(folder, name.trim(), command) })
        }
    }

    /** Null is the person's home folder. */
    fun browse(path: String?)
    {
        ask {
            val folder = host.browse(path)
            current.update { it.copy(folder = folder) }
        }
    }

    fun closeFolder()
    {
        current.update { it.copy(folder = null) }
    }

    fun open(path: String)
    {
        ask { made(host.openFolder(path)) }
    }

    fun dismissError()
    {
        current.update { it.copy(error = null) }
    }

    fun close()
    {
        job.cancel()
    }

    private fun ask(run: suspend () -> Unit)
    {
        if (current.value.busy) {
            return
        }
        current.update { it.copy(busy = true, error = null) }
        scope.launch {
            var error: String? = null
            try {
                run()
            } catch (failure: HostError) {
                error = inWords(failure)
            }
            current.update { it.copy(busy = false, error = error) }
        }
    }

    private fun watch()
    {
        watching?.cancel()
        watching = scope.launch {
            var failures = 0
            do {
                awake.first { it }
                try {
                    take(host.projectCopies())
                    failures = 0
                    delay(LOOK_MS)
                } catch (error: HostError) {
                    if (!error.unsure) {
                        return@launch
                    }
                    delay(retryDelay(failures))
                    failures = (failures + 1).coerceAtMost(4)
                }
            } while (failures > 0 || current.value.copies.any { it.running })
        }
    }

    private fun take(copies: List<ProjectCopy>)
    {
        waited += copies.filter { it.running }.map { it.id }
        // A failed one from before this sheet is old news.
        current.update { it.copy(copies = copies.filter { copy -> copy.running || copy.state == "failed" && copy.id in waited }) }
        val done = copies.find { it.state == "done" && it.id in waited } ?: return
        waited -= done.id
        done.projectId?.let { made(HostProject(it, done.cwd, done.name)) }
    }

    private fun made(project: HostProject)
    {
        current.update { it.copy(made = asRow(project)) }
    }

    private companion object
    {
        const val LOOK_MS = 1_000L
    }
}
