package com.clupai.monocode.model

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.OpenTerminal
import com.clupai.monocode.core.SESSION_WATCH_MAX_MS
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.closeTerminal
import com.clupai.monocode.core.openTerminal
import com.clupai.monocode.core.readTerminal
import com.clupai.monocode.core.resizeTerminal
import com.clupai.monocode.core.retryDelay
import com.clupai.monocode.core.terminals
import com.clupai.monocode.core.writeTerminal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

/** What draws a terminal: SwiftTerm on an iPhone. Called on the main thread. */
interface TerminalScreen
{
    /** With [old] it was put out before this screen came: a question to the terminal in it was answered long ago. */
    fun write(text: String, old: Boolean)
    fun clear()
}

data class TerminalState(
    /** Null until it is open. */
    val id: String? = null,
    /** This phone's in the same folder, oldest first. */
    val all: List<String> = emptyList(),
    /** The shell is done. */
    val ended: Boolean = false,
    /** The machine can't be reached. The shell goes on there. */
    val offline: Boolean = false,
    /** Why there is none. */
    val problem: String? = null,
)

/**
 * A terminal in a project's folder or in a chat's own copy of it. It opens once the screen knows its size, on the shell
 * that still runs there from last time, and goes on when the screen or the app is gone. Main thread only.
 */
class TerminalModel internal constructor(
    private val host: HostClient,
    private val parent: CoroutineScope,
    private val folder: WorkFolder,
    private val awake: StateFlow<Boolean>,
    private val failed: (String) -> Unit,
)
{
    private data class Size(val cols: Int, val rows: Int)
    private class Typed(val id: String, val text: String)
    private class Retry(val text: String, val piece: Int)
    private class Writer
    {
        val id = HostClient.newCommandId()
        var seq = 0L
        var retry: Retry? = null
    }

    private val job = Job(parent.coroutineContext[Job])
    private val scope = parent + job
    private val current = MutableStateFlow(TerminalState())
    val state: StateFlow<TerminalState> = current.asStateFlow()

    private var screen: TerminalScreen? = null
    private val size = MutableStateFlow<Size?>(null)
    /** The size the shell knows. */
    private var fitted: Size? = null
    private val typed = Channel<Typed>(Channel.UNLIMITED)
    /** Typed while the terminal is still on its way. */
    private val early = StringBuilder()
    private var following: Job? = null
    /** The next one to open is a new one, not the one that still runs there: the id it is asked for with. */
    private var fresh: String? = null
    /** How much of the output is on screen, and up to where it is from before. */
    private var at = 0L
    private var old = 0L

    init
    {
        // What was typed still arrives when the screen closes right after it.
        parent.launch { sendTyped() }
        scope.launch {
            size.collectLatest {
                // Turning the phone goes through a few sizes.
                delay(SETTLE_MS)
                try {
                    fit()
                } catch (_: HostError) {
                    // The next read after this says so, and sends the size again.
                }
            }
        }
    }

    fun show(screen: TerminalScreen)
    {
        this.screen = screen
        if (following != null) {
            restart()
        }
    }

    /** What fits on the screen. The first one opens the terminal. */
    fun resize(cols: Int, rows: Int)
    {
        if (cols < 2 || rows < 2) {
            return
        }
        size.value = Size(cols, rows)
        if (following == null) {
            follow()
        }
    }

    fun type(text: String)
    {
        val now = current.value
        if (text.isEmpty() || now.ended || now.problem != null) {
            return
        }
        if (now.id != null) {
            typed.trySend(Typed(now.id, text))
        } else if (early.length < MAX_WRITE) {
            early.append(text)
        }
    }

    /** One more, next to those that run. */
    fun another()
    {
        if (size.value == null) {
            return
        }
        current.update { it.copy(id = null, ended = false, problem = null) }
        begin(0)
        follow(fresh = HostClient.newCommandId())
    }

    fun pick(id: String)
    {
        if (id == current.value.id || id !in current.value.all) {
            return
        }
        scope.launch {
            try {
                val there = host.terminals()
                val picked = there.find { it.id == id }
                if (picked == null) {
                    current.update { it.copy(all = it.all - id) }
                } else {
                    early.clear()
                    use(picked, there)
                    follow()
                }
            } catch (error: HostError) {
                failed(inWords(error))
            }
        }
    }

    /** Stops the shell and everything that runs in it. The screen closes after this. */
    fun end()
    {
        val id = current.value.id ?: return
        forgetTyped()
        parent.launch {
            try {
                host.closeTerminal(id)
            } catch (error: HostError) {
                // Any other answer means that it is gone already.
                if (error.unsure) {
                    failed("Couldn't end the terminal: ${inWords(error)}")
                }
            }
        }
        close()
    }

    /** The screen is gone. The shell goes on. */
    fun close()
    {
        if (early.isNotEmpty()) {
            early.clear()
            failed("The terminal didn't open in time, so what you typed didn't arrive.")
        }
        screen = null
        typed.close()
        job.cancel()
    }

    private fun begin(old: Long)
    {
        at = 0
        this.old = old
        screen?.clear()
    }

    private fun restart()
    {
        val id = current.value.id
        begin(maxOf(old, at))
        if (id != null) {
            follow()
        }
    }

    private fun follow(fresh: String? = null)
    {
        following?.cancel()
        this.fresh = fresh
        following = scope.launch {
            awake.collectLatest { awake ->
                if (awake) {
                    read()
                }
            }
        }
    }

    private suspend fun read()
    {
        var failures = 0
        while (true) {
            try {
                val id = current.value.id ?: open()
                fit()
                // After a break it answers at once, so the screen can say that it is back.
                val output = host.readTerminal(id, at, if (failures > 0) 0 else SESSION_WATCH_MAX_MS)
                failures = 0
                if (output.skipped) {
                    screen?.clear()
                }
                if (output.data.isNotEmpty()) {
                    screen?.write(output.data, old = at < old)
                }
                at = output.next
                current.update { it.copy(offline = false, ended = output.ended) }
                if (output.ended) {
                    return
                }
            } catch (error: HostError) {
                if (error.unsure) {
                    current.update { it.copy(offline = error is HostError.Network) }
                    delay(retryDelay(failures))
                    failures = (failures + 1).coerceAtMost(4)
                    continue
                }
                early.clear()
                current.update {
                    if (it.id == null) it.copy(offline = false, problem = inWords(error))
                    else it.copy(offline = false, ended = true)
                }
                return
            }
        }
    }

    private suspend fun open(): String
    {
        val wanted = size.value ?: Size(80, 24)
        val opened = host.openTerminal(folder, wanted.cols, wanted.rows, fresh)
        use(opened, host.terminals())
        fresh = null
        fitted = wanted
        return opened.id
    }

    private fun use(terminal: OpenTerminal, there: List<OpenTerminal>)
    {
        val here = there.filter { it.projectId == terminal.projectId && it.cwd == terminal.cwd }
        begin(terminal.length)
        fitted = null
        current.update {
            it.copy(id = terminal.id, all = here.sortedBy { one -> one.startedAt }.map { one -> one.id },
                ended = false, offline = false, problem = null)
        }
        if (early.isNotEmpty()) {
            typed.trySend(Typed(terminal.id, early.toString()))
            early.clear()
        }
    }

    private suspend fun fit()
    {
        val id = current.value.id ?: return
        val wanted = size.value ?: return
        if (wanted != fitted) {
            host.resizeTerminal(id, wanted.cols, wanted.rows)
            // Another one can have taken its place meanwhile.
            if (id == current.value.id) {
                fitted = wanted
            }
        }
    }

    /** In order, one call at a time. What was typed meanwhile goes along with the next. */
    private suspend fun sendTyped()
    {
        val writers = mutableMapOf<String, Writer>()
        var next: Typed? = null
        while (true) {
            val first = next ?: typed.receiveCatching().getOrNull() ?: return
            next = null
            val writer = writers.getOrPut(first.id) { Writer() }
            val text = StringBuilder(first.text)
            // Keep pastes separate from adjacent keystrokes so they can be retried on their own.
            while (first.text.length == 1 && text.length < MAX_WRITE && writer.retry?.text?.contentEquals(text) != true) {
                val more = typed.tryReceive().getOrNull() ?: break
                if (more.id != first.id || more.text.length != 1) {
                    next = more
                    break
                }
                text.append(more.text)
            }
            val input = text.toString()
            val parts = pieces(input)
            // A repeated paste resumes at the first piece whose answer was lost.
            val retry = writer.retry?.takeIf { it.text == input }
            writer.retry = null
            for (index in (retry?.piece ?: 0) until parts.size) {
                if (index != retry?.piece) {
                    writer.seq++
                }
                try {
                    host.writeTerminal(first.id, parts[index], writer.id, writer.seq)
                } catch (error: HostError) {
                    if (error.unsure) {
                        writer.retry = Retry(input, index)
                        next = null
                        forgetTyped()
                        failed("What you typed may not have arrived.")
                    }
                    // Otherwise the terminal is gone. Reading says so.
                    break
                }
            }
        }
    }

    private fun forgetTyped()
    {
        while (typed.tryReceive().isSuccess) {
            // One after the other.
        }
    }

    internal companion object
    {
        const val SETTLE_MS = 80L
        /** Half of what the machine takes at once. */
        const val MAX_WRITE = 32 * 1024

        /** Never cuts through one of the signs that take two places. */
        fun pieces(text: String): List<String>
        {
            val pieces = mutableListOf<String>()
            var from = 0
            while (from < text.length) {
                var to = minOf(from + MAX_WRITE, text.length)
                if (to < text.length && text[to - 1].isHighSurrogate()) {
                    to--
                }
                pieces += text.substring(from, to)
                from = to
            }
            return pieces
        }
    }
}
