package com.clupai.monocode.model

import com.clupai.monocode.core.GitIndex
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.gitAction
import com.clupai.monocode.core.gitIndex
import com.clupai.monocode.core.gitPatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

/** What the person does with changes, one after the other. */
enum class GitStep
{
    COMMIT,
    PUSH,
    PULL_REQUEST,
}

data class ChangesState(
    /** Null until it was read once. */
    val index: GitIndex? = null,
    /** Why it can't be read. What was there before stays. */
    val problem: String? = null,
    /** The folded-out files, by [com.clupai.monocode.core.GitFile.relative]. */
    val open: Map<String, PatchView> = emptyMap(),
    /** The step that is under way. */
    val busy: GitStep? = null,
    /** Why the last step didn't work. */
    val error: String? = null,
    /** Counts the commits made here, so the screen knows when to empty its message. */
    val commits: Int = 0,
    /** The address of this branch's pull request, once one was opened here. */
    val pullRequest: String? = null,
)
{
    val isRepository: Boolean get() = index?.let { it.branch != null || it.head != null || it.files.isNotEmpty() } == true

    /** What is left to do, null when nothing is. */
    val next: GitStep? get()
    {
        val index = index ?: return null
        if (index.files.isNotEmpty()) {
            return GitStep.COMMIT
        }
        val branch = index.branch ?: return null
        if (index.remote == null || index.head == null) {
            return null
        }
        val shared = index.upstream == "${index.remote}/$branch"
        if (if (shared) index.ahead > 0 else !index.headPushed || index.aheadOfDefault > 0) {
            return GitStep.PUSH
        }
        if (index.defaultBranch == null || branch == index.defaultBranch || index.aheadOfDefault == 0 || pullRequest != null) {
            return null
        }
        return GitStep.PULL_REQUEST
    }
}

/** What changed in a project's folder or in a chat's own copy of it, and the way from there to GitHub. Main thread only. */
class ChangesModel internal constructor(
    private val host: HostClient,
    parent: CoroutineScope,
    private val folder: WorkFolder,
)
{
    private val job = Job(parent.coroutineContext[Job])
    private val scope = parent + job
    private val current = MutableStateFlow(ChangesState())
    val state: StateFlow<ChangesState> = current.asStateFlow()
    private var reading: Job? = null

    fun load()
    {
        reading?.cancel()
        reading = scope.launch { read() }
    }

    fun fold(path: String)
    {
        if (path in current.value.open) {
            current.update { it.copy(open = it.open - path) }
        } else {
            current.update { it.copy(open = it.open + (path to PatchView())) }
            scope.launch { readPatch(path) }
        }
    }

    /** Commits every change. */
    fun commit(message: String)
    {
        step(GitStep.COMMIT) {
            host.gitAction(folder, "stageAll")
            host.gitAction(folder, "commit", message.trim())
        }
    }

    fun push()
    {
        step(GitStep.PUSH) { host.gitAction(folder, "push") }
    }

    fun openPullRequest()
    {
        step(GitStep.PULL_REQUEST) {
            val address = try {
                host.gitAction(folder, "createPr")
            } catch (error: HostError.Remote) {
                // There is one already: that is as good as a new one.
                error.message.orEmpty().takeIf { "already exists" in it } ?: throw error
            }
            current.update { it.copy(pullRequest = address?.let(PULL_REQUEST::find)?.value) }
        }
    }

    fun dismissError()
    {
        current.update { it.copy(error = null) }
    }

    /** The screen is gone. A step that is under way still ends on the machine. */
    fun close()
    {
        job.cancel()
    }

    private fun step(step: GitStep, run: suspend () -> Unit)
    {
        val before = current.value
        if (before.busy != null) {
            return
        }
        reading?.cancel()
        current.update { it.copy(busy = step, error = null) }
        scope.launch {
            var error: String? = null
            try {
                run()
                read()
            } catch (failure: HostError.Network) {
                error = if (arrived(step, before.index)) null else inWords(failure)
            } catch (failure: HostError) {
                error = inWords(failure)
                read()
            }
            val committed = if (step == GitStep.COMMIT && error == null) 1 else 0
            current.update { it.copy(busy = null, error = error, commits = it.commits + committed) }
        }
    }

    /** The answer got lost, or the project's own checks take longer than the phone waits. The folder says how it went. */
    private suspend fun arrived(step: GitStep, before: GitIndex?): Boolean
    {
        repeat(LOOKS) {
            if (!read()) {
                return false
            }
            val index = current.value.index
            val done = when (step) {
                GitStep.COMMIT -> index?.head != before?.head
                GitStep.PUSH -> current.value.next != GitStep.PUSH
                // Asking again is safe: it answers the one that is there.
                GitStep.PULL_REQUEST -> return false
            }
            if (done) {
                return true
            }
            delay(LOOK_MS)
        }
        return false
    }

    private suspend fun read(): Boolean
    {
        val index = try {
            host.gitIndex(folder)
        } catch (error: HostError) {
            current.update { it.copy(problem = inWords(error)) }
            return false
        }
        val changed = index.files.mapTo(mutableSetOf()) { it.relative }
        val moved = current.value.index?.branch != index.branch
        current.update {
            it.copy(index = index, problem = null, open = it.open.filterKeys { path -> path in changed },
                pullRequest = it.pullRequest.takeIf { !moved })
        }
        for (path in current.value.open.keys) {
            scope.launch { readPatch(path) }
        }
        return true
    }

    private suspend fun readPatch(path: String)
    {
        val view = try {
            patchView(host.gitPatch(folder, path))
        } catch (error: HostError) {
            PatchView(note = inWords(error))
        }
        current.update { if (path in it.open) it.copy(open = it.open + (path to view)) else it }
    }

    private companion object
    {
        val PULL_REQUEST = Regex("""https://\S+""")
        const val LOOKS = 12
        const val LOOK_MS = 3_000L
    }
}

/** What a machine or its git said, without the parts only a terminal needs. */
internal fun inWords(error: HostError): String
{
    val said = error.message.orEmpty()
    if (said.startsWith("Wait for running host sessions")) {
        return "An agent is working in this folder. Wait until it is done."
    }
    if ("[rejected]" in said && ("fetch first" in said || "non-fast-forward" in said)) {
        return "GitHub has newer commits on this branch. Ask an agent to bring them in first."
    }
    val lines = said.lines().map { it.trim() }
        .filter { it.isNotEmpty() && !it.startsWith("Command failed:") && !it.startsWith("hint:") && !it.startsWith("To ") }
    return lines.takeLast(6).joinToString("\n").take(500).ifEmpty { "That didn't work." }
}
