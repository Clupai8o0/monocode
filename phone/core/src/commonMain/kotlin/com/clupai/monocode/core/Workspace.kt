package com.clupai.monocode.core

import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeSource
import kotlinx.coroutines.delay
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What a phone may do on a machine besides reading. The names are the machine's own. */
object PhoneRight
{
    const val FILES = "files"
    const val EDIT = "edit"
    /** Also add projects and use the terminal. */
    const val FULL = "full"
}

/** A project's folder on a machine, or with [cwd] the copy of it that a chat works in. */
internal data class WorkFolder(val projectId: String, val cwd: String? = null)

@Serializable
data class GitFile(
    /** From the project's folder. */
    val relative: String,
    /** "modified" | "added" | "deleted" | "renamed" | "untracked" ... */
    val status: String = "",
    val additions: Int = 0,
    val deletions: Int = 0,
)
{
    val name: String get() = relative.substringAfterLast('/')
    /** "" for one at the top. */
    val folder: String get() = relative.substringBeforeLast('/', "")
}

/** Answer to `git.index`. A folder that isn't a repository has no [branch], no [head] and no [files]. */
@Serializable
data class GitIndex(
    val branch: String? = null,
    val head: String? = null,
    val files: List<GitFile> = emptyList(),
    val remote: String? = null,
    val upstream: String? = null,
    val defaultBranch: String? = null,
    val ahead: Int = 0,
    val behind: Int = 0,
    val aheadOfDefault: Int = 0,
    val headPushed: Boolean = false,
    /** Which list this is. A commit sends it along, so it takes no change that isn't on it. */
    val stamp: String? = null,
)

/** Answer to `git.patch`. */
@Serializable
data class GitPatch(val path: String, val patch: String = "", val binary: Boolean = false, val tooLarge: Boolean = false)

/** One row of `files.list`. [path] is from the project's folder. */
@Serializable
data class HostFile(val name: String, val path: String, val isDir: Boolean = false, val ignored: Boolean = false)

/** A repository of the person's own, or one they work on. [name] is "owner/name". */
@Serializable
data class SourceRepo(
    val name: String,
    val description: String? = null,
    val private: Boolean = false,
    val pushedAt: String? = null,
)

/** Answer to `projects.sources`. */
@Serializable
data class ProjectSources(
    /** Where the person's other projects are. */
    val folder: String,
    /** "ready" | "signedOut" | "missing" | "failed" */
    val github: String = "failed",
    /** Newest first. */
    val repos: List<SourceRepo> = emptyList(),
)

/** A repository on its way to the machine. */
@Serializable
data class ProjectCopy(
    val id: String,
    val name: String,
    val cwd: String,
    /** "running" | "done" | "failed" */
    val state: String,
    /** How much has arrived, once that is known. */
    val percent: Int? = null,
    val error: String? = null,
    val projectId: String? = null,
)
{
    val running: Boolean get() = state == "running"
}

@Serializable
data class FolderEntry(val name: String, val path: String)

/** Answer to `projects.browse`: a folder anywhere on the machine, and the folders in it. */
@Serializable
data class MachineFolder(val path: String, val parent: String? = null, val entries: List<FolderEntry> = emptyList())

@Serializable
internal data class OpenTerminal(
    val id: String,
    val projectId: String,
    val cwd: String,
    val startedAt: Long = 0,
    val ended: Boolean = false,
    /** Where its output is now. What came before was put out earlier. */
    val length: Long = 0,
)

@Serializable
internal data class TerminalOutput(
    val data: String = "",
    val next: Long,
    val ended: Boolean = false,
    /** Output before this is lost, so the screen has to start again. */
    val skipped: Boolean = false,
)

private suspend fun <T> HostClient.ask(
    method: String,
    answer: KSerializer<T>,
    folder: WorkFolder? = null,
    params: JsonObjectBuilder.() -> Unit = {},
): T
{
    return ask(method, answer, buildJsonObject {
        if (folder != null) {
            put("projectId", folder.projectId)
            if (folder.cwd != null) {
                put("cwd", folder.cwd)
            }
        }
        params()
    })
}

internal suspend fun HostClient.gitIndex(folder: WorkFolder): GitIndex =
    ask("git.index", GitIndex.serializer(), folder)

internal suspend fun HostClient.gitPatch(folder: WorkFolder, path: String): GitPatch =
    ask("git.patch", GitPatch.serializer(), folder) { put("path", path) }

/**
 * Asks again when the answer got lost or the machine was busy, until it says how it went, or for [giveUp] says nothing
 * at all. [heard] looks for another sign of it. Only for what the machine does once, however often it is asked: that
 * is what a command id is for.
 *
 * Time also passes while the phone is in a pocket and the app stands still. So one round never uses up all of it, one more
 * try comes after it is over, and a break longer than any round starts it anew.
 */
internal suspend fun <T> untilAnswered(
    giveUp: Duration,
    heard: suspend () -> Boolean = { false },
    clock: TimeSource = TimeSource.Monotonic,
    ask: suspend () -> T,
): T
{
    var silent = Duration.ZERO
    var failures = 0
    while (true) {
        val began = clock.markNow()
        try {
            return ask()
        } catch (error: HostError) {
            if (!error.unsure) {
                throw error
            }
            // The break can also come while it is looked for.
            if (heard() || began.elapsedNow() >= STOOD_STILL) {
                silent = Duration.ZERO
                failures = 0
                delay(retryDelay(0))
                continue
            }
            if (silent >= giveUp) {
                throw error
            }
        }
        delay(retryDelay(failures))
        failures = (failures + 1).coerceAtMost(4)
        val round = began.elapsedNow()
        silent = if (round < STOOD_STILL) silent + minOf(round, giveUp / 2) else Duration.ZERO
    }
}

/** Longer than one round can take, with all of its waiting. */
private val STOOD_STILL = 3.minutes

/** One thing to do with git. Asked for again with the same [id], it isn't done again but answers how it went. */
internal data class GitCommand(
    val action: String,
    val message: String? = null,
    val stamp: String? = null,
    val id: String = HostClient.newCommandId(),
)

/** What the command said, if anything: "createPr" answers the address. */
internal suspend fun HostClient.gitAction(folder: WorkFolder, command: GitCommand): String? =
    ask("git.action", String.serializer().nullable, folder) {
        put("action", command.action)
        put("commandId", command.id)
        if (command.message != null) {
            put("message", command.message)
        }
        if (command.stamp != null) {
            put("stamp", command.stamp)
        }
    }

/** [path] "" is the project's own folder. */
internal suspend fun HostClient.files(folder: WorkFolder, path: String): List<HostFile> =
    ask("files.list", ListSerializer(HostFile.serializer()), folder) { put("path", path) }

internal suspend fun HostClient.readFile(folder: WorkFolder, path: String): String =
    ask("files.read", String.serializer(), folder) { put("path", path) }

internal suspend fun HostClient.projectSources(): ProjectSources =
    ask("projects.sources", ProjectSources.serializer())

/** Without a [path], the person's home folder. */
internal suspend fun HostClient.browse(path: String?): MachineFolder =
    ask("projects.browse", MachineFolder.serializer()) {
        if (path != null) {
            put("path", path)
        }
    }

internal suspend fun HostClient.openFolder(path: String): HostProject =
    ask("projects.open", HostProject.serializer()) { put("cwd", path) }

/** [from] is "owner/name" or a link. */
internal suspend fun HostClient.copyProject(from: String, folder: String, commandId: String): ProjectCopy =
    ask("projects.clone", ProjectCopy.serializer()) {
        put("commandId", commandId)
        put("from", from)
        put("folder", folder)
    }

/** Those of this phone that run, and those that ended a short while ago. */
internal suspend fun HostClient.projectCopies(): List<ProjectCopy> =
    ask("projects.clones", ListSerializer(ProjectCopy.serializer()))

internal suspend fun HostClient.stopCopy(id: String): List<ProjectCopy> =
    ask("projects.cloneStop", ListSerializer(ProjectCopy.serializer())) { put("id", id) }

internal suspend fun HostClient.createProject(folder: String, name: String, commandId: String): HostProject =
    ask("projects.create", HostProject.serializer()) {
        put("commandId", commandId)
        put("folder", folder)
        put("name", name)
    }

/** The newest one this phone already has there, or with a [commandId] a new one. */
internal suspend fun HostClient.openTerminal(folder: WorkFolder, cols: Int, rows: Int, commandId: String?): OpenTerminal =
    ask("terminal.open", OpenTerminal.serializer(), folder) {
        put("cols", cols)
        put("rows", rows)
        if (commandId == null) {
            put("reuse", true)
        } else {
            put("commandId", commandId)
        }
    }

/** This phone's, everywhere on the machine. */
internal suspend fun HostClient.terminals(): List<OpenTerminal> =
    ask("terminal.list", ListSerializer(OpenTerminal.serializer()))

internal suspend fun HostClient.readTerminal(id: String, from: Long, timeoutMs: Long): TerminalOutput =
    ask("terminal.read", TerminalOutput.serializer()) {
        put("id", id)
        put("from", from)
        put("timeoutMs", timeoutMs)
    }

internal suspend fun HostClient.writeTerminal(id: String, data: String, writer: String, seq: Long)
{
    ask("terminal.write", JsonElement.serializer()) {
        put("id", id)
        put("data", data)
        put("writer", writer)
        put("seq", seq)
    }
}

internal suspend fun HostClient.resizeTerminal(id: String, cols: Int, rows: Int)
{
    ask("terminal.resize", JsonElement.serializer()) {
        put("id", id)
        put("cols", cols)
        put("rows", rows)
    }
}

internal suspend fun HostClient.closeTerminal(id: String)
{
    ask("terminal.close", JsonElement.serializer()) { put("id", id) }
}
