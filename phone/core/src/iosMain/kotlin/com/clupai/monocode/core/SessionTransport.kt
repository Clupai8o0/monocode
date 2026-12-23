@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.clupai.monocode.core

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.io.IOException
import platform.Foundation.*

internal actual fun defaultTransport(): HubTransport = SessionTransport

// OkHttp's default on Android. URLSession has one idle timeout and no connect timeout of its own.
private const val CONNECT_TIMEOUT_MS = 10_000L

private object SessionTransport : HubTransport
{
    private val session = NSURLSession.sessionWithConfiguration(
        NSURLSessionConfiguration.ephemeralSessionConfiguration.apply {
            HTTPShouldSetCookies = false
            HTTPCookieStorage = null
            HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicy.NSHTTPCookieAcceptPolicyNever
            URLCredentialStorage = null
            URLCache = null
            timeoutIntervalForRequest = READ_TIMEOUT_MS / 1000.0
        },
    )

    override suspend fun post(url: String, token: String, body: String): HubAnswer
    {
        val endpoint = NSURL.URLWithString(url) ?: throw IOException("Invalid host URL")
        val request = NSMutableURLRequest(endpoint, NSURLRequestReloadIgnoringLocalCacheData, READ_TIMEOUT_MS / 1000.0).apply {
            setHTTPMethod("POST")
            setValue("Bearer $token", forHTTPHeaderField = "Authorization")
            setValue("application/json; charset=utf-8", forHTTPHeaderField = "Content-Type")
            setHTTPBody(NSString.create(string = body).dataUsingEncoding(NSUTF8StringEncoding))
        }
        return coroutineScope {
            var task: NSURLSessionDataTask? = null
            // Every call posts a body, so no bytes sent after the limit means no connection yet.
            val connect = launch(start = CoroutineStart.LAZY) {
                delay(CONNECT_TIMEOUT_MS)
                task?.takeIf { it.countOfBytesSent == 0L }?.cancel()
            }
            try {
                suspendCancellableCoroutine { continuation ->
                    val started = session.dataTaskWithRequest(request) { data, response, error ->
                        if (error != null || response !is NSHTTPURLResponse) {
                            continuation.resumeWithException(IOException(error?.localizedDescription ?: "Invalid HTTP response"))
                        } else {
                            val text = data?.let { NSString.create(data = it, encoding = NSUTF8StringEncoding) }
                            continuation.resume(HubAnswer(response.statusCode.toInt(), text?.toString().orEmpty()))
                        }
                    }
                    task = started
                    continuation.invokeOnCancellation { started.cancel() }
                    started.resume()
                    connect.start()
                }
            } finally {
                connect.cancel()
            }
        }
    }
}
