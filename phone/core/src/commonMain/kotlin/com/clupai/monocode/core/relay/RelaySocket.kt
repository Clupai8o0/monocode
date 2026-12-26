package com.clupai.monocode.core.relay

import kotlinx.atomicfu.atomic
import kotlinx.coroutines.channels.Channel
import kotlinx.io.IOException

internal const val MAX_RECORD_BYTES = 32_800
/** The most the system may hold for one message. Apple counts a compressed message as it came in, and sealed data
 * grows a little when compressed, so a full record passes 32,800 there. RelayInbox checks the real size. */
internal const val MAX_SOCKET_MESSAGE_BYTES = 2 * MAX_RECORD_BYTES
// Leave room for headers, seals and control messages alongside a full payload window.
private const val MAX_WAITING_BYTES = 2 * WINDOW_BYTES

internal class RelayInbox(private val closeSocket: (Int) -> Unit)
{
    private val waiting = atomic(0)
    // A relay burst can include 4,000 tiny records.
    private val records = Channel<ByteArray>(4_000, onUndeliveredElement = ::taken)

    fun offer(size: Int, copy: () -> ByteArray)
    {
        if (size !in 1..MAX_RECORD_BYTES) {
            closeSocket(if (size == 0) 4400 else 4413)
            return
        }
        if (waiting.addAndGet(size) > MAX_WAITING_BYTES || records.trySend(copy()).isFailure) {
            waiting.addAndGet(-size)
            closeSocket(4429)
        }
    }

    suspend fun receive(): ByteArray = records.receive().also(::taken)

    private fun taken(record: ByteArray)
    {
        waiting.addAndGet(-record.size)
    }

    fun close(error: SocketClosed)
    {
        records.close(error)
    }
}

internal class SocketClosed(val code: Int, val reason: String, cause: Throwable? = null) :
    IOException("The connection closed ($code)", cause)

internal interface RelaySocket
{
    /** Queues one binary message, in call order. Throws SocketClosed once the socket is gone. Never suspends for long. */
    fun send(record: ByteArray)

    /** The next binary message. Throws SocketClosed when the socket is closed or gone; a text message counts as closed with 4400. */
    suspend fun receive(): ByteArray

    /** Safe to call twice. */
    fun close(code: Int = 1000)
}

/** Connects within 10 s or throws IOException. Sends no Origin header. Redirects are not followed. */
internal expect suspend fun openRelaySocket(url: String): RelaySocket

internal fun phoneSocketUrl(relay: String, room: String): String
{
    val base = when {
        relay.startsWith("https://") -> "wss://" + relay.removePrefix("https://")
        relay.startsWith("http://") -> "ws://" + relay.removePrefix("http://")
        else -> throw IOException("Invalid relay address")
    }
    val url = "$base/v1/phone/$room"
    checkPhoneSocketUrl(url)
    return url
}

internal fun checkPhoneSocketUrl(url: String)
{
    val match = Regex("^(wss|ws)://([A-Za-z0-9.:\\[\\]-]+)/v1/phone/([A-Za-z0-9_-]{43})$").matchEntire(url)
        ?: throw IOException("Invalid relay address")
    if (match.groupValues[1] == "ws") {
        val host = hostOnly(match.groupValues[2])
        if (host != "127.0.0.1" && host != "localhost" && host != "[::1]") {
            throw IOException("Invalid relay address")
        }
    }
}

private fun hostOnly(hostPort: String): String
{
    if (hostPort.startsWith("[")) {
        val end = hostPort.indexOf(']')
        if (end < 0) {
            return hostPort
        }
        return hostPort.substring(0, end + 1)
    }
    val colon = hostPort.lastIndexOf(':')
    if (colon < 0) {
        return hostPort
    }
    return hostPort.substring(0, colon)
}
