package com.clupai.monocode.core

import com.clupai.monocode.core.relay.RelayPairing
import com.clupai.monocode.core.relay.RelayTransport
import kotlin.concurrent.Volatile
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.IOException
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.*

internal data class HubAnswer(val status: Int, val text: String)

internal interface HubTransport {
    suspend fun post(url: String, token: String, body: String): HubAnswer

    /** Running calls finish, then nothing stays open. The next [post] may connect again. */
    fun rest() {}
}

private fun transportFor(pairing: Pairing): HubTransport
{
    return pairing.relay?.let { RelayTransport(it, pairing.name) } ?: defaultTransport()
}

internal expect fun defaultTransport(): HubTransport

internal const val READ_TIMEOUT_MS = SESSION_WATCH_MAX_MS + 15_000

/**
 * Calls one host over `POST {baseUrl}/rpc`, or through a relay when the pairing has one.
 *
 * - Body: `{"version":1,"environmentId":E,"method":M,"params":{...}}`, header `Authorization: Bearer <token>`,
 *   `Content-Type: application/json`. Never send an `Origin` header (the host refuses any request with one).
 * - `environment.describe` needs no environmentId. Every other call sends the id from the first `describe()`
 *   (call it lazily on first use and cache it; `describe()` refreshes it).
 * - HTTP 401 -> [HostError.Unauthorized]. `{error: "..."}` (any status) -> [HostError.Remote].
 *   IO, timeout or a body that isn't JSON -> [HostError.Network].
 * - The transport timeout must outlast a watch: [SESSION_WATCH_MAX_MS] + 15 s.
 * - Commands go through `commands.dispatch` with `params` = the command object, e.g.
 *   `{"type":"send","commandId":C,"sessionId":S,"text":T}`. Command ids are random UUIDs unless given,
 *   so a retry with the same id is answered once by the host.
 * - All functions are main-safe (do IO on Dispatchers.IO).
 */
class HostClient internal constructor(val pairing: Pairing, private val transport: HubTransport)
{
    constructor(pairing: Pairing) : this(pairing, transportFor(pairing))

    private val descriptionMutex = Mutex()
    // A machine reached through a relay said its id when it was connected, and its key proves it is still that one.
    @Volatile private var environmentId: String? = pairing.relay?.environment?.ifEmpty { null }

    /** The app isn't looking at this host any more. */
    fun rest() = transport.rest()

    @Throws(Exception::class)
    suspend fun describe(): HostDescriptor
    {
        return decoding {
            descriptionMutex.withLock {
                describeHost()
            }
        }
    }

    /** `projects.list` */
    @Throws(Exception::class)
    suspend fun projects(): List<HostProject>
    {
        return decoding { HostJson.decodeFromJsonElement(rpc("projects.list", buildJsonObject {})) }
    }

    @Throws(Exception::class)
    suspend fun projectIcon(projectId: String, icon: String): ByteArray?
    {
        return decoding {
            val answer = rpc("projects.icon", buildJsonObject {
                put("projectId", projectId)
                put("icon", icon)
            })
            val data = (answer.jsonObject["data"] as? JsonPrimitive)?.contentOrNull ?: return@decoding null
            if (data.length > (MAX_ICON_BYTES + 2) / 3 * 4) {
                return@decoding null
            }
            Base64.decode(data).takeIf { it.matchesIcon(icon) }
        }
    }

    @Throws(Exception::class)
    suspend fun syncGet(name: String): SyncDocument
    {
        return decoding {
            val result = rpc("sync.get", buildJsonObject { put("name", name) })
            HostJson.decodeFromJsonElement<SyncDocument>(result).also {
                require(it.body != null || it.rev == 0L)
            }
        }
    }

    @Throws(Exception::class)
    suspend fun syncPut(name: String, body: String, baseRev: Long): SyncWrite
    {
        return decoding {
            require(body.encodeToByteArray().size <= 2 * 1024 * 1024) { "Sync document too large" }
            val result = rpc("sync.put", buildJsonObject {
                put("name", name)
                put("body", body)
                put("baseRev", baseRev)
            })
            HostJson.decodeFromJsonElement<SyncWrite>(result).also {
                require(it.ok != it.conflict && (it.ok || it.body != null || it.rev == 0L))
            }
        }
    }

    /** `sessions.list {projectId}` */
    @Throws(Exception::class)
    suspend fun sessions(projectId: String): List<SessionSummary>
    {
        return decoding {
            HostJson.decodeFromJsonElement(rpc("sessions.list", buildJsonObject { put("projectId", projectId) }))
        }
    }

    /** `chats.list {known}`: every project's newest chats. [known] maps the chats the phone has to their revisions. */
    @Throws(Exception::class)
    suspend fun chats(known: Map<String, Long>): ChatsAnswer
    {
        return decoding {
            HostJson.decodeFromJsonElement(rpc("chats.list", buildJsonObject {
                put("known", HostJson.encodeToJsonElement(known))
            }))
        }
    }

    /**
     * `phones.machines {have?}`: codes of the person's other machines, passed on by this one. [have] says which of the
     * machines it passed on are connected now, so it stops offering them.
     */
    internal suspend fun machineCodes(have: List<RelayPairing> = emptyList()): List<String>
    {
        return decoding {
            val answer = rpc("phones.machines", buildJsonObject {
                if (have.isNotEmpty()) {
                    putJsonArray("have") {
                        have.forEach {
                            addJsonObject {
                                put("room", it.room)
                                put("device", it.device)
                            }
                        }
                    }
                }
            })
            answer.jsonObject.required("links").jsonArray.map { it.jsonPrimitive.content }
        }
    }

    /**
     * `sessions.sync {sessionId, revision?}`. Omit `revision` to get a snapshot.
     * A "chunked" answer is read with `sessions.syncChunk` until `length` UTF-16 units are joined, then parsed
     * as the real answer. Never returns a chunked value.
     */
    @Throws(Exception::class)
    suspend fun sync(sessionId: String, revision: Long?): SessionSync
    {
        return decoding {
            var answer = rpc("sessions.sync", buildJsonObject {
                put("sessionId", sessionId)
                if (revision != null) {
                    put("revision", revision)
                }
            }).jsonObject
            if (answer.required("kind").jsonPrimitive.content == "chunked") {
                val transfer = answer.required("transfer").jsonPrimitive.content
                val length = answer.required("length").jsonPrimitive.int
                require(length >= 0) { "Invalid sync transfer length" }
                val joined = StringBuilder()
                while (joined.length < length) {
                    val piece = rpc("sessions.syncChunk", buildJsonObject {
                        put("sessionId", sessionId)
                        put("transfer", transfer)
                        put("offset", joined.length)
                    }).jsonObject.required("data").jsonPrimitive.content
                    require(piece.isNotEmpty() && piece.length <= length - joined.length) {
                        "Invalid sync transfer chunk"
                    }
                    joined.append(piece)
                }
                answer = HostJson.parseToJsonElement(joined.toString()).jsonObject
            }
            when (val kind = answer.required("kind").jsonPrimitive.content) {
                "unchanged" -> SessionSync.Unchanged(answer.required("revision").jsonPrimitive.long)
                "snapshot" -> SessionSync.Snapshot(decodeSession(answer.required("value"), snapshot = true))
                "delta" -> SessionSync.Delta(
                    base = answer.required("base").jsonPrimitive.long,
                    value = decodeSession(answer.required("value"), snapshot = false),
                    blockIds = HostJson.decodeFromJsonElement(answer.required("blockIds")),
                    blocks = HostJson.decodeFromJsonElement(answer.required("blocks")),
                )
                else -> throw SerializationException("Unknown session sync kind: $kind")
            }
        }
    }

    /**
     * `sessions.watch {known, listRevision?, bootId?, timeoutMs}`. Long-polls up to [timeoutMs].
     * Omitting listRevision answers at once with the current one.
     */
    @Throws(Exception::class)
    suspend fun watch(
        known: Map<String, Long>,
        listRevision: Long?,
        bootId: String?,
        timeoutMs: Long = SESSION_WATCH_MAX_MS,
    ): WatchResult
    {
        return decoding {
            HostJson.decodeFromJsonElement(rpc("sessions.watch", buildJsonObject {
                put("known", HostJson.encodeToJsonElement(known))
                if (listRevision != null) {
                    put("listRevision", listRevision)
                }
                if (bootId != null) {
                    put("bootId", bootId)
                }
                put("timeoutMs", timeoutMs)
            }))
        }
    }

    /**
     * `models.list {projectId?}`: each offered harness's models (and per-harness errors). On a real host this probes the
     * CLIs, so it can take seconds; callers show a cached catalog meanwhile.
     */
    @Throws(Exception::class)
    suspend fun models(projectId: String? = null): ModelCatalog
    {
        return decoding {
            HostJson.decodeFromJsonElement(rpc("models.list", buildJsonObject {
                if (projectId != null) {
                    put("projectId", projectId)
                }
            }))
        }
    }

    /**
     * `{type:"create", commandId, projectId, harness, model, modelSettings, runtimeMode}` from [pick]. The receipt's
     * sessionId is the new session. A retry with the same [commandId] is answered once.
     */
    @Throws(Exception::class)
    suspend fun create(projectId: String, pick: NewSessionPick, commandId: String = newCommandId()): CommandReceipt
    {
        return dispatch(buildJsonObject {
            put("type", "create")
            put("commandId", commandId)
            put("projectId", projectId)
            put("harness", pick.harness)
            put("model", pick.model)
            put("modelSettings", buildJsonObject {
                pick.modelSettings.forEach { (key, value) -> put(key, value) }
            })
            put("runtimeMode", pick.runtimeMode)
        })
    }

    /** `{type:"send", commandId, sessionId, text}` */
    @Throws(Exception::class)
    suspend fun send(sessionId: String, text: String, commandId: String = newCommandId()): CommandReceipt
    {
        return dispatch(buildJsonObject {
            put("type", "send")
            put("commandId", commandId)
            put("sessionId", sessionId)
            put("text", text)
        })
    }

    /** `{type:"cancel", commandId, sessionId, runId}`: stops the running turn. */
    @Throws(Exception::class)
    suspend fun cancel(sessionId: String, runId: String, commandId: String = newCommandId()): CommandReceipt
    {
        return dispatch(buildJsonObject {
            put("type", "cancel")
            put("commandId", commandId)
            put("sessionId", sessionId)
            put("runId", runId)
        })
    }

    /** `{type:"approve", commandId, sessionId, runId, requestId, decision:"allow"|"deny"}` */
    @Throws(Exception::class)
    suspend fun approve(
        sessionId: String,
        runId: String,
        requestId: Int,
        decision: Decision,
        commandId: String = newCommandId(),
    ): CommandReceipt
    {
        return dispatch(buildJsonObject {
            put("type", "approve")
            put("commandId", commandId)
            put("sessionId", sessionId)
            put("runId", runId)
            put("requestId", requestId)
            put("decision", HostJson.encodeToJsonElement(decision))
        })
    }

    /**
     * `{type:"answer", commandId, sessionId, runId, requestId, reply:{kind:"answered", answers, custom?}}`.
     * `answers` maps a question id to the chosen option ids; `custom` maps a question id to typed text.
     */
    @Throws(Exception::class)
    suspend fun answer(
        sessionId: String,
        runId: String,
        requestId: Int,
        answers: Map<String, List<String>>,
        custom: Map<String, String> = emptyMap(),
        commandId: String = newCommandId(),
    ): CommandReceipt
    {
        return answerCommand(sessionId, runId, requestId, commandId, buildJsonObject {
            put("kind", "answered")
            put("answers", HostJson.encodeToJsonElement(answers))
            put("custom", HostJson.encodeToJsonElement(custom))
        })
    }

    /** `{type:"answer", ..., reply:{kind:"skipped"}}` */
    @Throws(Exception::class)
    suspend fun skipQuestion(
        sessionId: String,
        runId: String,
        requestId: Int,
        commandId: String = newCommandId(),
    ): CommandReceipt
    {
        return answerCommand(sessionId, runId, requestId, commandId, buildJsonObject { put("kind", "skipped") })
    }

    /** Any other method, for the calls in Workspace.kt. */
    internal suspend fun <T> ask(method: String, answer: DeserializationStrategy<T>, params: JsonObject): T
    {
        return decoding { HostJson.decodeFromJsonElement(answer, rpc(method, params)) }
    }

    private suspend fun answerCommand(
        sessionId: String,
        runId: String,
        requestId: Int,
        commandId: String,
        reply: JsonObject,
    ): CommandReceipt
    {
        return dispatch(buildJsonObject {
            put("type", "answer")
            put("commandId", commandId)
            put("sessionId", sessionId)
            put("runId", runId)
            put("requestId", requestId)
            put("reply", reply)
        })
    }

    private suspend fun dispatch(command: JsonObject): CommandReceipt
    {
        return decoding { HostJson.decodeFromJsonElement(rpc("commands.dispatch", command)) }
    }

    private suspend fun describeHost(): HostDescriptor
    {
        val descriptor = HostJson.decodeFromJsonElement<HostDescriptor>(request(
            "environment.describe",
            buildJsonObject { put("supportedProviders", HostJson.encodeToJsonElement(PHONE_HARNESSES)) },
            null,
        ))
        environmentId = descriptor.environmentId
        return descriptor
    }

    private suspend fun rpc(method: String, params: JsonObject): JsonElement
    {
        val id = environmentId ?: descriptionMutex.withLock {
            environmentId ?: describeHost().environmentId
        }
        return request(method, params, id)
    }

    private suspend fun request(method: String, params: JsonObject, id: String?): JsonElement
    {
        val body = buildJsonObject {
            put("version", HOST_PROTOCOL_VERSION)
            if (id != null) {
                put("environmentId", id)
            }
            put("method", method)
            put("params", params)
        }
        val (status, text) = transport.post("${pairing.baseUrl.trimEnd('/')}/rpc", pairing.token, body.toString())
        if (status == 401) {
            val message = try {
                HostJson.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content
            } catch (_: IllegalArgumentException) {
                null
            }
            throw HostError.Unauthorized(message ?: "Device credential is invalid or revoked")
        }
        val envelope = HostJson.parseToJsonElement(text).jsonObject
        val error = envelope["error"]
        if (error != null && error != JsonNull) {
            throw HostError.Remote(error.jsonPrimitive.content, busy = status == 503)
        }
        if (status !in 200..299) {
            throw HostError.Remote("Host returned HTTP $status", busy = status == 503)
        }
        return envelope.required("result")
    }

    private fun decodeSession(element: JsonElement, snapshot: Boolean): HostSession
    {
        val value = element.jsonObject
        val session = value.required("session").jsonObject
        return HostJson.decodeFromJsonElement(buildJsonObject {
            value.filterKeys { it != "session" }.forEach { (key, item) -> put(key, item) }
            put("meta", JsonObject(session.filterKeys { it != "blocks" }))
            put("blocks", if (snapshot) session.required("blocks") else JsonArray(emptyList()))
        })
    }

    private fun JsonObject.required(key: String): JsonElement
    {
        return get(key) ?: throw SerializationException("Missing host response field: $key")
    }

    private suspend fun <T> decoding(block: suspend () -> T): T
    {
        return withContext(Dispatchers.IO) {
            try {
                block()
            } catch (error: CancellationException) {
                throw error
            } catch (error: HostError) {
                throw error
            } catch (error: IOException) {
                throw HostError.Network("Can't reach the host", error)
            } catch (error: SerializationException) {
                throw HostError.Network("Invalid response from the host", error)
            } catch (error: IllegalArgumentException) {
                throw HostError.Network("Invalid response from the host", error)
            }
        }
    }

    companion object
    {
        fun newCommandId(): String = Uuid.random().toString()
    }
}
