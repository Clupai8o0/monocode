@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class, ExperimentalCoroutinesApi::class)

package com.clupai.monocode.core.relay

import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.convert
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.io.IOException
import platform.Foundation.NSData
import platform.Foundation.NSError
import platform.Foundation.NSHTTPURLResponse
import platform.Foundation.NSMutableURLRequest
import platform.Foundation.NSOperationQueue
import platform.Foundation.NSString
import platform.Foundation.NSURL
import platform.Foundation.NSURLRequest
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData
import platform.Foundation.NSURLSession
import platform.Foundation.NSURLSessionConfiguration
import platform.Foundation.NSURLSessionTask
import platform.Foundation.NSURLSessionWebSocketCloseCode
import platform.Foundation.NSURLSessionWebSocketDelegateProtocol
import platform.Foundation.NSURLSessionWebSocketMessage
import platform.Foundation.NSURLSessionWebSocketMessageTypeData
import platform.Foundation.NSURLSessionWebSocketTask
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.create
import platform.darwin.DISPATCH_TIME_NOW
import platform.darwin.NSEC_PER_SEC
import platform.darwin.NSObject
import platform.darwin.dispatch_after
import platform.darwin.dispatch_get_global_queue
import platform.darwin.dispatch_time

internal actual suspend fun openRelaySocket(url: String): RelaySocket
{
    checkPhoneSocketUrl(url)
    val endpoint = NSURL.URLWithString(url) ?: throw IOException("Invalid relay address")
    return try {
        withTimeout(10_000) {
            suspendCancellableCoroutine { continuation ->
                val socket = IosRelaySocket(endpoint)
                continuation.invokeOnCancellation { socket.close(1000) }
                socket.start { error ->
                    if (error == null) {
                        continuation.resume(socket) { _, late, _ -> late.close(1000) }
                    } else if (continuation.isActive) {
                        continuation.resumeWith(Result.failure(error))
                    }
                }
            }
        }
    } catch (_: TimeoutCancellationException) {
        throw IOException("The relay did not connect")
    }
}

private class IosRelaySocket(endpoint: NSURL) : RelaySocket
{
    private val gate = SynchronizedObject()
    private val incoming = Channel<ByteArray>(Channel.UNLIMITED)
    private val session: NSURLSession
    private val task: NSURLSessionWebSocketTask
    /** Told once: null when the socket is open, else why it isn't. */
    private var ready: ((SocketClosed?) -> Unit)? = null
    private var lost: SocketClosed? = null

    init
    {
        val configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration
        configuration.HTTPShouldSetCookies = false
        configuration.HTTPCookieStorage = null
        // These count for the whole life of a socket. Opening has its own limit, and the connection does its own pings.
        configuration.timeoutIntervalForRequest = DAY
        configuration.timeoutIntervalForResource = 7 * DAY
        val queue = NSOperationQueue()
        queue.maxConcurrentOperationCount = 1
        session = NSURLSession.sessionWithConfiguration(configuration, Listener(), queue)
        val request = NSMutableURLRequest(endpoint, NSURLRequestReloadIgnoringLocalCacheData, DAY)
        task = session.webSocketTaskWithRequest(request)
        task.maximumMessageSize = 65_536.convert()
    }

    fun start(callback: (SocketClosed?) -> Unit)
    {
        synchronized(gate) { ready = callback }
        task.resume()
        readNext()
    }

    override fun send(record: ByteArray)
    {
        synchronized(gate) { lost }?.let { throw SocketClosed(it.code, it.reason, it) }
        task.sendMessage(NSURLSessionWebSocketMessage(record.toNSData())) { error ->
            if (error != null) {
                brokeWith(error)
            }
        }
    }

    override suspend fun receive(): ByteArray = incoming.receive()

    override fun close(code: Int)
    {
        if (finish(SocketClosed(code, ""))) {
            task.cancelWithCloseCode(code.convert(), null)
            session.finishTasksAndInvalidate()
        }
    }

    private fun readNext()
    {
        task.receiveMessageWithCompletionHandler { message, error ->
            when {
                message == null -> brokeWith(error)
                message.type != NSURLSessionWebSocketMessageTypeData -> close(4400)
                else -> {
                    message.data?.let { incoming.trySend(it.toByteArray()) }
                    if (synchronized(gate) { lost } == null) {
                        readNext()
                    }
                }
            }
        }
    }

    /** A close by the relay shows up here first, without its code. The listener hears the code a moment later. */
    private fun brokeWith(error: NSError?)
    {
        if (task.closeCode.toInt() != 0) {
            closedByPeer(task.closeCode, task.closeReason)
            return
        }
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC.toLong()), dispatch_get_global_queue(0, 0u)) {
            failed(error)
        }
    }

    private fun closedByPeer(code: NSURLSessionWebSocketCloseCode, reason: NSData?)
    {
        val text = reason?.let { NSString.create(data = it, encoding = NSUTF8StringEncoding)?.toString() }
        if (finish(SocketClosed(code.toInt(), text.orEmpty()))) {
            session.finishTasksAndInvalidate()
        }
    }

    private fun failed(error: NSError?)
    {
        if (finish(SocketClosed(1006, "", IOException(error?.localizedDescription ?: "The connection ended")))) {
            session.invalidateAndCancel()
        }
    }

    /** False when it was already over. Whoever ends it also lets go of the session, which holds the listener. */
    private fun finish(how: SocketClosed): Boolean
    {
        val waiting = synchronized(gate) {
            if (lost != null) {
                return false
            }
            lost = how
            ready.also { ready = null }
        }
        incoming.close(how)
        waiting?.invoke(how)
        return true
    }

    private inner class Listener : NSObject(), NSURLSessionWebSocketDelegateProtocol
    {
        override fun URLSession(
            session: NSURLSession,
            webSocketTask: NSURLSessionWebSocketTask,
            didOpenWithProtocol: String?,
        )
        {
            synchronized(gate) { ready.also { ready = null } }?.invoke(null)
        }

        override fun URLSession(
            session: NSURLSession,
            webSocketTask: NSURLSessionWebSocketTask,
            didCloseWithCode: NSURLSessionWebSocketCloseCode,
            reason: NSData?,
        )
        {
            closedByPeer(didCloseWithCode, reason)
        }

        override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError?)
        {
            val code = (task as? NSURLSessionWebSocketTask)?.closeCode ?: 0
            if (code.toInt() != 0) {
                closedByPeer(code, (task as NSURLSessionWebSocketTask).closeReason)
            } else {
                failed(didCompleteWithError)
            }
        }

        override fun URLSession(
            session: NSURLSession,
            task: NSURLSessionTask,
            willPerformHTTPRedirection: NSHTTPURLResponse,
            newRequest: NSURLRequest,
            completionHandler: (NSURLRequest?) -> Unit,
        )
        {
            completionHandler(null)
        }
    }

    private companion object
    {
        const val DAY = 86_400.0
    }
}
