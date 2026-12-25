package com.clupai.monocode.model

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostFile
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.files
import com.clupai.monocode.core.readFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

data class FilesState(
    /** The folder on screen, from the project's own. That one is "". */
    val folder: String = "",
    /** Null until they were read once. */
    val entries: List<HostFile>? = null,
    /** Why they can't be read. */
    val problem: String? = null,
    val file: FileView? = null,
)

/** A file on screen. Without [lines] and [problem] it is on its way. */
data class FileView(val path: String, val lines: List<String>? = null, val problem: String? = null)
{
    val name: String get() = path.substringAfterLast('/')
}

/** The files of a project's folder or of a chat's own copy of it, one folder at a time. Main thread only. */
class FilesModel internal constructor(
    private val host: HostClient,
    parent: CoroutineScope,
    private val folder: WorkFolder,
)
{
    private val job = Job(parent.coroutineContext[Job])
    private val scope = parent + job
    private val current = MutableStateFlow(FilesState())
    val state: StateFlow<FilesState> = current.asStateFlow()
    /** Folders seen before are there at once, then read again. */
    private val seen = mutableMapOf<String, List<HostFile>>()
    private var listing: Job? = null
    private var reading: Job? = null

    fun load() = show(current.value.folder)

    fun open(entry: HostFile)
    {
        if (entry.isDir) {
            show(entry.path)
            return
        }
        reading?.cancel()
        current.update { it.copy(file = FileView(entry.path)) }
        reading = scope.launch {
            val view = try {
                val text = host.readFile(folder, entry.path)
                FileView(entry.path, text.removeSuffix("\n").split('\n').map { shownLine(it.removeSuffix("\r")) })
            } catch (error: HostError) {
                FileView(entry.path, problem = inWords(error))
            }
            current.update { it.copy(file = view) }
        }
    }

    fun closeFile()
    {
        reading?.cancel()
        current.update { it.copy(file = null) }
    }

    /** To the folder around the one on screen. */
    fun up()
    {
        val from = current.value.folder
        if (from.isNotEmpty()) {
            show(from.substringBeforeLast('/', ""))
        }
    }

    fun close()
    {
        job.cancel()
    }

    private fun show(path: String)
    {
        listing?.cancel()
        current.update { it.copy(folder = path, entries = seen[path], problem = null) }
        listing = scope.launch {
            try {
                val entries = host.files(folder, path)
                seen[path] = entries
                current.update { it.copy(entries = entries) }
            } catch (error: HostError) {
                current.update { it.copy(problem = inWords(error)) }
            }
        }
    }
}
