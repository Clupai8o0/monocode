package com.clupai.monocode.core.learn

import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.writeCacheFile
import java.io.File
import java.io.IOException
import java.util.UUID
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
class LearnStore(private val dir: File)
{
    private var cached: LearnSnapshot? = null
    private var retryOutbox = false

    @Synchronized
    fun snapshot(): LearnSnapshot
    {
        if (!retryOutbox) {
            cached?.let { return it }
        }
        val pending = readOutbox()
        val deck = recoverable { read(DECK)?.let { HostJson.decodeFromString<LearnDeck>(it) } }
        val events = recoverable { mergeEvents(LearnLog(read(LOG)).events, pending) } ?: pending
        return LearnSnapshot(deck, events, pending).also { cached = it }
    }

    @Synchronized
    fun hasAnswersToDiscard(): Boolean
    {
        if (snapshot().outbox.isNotEmpty() || retryOutbox) {
            return true
        }
        // Removing the pairing deletes backups too, even after a restart.
        return dir.list()?.any { it.startsWith(BAD_OUTBOX) } ?: dir.exists()
    }

    @Synchronized
    fun answer(pack: String, card: String, result: CardResult, now: Long = System.currentTimeMillis())
    {
        val current = snapshot()
        val event = buildJsonObject {
            put("id", UUID.randomUUID().toString())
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

    @Synchronized
    internal fun saveDeck(body: String)
    {
        val deck = HostJson.decodeFromString<LearnDeck>(body)
        val current = snapshot()
        if (deck != current.deck) {
            writeCacheFile(dir, DECK, body)
            cached = current.copy(deck = deck)
        }
    }

    @Synchronized
    internal fun acknowledge(merged: List<JsonObject>, sent: Set<String>)
    {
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
        val backup = File(dir, "$BAD_OUTBOX${UUID.randomUUID()}.json")
        return File(dir, OUTBOX).renameTo(backup)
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

    private fun read(name: String): String? = File(dir, name).takeIf { it.exists() }?.readText()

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
