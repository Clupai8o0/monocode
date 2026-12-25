@file:OptIn(ExperimentalCoroutinesApi::class)

package com.clupai.monocode.core.relay

import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HubAnswer
import com.clupai.monocode.core.HubTransport
import kotlin.time.Clock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Requests to one machine through its relay, over one sealed connection that opens with the first of them. */
internal class RelayTransport(
    private val pairing: RelayPairing,
    private val name: String = "The machine",
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
    private val idleMs: Long = 30_000,
    private val now: () -> Long = ::wallClock,
    private val connect: suspend (CoroutineScope) -> RelayConnection = { RelayConnection.open(pairing, null, "", it) },
) : HubTransport
{
    private class Line(val round: Int, val opened: Deferred<RelayConnection>)
    {
        /** Requests on it now. It closes once it is [left] and has none. */
        var users = 0
        var left = false

        /** Known to be of no more use. One that is still opening isn't. */
        fun over(): Boolean
        {
            return opened.isCompleted && (opened.getCompletionExceptionOrNull() != null || !opened.getCompleted().alive)
        }
    }

    private val mutex = Mutex()
    /** Goes up with every [rest]: a line from an earlier round takes no new requests. */
    private val round = MutableStateFlow(0)
    private var line: Line? = null
    private var running = 0
    private var idle: Job? = null

    /** url and token are ignored: the phone's key is its identity. */
    override suspend fun post(url: String, token: String, body: String): HubAnswer
    {
        mutex.withLock {
            running += 1
            idle?.cancel()
        }
        try {
            return send(body)
        } catch (error: HostError) {
            throw error
        } catch (error: Throwable) {
            // A cancelled opening is only ours to pass on when this request was cancelled too.
            currentCoroutineContext().ensureActive()
            throw relayError(error, name, now())
        } finally {
            withContext(NonCancellable) {
                mutex.withLock {
                    running -= 1
                    if (running == 0) {
                        idle = scope.launch {
                            delay(idleMs)
                            rest()
                        }
                    }
                }
            }
        }
    }

    private suspend fun send(body: String): HubAnswer
    {
        var shared = false
        try {
            return onLine { line, open ->
                shared = open
                line.opened.await().call(body)
            }
        } catch (lost: RelayLost) {
            // It may have died long before anyone noticed. Every request is safe to repeat, so try a new line, once.
            if (!shared || lost.revoked || lost.code == 4401) {
                throw lost
            }
        }
        return onLine { line, _ -> line.opened.await().call(body) }
    }

    /** Runs [use] with the line of this round, and whether it was already open. */
    private suspend fun <T> onLine(use: suspend (Line, Boolean) -> T): T
    {
        val (line, open) = mutex.withLock {
            val current = line?.takeIf { it.round == round.value && !it.over() } ?: newLine()
            current.users += 1
            current to current.opened.isCompleted
        }
        try {
            return use(line, open)
        } finally {
            withContext(NonCancellable) {
                mutex.withLock {
                    line.users -= 1
                    line.closeWhenDone()
                }
            }
        }
    }

    private fun newLine(): Line
    {
        line?.leave()
        return Line(round.value, scope.async { connect(scope) }).also { line = it }
    }

    /** The app left the screen: running requests finish, then the socket closes. The next [post] connects again. */
    override fun rest()
    {
        round.update { it + 1 }
        scope.launch {
            mutex.withLock {
                line?.takeIf { it.round != round.value }?.let {
                    line = null
                    it.leave()
                }
            }
        }
    }

    private fun Line.leave()
    {
        left = true
        closeWhenDone()
    }

    private fun Line.closeWhenDone()
    {
        if (!left || users > 0) {
            return
        }
        opened.invokeOnCompletion { error ->
            if (error == null) {
                opened.getCompleted().retire()
            }
        }
    }
}

/**
 * Uses the machine's code. Try again with the same [phoneKey] when the answer was lost: the machine gives the same
 * device back.
 */
@Throws(HostError::class, CancellationException::class)
suspend fun join(code: ConnectCode, phoneName: String, phoneKey: String): Joined
{
    return join(code, phoneName, phoneKey) { pairing, scope ->
        RelayConnection.open(pairing, code.secret, phoneName, scope)
    }
}

internal suspend fun join(
    code: ConnectCode,
    phoneName: String,
    phoneKey: String,
    connect: suspend (RelayPairing, CoroutineScope) -> RelayConnection,
): Joined
{
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    try {
        val pairing = RelayPairing(code.relay, code.room, code.machineKey, phoneKey)
        val connection = connect(pairing, scope)
        try {
            // The machine keeps this phone only once it has proved, with one sealed record, that it holds the keys.
            connection.prove()
        } finally {
            connection.close()
        }
        val known = pairing.copy(device = connection.device, environment = connection.environmentId)
        return Joined(known, connection.environmentId, connection.name.ifBlank { code.name })
    } catch (error: HostError) {
        throw error
    } catch (error: Throwable) {
        currentCoroutineContext().ensureActive()
        throw relayError(error, code.name, wallClock())
    } finally {
        scope.cancel()
    }
}

/** A new private key for this phone. */
fun newPhoneKey(): String = encodeKey(relayCrypto().random(32))

private fun wallClock(): Long = Clock.System.now().toEpochMilliseconds()

/** What to tell the person. [name] is the machine's name. */
internal fun relayError(lost: Throwable, name: String, now: Long): HostError
{
    val code = (lost as? RelayLost)?.code ?: (lost as? SocketClosed)?.code
    val reason = (lost as? RelayLost)?.reason ?: (lost as? SocketClosed)?.reason ?: ""
    return when {
        code == 4401 || (lost as? RelayLost)?.revoked == true ->
            HostError.Unauthorized("$name no longer accepts this phone")
        code == 4403 -> HostError.Remote("That code was used or has expired. Show a new one on the machine")
        code == 4404 -> HostError.Network("$name is offline${lastSeen(reason, now)}", lost)
        code == 4429 -> HostError.Network("Too many tries. Wait a minute", lost)
        lost is RelayCryptoException -> HostError.Network(lost.message ?: "Can't reach $name", lost)
        else -> HostError.Network("Can't reach $name", lost)
    }
}

/** The relay says when the machine was last there, in ms since 1970, or nothing. */
private fun lastSeen(reason: String, now: Long): String
{
    val then = reason.toLongOrNull()?.takeIf { it > 0 } ?: return ""
    val minutes = (now - then).coerceAtLeast(0) / 60_000
    val (count, unit) = when {
        minutes < 1 -> return ". Last seen just now"
        minutes < 60 -> minutes to "minute"
        minutes < 48 * 60 -> minutes / 60 to "hour"
        else -> minutes / (24 * 60) to "day"
    }
    return ". Last seen $count $unit${if (count == 1L) "" else "s"} ago"
}
