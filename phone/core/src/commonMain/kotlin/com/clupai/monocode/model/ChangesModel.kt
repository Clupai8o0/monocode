package com.clupai.monocode.model

import com.clupai.monocode.core.GitCommand
import com.clupai.monocode.core.GitIndex
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.gitAction
import com.clupai.monocode.core.gitIndex
import com.clupai.monocode.core.gitPatch
import com.clupai.monocode.core.untilAnswered
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

/** What the person does with changes, one after the other. */
enum class GitStep(internal val failure: String)
{
    COMMIT("Couldn't commit"),
    PUSH("Couldn't push"),
    PULL_REQUEST("Couldn't open the pull request"),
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

/** What stays of a folder's changes when their page is closed. */
internal interface ChangesKeeper
{
    /** What was written for the next commit. */
    var message: String

    /** No page shows [model] and no step of it runs. Until then every page on this folder shows this one. */
    fun over(model: ChangesModel)

    /** A step went wrong and no page is there to say so. */
    fun failed(said: String)
}

/** What changed in a project's folder or in a chat's own copy of it, and the way from there to GitHub. Main thread only. */
class ChangesModel internal constructor(
    internal val host: HostClient,
    private val parent: CoroutineScope,
    private val folder: WorkFolder,
    private val keeper: ChangesKeeper,
    private val giveUp: Duration = 45.seconds,
)
{
    private var pages = 1
    private var page = Job(parent.coroutineContext[Job])
    private val current = MutableStateFlow(ChangesState())
    val state: StateFlow<ChangesState> = current.asStateFlow()
    private var reading: Job? = null

    /** What the person wrote for the next commit. It outlives the page. */
    var message: String by keeper::message

    fun load()
    {
        reading?.cancel()
        reading = (parent + page).launch {
            val before = current.value.index?.stamp
            if (read()) {
                // What went wrong stays on screen, unless it was about the folder as it was.
                current.update { if (it.index?.stamp != before || it.error == AGENT_WORKS) it.copy(error = null) else it }
            }
        }
    }

    fun fold(path: String)
    {
        if (path in current.value.open) {
            current.update { it.copy(open = it.open - path) }
        } else {
            current.update { it.copy(open = it.open + (path to PatchView())) }
            (parent + page).launch { readPatch(path) }
        }
    }

    /** Commits the changes that are on the list, and none that came since. */
    fun commit()
    {
        val text = message.trim()
        step(GitStep.COMMIT, GitCommand("commitAll", text, current.value.index?.stamp)) {
            if (message.trim() == text) {
                message = ""
            }
            current.update { it.copy(commits = it.commits + 1) }
        }
    }

    fun push()
    {
        step(GitStep.PUSH, GitCommand("push")) {}
    }

    fun openPullRequest()
    {
        step(GitStep.PULL_REQUEST, GitCommand("createPr")) { said ->
            current.update { it.copy(pullRequest = said?.let(PULL_REQUEST::find)?.value) }
        }
    }

    fun dismissError()
    {
        current.update { it.copy(error = null) }
    }

    /** One more page shows it. */
    internal fun open()
    {
        pages++
        if (!page.isActive) {
            page = Job(parent.coroutineContext[Job])
        }
    }

    /** The page is gone. A step that is under way goes on. */
    fun close()
    {
        pages--
        if (pages == 0) {
            page.cancel()
            if (current.value.busy == null) {
                keeper.over(this)
            }
        }
    }

    private fun step(step: GitStep, command: GitCommand, done: (String?) -> Unit)
    {
        if (current.value.busy != null) {
            return
        }
        reading?.cancel()
        current.update { it.copy(busy = step, error = null) }
        parent.launch {
            var error: String? = null
            try {
                // A project's own checks can take longer than a phone waits for one answer.
                done(untilAnswered(giveUp, heard = ::read) { host.gitAction(folder, command) })
                read()
            } catch (failure: HostError) {
                // There is one already: that is as good as a new one.
                if (step == GitStep.PULL_REQUEST && "already exists" in failure.message.orEmpty()) {
                    done(failure.message)
                } else {
                    error = inWords(failure)
                }
            }
            current.update { it.copy(busy = null, error = error) }
            if (pages == 0) {
                keeper.over(this@ChangesModel)
                if (error != null) {
                    keeper.failed("${step.failure}: $error")
                }
            } else if (error != null) {
                read()
            }
        }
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
            (parent + page).launch { readPatch(path) }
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
    }
}

private const val AGENT_WORKS = "An agent is working in this folder. Wait until it is done."

/** What a machine or its git said, without the parts only a terminal needs. */
internal fun inWords(error: HostError): String
{
    val said = error.message.orEmpty()
    if (said.startsWith("Wait for running host sessions")) {
        return AGENT_WORKS
    }
    if ("[rejected]" in said && ("fetch first" in said || "non-fast-forward" in said)) {
        return "GitHub has newer commits on this branch. Ask an agent to bring them in first."
    }
    val lines = said.lines().map { it.trim() }
        .filter { it.isNotEmpty() && !it.startsWith("Command failed:") && !it.startsWith("hint:") && !it.startsWith("To ") }
    return lines.takeLast(6).joinToString("\n").take(500).ifEmpty { "That didn't work." }
}
