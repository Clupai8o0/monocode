package com.clupai.monocode.model

import com.clupai.monocode.core.ChatRequest
import com.clupai.monocode.core.ChatRow
import com.clupai.monocode.core.ChatsAnswer
import com.clupai.monocode.core.DESCRIPTOR
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.MODEL_CATALOG
import com.clupai.monocode.core.MachineChats
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.ProjectLook
import com.clupai.monocode.core.TEST_PNG
import com.clupai.monocode.core.sha256
import com.clupai.monocode.core.RUNTIME_MODES
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.params
import com.clupai.monocode.core.relay.RelayPairing
import com.clupai.monocode.core.parseObject
import com.clupai.monocode.core.result
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import kotlin.io.encoding.Base64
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
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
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
        var locked = false

        override fun get(key: String) = saved[key]

        override fun put(values: Map<String, String?>)
        {
            check(!locked)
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
        @Volatile var empty = false
        /** The phone was removed here. */
        @Volatile var forgot = false
        /** Commands are taken but their answer never arrives. */
        @Volatile var lose = false
        @Volatile var busy = false
        @Volatile var catalog = MODEL_CATALOG
        /** Commands are answered once this opens. */
        @Volatile var hold: CountDownLatch? = null
        /** Codes of other machines this one passes on, by their room. */
        val codes = java.util.concurrent.ConcurrentHashMap<String, String>()
        val asked = CopyOnWriteArrayList<Pair<String, JsonObject>>()
        val server = MockWebServer()
        val url: String get() = server.url("/").toString().trimEnd('/')
        val project = "p-$name"
        @Volatile var title = "$name project"
        @Volatile var look: ProjectLook? = null
        @Volatile var iconAnswer = result("""{"data":"$TEST_PNG"}""")
        @Volatile var holdIcon: CountDownLatch? = null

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
                    if (forgot) {
                        return MockResponse().setResponseCode(401)
                    }
                    val answer = when (method) {
                        "environment.describe" ->
                            result(DESCRIPTOR.replace("Mac.local", name).replace("env-1", "env-$name"))
                        "chats.list" -> result(HostJson.encodeToString(ChatsAnswer(
                            "boot-1", revision,
                            if (empty) emptyList() else listOf(HostProject(project, "/$name", title, look = look)),
                            rows.map { it.id }, rows, codes.isNotEmpty(),
                        )))
                        "projects.icon" -> {
                            holdIcon?.await(5, TimeUnit.SECONDS)
                            iconAnswer
                        }
                        "phones.machines" -> {
                            params["have"]?.jsonArray?.forEach {
                                codes.remove(it.jsonObject.getValue("room").jsonPrimitive.content)
                            }
                            result(HostJson.encodeToString(mapOf("links" to codes.values.toList())))
                        }
                        // A short watch times out; a long one is held until the phone gives it up.
                        "sessions.watch" -> {
                            if (params["timeoutMs"]?.jsonPrimitive?.content != "2000") {
                                return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                            }
                            result("""{"bootId":"boot-1","listRevision":$revision,"timedOut":true}""")
                        }
                        "models.list" -> result(catalog.replace("Fake Codex", "Codex on $name"))
                        "commands.dispatch" -> if (lose) {
                            return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                        } else if (busy) {
                            return MockResponse().setResponseCode(503).setBody("""{"error":"Too many answers waiting"}""")
                        } else if (hold?.await(5, TimeUnit.SECONDS) == false || refuse) {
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
    private val png = Base64.decode(TEST_PNG)
    private val hash = sha256(png).toHexString()
    private val look = ProjectLook("#aaaabb", "8000000000000001", hash)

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

    @Test fun theDemoIncludesAFetchFreePngAndASpriteFromTheMac()
    {
        val demo = FakePhoneModel()
        val looks = demo.feed.value.projects.mapNotNull { it.project.look }
        assertTrue(looks.any { it.sprite != null && it.icon == null })
        val hash = looks.mapNotNull { it.icon }.single()
        val logo = demo.icons.value.getValue(hash)
        assertEquals(hash, sha256(logo).toHexString())
        assertEquals(32, javax.imageio.ImageIO.read(logo.inputStream()).width)
    }

    @Test fun puttingThePhoneAwayCancelsAnIconAndDoesNotStartTheNextOne() =
        withTwo { phone, first, second ->
            val gate = CountDownLatch(1)
            first.holdIcon = gate
            second.holdIcon = gate
            first.look = look
            second.look = look.copy(icon = "c".repeat(64))
            fun calls() = first.count("projects.icon") + second.count("projects.icon")
            try {
                phone.refresh()
                awaitIo { calls() > 0 && phone.feed.value.projects.all { it.project.look != null } }
                pauseAndWait(phone)
            } finally {
                gate.countDown()
            }
            assertEquals(1, calls())
            assertTrue(phone.icons.value.isEmpty())
            phone.resume()
            awaitIo { hash in phone.icons.value && calls() == 3 }
        }

    @Test fun anIconIsSharedAcrossMachinesAndComesBackOfflineUntilTheLastReferenceLeaves() =
        withTwo { phone, first, second ->
            first.look = look
            second.look = look
            val gate = CountDownLatch(1)
            first.holdIcon = gate
            second.holdIcon = gate
            fun calls() = first.count("projects.icon") + second.count("projects.icon")
            try {
                phone.refresh()
                awaitIo { calls() > 0 && phone.feed.value.projects.all { it.project.look == look } }
                assertTrue(phone.icons.value.isEmpty())
                first.title = "Still responsive"
                phone.refresh()
                awaitIo { project(phone, first.name).project.name == first.title }
                assertEquals(1, calls())
            } finally {
                gate.countDown()
            }
            val file = File(folder.root, "icons/$hash")
            awaitIo { hash in phone.icons.value && file.isFile }
            assertArrayEquals(png, file.readBytes())
            main.scheduler.advanceTimeBy(2_000)
            pauseAndWait(phone)
            val restored = model()
            awaitIo { restored.feed.value.projects.size == 2 && hash in restored.icons.value }
            assertArrayEquals(png, restored.icons.value[hash])
            restored.unpair()
            awaitIo { restored.machines.value.size == 1 && !restored.pairingBusy.value }
            restored.resume()
            first.title = "Back"
            restored.refresh()
            awaitIo { project(restored, first.name).project.name == "Back" }
            assertEquals(1, calls())
            assertTrue(file.isFile)
            first.look = null
            restored.refresh()
            awaitIo { !file.exists() && restored.icons.value.isEmpty() }
            first.look = look
            restored.refresh()
            awaitIo { file.exists() && hash in restored.icons.value }
            restored.unpair()
            awaitIo { restored.screen.value == Screen.Pair && !file.parentFile.exists() }
            assertTrue(restored.icons.value.isEmpty())
            pauseAndWait(restored)
        }

    @Test fun missingDataAndFailuresRetryAfterAMinuteEvenWhenTheListStaysQuiet() =
        withTwo { phone, first, _ ->
            var failures = 0
            phone.projectIcons.failedAt = {
                failures++
                main.scheduler.timeSource.markNow()
            }
            first.look = look
            first.iconAnswer = result("""{"data":null}""")
            phone.refresh()
            awaitIo { failures == 1 }
            first.look = null
            phone.refresh()
            awaitIo { project(phone, first.name).project.look == null }
            main.scheduler.advanceTimeBy(59_999)
            first.look = look
            phone.refresh()
            awaitIo { project(phone, first.name).project.look == look }
            assertEquals(1, first.count("projects.icon"))
            first.iconAnswer = """{"error":"busy"}"""
            main.scheduler.advanceTimeBy(2)
            awaitIo { failures == 2 }
            assertEquals(2, first.count("projects.icon"))
            first.iconAnswer = result("""{"data":"$TEST_PNG"}""")
            assertTrue(phone.icons.value.isEmpty())
            main.scheduler.advanceTimeBy(60_001)
            awaitIo { hash in phone.icons.value }
            assertEquals(3, first.count("projects.icon"))
        }

    @Test fun anOldMachineIsLeftAloneUntilItReconnects() = withTwo { phone, first, second ->
        first.look = look
        second.look = look.copy(icon = "a".repeat(64))
        first.iconAnswer = """{"error":"Unsupported host method"}"""
        second.iconAnswer = """{"error":"This can only be done on the computer"}"""
        phone.refresh()
        awaitIo { listOf(first, second).all { it.count("projects.icon") == 1 } }
        first.look = look.copy(icon = "b".repeat(64))
        second.look = look
        phone.refresh()
        awaitIo { project(phone, first.name).project.look == first.look && project(phone, second.name).project.look == look }
        pauseAndWait(phone)
        assertTrue(listOf(first, second).all { it.count("projects.icon") == 1 })
        second.iconAnswer = result("""{"data":"$TEST_PNG"}""")
        phone.resume()
        awaitIo { hash in phone.icons.value }
        assertEquals(2, second.count("projects.icon"))
    }

    @Test fun flushingWritesTheWaitingSaveAtOnceAndOnlyOnce() = runTest {
        val saved = mutableListOf<Int>()
        val saves = LatestSaves(backgroundScope)
        saves.offer("list") { saved += 1 }
        runCurrent()
        saves.offer("list") { saved += 2 }
        saves.offer("list") { saved += 3 }
        assertEquals(listOf(1), saved)
        saves.flush()
        assertEquals(listOf(1, 3), saved)
        advanceTimeBy(5_000)
        assertEquals(listOf(1, 3), saved)
    }

    @Test fun continuousChangesSaveTheLatestListEverySecondAndOnceAfterTheyStop() = runTest {
        val ids = (1..11).map { it.toString() }
        val saved = mutableListOf<Pair<Long, Set<String>>>()
        val board = ChatBoard(backgroundScope, read = { MachineChats(finished = ids.toSet()) },
            save = { _, list -> saved += testScheduler.currentTime to list.finished }, failed = { fail(it) })
        board.show(listOf(BoardMachine("mac", "Mac", HostClient(Pairing("https://example.com", "token")))))
        runCurrent()
        for (id in ids) {
            advanceTimeBy(180)
            board.looking("mac", id)
            runCurrent()
            if (id == "6") {
                assertEquals(ids.drop(5).toSet(), saved.lastOrNull()?.second)
            }
        }
        advanceTimeBy(3_000)
        assertEquals(emptySet<String>(), saved.last().second)
        assertTrue(saved.zipWithNext().all { (a, b) -> b.first - a.first >= 1_000 })
        assertEquals(1, saved.count { it.second.isEmpty() })
    }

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

    @Test fun aChatThatRanOnAMachineThatWentOffDoesNotCountAsWorking() = withTwo { phone, first, _ ->
        fun counts() = phone.feed.value.projects.associate { it.machine to it.working }
        assertEquals(mapOf("anvil" to 1, "birch" to 1), counts())
        first.down = true
        phone.refresh()
        awaitIo { chat(phone, "a2")?.offline == true }
        val feed = phone.feed.value
        assertEquals(listOf("a1"), ids(feed.needsYou))
        assertEquals(listOf("b1"), ids(feed.working))
        assertEquals(listOf("b2", "a2", "a3"), ids(feed.earlier))
        assertEquals(mapOf("anvil" to 0, "birch" to 1), counts())
        first.down = false
        phone.refresh()
        awaitIo { chat(phone, "a2")?.working == true }
        assertEquals(setOf("a2", "b1"), ids(phone.feed.value.working).toSet())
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

    @Test fun theSavedChatsAreThereAfterARestart() = withTwo { phone, first, _ ->
        main.scheduler.advanceTimeBy(1_100)
        awaitIo {
            folder.root.listFiles().orEmpty().count { File(it, "chats.json").exists() } == 2
        }
        pauseAndWait(phone)
        val restored = model()
        assertEquals(2, restored.feed.value.machines.size)
        assertTrue(restored.feed.value.machines.all { !it.loaded && it.link == Link.Connecting })
        restored.openNewChat(null)
        assertNull(restored.newSession.value)
        assertEquals("Projects are still loading.", restored.notice.value)
        awaitIo { restored.feed.value.machines.all { it.loaded } }
        assertEquals(setOf("a1", "a2", "a3", "b1", "b2"), ids(all(restored.feed.value)).toSet())
        first.asked.clear()
        first.rows = listOf(first.row("fresh", 100))
        restored.resume()
        awaitIo { chat(restored, "fresh") != null }
        val request = first.asked.first { it.first == "chats.list" }.second
        assertEquals(setOf("a1", "a2", "a3"), request.getValue("known").jsonObject.keys)
        assertNull(chat(restored, "a1"))
        pauseAndWait(restored)
    }

    private fun project(phone: RealPhoneModel, name: String) =
        phone.feed.value.projects.single { it.project.id == "p-$name" }

    private fun current(phone: RealPhoneModel) = phone.machines.value.single { it.current }.name

    private suspend fun openSheet(phone: RealPhoneModel, project: FeedProject?)
    {
        phone.openNewChat(project)
        awaitIo { phone.newSession.value?.let { !it.loading && it.pick != null } == true }
    }

    private fun shownModel(phone: RealPhoneModel) =
        phone.newSession.value!!.catalog!!.models.getValue("codex").first().name

    private fun creates(machine: Machine) =
        machine.commands().filter { it.getValue("type").jsonPrimitive.content == "create" }

    private fun commandIds(machine: Machine) = creates(machine).map { it.getValue("commandId").jsonPrimitive.content }

    @Test fun aNewChatForNoProjectTakesTheOneUsedLastAndStaysOnChats() = withTwo { phone, first, _ ->
        first.rows = first.rows.map { if (it.id == "a3") it.copy(updatedAt = 100) else it }
        phone.refresh()
        awaitIo { phone.feed.value.projects.first().project.id == "p-anvil" }
        openSheet(phone, null)
        assertEquals("p-anvil", phone.newSession.value!!.project!!.project.id)
        assertEquals(project(phone, "anvil").machineId, phone.newSession.value!!.project!!.machineId)
        assertEquals("Codex on anvil", shownModel(phone))
        assertEquals(Screen.Chats, phone.screen.value)
        assertEquals("birch", current(phone))
    }

    @Test fun movingTheSheetToAnotherMachineKeepsTheTextAndShowsItsCatalog() = withTwo { phone, _, _ ->
        openSheet(phone, project(phone, "birch"))
        assertEquals("Codex on birch", shownModel(phone))
        val key = phone.newSession.value!!.draftKey
        phone.saveDraft(key, "half typed")
        openSheet(phone, project(phone, "anvil"))
        assertEquals("p-anvil", phone.newSession.value!!.project!!.project.id)
        assertEquals(key, phone.newSession.value!!.draftKey)
        assertEquals("half typed", phone.draft(key))
        assertEquals("Codex on anvil", shownModel(phone))
        assertEquals("birch", current(phone))
    }

    @Test fun movingTheSheetKeepsWhatWasPicked() = withTwo { phone, _, _ ->
        openSheet(phone, project(phone, "birch"))
        val picked = phone.newSession.value!!.pick!!.let { pick ->
            pick.copy(runtimeMode = RUNTIME_MODES.first { it != pick.runtimeMode })
        }
        phone.pickNewSession(picked)
        assertEquals(picked, phone.newSession.value!!.pick)
        // Twice in a row, the second before the first has loaded anything.
        phone.openNewChat(project(phone, "anvil"))
        openSheet(phone, project(phone, "birch"))
        assertEquals(picked, phone.newSession.value!!.pick)
        openSheet(phone, project(phone, "anvil"))
        assertEquals(picked, phone.newSession.value!!.pick)
    }

    @Test fun movingTheSheetDoesNotCarryWhatNobodyPicked() = withTwo { phone, first, _ ->
        openSheet(phone, project(phone, "anvil"))
        phone.pickNewSession(phone.newSession.value!!.pick!!.copy(runtimeMode = "full-access"))
        phone.startNewSession("")
        awaitIo { phone.screen.value is Screen.Chat && creates(first).size == 1 }
        assertTrue(phone.back())
        openSheet(phone, project(phone, "anvil"))
        assertEquals("full-access", phone.newSession.value!!.pick!!.runtimeMode)
        openSheet(phone, project(phone, "birch"))
        assertEquals("supervised", phone.newSession.value!!.pick!!.runtimeMode)
    }

    @Test fun textTypedForANewChatIsThereAfterARestartAndGoneWithTheLastMachine() = withTwo { phone, _, _ ->
        openSheet(phone, project(phone, "birch"))
        val key = phone.newSession.value!!.draftKey
        phone.saveDraft(key, "half typed")
        pauseAndWait(phone)
        val restored = model()
        assertEquals("half typed", restored.draft(key))
        repeat(2) {
            restored.unpair()
            awaitIo { !restored.pairingBusy.value }
        }
        assertEquals(Screen.Pair, restored.screen.value)
        assertEquals("", restored.draft(key))
        pauseAndWait(restored)
        assertEquals("", model().draft(key))
    }

    @Test fun theProjectsOfTheMachineOnScreenStayCurrent() = withTwo { phone, first, second ->
        assertEquals("birch project", phone.projects.value!!.single().name)
        second.title = "Renamed"
        phone.refresh()
        awaitIo { phone.projects.value?.single()?.name == "Renamed" }
        phone.openChat(chat(phone, "a3")!!)
        assertEquals("p-anvil", phone.projects.value!!.single().id)
        first.title = "Renamed too"
        assertTrue(phone.back())
        phone.refresh()
        awaitIo { phone.projects.value?.single()?.name == "Renamed too" }
    }

    @Test fun aChatStartedForAnotherMachineIsCreatedThereAndOpened() = withTwo { phone, first, second ->
        openSheet(phone, project(phone, "anvil"))
        phone.startNewSession("hello")
        awaitIo { first.commands().size == 2 }
        val (create, send) = first.commands()
        assertEquals("create", create.getValue("type").jsonPrimitive.content)
        assertEquals("p-anvil", create.getValue("projectId").jsonPrimitive.content)
        assertEquals("send", send.getValue("type").jsonPrimitive.content)
        assertEquals("s", send.getValue("sessionId").jsonPrimitive.content)
        assertEquals("hello", send.getValue("text").jsonPrimitive.content)
        assertTrue(second.commands().isEmpty())
        assertEquals("anvil", current(phone))
        assertEquals(Screen.Chat("p-anvil", "s", "New session"), phone.screen.value)
        assertNull(phone.newSession.value)
        assertTrue(phone.back())
        assertEquals(Screen.Chats, phone.screen.value)
    }

    @Test fun backFromAChatStartedOnItsProjectsPageLeadsThere() = withTwo { phone, _, _ ->
        phone.openTab(Screen.Projects)
        val anvil = project(phone, "anvil")
        phone.openProject(anvil)
        openSheet(phone, anvil)
        phone.startNewSession("")
        awaitIo { phone.screen.value is Screen.Chat }
        assertTrue(phone.back())
        assertEquals(Screen.Sessions(anvil.project), phone.screen.value)
    }

    @Test fun backFromAChatStartedOnAnotherProjectsPageLeadsToTheTab() = withTwo { phone, _, _ ->
        phone.openTab(Screen.Projects)
        phone.openProject(project(phone, "anvil"))
        openSheet(phone, project(phone, "birch"))
        phone.startNewSession("")
        awaitIo { phone.screen.value is Screen.Chat }
        assertTrue(phone.back())
        assertEquals(Screen.Projects, phone.screen.value)
    }

    @Test fun aRetryAfterALostAnswerIsTheSameCommandUntilTheSheetMoves() = withTwo { phone, first, second ->
        first.lose = true
        openSheet(phone, project(phone, "anvil"))
        val pick = phone.newSession.value!!.pick
        phone.startNewSession("hello")
        awaitIo { phone.newSession.value?.error != null }
        phone.startNewSession("hello")
        awaitIo { phone.newSession.value?.starting == false }
        assertTrue(creates(first).size >= 2)
        assertEquals(1, commandIds(first).toSet().size)
        openSheet(phone, project(phone, "birch"))
        assertEquals(pick, phone.newSession.value!!.pick)
        phone.startNewSession("")
        awaitIo { phone.screen.value is Screen.Chat }
        assertNotEquals(commandIds(first).first(), commandIds(second).single())
    }

    @Test fun aBusyAnswerKeepsTheStartEvenIfTheModelDisappears() = withTwo { phone, first, _ ->
        openSheet(phone, project(phone, "anvil"))
        val pick = phone.newSession.value!!.pick!!
        first.busy = true
        phone.startNewSession("")
        awaitIo { phone.newSession.value?.error != null }
        first.catalog = MODEL_CATALOG.replace(pick.model, "replacement")
        phone.openNewSession()
        awaitIo { phone.newSession.value?.loading == false }
        assertEquals(pick, phone.newSession.value!!.pick)
        first.busy = false
        phone.startNewSession("")
        awaitIo { phone.screen.value is Screen.Chat }
        assertEquals(2, creates(first).size)
        assertEquals(1, commandIds(first).toSet().size)
    }

    @Test fun aStartingSheetStaysOpenAndAFailureKeepsTheText() = withTwo { phone, first, _ ->
        val gate = CountDownLatch(1)
        first.hold = gate
        first.refuse = true
        openSheet(phone, project(phone, "anvil"))
        val key = phone.newSession.value!!.draftKey
        phone.saveDraft(key, "hello")
        phone.startNewSession("hello")
        awaitIo { creates(first).size == 1 }
        phone.closeNewSession()
        assertTrue(phone.newSession.value!!.starting)
        gate.countDown()
        awaitIo { phone.newSession.value?.starting == false }
        assertEquals("Couldn't start: not waiting", phone.newSession.value!!.error)
        assertEquals("hello", phone.draft(key))
        assertEquals(Screen.Chats, phone.screen.value)
    }

    private fun withEmpty(chatsFirst: Boolean, check: suspend (RealPhoneModel) -> Unit) = runBlocking {
        Dispatchers.setMain(main)
        try {
            Machine("anvil").use { machine ->
                machine.empty = true
                val phone = RealPhoneModel(store, folder.root.path, "Phone", chatsFirst = chatsFirst)
                phone.resume()
                phone.pair(machine.url, token, "Phone")
                awaitIo {
                    !phone.pairingBusy.value && phone.screen.value != Screen.Pair &&
                        (!chatsFirst || phone.feed.value.machines.any { it.loaded })
                }
                check(phone)
                pauseAndWait(phone)
            }
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test fun aPhoneWithoutTheListHasNoNewChat() = withEmpty(chatsFirst = false) { phone ->
        phone.openNewChat(null)
        assertNull(phone.newSession.value)
        assertNull(phone.notice.value)
    }

    private fun code(letter: Char, name: String): Pair<String, String>
    {
        // The last character of a key has two bits to spare, so not every letter can end one.
        val key = letter.toString().repeat(42) + "A"
        return key to "monocode://connect?v=1&r=https%3A%2F%2Frelay.example&i=$key&m=$key&s=$key&n=$name"
    }

    @Test fun oneScanBringsTheOtherMachinesAlong() = withTwo { phone, first, _ ->
        val met = CopyOnWriteArrayList<Pair<String, String>>()
        var off = true
        var device = "device"
        phone.codeRetryMs = 0
        phone.meet = { code, key ->
            met += code.name to key
            if (code.name == "Off" && off) {
                throw HostError.Network("off")
            }
            val relay = RelayPairing(code.relay, code.room, code.machineKey, key, "$device-${code.name}", "env-${code.name}")
            Pairing(code.relay, "", code.name, relay) to
                HostJson.decodeFromString<HostDescriptor>(DESCRIPTOR.replace("Mac.local", code.name))
        }
        val before = phone.pairing.value
        val screen = phone.screen.value
        val (pi, piCode) = code('p', "Pi%204")
        val (gone, goneCode) = code('o', "Off")
        first.codes += mapOf(pi to piCode, gone to goneCode)
        first.revision++
        phone.refresh()
        awaitIo { phone.notice.value == "Pi 4 is connected too." }

        assertEquals(setOf("Pi 4", "Off"), met.map { it.first }.toSet())
        assertEquals(setOf("anvil", "birch", "Pi 4"), phone.machines.value.map { it.name }.toSet())
        assertEquals(setOf("anvil", "birch", "Pi 4"), phone.feed.value.machines.map { it.name }.toSet())
        assertSame("the machine on screen stays", before, phone.pairing.value)
        assertEquals(screen, phone.screen.value)
        assertTrue(store.get("others").orEmpty().contains("device-Pi 4"))
        awaitIo { first.codes.keys == setOf(gone) }
        val told = first.asked.filter { it.first == "phones.machines" }.mapNotNull { it.second["have"] }
        assertEquals("""[{"room":"$pi","device":"device-Pi 4"}]""", told.first().toString())

        // The one that was off is tried again, with the key of the first try: its answer may have been lost.
        awaitIo { met.count { it.first == "Off" } > 2 }
        off = false
        awaitIo { phone.notice.value == "Off is connected too." }
        assertEquals(1, met.count { it.first == "Pi 4" })
        assertEquals(1, met.filter { it.first == "Off" }.map { it.second }.toSet().size)
        awaitIo { first.codes.isEmpty() }

        // Told about one it has, it only says so.
        met.clear()
        first.codes[pi] = piCode
        first.revision++
        phone.refresh()
        awaitIo { first.codes.isEmpty() }
        assertTrue(met.isEmpty())
        assertEquals(4, phone.machines.value.size)

        // Removed there in the meantime: then the code brings it back, in its own place.
        val place = phone.machines.value.first { it.name == "Pi 4" }.id
        phone.refuses = { it == place }
        device = "again"
        first.codes[pi] = piCode
        first.revision++
        phone.refresh()
        awaitIo { first.codes.isEmpty() }
        assertEquals(4, phone.machines.value.size)
        assertEquals(place, phone.machines.value.first { it.name == "Pi 4" }.id)
        assertTrue(store.get("others").orEmpty().contains("again-Pi 4"))
        assertFalse(store.get("others").orEmpty().contains("device-Pi 4"))
    }

    @Test fun aRemovalHeardLateStillUsesTheCodeThatCameBefore() = withTwo { phone, first, second ->
        first.asked.clear()
        second.forgot = true
        phone.refresh()
        awaitIo { phone.feed.value.machines.any { it.link is Link.Unauthorized } }
        awaitIo { first.asked.any { it.first == "phones.machines" } }
    }

    @Test fun aMachineScannedAgainKnowsThePhoneByTheSameKey() = withTwo { phone, first, _ ->
        val passed = CopyOnWriteArrayList<String>()
        val scanned = CopyOnWriteArrayList<String>()
        phone.meet = { code, key ->
            passed += key
            Pairing(code.relay, "", code.name, RelayPairing(code.relay, code.room, code.machineKey, key, "there", "env-there")) to
                HostJson.decodeFromString<HostDescriptor>(DESCRIPTOR.replace("Mac.local", code.name))
        }
        phone.enter = { _, key ->
            scanned += key
            throw HostError.Remote("That code was used")
        }
        val scan = { letter: Char, secret: Char ->
            val (key, _) = code(letter, "")
            phone.connectFromLink("1", "https://relay.example", key, key, code(secret, "").first, "Pi")
            checkNotNull(phone.pairingConfirmation.value).respond(true)
        }
        first.codes += code('p', "Pi")
        first.revision++
        phone.refresh()
        awaitIo { first.codes.isEmpty() }
        scan('p', 'x')
        awaitIo { scanned.size == 1 && !phone.pairingBusy.value }
        assertEquals(passed.toList(), scanned.toList())
        scan('q', 'x')
        awaitIo { scanned.size == 2 && !phone.pairingBusy.value }
        assertFalse("another machine gets its own key", scanned[1] in passed)
    }

    @Test fun aCodeIsNotLostWhenTheMachineCantBeSaved() = withTwo { phone, first, _ ->
        val keys = CopyOnWriteArrayList<String>()
        phone.meet = { code, key ->
            keys += key
            Pairing(code.relay, "", code.name, RelayPairing(code.relay, code.room, code.machineKey, key, "there", "env-there")) to
                HostJson.decodeFromString<HostDescriptor>(DESCRIPTOR.replace("Mac.local", code.name))
        }
        store.locked = true
        first.codes += code('p', "Pi")
        first.revision++
        phone.refresh()
        awaitIo { keys.size == 1 && phone.notice.value == "Couldn't save the pairing." }
        assertEquals(2, phone.machines.value.size)
        store.locked = false
        first.revision++
        phone.refresh()
        awaitIo { first.codes.isEmpty() }
        assertEquals("the same key gets in again", 1, keys.toSet().size)
        assertEquals(3, phone.machines.value.size)
    }

    @Test fun aPhoneThatIsPutAwayStopsTryingCodes() = withTwo { phone, first, _ ->
        val tries = java.util.concurrent.atomic.AtomicInteger()
        phone.codeRetryMs = 0
        phone.meet = { _, _ ->
            tries.incrementAndGet()
            throw HostError.Network("off")
        }
        first.codes += code('p', "Pi")
        first.revision++
        phone.refresh()
        awaitIo { tries.get() > 2 }
        phone.pause()
        repeat(20) {
            main.scheduler.runCurrent()
            delay(5)
        }
        val before = tries.get()
        repeat(20) {
            main.scheduler.runCurrent()
            delay(5)
        }
        assertEquals(before, tries.get())
        phone.resume()
        awaitIo { tries.get() > before }
    }

    @Test fun aNewChatWithNoProjectsSaysSo() = withEmpty(chatsFirst = true) { phone ->
        phone.openNewChat(null)
        assertNull(phone.newSession.value)
        assertEquals("Add a project on your computer first.", phone.notice.value)
    }
}
