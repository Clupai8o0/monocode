package com.clupai.monocode.core

import java.util.UUID
import kotlin.io.encoding.Base64
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class HostClientTest
{
    private lateinit var server: MockWebServer
    private lateinit var client: HostClient

    @Before fun setUp()
    {
        server = MockWebServer()
        server.start()
        client = HostClient(Pairing(server.url("/").toString().trimEnd('/'), "token"))
    }

    @After fun tearDown()
    {
        server.shutdown()
    }

    private fun enqueue(value: String)
    {
        server.enqueue(MockResponse().setBody(result(value)))
    }

    @Test fun bothListsAcceptMissingOrPartlyInvalidLooks() = runBlocking {
        val hash = "ab".repeat(32)
        val rows = """[
            {"id":"a","cwd":"/a","name":"A","look":{"color":"#bbccdd","sprite":"f0123456789abcde","icon":"$hash"}},
            {"id":"b","cwd":"/b","name":"B","look":{"color":"#zzz","sprite":"0000000000000001","icon":"../bad"}},
            {"id":"c","cwd":"/c","name":"C","look":{"color":"#abc012","sprite":"FFFFFFFFFFFFFFFF","icon":42}},
            {"id":"d","cwd":"/d","name":"D","look":{"color":[],"sprite":1234567890123456,"icon":"$hash"}},
            {"id":"e","cwd":"/e","name":"E","look":false},
            {"id":"f","cwd":"/f","name":"F"}
        ]"""
        enqueue(DESCRIPTOR)
        enqueue(rows)
        enqueue("""{"bootId":"b","listRevision":1,"projects":$rows}""")
        val projects = client.projects()
        assertEquals(projects, client.chats(emptyMap()).projects)
        assertEquals(listOf(
            ProjectLook("#bbccdd", "f0123456789abcde", hash),
            ProjectLook(sprite = "0000000000000001"),
            ProjectLook(color = "#abc012"),
            ProjectLook(icon = hash),
            null,
            null,
        ), projects.map { it.look })
        assertEquals(projects, HostJson.decodeFromString<List<HostProject>>(HostJson.encodeToString(projects)))
    }

    @Test fun anIconHasToMatchTheRequestedHashAndFitInTheLimit() = runBlocking {
        val bytes = Base64.decode(TEST_PNG)
        val hash = sha256(bytes).toHexString()
        enqueue(DESCRIPTOR)
        enqueue("""{"data":"$TEST_PNG"}""")
        assertArrayEquals(bytes, client.projectIcon("node:mac:p", hash))
        server.takeRequest()
        val body = parseObject(server.takeRequest().body.readUtf8())
        assertEquals(JsonPrimitive("projects.icon"), body["method"])
        assertEquals(json("""{"projectId":"node:mac:p","icon":"$hash"}"""), body.params())
        enqueue("""{"data":null}""")
        assertNull(client.projectIcon("p", hash))
        enqueue("""{"data":"$TEST_PNG"}""")
        assertNull(client.projectIcon("p", "0".repeat(64)))
        val huge = bytes.copyOf(65_537)
        enqueue("""{"data":"${Base64.encode(huge)}"}""")
        assertNull(client.projectIcon("p", sha256(huge).toHexString()))
    }

    @Test fun requestsDescribeFirstAndCachesEnvironment() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue("""[{"id":"p","cwd":"/p","name":"Project"}]""")
        enqueue("[]")
        assertEquals("Project", client.projects().single().name)
        assertEquals(emptyList<SessionSummary>(), client.sessions("p"))

        val describe = server.takeRequest()
        assertEquals("POST", describe.method)
        assertEquals("/rpc", describe.path)
        assertEquals("Bearer token", describe.getHeader("Authorization"))
        assertNull(describe.getHeader("Origin"))
        assertTrue(describe.getHeader("Content-Type")!!.startsWith("application/json"))
        val body = parseObject(describe.body.readUtf8())
        assertEquals(JsonPrimitive(1), body["version"])
        assertEquals(JsonPrimitive("environment.describe"), body["method"])
        assertEquals(
            json("""{"supportedProviders":["claude","codex","cursor","grok","opencode","antigravity"]}"""),
            body["params"],
        )

        val projects = parseObject(server.takeRequest().body.readUtf8())
        assertEquals(json("""{"version":1,"environmentId":"env-1","method":"projects.list","params":{}}"""), projects)
        val sessions = parseObject(server.takeRequest().body.readUtf8())
        assertEquals(JsonPrimitive("env-1"), sessions["environmentId"])
        assertEquals(json("""{"projectId":"p"}"""), sessions.params())
    }

    @Test fun describeRefreshesTheEnvironmentAndConcurrentCallsShareDiscovery() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue("[]")
        enqueue("[]")
        val first = async { client.projects() }
        val second = async { client.projects() }
        first.await()
        second.await()
        assertEquals(3, server.requestCount)
        repeat(3) { server.takeRequest() }
        enqueue(DESCRIPTOR.replace("env-1", "env-2"))
        enqueue("[]")
        client.describe()
        client.projects()
        server.takeRequest()
        assertEquals(JsonPrimitive("env-2"), parseObject(server.takeRequest().body.readUtf8())["environmentId"])
    }

    @Test fun mapsUnauthorizedRemoteAndNetworkFailures() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Device credential is invalid or revoked"}"""))
        val unauthorized = assertThrowsSuspend<HostError.Unauthorized> { client.describe() }
        assertEquals("Device credential is invalid or revoked", unauthorized.message)
        for (status in listOf(200, 400, 500)) {
            server.enqueue(MockResponse().setResponseCode(status).setBody("""{"error":"host says no"}"""))
            assertEquals("host says no", assertThrowsSuspend<HostError.Remote> { client.describe() }.message)
        }
        server.enqueue(MockResponse().setBody("not json"))
        assertThrowsSuspend<HostError.Network> { client.describe() }
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        val noRetry = HostClient(client.pairing, HostClient.defaultHttp().newBuilder().retryOnConnectionFailure(false).build())
        assertThrowsSuspend<HostError.Network> { noRetry.describe() }
        Unit
    }

    @Test fun missingMachineLinksAreAnInvalidHostResponse() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue("{}")
        val error = assertThrowsSuspend<HostError.Network> { client.machineCodes() }
        assertEquals("Invalid response from the host", error.message)
    }

    @Test fun snapshotSeparatesNestedBlocksAndMetadata() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue(snapshot())
        val value = (client.sync("s", null) as SessionSync.Snapshot).value
        assertEquals("s", value.meta.id)
        assertEquals("Chat", value.meta.title)
        assertEquals(ContextUsage(170), value.meta.context)
        assertTrue(value.meta.busy)
        assertEquals(listOf(Block("a", "user", "hello")), value.blocks)
        assertEquals("p", value.projectId)
        server.takeRequest()
        assertEquals(json("""{"sessionId":"s"}"""), parseObject(server.takeRequest().body.readUtf8()).params())
        enqueue(delta())
        val change = client.sync("s", 1) as SessionSync.Delta
        assertTrue(change.value.blocks.isEmpty())
        assertEquals("Updated", change.value.meta.title)
        assertEquals(listOf("a", "b"), change.blockIds)
        assertEquals(json("""{"sessionId":"s","revision":1}"""), parseObject(server.takeRequest().body.readUtf8()).params())
        enqueue("""{"kind":"unchanged","revision":2}""")
        assertEquals(SessionSync.Unchanged(2), client.sync("s", 2))
    }

    @Test fun chunkedSyncJoinsUtf16PiecesAndUsesTheirOffsets() = runBlocking {
        val full = snapshot(text = "hello 😀 world")
        val split = full.indexOf("😀") + 2
        val pieces = listOf(full.substring(0, split), full.substring(split, split + 4), full.substring(split + 4))
        enqueue(DESCRIPTOR)
        enqueue("""{"kind":"chunked","transfer":"t1","length":${full.length}}""")
        pieces.forEach { enqueue(chunk(it)) }
        val value = (client.sync("s", null) as SessionSync.Snapshot).value
        assertEquals("hello 😀 world", value.blocks.single().text)
        repeat(2) { server.takeRequest() }
        var offset = 0
        for (piece in pieces) {
            val request = parseObject(server.takeRequest().body.readUtf8())
            assertEquals(JsonPrimitive("sessions.syncChunk"), request["method"])
            assertEquals(json("""{"sessionId":"s","transfer":"t1","offset":$offset}"""), request.params())
            offset += piece.length
        }
    }

    @Test fun rejectsChunksThatCannotMakeProgressOrExceedLength() = runBlocking {
        enqueue(DESCRIPTOR)
        for (piece in listOf("", "too long")) {
            enqueue("""{"kind":"chunked","transfer":"t1","length":1}""")
            enqueue(chunk(piece))
            assertThrowsSuspend<HostError.Network> { client.sync("s", null) }
        }
    }

    @Test fun watchAndAllCommandsUseTheWireContract() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue(watchResult())
        client.watch(mapOf("s" to 6), 3, "boot-1", 1234)
        server.takeRequest()
        val watch = parseObject(server.takeRequest().body.readUtf8())
        assertEquals(json("""{"known":{"s":6},"listRevision":3,"bootId":"boot-1","timeoutMs":1234}"""), watch.params())
        enqueue(watchResult())
        client.watch(emptyMap(), null, null)
        assertEquals(json("""{"known":{},"timeoutMs":25000}"""), parseObject(server.takeRequest().body.readUtf8()).params())

        val commands = listOf(
            """{"type":"send","commandId":"c","sessionId":"s","text":"hello"}""",
            """{"type":"cancel","commandId":"c","sessionId":"s","runId":"r"}""",
            """{"type":"approve","commandId":"c","sessionId":"s","runId":"r","requestId":1,"decision":"allow"}""",
            """{"type":"approve","commandId":"c","sessionId":"s","runId":"r","requestId":1,"decision":"deny"}""",
            """{"type":"answer","commandId":"c","sessionId":"s","runId":"r","requestId":1,"reply":{"kind":"answered","answers":{"q":["Red"]},"custom":{"q2":"typed"}}}""",
            """{"type":"answer","commandId":"c","sessionId":"s","runId":"r","requestId":1,"reply":{"kind":"skipped"}}""",
        )
        commands.forEach { enqueue("""{"commandId":"c","sessionId":"s","revision":2}""") }
        assertEquals(CommandReceipt("c", "s", 2), client.send("s", "hello", "c"))
        client.cancel("s", "r", "c")
        client.approve("s", "r", 1, Decision.Allow, "c")
        client.approve("s", "r", 1, Decision.Deny, "c")
        client.answer("s", "r", 1, mapOf("q" to listOf("Red")), mapOf("q2" to "typed"), "c")
        client.skipQuestion("s", "r", 1, "c")
        for (command in commands) {
            val request = parseObject(server.takeRequest().body.readUtf8())
            assertEquals(JsonPrimitive("commands.dispatch"), request["method"])
            assertEquals(json(command), request["params"])
        }
        assertNotEquals(HostClient.newCommandId(), HostClient.newCommandId())
        UUID.fromString(HostClient.newCommandId())
        assertTrue(HostClient.defaultHttp().readTimeoutMillis >= SESSION_WATCH_MAX_MS + 15_000)
    }

    @Test fun modelsListDecodesTheLiveCatalogAndOmitsNullProject() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue(MODEL_CATALOG)
        val catalog = client.models()
        val codex = catalog.models.getValue("codex").single()
        assertEquals("codex:fake-codex", codex.id)
        assertEquals("codex", codex.harness)
        assertEquals("Fake Codex", codex.name)
        assertEquals("fake-codex", codex.nativeId)
        assertEquals(ModelSetting(
            "reasoningEffort", "Reasoning", "select", "medium",
            listOf(SettingChoice("low", "Low"), SettingChoice("medium", "Medium"), SettingChoice("high", "High")),
        ), codex.settings.single())
        val claudeEffort = catalog.models.getValue("claude").single().settings.single()
        assertEquals("effort", claudeEffort.id)
        assertEquals("high", claudeEffort.value)
        assertEquals(listOf("low", "medium", "high", "xhigh", "max"), claudeEffort.options.map { it.value })
        assertEquals(HostModel("grok:grok-4.7", "grok", "Grok 4.7", contextWindow = 200_000), catalog.models.getValue("grok").single())
        assertEquals("cursor-agent not found", catalog.errors["cursor"])
        server.takeRequest()
        assertEquals(
            json("""{"version":1,"environmentId":"env-1","method":"models.list","params":{}}"""),
            parseObject(server.takeRequest().body.readUtf8()),
        )

        enqueue(MODEL_CATALOG)
        assertEquals(catalog, client.models("p1"))
        assertEquals(
            json("""{"version":1,"environmentId":"env-1","method":"models.list","params":{"projectId":"p1"}}"""),
            parseObject(server.takeRequest().body.readUtf8()),
        )
        assertEquals(3, server.requestCount)
    }

    @Test fun modelsListDecodesToggleSettingsAndWrapsInvalidCatalogs() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue("""{"models":{"codex":[{"id":"codex:fast","harness":"codex","settings":[{"id":"fast","label":"Fast","kind":"toggle","value":"false","options":[{"value":"true","label":"On"},{"value":"false","label":"Off"}]}]}]}}""")
        assertEquals(ModelSetting(
            "fast", "Fast", "toggle", "false", listOf(SettingChoice("true", "On"), SettingChoice("false", "Off")),
        ), client.models().models.getValue("codex").single().settings.single())
        enqueue("""{"models":[]}""")
        assertThrowsSuspend<HostError.Network> { client.models() }
        Unit
    }

    @Test fun createDispatchesTheExactPickAndDecodesTheLiveReceipt() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue("""{"commandId":"c-test-1","sessionId":"72200d18-413d-488e-b3b5-1eca6bfa8d75","revision":1}""")
        val pick = NewSessionPick(
            harness = "codex",
            model = "codex:fake-codex",
            modelSettings = mapOf("reasoningEffort" to "low", "fast" to "false"),
            runtimeMode = "auto-accept-edits",
        )
        val receipt = client.create("p", pick, "c-test-1")
        assertEquals(CommandReceipt("c-test-1", "72200d18-413d-488e-b3b5-1eca6bfa8d75", 1), receipt)
        server.takeRequest()
        val create = parseObject(server.takeRequest().body.readUtf8())
        assertEquals(
            json("""{"version":1,"environmentId":"env-1","method":"commands.dispatch","params":{"type":"create","commandId":"c-test-1","projectId":"p","harness":"codex","model":"codex:fake-codex","modelSettings":{"reasoningEffort":"low","fast":"false"},"runtimeMode":"auto-accept-edits"}}"""),
            create,
        )
    }

    @Test fun createIncludesEmptySettingsAndGeneratesACommandId() = runBlocking {
        enqueue(DESCRIPTOR)
        enqueue("""{"commandId":"receipt","sessionId":"s","revision":1}""")
        client.create("p", NewSessionPick("grok", "grok:grok-4.7"))
        server.takeRequest()
        val params = parseObject(server.takeRequest().body.readUtf8()).params()
        UUID.fromString((params.getValue("commandId") as JsonPrimitive).content)
        assertEquals(json("{}"), params["modelSettings"])
        assertEquals(JsonPrimitive("supervised"), params["runtimeMode"])
    }

    @Test fun describeAdvertisesEveryPhoneHarnessWithoutAnEnvironmentId() = runBlocking {
        enqueue(DESCRIPTOR)
        assertEquals("env-1", client.describe().environmentId)
        assertEquals(
            json("""{"version":1,"method":"environment.describe","params":{"supportedProviders":["claude","codex","cursor","grok","opencode","antigravity"]}}"""),
            parseObject(server.takeRequest().body.readUtf8()),
        )
    }
}

internal suspend inline fun <reified T : Throwable> assertThrowsSuspend(block: suspend () -> Unit): T
{
    try {
        block()
    } catch (error: Throwable) {
        if (error is T) {
            return error
        }
        throw AssertionError("Expected ${T::class.java.simpleName}, got $error", error)
    }
    throw AssertionError("Expected ${T::class.java.simpleName}")
}
