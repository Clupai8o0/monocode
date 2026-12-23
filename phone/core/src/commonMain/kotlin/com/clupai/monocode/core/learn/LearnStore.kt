package com.clupai.monocode.core.learn

import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.listCacheFiles
import com.clupai.monocode.core.readCacheFile
import com.clupai.monocode.core.writeCacheFile
import kotlin.time.Clock
import kotlin.uuid.Uuid
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.io.IOException
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.*

data class LearnSnapshot(val deck: LearnDeck?, val events: List<JsonObject>, val outbox: List<JsonObject>)

/** Only the envelope is ours to change. Pass through future fields on both the log and individual events. */
internal class LearnLog(body: String?)
{
    private val root = body?.let { HostJson.parseToJsonElement(it).jsonObject }
    val events: List<JsonObject>

    init {
        if (root == null) {
            events = emptyList()
        } else {
            require(root["schema"] == JsonPrimitive(1)) { "Unsupported learn-log schema" }
            events = requireNotNull(root["events"]).jsonArray.map {
                // A one-event log never invokes the sort comparator. Validate the envelope here too.
                val event = it.jsonObject
                val at = event["at"] as? JsonPrimitive
                require(event.eventId.isNotEmpty() && at != null && !at.isString && at.longOrNull != null)
                event
            }
        }
    }

    fun encode(merged: List<JsonObject>): String
    {
        return buildJsonObject {
            root?.forEach { (key, value) -> put(key, value) }
            put("schema", 1)
            put("events", JsonArray(merged))
        }.toString()
    }
}

/** One store per pairing. Call on a worker thread. Never hold this lock across a host request. */
class LearnStore(directory: String)
{
    private val dir = Path(directory)
    private val lock = SynchronizedObject()
    private var cached: LearnSnapshot? = null
    private var retryOutbox = false

    fun snapshot(): LearnSnapshot = synchronized(lock) {
        if (!retryOutbox) {
            cached?.let { return@synchronized it }
        }
        val pending = readOutbox()
        val deck = recoverable { read(DECK)?.let { HostJson.decodeFromString<LearnDeck>(it) } }
        val events = recoverable { mergeEvents(LearnLog(read(LOG)).events, pending) } ?: pending
        LearnSnapshot(deck, events, pending).also { cached = it }
    }

    fun hasAnswersToDiscard(): Boolean = synchronized(lock) {
        if (snapshot().outbox.isNotEmpty() || retryOutbox) {
            return@synchronized true
        }
        // Removing the pairing deletes backups too, even after a restart.
        listCacheFiles(dir)?.any { it.name.startsWith(BAD_OUTBOX) } ?: SystemFileSystem.exists(dir)
    }

    @Throws(IOException::class)
    fun answer(
        pack: String,
        card: String,
        result: CardResult,
        now: Long = Clock.System.now().toEpochMilliseconds(),
    ): Unit = synchronized(lock) {
        val current = snapshot()
        val event = buildJsonObject {
            put("id", Uuid.random().toString())
            put("at", now)
            put("type", "card")
            put("pack", pack)
            put("card", card)
            put("result", result.wire)
        }
        val pending = current.outbox + event
        val events = mergeEvents(current.events, listOf(event))
        // Write ahead of the log. A restart between renames replays the event exactly once.
        writeOutbox(pending)
        cached = current.copy(events = events, outbox = pending)
        try {
            writeCacheFile(dir, LOG, LearnLog(null).encode(events))
        } catch (_: IOException) {
            // Already saved in the outbox. Prompting for a retry here would create a second answer.
        }
    }

    internal fun saveDeck(body: String) = synchronized(lock) {
        val deck = HostJson.decodeFromString<LearnDeck>(body)
        val current = snapshot()
        if (deck != current.deck) {
            writeCacheFile(dir, DECK, body)
            cached = current.copy(deck = deck)
        }
    }

    internal fun acknowledge(merged: List<JsonObject>, sent: Set<String>) = synchronized(lock) {
        val current = snapshot()
        // A second answer may have landed during the request. Include it locally without acknowledging it.
        val pending = current.outbox.filterNot { it.eventId in sent }
        val events = mergeEvents(merged, pending)
        writeCacheFile(dir, LOG, LearnLog(null).encode(events))
        if (pending != current.outbox) {
            writeOutbox(pending)
        }
        cached = current.copy(events = events, outbox = pending)
    }

    private fun readOutbox(): List<JsonObject>
    {
        val body = try {
            read(OUTBOX)
        } catch (_: IOException) {
            // A temporary read failure can hide valid answers. Try again on the next snapshot.
            retryOutbox = true
            return emptyList()
        }
        val pending = recoverable { LearnLog(body).events }
        retryOutbox = pending == null && !backUpOutbox()
        return pending.orEmpty()
    }

    private fun backUpOutbox(): Boolean
    {
        val backup = Path(dir, "$BAD_OUTBOX${Uuid.random()}.json")
        return try {
            SystemFileSystem.atomicMove(Path(dir, OUTBOX), backup)
            true
        } catch (_: IOException) {
            false
        }
    }

    private fun writeOutbox(pending: List<JsonObject>)
    {
        // Never overwrite bytes we couldn't read or move aside.
        if (retryOutbox && !backUpOutbox()) {
            throw IOException("Cannot preserve unreadable outbox")
        }
        retryOutbox = false
        writeCacheFile(dir, OUTBOX, LearnLog(null).encode(pending))
    }

    private fun read(name: String): String? = readCacheFile(Path(dir, name))

    private fun <T> recoverable(read: () -> T): T?
    {
        return try {
            read()
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: NoSuchElementException) {
            null
        }
    }

    private companion object
    {
        const val DECK = "learn-deck.json"
        const val LOG = "learn-log.json"
        const val OUTBOX = "learn-outbox.json"
        const val BAD_OUTBOX = "learn-outbox.bad-"
    }
}
