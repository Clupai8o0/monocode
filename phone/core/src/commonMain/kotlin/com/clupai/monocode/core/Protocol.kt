@file:OptIn(kotlin.experimental.ExperimentalObjCName::class)

package com.clupai.monocode.core

import com.clupai.monocode.core.relay.RelayPairing
import kotlin.native.ObjCName
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The host's `POST /rpc` protocol, as the phone sees it.
 *
 * Source of truth: `src/features/connections/model/protocol.ts` and `host/server.ts`.
 * Every request is `{version, environmentId, method, params}` with `Authorization: Bearer <43-char token>`;
 * every answer is `{result}` or `{error}`. Only the fields the phone reads are modelled; unknown fields are ignored.
 */
const val HOST_PROTOCOL_VERSION = 1

/** Longest a `sessions.watch` call may wait on the host (`SESSION_WATCH_MAX_MS`). */
const val SESSION_WATCH_MAX_MS = 25_000L

val HostJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = false
    coerceInputValues = true
}

@Serializable
data class HostBoot(val bootId: String, val startedAt: Long = 0)

@Serializable
data class HostDescriptor(
    val protocolVersion: Int,
    val environmentId: String,
    val name: String,
    val providers: List<String> = emptyList(),
    val capabilities: List<String> = emptyList(),
    val platform: String? = null,
    val boot: HostBoot? = null,
)

@Serializable
data class ProjectMachine(
    val id: String,
    val name: String,
    val online: Boolean = true,
    val lastSeenAt: Long = 0,
)

@Serializable
data class HostProject(
    val id: String,
    val cwd: String,
    val name: String,
    /** Hosts predating the hub omit this for their own projects. */
    val machine: ProjectMachine? = null,
    @Serializable(with = LookSerializer::class)
    val look: ProjectLook? = null,
)

@Serializable
data class ProjectLook(val color: String? = null, val sprite: String? = null, val icon: String? = null)

/** A broken decoration must never cost the phone its project list, including on a cache read. */
private object LookSerializer : KSerializer<ProjectLook?>
{
    private val normal = ProjectLook.serializer().nullable
    override val descriptor = normal.descriptor
    private val color = Regex("#[0-9a-fA-F]{6}")
    private val sprite = Regex("[0-9a-f]{16}")
    private val icon = Regex("[0-9a-f]{64}")

    override fun deserialize(decoder: Decoder): ProjectLook?
    {
        val fields = (decoder as JsonDecoder).decodeJsonElement() as? JsonObject ?: return null
        fun part(key: String, pattern: Regex): String? =
            (fields[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(pattern::matches)
        val look = ProjectLook(part("color", color), part("sprite", sprite), part("icon", icon))
        return look.takeUnless { it.color == null && it.sprite == null && it.icon == null }
    }

    override fun serialize(encoder: Encoder, value: ProjectLook?) = normal.serialize(encoder, value)
}

@Serializable
data class SyncDocument(val rev: Long, val body: String?)

@Serializable
data class SyncWrite(val ok: Boolean, val rev: Long, val conflict: Boolean = false, val body: String? = null)

/** One row of `sessions.list`. */
@Serializable
data class SessionSummary(
    val id: String,
    val projectId: String,
    val title: String = "",
    val harness: String = "",
    val model: String? = null,
    /** "idle" | "running" | "interrupted" */
    val status: String = "idle",
    val revision: Long = 0,
    val runId: String? = null,
    val updatedAt: Long = 0,
    val createdAt: Long? = null,
    val archived: Boolean = false,
    val pinned: Boolean = false,
    /** An approval or question is waiting on the user. */
    val needsInput: Boolean = false,
    val branch: String? = null,
    val repo: String? = null,
    val draft: Boolean = false,
    val runtimeMode: String? = null,
)

/** What waits for an answer in a chat, small enough to give it from the list. */
@Serializable
data class ChatRequest(
    /** "approval" | "question" */
    val kind: String,
    val runId: String,
    val requestId: Int,
    val title: String = "",
    val detail: String? = null,
    /** The card doesn't show all of it, so Allow has to wait until the chat is open. */
    val cut: Boolean = false,
    /** Null when it has to be answered in the chat. */
    val question: Question? = null,
    /** How many approvals wait, or how many questions the prompt asks. */
    val count: Int = 1,
)

/** One row of `chats.list`. */
@Serializable
data class ChatRow(
    val id: String,
    val projectId: String,
    val title: String = "",
    val harness: String = "",
    val model: String? = null,
    /** "idle" | "running" | "interrupted" */
    val status: String = "idle",
    val revision: Long = 0,
    val runId: String? = null,
    val updatedAt: Long = 0,
    val pinned: Boolean = false,
    val needsInput: Boolean = false,
    val draft: Boolean = false,
    val runtimeMode: String? = null,
    /** What the agent is doing now, or the start of what it said last. */
    val line: String = "",
    val request: ChatRequest? = null,
) {
    val running: Boolean get() = status == "running"
}

/** Answer to `chats.list {known?}`. [chats] leaves out the ones whose revision the phone already had. */
@Serializable
data class ChatsAnswer(
    val bootId: String,
    val listRevision: Long,
    val projects: List<HostProject> = emptyList(),
    /** Every chat, in order: those that need the person first, then the newest. */
    val ids: List<String> = emptyList(),
    val chats: List<ChatRow> = emptyList(),
    /** The machine has codes of other machines for this phone: [HostClient.machineCodes]. */
    val offers: Boolean = false,
    /** What this phone may do there: [PhoneRight]. Empty from a machine that is too old to say. */
    val rights: Set<String> = emptySet(),
)

@Serializable
data class ToolInfo(
    val callId: String? = null,
    val title: String? = null,
    val kind: String? = null,
    /** "pending" | "in_progress" | "completed" | "failed" ... */
    val status: String? = null,
    val detail: String? = null,
)

@Serializable
data class Approval(
    val requestId: Int,
    /** null while waiting; "allow" | "deny" | "cancelled" once decided. */
    val decided: String? = null,
)

/**
 * One chat block. Roles: user, assistant, image, reasoning, tool, approval, tasks, plan, system, handoff.
 * A tool block with `approval` and no `approval.decided` is waiting for Allow or Deny.
 */
@Serializable
data class Block(
    val id: String,
    val role: String,
    val text: String = "",
    val streaming: Boolean = false,
    val startedAt: Long? = null,
    val durationMs: Long? = null,
    val tool: ToolInfo? = null,
    val approval: Approval? = null,
    /** "error" | "interrupt" for system rows the reader must not miss. */
    val notice: String? = null,
    /** Written by the app on the user's behalf; hidden from the transcript. */
    val internal: Boolean = false,
    /** Saved but not sent yet. */
    val draft: Boolean = false,
)

@Serializable
data class QuestionOption(val id: String, val label: String, @ObjCName("detail") val description: String? = null)

@Serializable
data class Question(
    val id: String,
    val header: String? = null,
    val prompt: String,
    val multiSelect: Boolean = false,
    val allowCustom: Boolean = false,
    val options: List<QuestionOption> = emptyList(),
)

@Serializable
data class QuestionPrompt(
    val requestId: Int,
    val title: String? = null,
    val questions: List<Question> = emptyList(),
)

@Serializable
data class ContextUsage(val used: Long = 0, val window: Long? = null)

/** `HostSession.session`, without blocks (blocks travel separately in deltas). */
@Serializable
data class SessionMeta(
    val id: String,
    val title: String = "",
    val harness: String = "",
    val model: String = "",
    val runtimeMode: String = "supervised",
    val modelSettings: Map<String, String> = emptyMap(),
    val busy: Boolean = false,
    val pendingQuestion: QuestionPrompt? = null,
    val context: ContextUsage? = null,
    /** The project's folder, or for a chat that a machine runs by itself also a copy of it. */
    val cwd: String = "",
    val worktreeCwd: String? = null,
    val worktreeRemoved: Boolean = false,
)
{
    /** Where this chat works. Null when that isn't known, or when its copy of [project]'s folder is gone. */
    fun folder(project: HostProject): ChatFolder?
    {
        val path = worktreeCwd ?: cwd
        return when {
            worktreeRemoved || !path.startsWith('/') -> null
            path == project.cwd -> ChatFolder(null)
            else -> ChatFolder(path)
        }
    }
}

/** [cwd] is a chat's own copy of the project, or null when it works in the project's folder itself. */
data class ChatFolder(val cwd: String?)

@Serializable
data class SessionMove(
    val machine: String,
    val machineId: String = "",
    val sessionId: String = "",
    val branch: String? = null,
    val at: Long = 0,
)

/** A full session as the phone holds it: metadata plus every block, in order. */
@Serializable
data class HostSession(
    val meta: SessionMeta,
    val blocks: List<Block>,
    val projectId: String,
    val revision: Long,
    val runId: String? = null,
    /** "idle" | "running" | "interrupted" */
    val status: String,
    val updatedAt: Long,
    val archived: Boolean = false,
    val movedTo: SessionMove? = null,
)

/**
 * Answer to `sessions.sync {sessionId, revision?}`.
 * Wire shapes (see `SessionSync` in protocol.ts):
 *  - `{kind:"unchanged", revision}`
 *  - `{kind:"snapshot", value: HostSession}` where `value.session` holds `blocks`
 *  - `{kind:"delta", base, value: HostSession-without-blocks, blockIds, blocks}`
 *  - `{kind:"chunked", transfer, length}`: the JSON of one of the above, read in pieces with
 *    `sessions.syncChunk {sessionId, transfer, offset}` -> `{data}`; `length` and `offset` count UTF-16 units.
 * `HostClient.sync` resolves "chunked" itself, so callers only ever see the first three.
 */
sealed interface SessionSync {
    data class Unchanged(val revision: Long) : SessionSync
    data class Snapshot(val value: HostSession) : SessionSync
    data class Delta(
        val base: Long,
        /** The new session state; its `blocks` is empty and must be rebuilt from `blockIds`. */
        val value: HostSession,
        val blockIds: List<String>,
        val blocks: List<Block>,
    ) : SessionSync
}

class SyncBaseMismatch(message: String) : IllegalStateException(message)

@Serializable
data class WatchChange(val id: String, val revision: Long)

/** Answer to `sessions.watch`. `revision = -1` in `changed` means the session was deleted. */
@Serializable
data class WatchResult(
    val bootId: String,
    val listRevision: Long,
    val changed: List<WatchChange> = emptyList(),
    val timedOut: Boolean = false,
)

@Serializable
data class CommandReceipt(val commandId: String, val sessionId: String, val revision: Long)

/** What a failed call means for the UI. */
sealed class HostError(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /** 401: the token was revoked or is wrong. The phone must pair again. */
    class Unauthorized(message: String) : HostError(message)

    /**
     * The host answered `{error}`, e.g. "Host identity changed; reconnect this machine explicitly". [busy]: it had no
     * room for the question or the answer, and the next try may work.
     */
    class Remote(message: String, val busy: Boolean = false) : HostError(message)

    /** No answer: offline, timeout, TLS, DNS. Safe to retry. */
    class Network(message: String, cause: Throwable? = null) : HostError(message, cause)

    /** What was asked for may have been done all the same. */
    internal val unsure: Boolean get() = this is Network || this is Remote && busy
}

/** Where the phone reaches a host and the credential it uses. */
@Serializable
data class Pairing(
    /** e.g. "http://127.0.0.1:3790" (adb reverse) or "https://vivobook.tail1234.ts.net". No trailing slash. */
    val baseUrl: String,
    val token: String,
    val name: String = "",
    /** Set for a machine reached through a relay: then [baseUrl] is the relay's address and [token] is empty. */
    val relay: RelayPairing? = null,
) {
    companion object {
        val TOKEN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}

@Serializable
enum class Decision {
    @SerialName("allow") Allow,
    @SerialName("deny") Deny,
}

/** One choice of a [ModelSetting], e.g. `{value:"high", label:"High"}`. */
@Serializable
data class SettingChoice(val value: String, val label: String = value)

/** A per-model setting from `models.list`, e.g. reasoning effort. [kind] is "select" or "toggle"; [value] is the default. */
@Serializable
data class ModelSetting(
    val id: String,
    val label: String = id,
    val kind: String = "select",
    val value: String = "",
    val options: List<SettingChoice> = emptyList(),
    @ObjCName("detail") val description: String? = null,
)

/** The upstream provider inside a multi-provider harness such as OpenCode. */
@Serializable
data class ModelProvider(val id: String, val name: String = id)

/** One model a harness can start, e.g. `{id:"claude:opus-5-5", harness:"claude", name:"Opus 5.5"}`. */
@Serializable
data class HostModel(
    val id: String,
    val harness: String,
    val name: String = id,
    val nativeId: String? = null,
    val provider: ModelProvider? = null,
    val settings: List<ModelSetting> = emptyList(),
    val contextWindow: Long? = null,
)

/** `models.list` answer: harness id -> its models, and harness id -> why its list failed. */
@Serializable
data class ModelCatalog(
    val models: Map<String, List<HostModel>> = emptyMap(),
    val errors: Map<String, String> = emptyMap(),
)
