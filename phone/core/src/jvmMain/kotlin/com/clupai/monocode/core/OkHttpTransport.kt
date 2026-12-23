package com.clupai.monocode.core

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

fun HostClient.Companion.defaultHttp(): OkHttpClient
{
    return OkHttpClient.Builder()
        .readTimeout(READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .build()
}

fun HostClient(pairing: Pairing, http: OkHttpClient): HostClient = HostClient(pairing, OkHttpTransport(http))

internal actual fun defaultTransport(): HubTransport = OkHttpTransport(HostClient.defaultHttp())

private class OkHttpTransport(private val http: OkHttpClient) : HubTransport
{
    override suspend fun post(url: String, token: String, body: String): HubAnswer
    {
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .post(body.toRequestBody("application/json".toMediaType()))
            .build()
        return suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException)
                {
                    continuation.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response)
                {
                    try {
                        val answer = response.use { HubAnswer(it.code, it.body?.string() ?: "") }
                        continuation.resume(answer)
                    } catch (error: IOException) {
                        continuation.resumeWithException(error)
                    }
                }
            })
        }
    }
}
