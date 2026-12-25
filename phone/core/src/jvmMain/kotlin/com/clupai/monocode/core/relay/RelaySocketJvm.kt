package com.clupai.monocode.core.relay

import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.io.IOException
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

internal actual suspend fun openRelaySocket(url: String): RelaySocket
{
    checkPhoneSocketUrl(url)
    return try {
        withTimeout(10_000) { connectJvmSocket(url) }
    } catch (error: kotlinx.coroutines.TimeoutCancellationException) {
        throw IOException("The relay did not connect")
    }
}

private val sockets = OkHttpClient.Builder()
    .pingInterval(20, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .connectTimeout(10, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

private suspend fun connectJvmSocket(url: String): RelaySocket
{
    return suspendCancellableCoroutine { continuation ->
        val pending = JvmRelaySocket()
        val request = Request.Builder().url(url).build()
        val webSocket = sockets.newWebSocket(request, pending)
        pending.attach(webSocket)
        continuation.invokeOnCancellation { pending.close(1000) }
        pending.onReady { result ->
            result.fold(
                onSuccess = { socket ->
                    if (continuation.isActive) {
                        continuation.resume(socket)
                    } else {
                        socket.close(1000)
                    }
                },
                onFailure = { error ->
                    if (continuation.isActive) {
                        continuation.resumeWithException(error)
                    }
                },
            )
        }
    }
}

private class JvmRelaySocket : WebSocketListener(), RelaySocket
{
    private val incoming = Channel<ByteArray>(Channel.UNLIMITED)
    private val once = AtomicBoolean(false)
    private var ready: ((Result<RelaySocket>) -> Unit)? = null

    @Volatile
    private var webSocket: WebSocket? = null

    @Volatile
    private var opened = false

    @Volatile
    private var gone = false

    @Volatile
    private var lost = SocketClosed(1006, "")

    fun attach(socket: WebSocket)
    {
        webSocket = socket
    }

    fun onReady(callback: (Result<RelaySocket>) -> Unit)
    {
        val deliver = synchronized(this) {
            if (opened || gone) {
                true
            } else {
                ready = callback
                false
            }
        }
        if (deliver) {
            if (opened) {
                callback(Result.success(this))
            } else {
                callback(Result.failure(failure()))
            }
        }
    }

    override fun send(record: ByteArray)
    {
        val socket = webSocket
        if (gone || socket == null) {
            throw SocketClosed(lost.code, lost.reason, lost)
        }
        if (!socket.send(record.toByteString())) {
            finish(1006, "", null)
            throw SocketClosed(1006, "")
        }
    }

    override suspend fun receive(): ByteArray
    {
        return incoming.receive()
    }

    override fun close(code: Int)
    {
        finish(code, "", null)
        if (!opened) {
            // Before the upgrade a close would only be queued, for a server that may never answer.
            webSocket?.cancel()
            return
        }
        try {
            webSocket?.close(wireCode(code), "")
        } catch (_: IllegalArgumentException) {
            webSocket?.cancel()
        }
    }

    override fun onOpen(webSocket: WebSocket, response: Response)
    {
        attach(webSocket)
        val callback = synchronized(this) {
            opened = true
            val pending = ready
            ready = null
            pending
        }
        callback?.invoke(Result.success(this))
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString)
    {
        incoming.trySend(bytes.toByteArray())
    }

    override fun onMessage(webSocket: WebSocket, text: String)
    {
        finish(4400, "", null)
        try {
            webSocket.close(4400, "")
        } catch (_: IllegalArgumentException) {
            webSocket.cancel()
        }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String)
    {
        finish(code, reason, null)
        try {
            webSocket.close(wireCode(code), reason)
        } catch (_: IllegalArgumentException) {
            webSocket.cancel()
        }
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?)
    {
        finish(1006, "", t)
        val callback = synchronized(this) {
            val pending = ready
            ready = null
            pending
        }
        if (!opened) {
            callback?.invoke(Result.failure(failure()))
        }
    }

    private fun finish(code: Int, reason: String, cause: Throwable?)
    {
        if (!once.compareAndSet(false, true)) {
            return
        }
        lost = SocketClosed(code, reason, cause)
        gone = true
        incoming.close(lost)
    }

    private fun failure(): IOException = lost

    private fun wireCode(code: Int): Int
    {
        return if (code in 1000..4999 && code != 1005 && code != 1006 && code != 1015) code else 1000
    }
}
