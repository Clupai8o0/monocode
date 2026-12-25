package com.clupai.monocode.core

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

/** What the action said, if anything: "createPr" answers the address. */
internal suspend fun HostClient.gitAction(folder: WorkFolder, action: String, message: String? = null): String? =
    ask("git.action", String.serializer().nullable, folder) {
        put("action", action)
        if (message != null) {
            put("message", message)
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
internal suspend fun HostClient.copyProject(from: String, folder: String): ProjectCopy =
    ask("projects.clone", ProjectCopy.serializer()) {
        put("from", from)
        put("folder", folder)
    }

/** Those of this phone that run, and those that ended a short while ago. */
internal suspend fun HostClient.projectCopies(): List<ProjectCopy> =
    ask("projects.clones", ListSerializer(ProjectCopy.serializer()))

internal suspend fun HostClient.stopCopy(id: String): List<ProjectCopy> =
    ask("projects.cloneStop", ListSerializer(ProjectCopy.serializer())) { put("id", id) }

internal suspend fun HostClient.createProject(folder: String, name: String): HostProject =
    ask("projects.create", HostProject.serializer()) {
        put("folder", folder)
        put("name", name)
    }

/** With [reuse], the newest one this phone already has there. */
internal suspend fun HostClient.openTerminal(folder: WorkFolder, cols: Int, rows: Int, reuse: Boolean): OpenTerminal =
    ask("terminal.open", OpenTerminal.serializer(), folder) {
        put("cols", cols)
        put("rows", rows)
        put("reuse", reuse)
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

internal suspend fun HostClient.writeTerminal(id: String, data: String)
{
    ask("terminal.write", JsonElement.serializer()) {
        put("id", id)
        put("data", data)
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
