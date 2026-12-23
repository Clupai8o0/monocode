package com.clupai.monocode.core

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class MacSessionTest
{
    @Test fun decodesIdleMacSummaryAndSnapshotWithOrWithoutRunId() = runBlocking {
        // Written by the Mac builder in phoneHub.test.ts. Exercise the real sessions.sync decoder.
        val entry = parseObject(javaClass.getResource("/mac-idle-session.json")!!.readText())
        val content = entry.getValue("content").jsonObject
        val replies = listOf(
            DESCRIPTOR,
            "[${entry.getValue("summary")}]",
            """{"kind":"snapshot","value":$content}""",
            """{"kind":"snapshot","value":${JsonObject(content - "runId")}}""",
        ).iterator()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK").body(result(replies.next()).toResponseBody()).build()
        }.build()
        val client = HostClient(Pairing("https://hub.invalid", "token"), http)
        val row = client.sessions("%2Fwork%2Fexample").single()
        assertEquals("idle", row.status)
        assertNull(row.runId)
        assertFalse(row.needsInput)
        val snapshot = client.sync(row.id, null) as SessionSync.Snapshot
        val value = snapshot.value
        assertEquals(row.id, value.meta.id)
        assertEquals(row.projectId, value.projectId)
        assertEquals(row.revision, value.revision)
        assertEquals("idle", value.status)
        assertNull(value.runId)
        assertEquals(listOf("user", "approval", "assistant"), value.blocks.map { it.role })
        assertEquals(Approval(7, "allow"), value.blocks[1].approval)
        assertEquals(snapshot, client.sync(row.id, null))
    }

    @Test fun idleSessionDefaultsToNoRunEvenWhenTheDecoderRequiresExplicitNulls()
    {
        val idle = session().copy(status = "idle", runId = null)
        assertEquals(idle, Json.decodeFromString<HostSession>(HostJson.encodeToString(idle)))
    }
}
