package com.clupai.monocode.model

import com.clupai.monocode.core.DESCRIPTOR
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.TEST_PNG
import com.clupai.monocode.core.params
import com.clupai.monocode.core.parseObject
import com.clupai.monocode.core.result
import com.clupai.monocode.core.sha256
import com.clupai.monocode.core.snapshot
import com.clupai.monocode.core.watchResult
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.io.encoding.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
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
class SeveralMachinesTest
{
    @get:Rule val folder = TemporaryFolder()

    private val main = StandardTestDispatcher()
    private val store = Store()
    private val token = "a".repeat(43)

    private class Store : PhoneStore
    {
        val saved = mutableMapOf<String, String>()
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

    /** A host with one project, that remembers which methods it was asked. */
    private class Machine(val name: String, var refuseSends: Boolean = false) : AutoCloseable
    {
        val asked = CopyOnWriteArrayList<String>()
        @Volatile var look = "null"
        @Volatile var iconAnswer = result("""{"data":"$TEST_PNG"}""")
        @Volatile var behindHub = false
        val server = MockWebServer()
        val url: String get() = server.url("/").toString().trimEnd('/')

        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse
                {
                    val body = parseObject(request.body.readUtf8())
                    val method = body.getValue("method").jsonPrimitive.content
                    val params = body.params()
                    asked.add(method)
                    val machine = if (behindHub) """{"id":"mac","name":"Mac"}""" else "null"
                    val answer = when (method) {
                        "environment.describe" -> result(DESCRIPTOR.replace("Mac.local", name).replace("env-1", "env-$name"))
                        "projects.list" -> result("""[{"id":"p-$name","cwd":"/$name","name":"$name project","look":$look,"machine":$machine}]""")
                        "projects.icon" -> iconAnswer
                        "sessions.sync" -> if (count(method) == 1) "offline" else result(snapshot())
                        "sessions.watch" -> if ("s" in params.getValue("known").jsonObject && "listRevision" !in params) {
                            result(watchResult())
                        } else {
                            return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                        }
                        else -> """{"error":"not here"}"""
                    }
                    return MockResponse().setBody(answer)
                }
            }
        }

        fun count(method: String) = asked.count { it == method }

        override fun close() = server.close()
    }

    private suspend fun awaitIo(ready: () -> Boolean)
    {
        withTimeout(5_000) {
            while (!ready()) {
                main.scheduler.runCurrent()
                delay(5)
            }
        }
    }

    private suspend fun pauseAndWait(phone: RealPhoneModel)
    {
        var paused = false
        phone.pause { paused = true }
        awaitIo { paused }
    }

    private fun withTwo(check: suspend (RealPhoneModel, Machine, Machine) -> Unit) = runBlocking {
        Dispatchers.setMain(main)
        try {
            Machine("anvil").use { first ->
                Machine("birch").use { second ->
                    val phone = RealPhoneModel(store, folder.root.path)
                    phone.resume()
                    for (machine in listOf(first, second)) {
                        phone.pair(machine.url, token, "Phone")
                        awaitIo { !phone.pairingBusy.value && phone.projects.value?.single()?.id == "p-${machine.name}" }
                    }
                    check(phone, first, second)
                    pauseAndWait(phone)
                }
            }
        } finally {
            Dispatchers.resetMain()
        }
    }

    private fun names(phone: RealPhoneModel) = phone.machines.value.map { it.name to it.current }

    private fun cached() = folder.root.listFiles().orEmpty().filter { it.isDirectory }.map { it.name }.toSet()

    @Test fun aChatReconnectAlsoLetsAnUpdatedHubSupplyItsIcon() = withTwo { phone, _, hub ->
        val hash = sha256(Base64.decode(TEST_PNG)).toHexString()
        hub.behindHub = true
        hub.look = """{"icon":"$hash"}"""
        hub.iconAnswer = """{"error":"Unsupported host method"}"""
        phone.refresh()
        awaitIo { hub.count("projects.icon") == 1 && phone.projects.value?.single()?.machine != null }
        phone.openSession(SessionSummary("s", phone.projects.value!!.single().id))
        awaitIo { hub.count("sessions.sync") == 1 && phone.link.value is Link.Offline }
        hub.iconAnswer = result("""{"data":"$TEST_PNG"}""")
        phone.refresh()
        awaitIo { phone.link.value == Link.Online && hub.count("projects.list") >= 3 }
        awaitIo { hash in phone.icons.value }
        assertEquals(2, hub.count("projects.icon"))
    }

    @Test fun returningToARestedMachineTriesItsIconMethodAgain() = withTwo { phone, _, second ->
        val hash = sha256(Base64.decode(TEST_PNG)).toHexString()
        second.look = """{"icon":"$hash"}"""
        second.iconAnswer = """{"error":"Unsupported host method"}"""
        phone.refresh()
        awaitIo { "projects.icon" in second.asked }
        val (firstId, secondId) = phone.machines.value.map { it.id }
        phone.openMachine(firstId)
        second.iconAnswer = result("""{"data":"$TEST_PNG"}""")
        phone.openMachine(secondId)
        awaitIo { hash in phone.icons.value }
        assertEquals(2, second.asked.count { it == "projects.icon" })
    }

    @Test fun projectsListRefreshesCorruptIconsAndPrunesUnreferencedFiles() = withTwo { phone, _, second ->
        val bytes = Base64.decode(TEST_PNG)
        val hash = sha256(bytes).toHexString()
        second.look = """{"icon":"$hash"}"""
        phone.refresh()
        val file = File(folder.root, "icons/$hash")
        awaitIo { hash in phone.icons.value && file.isFile }
        pauseAndWait(phone)
        file.writeBytes(byteArrayOf(1))
        val stale = File(file.parentFile, "b".repeat(64))
        stale.writeBytes(bytes)
        val restored = RealPhoneModel(store, folder.root.path)
        awaitIo { !file.exists() && !stale.exists() }
        assertTrue(restored.icons.value.isEmpty())
        assertEquals(1, second.asked.count { it == "projects.icon" })
        restored.resume()
        awaitIo { hash in restored.icons.value && file.isFile }
        assertArrayEquals(bytes, restored.icons.value[hash])
        assertEquals(2, second.asked.count { it == "projects.icon" })
        pauseAndWait(restored)
    }

    @Test fun aSecondMachineSitsBesideTheFirst() = withTwo { phone, first, second ->
        assertEquals(listOf("anvil" to false, "birch" to true), names(phone))
        assertEquals("birch", phone.host.value?.name)
        first.asked.clear()
        second.asked.clear()

        phone.openMachine(phone.machines.value.first().id)
        // The saved list is there before anything is asked.
        assertEquals("p-anvil", phone.projects.value?.single()?.id)
        assertEquals(Screen.Projects, phone.screen.value)
        assertEquals(listOf("anvil" to true, "birch" to false), names(phone))
        awaitIo { "projects.list" in first.asked }
        assertTrue(second.asked.isEmpty())
        assertEquals(phone.machines.value.map { it.id }.toSet(), cached())
    }

    @Test fun everyPageOnOneFolderShowsTheSameChanges() = withTwo { phone, first, _ ->
        val (anvil, birch) = phone.machines.value.map { it.id }
        val project = phone.changes(anvil, "p", null)!!
        val chat = phone.changes(anvil, "p", null)!!
        assertSame(project, chat)
        val other = phone.changes(birch, "p", null)!!
        assertNotSame(project, other)
        assertNotSame(project, phone.changes(anvil, "p", "/copy"))
        chat.close()
        assertSame(project, phone.changes(anvil, "p", null))
        project.close()
        project.close()
        val later = phone.changes(anvil, "p", null)!!
        assertNotSame(project, later)
        // Connected anew, it has a new key. A page from before keeps to its own.
        phone.pair(first.url, "b".repeat(43), "Phone")
        awaitIo { !phone.pairingBusy.value }
        val anew = phone.changes(anvil, "p", null)!!
        assertNotSame(later, anew)
        later.close()
        assertSame(anew, phone.changes(anvil, "p", null))
    }

    @Test fun bothComeBackAfterARestart() = withTwo { phone, first, _ ->
        phone.openMachine(phone.machines.value.first().id)
        pauseAndWait(phone)
        val restored = RealPhoneModel(store, folder.root.path)
        assertEquals(listOf("anvil" to true, "birch" to false), names(restored))
        assertEquals("p-anvil", restored.projects.value?.single()?.id)
        restored.openMachine(restored.machines.value.last().id)
        assertEquals("p-birch", restored.projects.value?.single()?.id)
        assertTrue(first.url in restored.machines.value.first().let { "http://" + it.detail })
        pauseAndWait(restored)
    }

    @Test fun removingOneShowsTheOtherAndRemovingTheLastAsksForAMachine() = withTwo { phone, _, _ ->
        val (kept, gone) = phone.machines.value.map { it.id }
        phone.unpair()
        awaitIo { !phone.pairingBusy.value }
        assertEquals(listOf("anvil" to true), names(phone))
        assertEquals(Screen.Projects, phone.screen.value)
        assertEquals("p-anvil", phone.projects.value?.single()?.id)
        assertNull(store.get("others"))
        awaitIo { cached() == setOf(kept) }
        assertFalse(File(folder.root, gone).exists())

        phone.unpair()
        awaitIo { phone.screen.value == Screen.Pair && cached().isEmpty() }
        assertTrue(phone.machines.value.isEmpty())
        assertTrue(store.saved.isEmpty())
    }

    @Test fun pairingAnAddressAgainRenewsThatMachine() = withTwo { phone, first, second ->
        val ids = phone.machines.value.map { it.id }
        val other = "b".repeat(43)
        // The one that isn't on screen, then the one that is.
        for (machine in listOf(first, first, second)) {
            phone.pair(machine.url, other, "Phone")
            awaitIo { !phone.pairingBusy.value }
            assertEquals(machine.name, phone.host.value?.name)
            assertEquals(other, phone.pairing.value?.token)
            assertEquals(ids, phone.machines.value.map { it.id })
        }
    }

    @Test fun aLockedStoreKeepsTheMachineOnScreen() = withTwo { phone, _, _ ->
        store.locked = true
        phone.openMachine(phone.machines.value.first().id)
        assertEquals("Couldn't save the pairing.", phone.notice.value)
        assertEquals("birch", phone.host.value?.name)
        assertEquals("p-birch", phone.projects.value?.single()?.id)
        phone.unpair()
        awaitIo { !phone.pairingBusy.value }
        assertEquals(listOf("anvil" to false, "birch" to true), names(phone))
        store.locked = false
    }

    @Test fun typedAndRefusedMessagesStayWithTheirMachine() = withTwo { phone, _, _ ->
        val (first, second) = phone.machines.value.map { it.id }
        phone.openProject(HostProject("p-birch", "/birch", "birch project"))
        phone.openSession(SessionSummary("s", "p-birch"))
        phone.send("refused here")
        phone.saveDraft("s", "typed here")
        awaitIo { phone.unsent.value["s"]?.text == "refused here" }

        phone.openMachine(first)
        assertTrue(phone.unsent.value.isEmpty())
        assertEquals("", phone.draft("s"))
        phone.saveDraft("s", "typed there")

        phone.openMachine(second)
        assertEquals("typed here", phone.draft("s"))
        assertEquals("refused here", phone.unsent.value["s"]?.text)
        phone.openMachine(first)
        assertEquals("typed there", phone.draft("s"))
        pauseAndWait(phone)
        assertTrue(File(folder.root, "$first/drafts.json").readText().contains("typed there"))
        assertTrue(File(folder.root, "$second/drafts.json").readText().contains("typed here"))
    }

    @Test fun picksStayWithTheirMachineUntilPairingIsRenewed() = withTwo { phone, _, second ->
        val (firstId, secondId) = phone.machines.value.map { it.id }
        val picks = phone.picks("s")
        picks.pick("a", "Ship", true, "")
        phone.openMachine(firstId)
        assertTrue(phone.picks("s").ticked.value.isEmpty())
        phone.openMachine(secondId)
        assertSame(picks, phone.picks("s"))
        phone.pair(second.url, "b".repeat(43), "Phone")
        awaitIo { !phone.pairingBusy.value }
        assertTrue(phone.picks("s").ticked.value.isEmpty())
    }

    @Test fun aHalfReadableListOfMachinesDoesNotLoseTheOneOnScreen() = withTwo { phone, _, _ ->
        pauseAndWait(phone)
        store.saved["others"] = "[{"
        val restored = RealPhoneModel(store, folder.root.path)
        assertEquals(listOf("birch" to true), names(restored))
        assertEquals("p-birch", restored.projects.value?.single()?.id)
        pauseAndWait(restored)
    }
}
