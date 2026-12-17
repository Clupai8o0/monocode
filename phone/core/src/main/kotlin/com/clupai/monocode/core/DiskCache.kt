package com.clupai.monocode.core

import java.io.File
import java.io.IOException
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

/**
 * Last-known host data as JSON files under [dir], so screens draw before the network answers.
 * Files: `projects.json`, `catalog-<projectId>.json`, `last-pick.json`, `sessions-<projectId>.json`, `session-<sessionId>.json` (ids are sanitised to
 * `[A-Za-z0-9_-]`). Writes go to a temp file then rename, so a crash never leaves half a file.
 * Reads return null on a missing or unreadable file (and delete an unreadable one). Thread-safe.
 * [clear] removes everything (used on unpair).
 */
class DiskCache(private val dir: File)
{
    @Synchronized
    fun projects(): List<HostProject>?
    {
        return read("projects.json")
    }

    @Synchronized
    fun putProjects(value: List<HostProject>): Unit
    {
        write("projects.json", HostJson.encodeToString(value))
    }

    @Synchronized
    fun sessions(projectId: String): List<SessionSummary>?
    {
        return read("sessions-${sanitize(projectId)}.json")
    }

    @Synchronized
    fun putSessions(projectId: String, value: List<SessionSummary>): Unit
    {
        write("sessions-${sanitize(projectId)}.json", HostJson.encodeToString(value))
    }

    @Synchronized
    fun session(sessionId: String): HostSession?
    {
        return read("session-${sanitize(sessionId)}.json")
    }

    @Synchronized
    fun putSession(value: HostSession): Unit
    {
        write("session-${sanitize(value.meta.id)}.json", HostJson.encodeToString(value))
    }

    /** The project's last `models.list` answer, shown while a fresh one loads. Models depend on the project folder. */
    @Synchronized
    fun catalog(projectId: String): ModelCatalog?
    {
        return read("catalog-${sanitize(projectId)}.json")
    }

    @Synchronized
    fun putCatalog(projectId: String, value: ModelCatalog): Unit
    {
        write("catalog-${sanitize(projectId)}.json", HostJson.encodeToString(value))
    }

    /** The last pick a session was started with, so the sheet opens on it. */
    @Synchronized
    fun lastPick(): NewSessionPick?
    {
        return read("last-pick.json")
    }

    @Synchronized
    fun putLastPick(value: NewSessionPick): Unit
    {
        write("last-pick.json", HostJson.encodeToString(value))
    }

    fun clear(): Unit
    {
        dir.listFiles()?.forEach { it.deleteRecursively() }
    }

    private fun sanitize(id: String): String
    {
        return id.filter { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '_' || it == '-' }
    }

    private inline fun <reified T> read(name: String): T?
    {
        val file = File(dir, name)
        return try {
            if (!file.exists()) {
                return null
            }
            HostJson.decodeFromString<T>(file.readText(Charsets.UTF_8))
        } catch (_: IOException) {
            file.delete()
            null
        } catch (_: SerializationException) {
            file.delete()
            null
        } catch (_: IllegalArgumentException) {
            file.delete()
            null
        } catch (_: SecurityException) {
            null
        }
    }

    private fun write(name: String, text: String)
    {
        writeCacheFile(dir, name, text)
    }
}

internal fun writeCacheFile(dir: File, name: String, text: String)
{
    if (!dir.isDirectory && !dir.mkdirs() && !dir.isDirectory) {
        throw IOException("Cannot create cache directory $dir")
    }
    val temp = File.createTempFile("cache-", ".tmp", dir)
    try {
        temp.outputStream().use { output ->
            output.write(text.toByteArray(Charsets.UTF_8))
            output.fd.sync()
        }
        if (!temp.renameTo(File(dir, name))) {
            throw IOException("Cannot replace cache file $name")
        }
    } finally {
        temp.delete()
    }
}
