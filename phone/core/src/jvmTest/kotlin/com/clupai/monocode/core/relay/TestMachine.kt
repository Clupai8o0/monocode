package com.clupai.monocode.core.relay

import com.clupai.monocode.core.HubAnswer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The answering side of relay/PROTOCOL.md sections 5 and 6, over in-memory sockets. One [Link] per connection. */
internal class TestMachine(
    private val scope: CoroutineScope,
    var handler: suspend (String) -> HubAnswer = { HubAnswer(200, it) },
)
{
    private val crypto = relayCrypto()
    private val machinePrivate = crypto.random(32)
    private val phonePrivate = crypto.random(32)
    private val secret = crypto.random(32)
    val code = encodeKey(secret)
    val pairing = RelayPairing(
        "https://relay.test",
        encodeKey(crypto.random(32)),
        encodeKey(crypto.publicKey(machinePrivate)),
        encodeKey(phonePrivate),
    )

    val links = mutableListOf<Link>()
    var openDelayMs = 0L
    /** When set, the next connections are closed with this instead of getting message 2. */
    var refuse: SocketClosed? = null
    /** The machine no longer has this phone: message 2 says so, under the seal. */
    var removed = false
    /** Run for every new connection, to set its switches. */
    var onLink: (Link) -> Unit = {}
    val requests: List<String>
        get() = links.flatMap { it.requests }

    suspend fun open(url: String): RelaySocket
    {
        check(url == "wss://relay.test/v1/phone/${pairing.room}")
        val link = Link()
        links.add(link)
        onLink(link)
        delay(openDelayMs)
        scope.launch { link.serve() }
        return link
    }

    suspend fun connect(on: CoroutineScope): RelayConnection
    {
        return RelayConnection.open(pairing, null, "", on, socket = ::open)
    }

    inner class Link : RelaySocket
    {
        private val toMachine = Channel<ByteArray>(Channel.UNLIMITED)
        private val toPhone = Channel<ByteArray>(Channel.UNLIMITED)
        private var gone: SocketClosed? = null
        private lateinit var session: MachineReply

        var acknowledging = true
        var answering = true
        var dropOnRequest = false
        var revokeOnRequest = false

        /** The code the phone closed with. */
        var closedByPhone: Int? = null
        var greeting = ""
        var phoneKey = ""
        val requests = mutableListOf<String>()
        val cancelled = mutableListOf<Int>()
        var pings = 0
        /** Request payload bytes that arrived, and those the phone acknowledged of the answers. */
        var received = 0
        var acknowledged = 0
        private var due = 0
        private var unacked = 0
        private val halves = HashMap<Int, MutableList<ByteArray>>()
        private val jobs = HashMap<Int, Job>()
        private val outgoing = ArrayDeque<Pair<Int, ByteArray>>()

        override fun send(record: ByteArray)
        {
            gone?.let { throw it }
            toMachine.trySend(record)
        }

        override suspend fun receive(): ByteArray = toPhone.receive()

        override fun close(code: Int)
        {
            if (gone == null) {
                closedByPhone = code
                end(SocketClosed(code, ""))
            }
        }

        fun end(reason: SocketClosed)
        {
            if (gone == null) {
                gone = reason
                toPhone.close(reason)
                toMachine.close()
                jobs.values.forEach { it.cancel() }
            }
        }

        fun drop() = end(SocketClosed(1006, ""))

        fun bye(reason: String)
        {
            record(7, 0, """{"reason":"$reason"}""".encodeToByteArray())
            end(SocketClosed(if (reason == "revoked") 4401 else 4410, ""))
        }

        /** The last part of an answer, with less in it than a status. */
        fun tooShort(stream: Int) = record(4, stream, ByteArray(1))

        /** A record that doesn't open. */
        fun garbage()
        {
            toPhone.trySend(ByteArray(40))
        }

        /** Acknowledges all that waits, and goes on acknowledging. */
        fun acknowledge()
        {
            acknowledging = true
            sendAck()
        }

        suspend fun serve()
        {
            val first = toMachine.receiveCatching().getOrNull() ?: return
            refuse?.let { return end(it) }
            val mode = if (first[1].toInt() == 1) HandshakeMode.Known else HandshakeMode.Code
            val psk = if (mode == HandshakeMode.Code) secret else null
            val hello = answerHandshake(
                crypto, mode, prologueFor(mode, pairing.room), machinePrivate, first.copyOfRange(2, first.size), psk,
            )
            greeting = hello.payload.decodeToString()
            phoneKey = encodeKey(hello.phoneKey)
            if (removed) {
                toPhone.trySend(byteArrayOf(1) + hello.reply("""{"refused":"revoked"}""".encodeToByteArray()).message)
                return end(SocketClosed(4401, ""))
            }
            session = hello.reply("""{"environmentId":"env-1","name":"Desk","device":"device-1"}""".encodeToByteArray())
            toPhone.trySend(byteArrayOf(1) + session.message)
            for (sealed in toMachine) {
                handle(session.open(sealed))
            }
        }

        private fun handle(plain: ByteArray)
        {
            if (!answering) {
                return
            }
            val kind = plain[0].toInt()
            val stream = readIntBE(plain, 1)
            val payload = plain.copyOfRange(5, plain.size)
            when (kind) {
                1, 2 -> part(stream, payload, kind == 2)
                5 -> {
                    cancelled.add(stream)
                    halves.remove(stream)
                    jobs.remove(stream)?.cancel()
                    outgoing.removeAll { it.first == stream }
                }
                6 -> {
                    val count = readIntBE(payload, 0)
                    check(count in 0..unacked) { "ACK for more than was sent" }
                    unacked -= count
                    acknowledged += count
                    pump()
                }
                8 -> {
                    pings += 1
                    record(9, 0, ByteArray(0))
                }
                else -> error("Unexpected kind $kind")
            }
        }

        private fun part(stream: Int, payload: ByteArray, last: Boolean)
        {
            val parts = halves.getOrPut(stream) { mutableListOf() }
            parts.add(payload)
            received += payload.size
            due += payload.size
            if (acknowledging && due >= ACK_BYTES) {
                sendAck()
            }
            if (!last) {
                return
            }
            halves.remove(stream)
            val whole = ByteArray(parts.sumOf { it.size })
            var at = 0
            for (piece in parts) {
                piece.copyInto(whole, at)
                at += piece.size
            }
            val body = whole.decodeToString()
            requests.add(body)
            if (dropOnRequest) {
                return drop()
            }
            if (revokeOnRequest) {
                return bye("revoked")
            }
            jobs[stream] = scope.launch {
                val answer = handler(body)
                val head = byteArrayOf((answer.status ushr 8).toByte(), answer.status.toByte())
                outgoing.addLast(stream to head + answer.text.encodeToByteArray())
                pump()
            }
        }

        private fun sendAck()
        {
            if (due > 0) {
                val count = ByteArray(4)
                writeIntBE(count, 0, due)
                due = 0
                record(6, 0, count)
            }
        }

        private fun pump()
        {
            while (outgoing.isNotEmpty()) {
                val (stream, rest) = outgoing.first()
                val size = minOf(PART_BYTES, rest.size)
                if (unacked + size > WINDOW_BYTES) {
                    return
                }
                outgoing.removeFirst()
                unacked += size
                val last = size == rest.size
                if (!last) {
                    outgoing.addLast(stream to rest.copyOfRange(size, rest.size))
                }
                record(if (last) 4 else 3, stream, rest.copyOfRange(0, size))
            }
        }

        private fun record(kind: Int, stream: Int, payload: ByteArray)
        {
            if (gone != null) {
                return
            }
            val plain = ByteArray(5 + payload.size)
            plain[0] = kind.toByte()
            writeIntBE(plain, 1, stream)
            payload.copyInto(plain, 5)
            toPhone.trySend(session.seal(plain))
        }
    }
}
