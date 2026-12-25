package com.clupai.monocode.core.relay

import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HubAnswer
import com.clupai.monocode.core.READ_TIMEOUT_MS
import kotlin.concurrent.Volatile
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

internal const val PART_BYTES = 32 * 1024
internal const val WINDOW_BYTES = 256 * 1024
internal const val ACK_BYTES = 64 * 1024
internal const val MAX_CALLS = 32
internal const val MAX_REQUEST = 8 * 1024 * 1024
internal const val MAX_RESPONSE = 32 * 1024 * 1024

private const val KIND_REQUEST = 1
private const val KIND_REQUEST_END = 2
private const val KIND_RESPONSE = 3
private const val KIND_RESPONSE_END = 4
private const val KIND_CANCEL = 5
private const val KIND_ACK = 6
private const val KIND_BYE = 7
private const val KIND_PING = 8
private const val KIND_PONG = 9

/** [revoked] only when the machine said so under the seal. The relay can make up every [code]. */
internal class RelayLost(
    val code: Int,
    val reason: String,
    val revoked: Boolean,
    cause: Throwable? = null,
) : Exception("The connection ended ($code)", cause)

private enum class Phase { Alive, Retired, Ended }

internal class RelayConnection private constructor(
    val environmentId: String,
    val name: String,
    val device: String,
    private val socket: RelaySocket,
    private val session: HandshakeDone,
    private val scope: CoroutineScope,
)
{
    val alive: Boolean
        get() = phase == Phase.Alive

    private val gate = SynchronizedObject()
    private val mutex = Mutex()
    private val worker = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext[Job]))
    private val active = ArrayDeque<Outgoing>()
    private val waiting = HashMap<Int, Outgoing>()
    private val responses = HashMap<Int, Pieces>()
    private val slotWaiters = ArrayDeque<CompletableDeferred<Unit>>()
    private val json = Json { ignoreUnknownKeys = true }

    @Volatile private var phase = Phase.Alive
    @Volatile private var failure: RelayLost? = null
    private var drained = false
    private var nextStream = 1
    private var openCount = 0
    private var unacked = 0
    private var due = 0
    private var heard = 0
    private var quiet = false
    private var pong: CompletableDeferred<Unit>? = null
    private var quietJob: Job? = null
    private var deathJob: Job? = null

    /** One request, one answer. Many may run at once. Cancelling it sends CANCEL. Throws [RelayLost] when the connection ends first. */
    suspend fun call(body: String): HubAnswer
    {
        val bytes = body.encodeToByteArray()
        if (bytes.size > MAX_REQUEST) {
            throw HostError.Remote("That is too large to send")
        }
        if (phase != Phase.Alive) {
            throw lostNow()
        }
        acquireSlot()
        val call = Outgoing(bytes)
        try {
            val early = mutex.withLock {
                if (phase != Phase.Alive) {
                    lostNow()
                } else {
                    if (quiet) {
                        sendFailure(sendPing())?.let { return@withLock it }
                    }
                    active.addLast(call)
                    sendFailure(pump())
                }
            }
            if (early != null) {
                end(early)
                throw early
            }
            try {
                return answerOf(call)
            } catch (error: CancellationException) {
                finish(call, cancel = true)
                throw error
            }
        } finally {
            finish(call, cancel = false)
        }
    }

    /** A connection can work while one answer never comes, so each call has its own limit. */
    private suspend fun answerOf(call: Outgoing): HubAnswer
    {
        while (true) {
            val before = call.moved
            withTimeoutOrNull(READ_TIMEOUT_MS) { call.answer.await() }?.let { return it }
            if (call.moved == before) {
                finish(call, cancel = true)
                throw HostError.Network("$name took too long to answer")
            }
        }
    }

    /** Takes no new calls; closes the socket once the running ones are answered. */
    fun retire()
    {
        synchronized(gate) {
            if (phase == Phase.Alive) {
                phase = Phase.Retired
            }
        }
        worker.launch {
            val reason = mutex.withLock { retireReason() }
            if (reason != null) {
                end(reason)
            }
        }
    }

    /** Closes now. Running calls end with RelayLost. */
    fun close()
    {
        val reason = remember(RelayLost(1000, "", false))
        try {
            socket.close(1000)
        } catch (_: Throwable) {
        }
        worker.launch { end(reason) }
    }

    /** One sealed PING, so the machine knows this phone holds the keys. */
    internal suspend fun prove()
    {
        val waiter = CompletableDeferred<Unit>()
        val early = mutex.withLock {
            if (phase != Phase.Alive) {
                lostNow()
            } else {
                pong = waiter
                sendFailure(sendPing())
            }
        }
        if (early != null) {
            end(early)
            throw early
        }
        try {
            withTimeout(10_000) { waiter.await() }
        } catch (error: TimeoutCancellationException) {
            val lost = RelayLost(1006, "", false, error)
            end(lost)
            throw lostNow()
        }
    }

    private fun start()
    {
        armQuiet()
        worker.launch {
            while (phase != Phase.Ended) {
                delay(20_000)
                val early = mutex.withLock {
                    if (phase == Phase.Ended) null else sendFailure(sendPing())
                }
                if (early != null) {
                    end(early)
                    return@launch
                }
            }
        }
        // Undispatched, so that its catch counts from the start, even when the owner is gone already.
        worker.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                while (phase != Phase.Ended) {
                    val record = socket.receive()
                    val actions = mutex.withLock {
                        if (phase == Phase.Ended) {
                            Actions()
                        } else {
                            handle(record)
                        }
                    }
                    actions.run()
                    val stop = actions.stop
                    if (stop != null) {
                        end(stop)
                        return@launch
                    }
                }
            } catch (error: CancellationException) {
                // Whoever owned the connection is gone. A call still waiting must hear about it.
                end(RelayLost(1000, "", false, error))
                throw error
            } catch (error: Throwable) {
                end(asLost(error))
            }
        }
    }

    private suspend fun acquireSlot()
    {
        val waiter = mutex.withLock {
            if (phase != Phase.Alive) {
                return@withLock null
            }
            if (openCount < MAX_CALLS) {
                openCount += 1
                return@withLock HELD
            }
            CompletableDeferred<Unit>().also { slotWaiters.addLast(it) }
        }
        if (waiter == null) {
            throw lostNow()
        }
        if (waiter === HELD) {
            if (phase != Phase.Alive) {
                releaseOrphan()
                throw lostNow()
            }
            return
        }
        try {
            waiter.await()
        } catch (error: Throwable) {
            // The place may have been handed over just before the caller gave up. Then the next one gets it.
            val next = withContext(NonCancellable) {
                mutex.withLock { if (slotWaiters.remove(waiter) || phase == Phase.Ended) null else releaseSlot() }
            }
            next?.complete(Unit)
            throw error
        }
        if (phase != Phase.Alive) {
            releaseOrphan()
            throw lostNow()
        }
    }

    private suspend fun releaseOrphan()
    {
        val next = withContext(NonCancellable) {
            mutex.withLock { if (phase == Phase.Ended) null else releaseSlot() }
        }
        next?.complete(Unit)
    }

    private suspend fun finish(call: Outgoing, cancel: Boolean)
    {
        val outcome = withContext(NonCancellable) {
            mutex.withLock {
                if (call.settled) {
                    return@withLock null to null
                }
                call.settled = true
                active.remove(call)
                if (cancel && call.started && phase != Phase.Ended) {
                    write(KIND_CANCEL, call.stream, ByteArray(0))
                }
                if (call.started) {
                    waiting.remove(call.stream)
                    responses.remove(call.stream)
                }
                val next = if (phase == Phase.Ended) null else releaseSlot()
                next to retireReason()
            }
        }
        outcome.first?.complete(Unit)
        val retire = outcome.second
        if (retire != null) {
            end(retire)
        }
    }

    private fun releaseSlot(): CompletableDeferred<Unit>?
    {
        val next = slotWaiters.removeFirstOrNull()
        if (next != null) {
            return next
        }
        if (openCount > 0) {
            openCount -= 1
        }
        return null
    }

    private fun retireReason(): RelayLost?
    {
        if (phase != Phase.Retired) {
            return null
        }
        if (openCount == 0 && active.isEmpty() && waiting.isEmpty() && slotWaiters.isEmpty()) {
            return RelayLost(1000, "", false)
        }
        return null
    }

    private fun handle(record: ByteArray): Actions
    {
        val actions = Actions()
        val plain = try {
            session.open(record)
        } catch (error: RelayCryptoException) {
            actions.stop = RelayLost(4400, "", false, error)
            return actions
        }
        noteHeard(actions)
        if (plain.size < 5 || plain.size > 5 + PART_BYTES) {
            actions.stop = RelayLost(4400, "", false)
            return actions
        }
        val kind = plain[0].toInt() and 0xff
        val stream = readIntBE(plain, 1)
        val payload = plain.copyOfRange(5, plain.size)
        when (kind) {
            KIND_RESPONSE, KIND_RESPONSE_END -> onResponse(actions, stream, payload, kind == KIND_RESPONSE_END)
            KIND_ACK -> onAck(actions, stream, payload)
            KIND_PONG -> onPong(actions, stream, payload)
            KIND_BYE -> onBye(actions, stream, payload)
            else -> actions.stop = RelayLost(4400, "", false)
        }
        return actions
    }

    private fun onResponse(actions: Actions, stream: Int, payload: ByteArray, last: Boolean)
    {
        // Parts of an answer nobody waits for any more still count for the window, but aren't kept.
        val call = waiting[stream]
        val box = responses[stream] ?: Pieces()
        if (call != null) {
            if (box.size > MAX_RESPONSE - payload.size) {
                actions.stop = RelayLost(4400, "", false)
                return
            }
            box.size += payload.size
            box.parts.add(payload)
            responses[stream] = box
            call.moved += 1
        }
        due += payload.size
        if (due >= ACK_BYTES) {
            val count = due
            due = 0
            val body = ByteArray(4)
            writeIntBE(body, 0, count)
            if (failed(actions, write(KIND_ACK, 0, body))) {
                return
            }
        }
        if (!last || call == null) {
            return
        }
        if (box.size < 2) {
            actions.stop = RelayLost(4400, "", false)
            return
        }
        responses.remove(stream)
        waiting.remove(stream)
        val bytes = concat(box.parts)
        val status = ((bytes[0].toInt() and 0xff) shl 8) or (bytes[1].toInt() and 0xff)
        val text = bytes.decodeToString(2, bytes.size)
        actions.succeed(call, HubAnswer(status, text))
    }

    private fun onAck(actions: Actions, stream: Int, payload: ByteArray)
    {
        if (stream != 0 || payload.size != 4) {
            actions.stop = RelayLost(4400, "", false)
            return
        }
        val count = readIntBE(payload, 0)
        if (count < 0 || count > unacked) {
            actions.stop = RelayLost(4400, "", false)
            return
        }
        unacked -= count
        failed(actions, pump())
    }

    private fun onPong(actions: Actions, stream: Int, payload: ByteArray)
    {
        if (stream != 0 || payload.isNotEmpty()) {
            actions.stop = RelayLost(4400, "", false)
            return
        }
        val waiter = pong
        pong = null
        if (waiter != null) {
            actions.tasks.add { waiter.complete(Unit) }
        }
    }

    private fun onBye(actions: Actions, stream: Int, payload: ByteArray)
    {
        if (stream != 0) {
            actions.stop = RelayLost(4400, "", false)
            return
        }
        val reason = try {
            json.parseToJsonElement(payload.decodeToString()).jsonObject["reason"]?.jsonPrimitive?.contentOrNull
        } catch (_: Throwable) {
            null
        }
        if (reason == null) {
            actions.stop = RelayLost(4400, "", false)
            return
        }
        val revoked = reason == "revoked"
        actions.stop = RelayLost(if (revoked) 4401 else 4410, reason, revoked)
    }

    /** One part from each call, skipping any that do not fit, so a short call is not stuck behind a long one. */
    private fun pump(): SocketClosed?
    {
        if (active.isEmpty()) {
            return null
        }
        var skipped = 0
        while (skipped < active.size) {
            val call = active.removeFirst()
            val size = nextSize(call)
            if (unacked + size > WINDOW_BYTES) {
                active.addLast(call)
                skipped += 1
                continue
            }
            val failure = sendPart(call, size)
            if (failure != null) {
                return failure
            }
            skipped = 0
            if (!call.finished) {
                active.addLast(call)
            }
        }
        return null
    }

    private fun sendPart(call: Outgoing, size: Int): SocketClosed?
    {
        val last = call.offset + size >= call.body.size
        val payload = if (size == 0) {
            ByteArray(0)
        } else {
            call.body.copyOfRange(call.offset, call.offset + size)
        }
        if (!call.started) {
            call.started = true
            call.stream = nextStream
            nextStream += 1
            waiting[call.stream] = call
        }
        val kind = if (last) KIND_REQUEST_END else KIND_REQUEST
        val failure = write(kind, call.stream, payload)
        if (failure != null) {
            return failure
        }
        unacked += size
        call.offset += size
        call.moved += 1
        return null
    }

    private fun nextSize(call: Outgoing): Int
    {
        if (!call.started && call.body.isEmpty()) {
            return 0
        }
        val left = call.body.size - call.offset
        if (left <= 0) {
            return 0
        }
        return minOf(PART_BYTES, left)
    }

    private fun sendPing(): SocketClosed?
    {
        val failure = write(KIND_PING, 0, ByteArray(0))
        if (failure != null) {
            return failure
        }
        if (deathJob?.isActive == true) {
            // Already counting. Starting over would keep a dead connection alive for as long as someone asks.
            return null
        }
        val mark = heard
        deathJob = worker.launch {
            delay(8_000)
            val lost = mutex.withLock {
                if (phase == Phase.Ended || heard != mark) null else RelayLost(1006, "", false)
            }
            if (lost != null) {
                end(lost)
            }
        }
        return null
    }

    private fun noteHeard(actions: Actions)
    {
        heard += 1
        quiet = false
        deathJob?.cancel()
        deathJob = null
        actions.tasks.add { armQuiet() }
    }

    private fun armQuiet()
    {
        quietJob?.cancel()
        quietJob = worker.launch {
            delay(5_000)
            mutex.withLock {
                if (phase != Phase.Ended) {
                    quiet = true
                }
            }
        }
    }

    private fun write(kind: Int, stream: Int, payload: ByteArray): SocketClosed?
    {
        if (phase == Phase.Ended) {
            return null
        }
        val plain = ByteArray(5 + payload.size)
        plain[0] = kind.toByte()
        writeIntBE(plain, 1, stream)
        if (payload.isNotEmpty()) {
            payload.copyInto(plain, 5)
        }
        val record = try {
            session.seal(plain)
        } catch (error: RelayCryptoException) {
            return SocketClosed(4400, "", error)
        }
        return try {
            socket.send(record)
            null
        } catch (error: SocketClosed) {
            error
        }
    }

    private fun failed(actions: Actions, error: SocketClosed?): Boolean
    {
        if (error == null) {
            return false
        }
        actions.stop = asLost(error)
        return true
    }

    /** Runs to its end even when the caller is cancelled: otherwise calls would wait for ever. */
    private suspend fun end(reason: RelayLost) = withContext(NonCancellable) {
        val first = remember(reason)
        val tasks = mutex.withLock {
            if (drained) {
                emptyList()
            } else {
                drained = true
                val pending = mutableListOf<() -> Unit>()
                for (call in waiting.values) {
                    pending.add { call.answer.completeExceptionally(first) }
                }
                for (call in active) {
                    if (!call.started) {
                        pending.add { call.answer.completeExceptionally(first) }
                    }
                }
                waiting.clear()
                active.clear()
                responses.clear()
                for (waiter in slotWaiters) {
                    pending.add { waiter.completeExceptionally(first) }
                }
                slotWaiters.clear()
                pong?.let { waiter -> pending.add { waiter.completeExceptionally(first) } }
                pong = null
                pending
            }
        }
        for (task in tasks) {
            task()
        }
        try {
            val code = if (first.code in 4000..4999) first.code else 1000
            socket.close(code)
        } catch (_: Throwable) {
        }
        worker.cancel()
    }

    private fun remember(reason: RelayLost): RelayLost
    {
        synchronized(gate) {
            phase = Phase.Ended
            val existing = failure
            if (existing != null) {
                return existing
            }
            failure = reason
            return reason
        }
    }

    private fun lostNow(): RelayLost
    {
        return failure ?: RelayLost(1000, "", false)
    }

    private fun sendFailure(error: SocketClosed?): RelayLost?
    {
        return error?.let(::asLost)
    }

    private class Outgoing(val body: ByteArray)
    {
        val answer = CompletableDeferred<HubAnswer>()
        var offset = 0
        var stream = 0
        var started = false
        var settled = false
        /** Goes up with every part that goes out or comes in. */
        @Volatile var moved = 0
        val finished: Boolean
            get() = started && offset >= body.size
    }

    private class Pieces
    {
        var size = 0
        val parts = mutableListOf<ByteArray>()
    }

    private class Actions
    {
        val tasks = mutableListOf<() -> Unit>()
        var stop: RelayLost? = null

        fun succeed(call: Outgoing, value: HubAnswer)
        {
            tasks.add {
                if (!call.answer.isCompleted) {
                    call.answer.complete(value)
                }
            }
        }

        fun run()
        {
            for (task in tasks) {
                task()
            }
        }
    }

    companion object
    {
        private val HELD = CompletableDeferred<Unit>()

        private val helloJson = Json { ignoreUnknownKeys = true }

        /** Connects and does the handshake (10 s for the machine's answer). [code] and [phoneName] only the first time. */
        suspend fun open(
            target: RelayPairing,
            code: String?,
            phoneName: String,
            scope: CoroutineScope,
            crypto: RelayCrypto = relayCrypto(),
            socket: suspend (String) -> RelaySocket = ::openRelaySocket,
        ): RelayConnection
        {
            val url = phoneSocketUrl(target.relay, target.room)
            val opened = socket(url)
            try {
                val mode = if (code == null) HandshakeMode.Known else HandshakeMode.Code
                val secret = if (code == null) {
                    null
                } else {
                    decodeKey(code) ?: throw RelayCryptoException("Invalid code")
                }
                val phoneKey = decodeKey(target.phoneKey) ?: throw RelayCryptoException("Invalid key")
                val machineKey = decodeKey(target.machineKey) ?: throw RelayCryptoException("Invalid key")
                val started = startHandshake(
                    crypto,
                    mode,
                    prologueFor(mode, target.room),
                    phoneKey,
                    machineKey,
                    greeting(code, phoneName),
                    secret,
                )
                val version = byteArrayOf(1, if (code == null) 1 else 2)
                opened.send(version + started.message)
                val reply = try {
                    withTimeout(10_000) { opened.receive() }
                } catch (error: TimeoutCancellationException) {
                    throw RelayLost(1006, "", false, error)
                }
                if (reply.isEmpty() || reply[0] != 1.toByte()) {
                    throw RelayLost(4400, "", false)
                }
                val done = started.finish(reply.copyOfRange(1, reply.size))
                val (environmentId, machineName, device) = readHello(done.payload)
                val connection = RelayConnection(environmentId, machineName, device, opened, done, scope)
                connection.start()
                return connection
            } catch (error: CancellationException) {
                opened.close(1000)
                throw error
            } catch (error: RelayLost) {
                opened.close(1000)
                throw error
            } catch (error: RelayCryptoException) {
                opened.close(1000)
                throw error
            } catch (error: SocketClosed) {
                throw asLost(error)
            } catch (error: Throwable) {
                opened.close(1000)
                throw RelayLost(1006, "", false, error)
            }
        }

        private fun greeting(code: String?, phoneName: String): ByteArray
        {
            if (code == null) {
                return "{}".encodeToByteArray()
            }
            return buildJsonObject { put("name", cutName(phoneName)) }.toString().encodeToByteArray()
        }

        private fun readHello(payload: ByteArray): Triple<String, String, String>
        {
            try {
                val obj = helloJson.parseToJsonElement(payload.decodeToString()).jsonObject
                if (obj["refused"]?.jsonPrimitive?.contentOrNull == "revoked") {
                    throw RelayLost(4401, "revoked", true)
                }
                val environmentId = obj["environmentId"]?.jsonPrimitive?.contentOrNull
                val machineName = obj["name"]?.jsonPrimitive?.contentOrNull ?: ""
                val device = obj["device"]?.jsonPrimitive?.contentOrNull
                if (environmentId.isNullOrEmpty() || device.isNullOrEmpty()) {
                    throw RelayCryptoException("Handshake failed")
                }
                return Triple(environmentId, machineName, device)
            } catch (error: RelayCryptoException) {
                throw error
            } catch (error: RelayLost) {
                throw error
            } catch (_: Throwable) {
                throw RelayCryptoException("Handshake failed")
            }
        }
    }
}

private fun asLost(error: Throwable): RelayLost
{
    if (error is RelayLost) {
        return error
    }
    if (error is SocketClosed) {
        return RelayLost(error.code, error.reason, false, error)
    }
    return RelayLost(1006, "", false, error)
}

private fun concat(parts: List<ByteArray>): ByteArray
{
    var size = 0
    for (part in parts) {
        size += part.size
    }
    val out = ByteArray(size)
    var at = 0
    for (part in parts) {
        part.copyInto(out, at)
        at += part.size
    }
    return out
}
