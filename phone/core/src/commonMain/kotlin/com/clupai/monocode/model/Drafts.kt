package com.clupai.monocode.model

import com.clupai.monocode.core.excludeDraftsFromBackup
import com.clupai.monocode.core.readCacheFile
import com.clupai.monocode.core.writeCacheFile
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private const val FILE = "drafts.json"
private const val MAX_ENTRIES = 50
private const val MAX_TEXT = 20_000
private const val MAX_BYTES = 6_500_000L // Includes worst-case JSON escapes.

@Serializable
private data class Message(val id: String, val text: String, val refused: Boolean, val outgoing: Boolean = false)

/**
 * One machine's typed and unsent messages. Main-thread edits. Only immutable snapshots and the machine's directory travel
 * to serial IO.
 */
internal class Drafts(
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private var directory: Path?,
    private val changed: (Drafts) -> Unit,
)
{
    private var timer: Job? = null
    private var serial = 0L
    private val drafts = linkedMapOf<String, Message>()
    private val picks = mutableMapOf<String, DraftPicks>()
    /** Sends without a receipt, by command, in the order they were sent. A refusal keeps its place. */
    private val sends = linkedMapOf<String, Message>()
    var unsent = emptyMap<String, Unsent>()
        private set(value)
        {
            field = value
            changed(this)
        }

    init {
        directory?.let(::restore)
    }

    private fun restore(dir: Path)
    {
        val file = Path(dir, FILE)
        val saved = runCatching {
            val size = SystemFileSystem.metadataOrNull(file)?.size ?: return
            if (size !in 1..MAX_BYTES) {
                return
            }
            Json.decodeFromString<List<Message>>(readCacheFile(file) ?: return)
        }.getOrNull() ?: return
        if (saved.size > MAX_ENTRIES || saved.any { it.text.length > MAX_TEXT }) {
            return
        }
        for (message in saved) {
            if (message.refused || message.outgoing) {
                sends["restored-${sends.size}"] = message.copy(refused = true, outgoing = false)
            } else {
                drafts[message.id] = message
            }
        }
        sends.values.mapTo(mutableSetOf()) { it.id }.forEach(::publish)
    }

    fun reset(next: Path?)
    {
        drafts.clear()
        picks.clear()
        sends.clear()
        unsent = emptyMap()
        // Queue deletion behind the last write even when renewal reuses the directory.
        flush()
        directory = next
    }

    fun draft(id: String): String = drafts[id]?.text.orEmpty()

    fun picks(id: String): DraftPicks = picks.getOrPut(id, ::DraftPicks)

    fun sending(commandId: String, id: String, text: String, ready: () -> Unit)
    {
        drafts.remove(id)
        sends[commandId] = Message(id, text, refused = false, outgoing = true)
        flush {
            // A removed or renewed pairing dropped it meanwhile.
            if (commandId in sends) {
                ready()
            }
        }
    }

    fun finish(commandId: String, refused: Boolean)
    {
        val message = sends[commandId] ?: return
        if (refused) {
            sends[commandId] = message.copy(refused = true, outgoing = false)
            publish(message.id)
        } else {
            sends.remove(commandId)
        }
        flush()
    }

    private fun publish(id: String)
    {
        val text = sends.values.filter { it.id == id && it.refused }.joinToString("\n\n") { it.text }
        unsent += id to Unsent(text, ++serial)
    }

    fun take(id: String): String?
    {
        val text = unsent[id]?.text ?: return null
        sends.values.removeAll { it.id == id && it.refused }
        unsent -= id
        flushSoon()
        return text
    }

    fun save(id: String, text: String)
    {
        drafts.remove(id)
        if (text.isNotEmpty()) {
            drafts[id] = Message(id, text, refused = false)
        }
        flushSoon()
    }

    private fun flushSoon()
    {
        if (timer == null) {
            timer = scope.launch {
                delay(500)
                timer = null
                flush()
            }
        }
    }

    fun flush(done: (() -> Unit)? = null)
    {
        timer?.cancel()
        timer = null
        val dir = directory
        val snapshot = drafts.values.toList().takeLast(MAX_ENTRIES) + sends.values.toList().takeLast(MAX_ENTRIES)
        scope.launch(io) {
            if (dir != null) {
                runCatching { write(dir, snapshot) }
            }
            if (done != null) {
                withContext(Dispatchers.Main) { done() }
            }
        }
    }

    private fun write(dir: Path, snapshot: List<Message>)
    {
        if (snapshot.isEmpty()) {
            SystemFileSystem.delete(Path(dir, FILE), mustExist = false)
            return
        }
        SystemFileSystem.createDirectories(dir)
        check(excludeDraftsFromBackup(dir))
        val limited = snapshot.map {
            if (it.text.length <= MAX_TEXT) {
                it
            } else {
                val end = if (it.text[MAX_TEXT - 1].isHighSurrogate()) MAX_TEXT - 1 else MAX_TEXT
                it.copy(text = it.text.substring(0, end))
            }
        }
        // A retyped draft stays live, but recovering the identical send already restores it.
        val pending = limited.filter { it.outgoing }.mapTo(mutableSetOf()) { it.copy(outgoing = false) }
        val json = Json.encodeToString(limited.filterNot { it in pending }.takeLast(MAX_ENTRIES))
        check(json.encodeToByteArray().size <= MAX_BYTES)
        writeCacheFile(dir, FILE, json)
    }
}
