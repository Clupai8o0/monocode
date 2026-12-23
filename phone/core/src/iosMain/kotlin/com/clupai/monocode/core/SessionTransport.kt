@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.clupai.monocode.core

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.io.IOException
import platform.Foundation.*

internal actual fun defaultTransport(): HubTransport = SessionTransport

private object SessionTransport : HubTransport
{
    private val session = NSURLSession.sessionWithConfiguration(
        NSURLSessionConfiguration.ephemeralSessionConfiguration.apply {
            HTTPShouldSetCookies = false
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
        return suspendCancellableCoroutine { continuation ->
            val task = session.dataTaskWithRequest(request) { data, response, error ->
                if (error != null || response !is NSHTTPURLResponse) {
                    continuation.resumeWithException(IOException(error?.localizedDescription ?: "Invalid HTTP response"))
                } else {
                    val text = data?.let { NSString.create(data = it, encoding = NSUTF8StringEncoding) }
                    continuation.resume(HubAnswer(response.statusCode.toInt(), text?.toString().orEmpty()))
                }
            }
            continuation.invokeOnCancellation { task.cancel() }
            task.resume()
        }
    }
}
