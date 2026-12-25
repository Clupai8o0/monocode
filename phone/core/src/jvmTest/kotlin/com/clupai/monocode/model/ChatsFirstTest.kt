package com.clupai.monocode.model

import com.clupai.monocode.core.ChatRequest
import com.clupai.monocode.core.ChatRow
import com.clupai.monocode.core.ChatsAnswer
import com.clupai.monocode.core.DESCRIPTOR
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.params
import com.clupai.monocode.core.parseObject
import com.clupai.monocode.core.result
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class ChatsFirstTest
{
    @get:Rule val folder = TemporaryFolder()

    private val main = StandardTestDispatcher()
    private val store = Store()
    private val token = "a".repeat(43)

    private class Store : PhoneStore
    {
        private val saved = mutableMapOf<String, String>()

        override fun get(key: String) = saved[key]

        override fun put(values: Map<String, String?>)
        {
            for ((key, value) in values) {
                if (value == null) {
                    saved.remove(key)
                } else {
                    saved[key] = value
                }
            }
        }

        override fun clear() = saved.clear()
    }

    private class Machine(val name: String) : AutoCloseable
    {
        @Volatile var rows = emptyList<ChatRow>()
        @Volatile var revision = 1L
        @Volatile var down = false
        @Volatile var refuse = false
        val asked = CopyOnWriteArrayList<Pair<String, JsonObject>>()
        val server = MockWebServer()
        val url: String get() = server.url("/").toString().trimEnd('/')
        val project = "p-$name"

        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse
                {
                    val body = parseObject(request.body.readUtf8())
                    val method = body.getValue("method").jsonPrimitive.content
                    val params = body.params()
                    asked.add(method to params)
                    if (down) {
                        return MockResponse().setBody("not json")
                    }
                    val answer = when (method) {
                        "environment.describe" ->
                            result(DESCRIPTOR.replace("Mac.local", name).replace("env-1", "env-$name"))
                        "chats.list" -> result(HostJson.encodeToString(ChatsAnswer(
                            "boot-1", revision, listOf(HostProject(project, "/$name", "$name project")),
                            rows.map { it.id }, rows,
                        )))
                        // A short watch times out; a long one is held until the phone gives it up.
                        "sessions.watch" -> {
                            if (params["timeoutMs"]?.jsonPrimitive?.content != "2000") {
                                return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                            }
                            result("""{"bootId":"boot-1","listRevision":$revision,"timedOut":true}""")
                        }
                        "commands.dispatch" -> if (refuse) {
                            """{"error":"not waiting"}"""
                        } else {
                            result("""{"commandId":"c","sessionId":"s","revision":2}""")
                        }
                        else -> """{"error":"not here"}"""
                    }
                    return MockResponse().setBody(answer)
                }
            }
        }

        fun row(
            id: String,
            updatedAt: Long,
            status: String = "idle",
            request: ChatRequest? = null,
        ) = ChatRow(id, project, "Chat $id", status = status, revision = 1, updatedAt = updatedAt,
            needsInput = request != null, request = request)

        fun commands() = asked.filter { it.first == "commands.dispatch" }.map { it.second }

        fun count(method: String) = asked.count { it.first == method }

        override fun close() = server.close()
    }

    private val ask = ChatRequest("approval", "run-1", 7, "Run it?")

    private suspend fun awaitIo(ready: () -> Boolean)
    {
        withTimeout(5_000) {
            while (true) {
                main.scheduler.runCurrent()
                if (ready()) {
                    return@withTimeout
                }
                delay(5)
            }
        }
    }

    private suspend fun pauseAndWait(phone: RealPhoneModel)
    {
        var paused = false
        phone.pause { paused = true }
        awaitIo { paused }
        // Requests given up above finish on their own threads and need the main dispatcher once more.
        repeat(40) {
            main.scheduler.runCurrent()
            delay(5)
        }
    }

    private fun model() = RealPhoneModel(store, folder.root.path, "Phone", chatsFirst = true)

    private fun all(feed: Feed) = feed.needsYou + feed.working + feed.earlier

    private fun chat(phone: RealPhoneModel, id: String) = all(phone.feed.value).firstOrNull { it.row.id == id }

    /** anvil: a1 waiting, a2 working, a3 idle. birch: b1 working, b2 idle. birch is on screen. */
    private fun withTwo(check: suspend (RealPhoneModel, Machine, Machine) -> Unit) = runBlocking {
        Dispatchers.setMain(main)
        try {
            Machine("anvil").use { first ->
                Machine("birch").use { second ->
                    first.rows = listOf(
                        first.row("a1", 10, request = ask),
                        first.row("a2", 30, "running"),
                        first.row("a3", 20),
                    )
                    second.rows = listOf(second.row("b1", 40, "running"), second.row("b2", 50))
                    val phone = model()
                    phone.resume()
                    var chats = 0
                    for (machine in listOf(first, second)) {
                        chats += machine.rows.size
                        phone.pair(machine.url, token, "Phone")
                        awaitIo { !phone.pairingBusy.value && all(phone.feed.value).size == chats }
                    }
                    check(phone, first, second)
                    pauseAndWait(phone)
                }
            }
        } finally {
            Dispatchers.resetMain()
        }
    }

    private fun ids(chats: List<FeedChat>) = chats.map { it.row.id }

    @Test fun bothMachinesShareOneFeedAndOneBeingDownLeavesTheOther() = withTwo { phone, first, _ ->
        val feed = phone.feed.value
        assertEquals(listOf("a1"), ids(feed.needsYou))
        assertEquals(setOf("a2", "b1"), ids(feed.working).toSet())
        assertEquals(listOf("b2", "a3"), ids(feed.earlier))
        first.down = true
        phone.refresh()
        awaitIo { chat(phone, "a1")?.offline == true }
        assertEquals(5, all(phone.feed.value).size)
        assertEquals(
            mapOf("a1" to true, "a2" to true, "a3" to true, "b1" to false, "b2" to false),
            all(phone.feed.value).associate { it.row.id to it.offline },
        )
        assertEquals(1, phone.feed.value.machines.count { it.link is Link.Offline })
    }

    @Test fun workingChatsKeepTheirPlaceAndANewOneGoesFirst() = withTwo { phone, first, second ->
        val before = ids(phone.feed.value.working)
        // The one that is last now becomes the newest.
        val (host, id) = if (before.last() == "a2") first to "a2" else second to "b1"
        host.rows = host.rows.map { if (it.id == id) it.copy(updatedAt = 1_000) else it }
        phone.refresh()
        awaitIo { chat(phone, id)?.row?.updatedAt == 1_000L }
        assertEquals(before, ids(phone.feed.value.working))
        first.rows += first.row("a4", 1, "running")
        phone.refresh()
        awaitIo { chat(phone, "a4") != null }
        assertEquals(listOf("a4") + before, ids(phone.feed.value.working))
    }

    @Test fun anApprovalGoesToItsOwnMachineOnceAndCountsUntilTheChatStopsAsking() = withTwo { phone, first, second ->
        val card = chat(phone, "a1")!!
        phone.approve(card, Decision.entries.first())
        assertTrue(chat(phone, "a1")!!.answering)
        phone.approve(card, Decision.entries.first())
        val lists = first.count("chats.list")
        awaitIo { first.commands().size == 1 && first.count("chats.list") > lists }
        // Still asking: the answer is on its way.
        assertTrue(chat(phone, "a1")!!.answering)
        phone.approve(chat(phone, "a1")!!, Decision.entries.first())
        val command = first.commands().single()
        assertEquals("approve", command.getValue("type").jsonPrimitive.content)
        assertEquals("a1", command.getValue("sessionId").jsonPrimitive.content)
        assertEquals("run-1", command.getValue("runId").jsonPrimitive.content)
        assertEquals("7", command.getValue("requestId").jsonPrimitive.content)
        first.rows = first.rows.map { if (it.id == "a1") it.copy(request = null, needsInput = false) else it }
        phone.refresh()
        awaitIo { phone.feed.value.needsYou.isEmpty() }
        assertFalse(chat(phone, "a1")!!.answering)
        assertEquals(1, first.commands().size)
        assertTrue(second.commands().isEmpty())
    }

    @Test fun aRefusedAnswerCanBeGivenAgain() = withTwo { phone, first, _ ->
        first.refuse = true
        phone.approve(chat(phone, "a1")!!, Decision.entries.first())
        awaitIo { phone.notice.value != null }
        assertEquals("Couldn't answer the approval: not waiting", phone.notice.value)
        assertFalse(chat(phone, "a1")!!.answering)
    }

    @Test fun openingAnotherMachinesChatPutsItOnScreenWithoutPassingProjects() = withTwo { phone, _, _ ->
        val seen = CopyOnWriteArrayList<Screen>()
        val watching = kotlinx.coroutines.CoroutineScope(Dispatchers.Unconfined)
        watching.launch(start = CoroutineStart.UNDISPATCHED) { phone.screen.collect { seen.add(it) } }
        phone.openChat(chat(phone, "a3")!!)
        main.scheduler.runCurrent()
        assertEquals("anvil", phone.machines.value.single { it.current }.name)
        assertEquals(Screen.Chat("p-anvil", "a3", "Chat a3"), phone.screen.value)
        assertTrue(phone.back())
        assertEquals(Screen.Chats, phone.screen.value)
        assertFalse(Screen.Projects in seen)
        watching.cancel()
    }

    @Test fun backFromAChatOpenedInAProjectGoesToItsListThenProjects() = withTwo { phone, _, _ ->
        phone.openTab(Screen.Projects)
        assertEquals(Screen.Projects, phone.screen.value)
        val project = phone.feed.value.projects.single { it.project.id == "p-anvil" }
        phone.openProject(project)
        assertEquals(Screen.Sessions(project.project), phone.screen.value)
        phone.openSession(SessionSummary("a3", "p-anvil", "Chat a3"))
        assertTrue(phone.back())
        assertEquals(Screen.Sessions(project.project), phone.screen.value)
        assertTrue(phone.back())
        assertEquals(Screen.Projects, phone.screen.value)
        phone.openTab(Screen.Chats)
        assertEquals(Screen.Chats, phone.screen.value)
    }

    @Test fun aPhoneWithoutTheListIgnoresTabs() = runBlocking {
        Dispatchers.setMain(main)
        try {
            Machine("anvil").use { machine ->
                val phone = RealPhoneModel(store, folder.root.path)
                phone.resume()
                phone.pair(machine.url, token, "Phone")
                awaitIo { !phone.pairingBusy.value && phone.screen.value == Screen.Projects }
                phone.openTab(Screen.Chats)
                assertEquals(Screen.Projects, phone.screen.value)
                pauseAndWait(phone)
            }
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test fun pauseStopsEveryRequestAndResumeStartsThemAgain() = withTwo { phone, first, second ->
        pauseAndWait(phone)
        // Lets what was already on the wire arrive.
        delay(200)
        val counts = listOf(first.asked.size, second.asked.size)
        phone.refresh()
        main.scheduler.advanceTimeBy(60_000)
        main.scheduler.runCurrent()
        delay(200)
        assertEquals(counts, listOf(first.asked.size, second.asked.size))
        val lists = listOf(first.count("chats.list"), second.count("chats.list"))
        phone.resume()
        awaitIo { first.count("chats.list") > lists[0] && second.count("chats.list") > lists[1] }
    }

    @Test fun removingAMachineDropsItsChatsAndNothingWritesItsFolderAgain() = withTwo { phone, _, second ->
        // A save of the new list is still waiting when the machine goes.
        second.rows += second.row("b3", 60)
        phone.refresh()
        awaitIo { chat(phone, "b3") != null }
        val before = phone.machines.value.single { it.current }.id
        phone.unpair()
        awaitIo { !phone.pairingBusy.value && all(phone.feed.value).size == 3 }
        assertEquals(setOf("a1", "a2", "a3"), ids(all(phone.feed.value)).toSet())
        main.scheduler.advanceTimeBy(5_000)
        pauseAndWait(phone)
        delay(100)
        assertFalse(File(folder.root, before).exists())
    }

    @Test fun theSavedChatsAreThereAfterARestart() = withTwo { phone, _, _ ->
        main.scheduler.advanceTimeBy(1_100)
        awaitIo {
            folder.root.listFiles().orEmpty().count { File(it, "chats.json").exists() } == 2
        }
        pauseAndWait(phone)
        val restored = model()
        assertEquals(setOf("a1", "a2", "a3", "b1", "b2"), ids(all(restored.feed.value)).toSet())
        pauseAndWait(restored)
    }
}
