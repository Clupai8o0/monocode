package com.clupai.monocode.core

import okhttp3.OkHttpClient

/**
 * Calls one host over `POST {baseUrl}/rpc`.
 *
 * - Body: `{"version":1,"environmentId":E,"method":M,"params":{...}}`, header `Authorization: Bearer <token>`,
 *   `Content-Type: application/json`. Never send an `Origin` header (the host refuses any request with one).
 * - `environment.describe` needs no environmentId. Every other call sends the id from the first `describe()`
 *   (call it lazily on first use and cache it; `describe()` refreshes it).
 * - HTTP 401 -> [HostError.Unauthorized]. `{error: "..."}` (any status) -> [HostError.Remote].
 *   IO, timeout or a body that isn't JSON -> [HostError.Network].
 * - The OkHttp read timeout must outlast a watch: [SESSION_WATCH_MAX_MS] + 15 s.
 * - Commands go through `commands.dispatch` with `params` = the command object, e.g.
 *   `{"type":"send","commandId":C,"sessionId":S,"text":T}`. Command ids are random UUIDs unless given,
 *   so a retry with the same id is answered once by the host.
 * - All functions are main-safe (do IO on Dispatchers.IO).
 */
class HostClient(val pairing: Pairing, http: OkHttpClient = defaultHttp())
{
    suspend fun describe(): HostDescriptor = TODO()

    /** `projects.list` */
    suspend fun projects(): List<HostProject> = TODO()

    /** `sessions.list {projectId}` */
    suspend fun sessions(projectId: String): List<SessionSummary> = TODO()

    /**
     * `sessions.sync {sessionId, revision?}`. Omit `revision` to get a snapshot.
     * A "chunked" answer is read with `sessions.syncChunk` until `length` UTF-16 units are joined, then parsed
     * as the real answer. Never returns a chunked value.
     */
    suspend fun sync(sessionId: String, revision: Long?): SessionSync = TODO()

    /**
     * `sessions.watch {known, listRevision?, bootId?, timeoutMs}`. Long-polls up to [timeoutMs].
     * Omitting listRevision answers at once with the current one.
     */
    suspend fun watch(
        known: Map<String, Long>,
        listRevision: Long?,
        bootId: String?,
        timeoutMs: Long = SESSION_WATCH_MAX_MS,
    ): WatchResult = TODO()

    /** `{type:"send", commandId, sessionId, text}` */
    suspend fun send(sessionId: String, text: String, commandId: String = newCommandId()): CommandReceipt = TODO()

    /** `{type:"cancel", commandId, sessionId, runId}`: stops the running turn. */
    suspend fun cancel(sessionId: String, runId: String, commandId: String = newCommandId()): CommandReceipt = TODO()

    /** `{type:"approve", commandId, sessionId, runId, requestId, decision:"allow"|"deny"}` */
    suspend fun approve(
        sessionId: String,
        runId: String,
        requestId: Int,
        decision: Decision,
        commandId: String = newCommandId(),
    ): CommandReceipt = TODO()

    /**
     * `{type:"answer", commandId, sessionId, runId, requestId, reply:{kind:"answered", answers, custom?}}`.
     * `answers` maps a question id to the chosen option ids; `custom` maps a question id to typed text.
     */
    suspend fun answer(
        sessionId: String,
        runId: String,
        requestId: Int,
        answers: Map<String, List<String>>,
        custom: Map<String, String> = emptyMap(),
        commandId: String = newCommandId(),
    ): CommandReceipt = TODO()

    /** `{type:"answer", ..., reply:{kind:"skipped"}}` */
    suspend fun skipQuestion(
        sessionId: String,
        runId: String,
        requestId: Int,
        commandId: String = newCommandId(),
    ): CommandReceipt = TODO()

    companion object
    {
        fun defaultHttp(): OkHttpClient = TODO()

        fun newCommandId(): String = java.util.UUID.randomUUID().toString()
    }
}
