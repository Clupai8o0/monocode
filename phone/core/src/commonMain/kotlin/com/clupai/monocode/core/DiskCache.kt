package com.clupai.monocode.core

import kotlin.uuid.Uuid
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.io.IOException
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray
import kotlinx.io.readString
import kotlinx.serialization.encodeToString

/**
 * Last-known host data as JSON files under [dir], so screens draw before the network answers.
 * Project and session files use the SHA-256 of the full id. The dot in the new key
 * keeps old, ambiguously sanitised ids out of this namespace. Writes use atomic rename.
 * Reads return null on a missing or unreadable file (and delete an unreadable one). Thread-safe.
 * [clear] removes everything (used on unpair).
 */
class DiskCache(directory: String)
{
    private val dir = Path(directory)
    private val lock = SynchronizedObject()

    fun projects(): List<HostProject>? = synchronized(lock) {
        read("projects.json")
    }

    @Throws(IOException::class)
    fun putProjects(value: List<HostProject>): Unit = synchronized(lock) {
        write("projects.json", HostJson.encodeToString(value))
    }

    fun sessions(projectId: String): List<SessionSummary>? = synchronized(lock) {
        read("sessions-${cacheKey(projectId)}.json")
    }

    @Throws(IOException::class)
    fun putSessions(projectId: String, value: List<SessionSummary>): Unit = synchronized(lock) {
        write("sessions-${cacheKey(projectId)}.json", HostJson.encodeToString(value))
    }

    /** The machine's last list of every project's chats. */
    fun chats(): MachineChats? = synchronized(lock) {
        read("chats.json")
    }

    @Throws(IOException::class)
    fun putChats(value: MachineChats): Unit = synchronized(lock) {
        write("chats.json", HostJson.encodeToString(value))
    }

    fun session(sessionId: String): HostSession? = synchronized(lock) {
        read("session-${cacheKey(sessionId)}.json")
    }

    @Throws(IOException::class)
    fun putSession(value: HostSession): Unit = synchronized(lock) {
        write("session-${cacheKey(value.meta.id)}.json", HostJson.encodeToString(value))
    }

    /** The project's last `models.list` answer, shown while a fresh one loads. Models depend on the project folder. */
    fun catalog(projectId: String): ModelCatalog? = synchronized(lock) {
        read("catalog-${cacheKey(projectId)}.json")
    }

    @Throws(IOException::class)
    fun putCatalog(projectId: String, value: ModelCatalog): Unit = synchronized(lock) {
        write("catalog-${cacheKey(projectId)}.json", HostJson.encodeToString(value))
    }

    /** The last pick a session was started with, so the sheet opens on it. */
    fun lastPick(): NewSessionPick? = synchronized(lock) {
        read("last-pick.json")
    }

    @Throws(IOException::class)
    fun putLastPick(value: NewSessionPick): Unit = synchronized(lock) {
        write("last-pick.json", HostJson.encodeToString(value))
    }

    fun clear(): Unit = synchronized(lock) {
        deleteContents(dir)
    }

    private fun cacheKey(id: String): String = "v2." + sha256(id.encodeToByteArray()).toHexString()

    private inline fun <reified T> read(name: String): T?
    {
        val file = Path(dir, name)
        val text = try {
            readCacheFile(file) ?: return null
        } catch (_: IOException) {
            deleteIfPossible(file)
            return null
        } catch (_: Exception) {
            // A platform can deny access (SecurityException on JVM). Leave the file alone.
            return null
        }
        return try {
            HostJson.decodeFromString<T>(text)
        } catch (_: IllegalArgumentException) {
            deleteIfPossible(file)
            null
        }
    }

    private fun write(name: String, text: String)
    {
        writeCacheFile(dir, name, text)
    }
}

internal expect fun sha256(bytes: ByteArray): ByteArray

internal expect fun excludeDraftsFromBackup(directory: Path): Boolean

/** Null indicates a failed directory listing. */
internal expect fun listCacheFiles(dir: Path): Collection<Path>?

internal fun deleteContents(directory: Path, keep: Set<String> = emptySet())
{
    val children = listCacheFiles(directory) ?: return
    for (child in children) {
        if (child.name in keep) {
            continue
        }
        if (SystemFileSystem.metadataOrNull(child)?.isDirectory == true) {
            deleteContents(child)
        }
        deleteIfPossible(child)
    }
}

internal fun readCacheFile(file: Path): String?
{
    if (!SystemFileSystem.exists(file)) {
        return null
    }
    return SystemFileSystem.source(file).buffered().use { it.readString() }
}

private fun deleteIfPossible(file: Path)
{
    try {
        SystemFileSystem.delete(file, mustExist = false)
    } catch (_: IOException) {
        // Cache cleanup is best effort, including when a write has already failed.
    }
}

// kotlinx-io can flush its buffers but does not expose fsync.
internal expect fun writeSynced(file: Path, text: String)

internal fun writeCacheFile(dir: Path, name: String, text: String)
{
    writeAtomically(dir, name) { writeSynced(it, text) }
}

private inline fun writeAtomically(dir: Path, name: String, write: (Path) -> Unit)
{
    SystemFileSystem.createDirectories(dir)
    val temp = Path(dir, "cache-${Uuid.random()}.tmp")
    try {
        write(temp)
        SystemFileSystem.atomicMove(temp, Path(dir, name))
    } finally {
        deleteIfPossible(temp)
    }
}

internal const val MAX_ICON_BYTES = 65_536
private val pngHeader = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82)

/** Bound the decoded surface too. PNG stores width and height as big-endian words just after IHDR. */
internal fun ByteArray.matchesIcon(hash: String): Boolean
{
    fun dimension(at: Int) = this[at] == 0.toByte() && this[at + 1] == 0.toByte() &&
        this[at + 2] == 0.toByte() && this[at + 3].toUByte().toInt() in 1..128
    return size in 24..MAX_ICON_BYTES && pngHeader.indices.all { this[it] == pngHeader[it] } &&
        dimension(16) && dimension(20) && sha256(this).toHexString() == hash
}

/** One copy of each verified PNG, regardless of which machine supplied it. Used on the cache dispatcher. */
internal class IconCache(private val dir: Path)
{
    fun read(hash: String): ByteArray?
    {
        val file = Path(dir, hash)
        val size = SystemFileSystem.metadataOrNull(file)?.size ?: return null
        if (size in 1..MAX_ICON_BYTES.toLong()) {
            val bytes = SystemFileSystem.source(file).buffered().use { it.readByteArray(size.toInt()) }
            if (bytes.matchesIcon(hash)) {
                return bytes
            }
        }
        deleteIfPossible(file)
        return null
    }

    fun write(hash: String, verified: ByteArray)
    {
        writeAtomically(dir, hash) { file ->
            SystemFileSystem.sink(file).buffered().use { it.write(verified) }
        }
    }

    fun retain(hashes: Set<String>) = deleteContents(dir, keep = hashes)
}
