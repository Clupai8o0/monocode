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

    private val job = Job(parent.coroutineContext[Job])
    private val scope = parent + job
    private val current = MutableStateFlow(TerminalState())
    val state: StateFlow<TerminalState> = current.asStateFlow()

    private var screen: TerminalScreen? = null
    private val size = MutableStateFlow<Size?>(null)
    /** The size the shell knows. */
    private var fitted: Size? = null
    private val typed = Channel<Typed>(Channel.UNLIMITED)
    private var following: Job? = null
    /** The next one to open is a new one, not the one that still runs there. */
    private var fresh = false
    /** How much of the output is on screen, and up to where it is from before. */
    private var at = 0L
    private var old = 0L

    init
    {
        scope.launch { sendTyped() }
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
            follow(fresh = false)
        }
    }

    fun type(text: String)
    {
        val id = current.value.id
        if (id != null && text.isNotEmpty() && !current.value.ended) {
            typed.trySend(Typed(id, text))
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
        follow(fresh = true)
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
                    use(picked, there)
                    follow(fresh = false)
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
        parent.launch {
            try {
                host.closeTerminal(id)
            } catch (error: HostError.Network) {
                failed("Couldn't end the terminal: ${inWords(error)}")
            } catch (_: HostError) {
                // It is gone already.
            }
        }
        close()
    }

    /** The screen is gone. The shell goes on. */
    fun close()
    {
        screen = null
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
            follow(fresh = false)
        }
    }

    private fun follow(fresh: Boolean)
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
            } catch (error: HostError.Network) {
                // The machine may have opened it: then the newest one there is the one.
                fresh = false
                current.update { it.copy(offline = true) }
                delay(retryDelay(failures))
                failures = (failures + 1).coerceAtMost(4)
            } catch (error: HostError) {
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
        val opened = host.openTerminal(folder, wanted.cols, wanted.rows, reuse = !fresh)
        fresh = false
        use(opened, host.terminals())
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
    }

    private suspend fun fit()
    {
        val id = current.value.id ?: return
        val wanted = size.value ?: return
        if (wanted != fitted) {
            host.resizeTerminal(id, wanted.cols, wanted.rows)
            fitted = wanted
        }
    }

    /** In order, one call at a time. What was typed meanwhile goes along with the next. */
    private suspend fun sendTyped()
    {
        var next: Typed? = null
        while (true) {
            val first = next ?: typed.receive()
            next = null
            val text = StringBuilder(first.text)
            while (text.length < MAX_WRITE) {
                val more = typed.tryReceive().getOrNull() ?: break
                if (more.id != first.id) {
                    next = more
                    break
                }
                text.append(more.text)
            }
            try {
                for (piece in pieces(text.toString())) {
                    host.writeTerminal(first.id, piece)
                }
            } catch (error: HostError.Network) {
                // It may have arrived, so it is never sent twice: that could run a command twice.
                next = null
                while (typed.tryReceive().isSuccess) {
                    // What came after it makes no sense without it.
                }
                failed("What you typed may not have arrived.")
            } catch (_: HostError) {
                // The terminal is gone. Reading says so.
            }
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
