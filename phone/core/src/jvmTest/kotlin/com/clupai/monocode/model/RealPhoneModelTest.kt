package com.clupai.monocode.model

import com.clupai.monocode.core.DESCRIPTOR
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.DiskCache
import com.clupai.monocode.core.MODEL_CATALOG
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.result
import com.clupai.monocode.core.snapshot
import com.clupai.monocode.core.watchResult
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class RealPhoneModelTest
{
    @get:Rule val folder = TemporaryFolder()

    private val main = StandardTestDispatcher()
    private val store = MemoryStore()
    private val token = "a".repeat(43)

    private suspend fun awaitIo(ready: () -> Boolean)
    {
        withTimeout(5_000) {
            while (!ready()) {
                main.scheduler.runCurrent()
                delay(5)
            }
        }
    }

    private fun withChat(check: suspend (RealPhoneModel, MockWebServer) -> Unit) = runBlocking {
        Dispatchers.setMain(main)
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
                val phone = RealPhoneModel(store, folder.root.path)
                phone.pair(server.url("/").toString(), token, "Phone")
                awaitIo { phone.screen.value == Screen.Projects }
                phone.openSession(SessionSummary("s", "p"))
                check(phone, server)
            }
        } finally {
            drain()
            Dispatchers.resetMain()
        }
    }

    private fun receipt() = MockResponse().setBody(result("""{"commandId":"c","sessionId":"s","revision":2}"""))

    @Test fun theLastWordIsStillSavedWhenThePhoneGoesToSleepBetweenWrites() = withChat { phone, server ->
        val disk = DiskCache(File(folder.root, store.get("cacheId")!!))
        server.enqueue(MockResponse().setBody(result(snapshot(1))))
        phone.resume()
        awaitIo { phone.session.value?.revision == 1L && disk.session("s")?.revision == 1L }
        main.scheduler.advanceTimeBy(200)
        server.enqueue(MockResponse().setBody(result(watchResult(2, """[{"id":"s","revision":2}]"""))))
        server.enqueue(MockResponse().setBody(result(snapshot(2, "newest"))))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        awaitIo { phone.session.value?.revision == 2L }
        assertEquals(1L, disk.session("s")?.revision)
        pauseAndWait(phone)
        main.scheduler.advanceTimeBy(1_000)
        awaitIo { disk.session("s")?.revision == 2L }
        assertEquals("newest", disk.session("s")?.blocks?.single()?.text)
    }

    @Test fun decisionsShareOneFlightButOtherRequestsCanProceed() = withChat { phone, server ->
        repeat(3) { server.enqueue(receipt()) }
        phone.approve("r", 1, Decision.Allow)
        phone.approve("r", 1, Decision.Deny)
        phone.answer("r", 2, emptyMap(), emptyMap())
        phone.answer("r", 2, emptyMap(), emptyMap())
        phone.skipQuestion("r", 2)
        phone.skipQuestion("other", 1)
        phone.skipQuestion("other", 1)
        assertEquals(3, phone.pendingReplies.value.size)
        awaitIo { phone.pendingReplies.value.isEmpty() }
        assertEquals(4, server.requestCount)
    }

    @Test fun anApprovalAndAQuestionWithOneIdAreAnsweredApart() = withChat { phone, server ->
        repeat(2) { server.enqueue(receipt()) }
        phone.answer("r", 4, emptyMap(), emptyMap())
        phone.approve("r", 4, Decision.Allow)
        assertEquals(2, phone.pendingReplies.value.size)
        awaitIo { phone.pendingReplies.value.isEmpty() }
        assertEquals(3, server.requestCount)
    }

    @Test fun failedReplyCanBeRetried() = withChat { phone, server ->
        server.enqueue(MockResponse().setBody("""{"error":"try again"}"""))
        server.enqueue(receipt())
        phone.skipQuestion("r", 1)
        awaitIo { phone.notice.value != null }
        assertTrue(phone.pendingReplies.value.isEmpty())
        phone.skipQuestion("r", 1)
        awaitIo { phone.pendingReplies.value.isEmpty() }
        assertEquals(3, server.requestCount)
    }

    private class MemoryStore : PhoneStore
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

    private fun restart() = RealPhoneModel(store, folder.root.path)

    private fun draftFile() = File(folder.root, store.get("cacheId")!! + "/drafts.json")

    private suspend fun pauseAndWait(phone: RealPhoneModel)
    {
        var paused = false
        phone.pause { paused = true }
        awaitIo { paused }
    }

    /** Requests a test gave up finish on their own threads and still need the main dispatcher. */
    private fun drain()
    {
        repeat(40) {
            main.scheduler.runCurrent()
            Thread.sleep(5)
        }
    }

    @Test fun pendingSendsRestoreAfterOlderRefusalsWithoutResending() = withChat { phone, server ->
        server.enqueue(MockResponse().setBody("""{"error":"refused"}"""))
        phone.send("older")
        awaitIo { phone.unsent.value.isNotEmpty() }
        phone.saveDraft("s", "one")
        phone.send("one")
        awaitIo { server.requestCount == 3 }
        phone.send("two")
        awaitIo { server.requestCount == 4 }
        assertEquals("older", phone.unsent.value["s"]?.text)
        assertEquals("", phone.draft("s"))
        pauseAndWait(phone)
        val restored = restart()
        assertEquals("", restored.draft("s"))
        assertEquals("older\n\none\n\ntwo", restored.takeUnsent("s"))
        server.enqueue(receipt())
        server.enqueue(receipt())
        awaitIo { !draftFile().readText().contains("outgoing") }
        assertEquals(4, server.requestCount)
    }

    @Test fun receiptsClearOnlyTheirOwnIdenticalSendAndKeepNewTyping() = withChat { phone, server ->
        phone.send("same")
        awaitIo { server.requestCount == 2 }
        phone.send("same")
        awaitIo { server.requestCount == 3 }
        assertTrue(phone.unsent.value.isEmpty())
        assertEquals("same\n\nsame", restart().takeUnsent("s"))
        phone.saveDraft("s", "new")
        server.enqueue(receipt())
        awaitIo { draftFile().readText().contains("new") }
        assertEquals("same", restart().takeUnsent("s"))
        server.enqueue(receipt())
        awaitIo { !draftFile().readText().contains("same") }
        assertEquals("new", restart().draft("s"))
        assertTrue(restart().unsent.value.isEmpty())
    }

    @Test fun aFullDiskDoesNotStopTheSend() = withChat { phone, server ->
        assertTrue(draftFile().mkdirs())
        server.enqueue(receipt())
        phone.send("keep me")
        awaitIo { server.requestCount == 2 }
        assertNull(phone.takeUnsent("s"))
    }

    @Test fun waitingSendsKeepTheirOrderAndLengthAcrossRestarts() = withChat { phone, server ->
        val first = "a".repeat(12_000)
        val second = "b".repeat(12_000)
        phone.send(first)
        phone.send(second)
        pauseAndWait(phone)
        val restored = restart()
        pauseAndWait(restored)
        assertEquals("$first\n\n$second", restart().takeUnsent("s"))
    }

    @Test fun retypingThePendingMessageKeepsOnlyOneDiskCopyUntilReceipt() = withChat { phone, server ->
        phone.send("same")
        awaitIo { server.requestCount == 2 }
        phone.saveDraft("s", "same")
        pauseAndWait(phone)
        val restored = restart()
        assertEquals("", restored.draft("s"))
        assertEquals("same", restored.takeUnsent("s"))
        assertEquals("same", phone.draft("s"))
        server.enqueue(receipt())
        awaitIo { !draftFile().readText().contains("outgoing") }
        assertEquals("same", restart().draft("s"))
    }

    @Test fun refusalAfterPauseReachesDiskWithoutAdvancingTheTypingTimer() = withChat { phone, server ->
        phone.send("late")
        awaitIo { server.requestCount == 2 }
        pauseAndWait(phone)
        server.enqueue(MockResponse().setBody("""{"error":"refused"}"""))
        awaitIo { phone.unsent.value["s"]?.text == "late" }
        awaitIo { draftFile().isFile && draftFile().readText().contains("\"refused\":true") }
        assertEquals("late", restart().takeUnsent("s"))
    }

    @Test fun cachedCatalogIsProjectScopedAndWorksWithoutOpeningTheSheetAgain() = withChat { phone, server ->
        assertNull(phone.cachedCatalog("p"))
        server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
        server.enqueue(MockResponse().setBody(result(MODEL_CATALOG)))
        phone.openProject(HostProject("p", "/p", "Project"))
        phone.openNewSession()
        awaitIo { phone.newSession.value?.loading == false }
        val expected = requireNotNull(phone.newSession.value?.catalog)
        pauseAndWait(phone)
        val restored = restart()
        assertEquals(expected, restored.cachedCatalog("p"))
        assertNull(restored.cachedCatalog("other"))
        assertNull(restored.newSession.value)
        assertEquals(3, server.requestCount)
    }

    @Test fun modelNamesSurviveARenewedPairingButNotAnotherHost() = withChat { phone, server ->
        server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
        server.enqueue(MockResponse().setBody(result(MODEL_CATALOG.replace("Fake Codex", "Named by the host"))))
        phone.openProject(HostProject("p", "/p", "Project"))
        phone.openNewSession()
        awaitIo { phone.newSession.value?.loading == false }
        val (harness, models) = requireNotNull(phone.newSession.value?.catalog).models.entries.first { it.value.isNotEmpty() }
        val model = models.first()
        pauseAndWait(phone)
        for ((env, kept) in listOf("env-1" to true, "env-2" to false)) {
            server.enqueue(MockResponse().setBody(result(DESCRIPTOR.replace("env-1", env))))
            phone.pair(server.url("/").toString(), token, "Phone")
            awaitIo { !phone.pairingBusy.value && phone.host.value?.environmentId == env }
            // Any project on the host may use the name.
            val name = phone.modelDisplayName("other", harness, model.id)
            assertEquals(if (kept) model.name else modelDisplayName(null, harness, model.id), name)
            pauseAndWait(phone)
        }
        assertNotEquals(model.name, modelDisplayName(null, harness, model.id))
    }

    @Test fun firstMessageMovesFromSheetToNewChatBeforeSend() = withChat { phone, server ->
        server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
        server.enqueue(MockResponse().setBody(result(MODEL_CATALOG)))
        phone.openProject(HostProject("p", "/p", "Project"))
        phone.openNewSession()
        awaitIo { phone.newSession.value?.loading == false }
        phone.saveDraft("new-session:p", "first")
        pauseAndWait(phone)
        server.enqueue(receipt())
        phone.startNewSession("first")
        awaitIo { server.requestCount == 5 }
        assertTrue(phone.unsent.value.isEmpty())
        val restored = restart()
        assertEquals("", restored.draft("new-session:p"))
        assertEquals("first", restored.takeUnsent("s"))
        server.enqueue(receipt())
        awaitIo { !draftFile().exists() }
    }

    @Test fun unpairDropsPendingSendAndIgnoresItsLateFailure() = withChat { phone, server ->
        phone.send("pending")
        awaitIo { server.requestCount == 2 }
        val file = draftFile()
        assertTrue(file.isFile)
        phone.unpair()
        awaitIo { phone.screen.value == Screen.Pair && !file.exists() }
        server.enqueue(MockResponse().setBody("""{"error":"refused"}"""))
        server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
        phone.pair(server.url("/").toString(), token, "Phone")
        awaitIo { phone.screen.value == Screen.Projects }
        pauseAndWait(phone)
        assertNull(phone.notice.value)
        assertTrue(phone.unsent.value.isEmpty())
        assertFalse(file.exists())
        assertFalse(draftFile().exists())
    }

    @Test fun oldDraftFileStillRestoresDraftAndRefusal() = withChat { _, _ ->
        val file = draftFile()
        file.parentFile.mkdirs()
        file.writeText("""[{"id":"s","text":"typed","refused":false},{"id":"s","text":"old","refused":true}]""")
        val restored = restart()
        assertEquals("typed", restored.draft("s"))
        assertEquals("old", restored.takeUnsent("s"))
    }

    @Test fun pendingAndRefusedMessagesOutlastNewerDraftsWithinDiskLimits() = withChat { phone, server ->
        server.enqueue(MockResponse().setBody("""{"error":"refused"}"""))
        phone.send("old")
        awaitIo { phone.unsent.value.isNotEmpty() }
        phone.openSession(SessionSummary("other", "p"))
        phone.send("x".repeat(20_001))
        awaitIo { server.requestCount == 3 }
        repeat(50) { phone.saveDraft("id$it", "draft") }
        pauseAndWait(phone)
        val restored = restart()
        assertEquals("old", restored.takeUnsent("s"))
        assertEquals(20_000, restored.takeUnsent("other")?.length)
        assertEquals("", restored.draft("id1"))
        assertEquals("draft", restored.draft("id2"))
        server.enqueue(receipt())
        awaitIo { !draftFile().readText().contains("other") }
    }

    private suspend fun leaveMessages(phone: RealPhoneModel, server: MockWebServer)
    {
        server.enqueue(MockResponse().setBody("""{"error":"refused"}"""))
        phone.send("old")
        awaitIo { phone.unsent.value.isNotEmpty() }
        phone.saveDraft("s", "new")
        phone.saveDraft("new-session:p", "first")
        pauseAndWait(phone)
        assertTrue(draftFile().isFile)
    }

    @Test fun pauseFlushesWithoutWaitingForTimerAndRestoresBeforeFirstScreen() = withChat { phone, server ->
        leaveMessages(phone, server)
        val restored = restart()
        assertEquals("new", restored.draft("s"))
        assertEquals("first", restored.draft("new-session:p"))
        assertEquals("old", restored.takeUnsent("s"))
        restored.saveDraft("s", "")
        pauseAndWait(restored)
        val again = restart()
        assertEquals("", again.draft("s"))
        assertTrue(again.unsent.value.isEmpty())
    }

    @Test fun unpairClearsBothKindsOfMessage() = withChat { phone, server ->
        leaveMessages(phone, server)
        val file = draftFile()
        phone.unpair()
        awaitIo { phone.screen.value == Screen.Pair && !file.exists() }
        for (model in listOf(phone, restart())) {
            assertTrue(model.unsent.value.isEmpty())
            assertEquals("", model.draft("s"))
        }
    }

    @Test fun replacementAndRenewalClearBothKindsOfMessage() = withChat { phone, server ->
        for (env in listOf("env-1", "env-2")) {
            leaveMessages(phone, server)
            val file = draftFile()
            phone.saveDraft("s", "newer")
            server.enqueue(MockResponse().setBody(result(DESCRIPTOR.replace("env-1", env))))
            phone.pair(server.url("/").toString(), token, "Phone")
            awaitIo { !phone.pairingBusy.value && !file.exists() }
            main.scheduler.advanceTimeBy(600)
            pauseAndWait(phone)
            for (model in listOf(phone, restart())) {
                assertEquals(env, model.host.value?.environmentId)
                assertTrue(model.unsent.value.isEmpty())
                assertEquals("", model.draft("s"))
            }
            phone.openSession(SessionSummary("s", "p"))
        }
    }

    @Test fun corruptAndOversizedFilesAreIgnored() = withChat { phone, _ ->
        phone.saveDraft("s", "original")
        pauseAndWait(phone)
        val file = draftFile()
        val original = file.readText()
        for (bad in listOf("[{", original.replace("original", "x".repeat(20_001)), original + " ".repeat(6_500_000))) {
            file.writeText(bad)
            val model = restart()
            assertEquals("", model.draft("s"))
            assertTrue(model.unsent.value.isEmpty())
        }
    }

    @Test fun typingIsSampledAndKeepsMostRecentlyEditedFifty() = withChat { phone, _ ->
        phone.saveDraft("s", "a")
        main.scheduler.advanceTimeBy(499)
        assertFalse(draftFile().exists())
        phone.saveDraft("s", "b")
        main.scheduler.advanceTimeBy(2)
        awaitIo { draftFile().isFile }
        assertEquals("b", restart().draft("s"))
        repeat(49) { phone.saveDraft("id$it", "entry") }
        phone.saveDraft("s", "c")
        phone.saveDraft("large", "x".repeat(20_001))
        pauseAndWait(phone)
        val saved = restart()
        assertEquals("", saved.draft("id0"))
        assertEquals("entry", saved.draft("id1"))
        assertEquals("c", saved.draft("s"))
        assertEquals(20_000, saved.draft("large").length)
        assertEquals(20_001, phone.draft("large").length)
    }

    @Test fun failingHostMetadataWriteStillShowsModelsWithoutPairingWarning() = withChat { phone, server ->
        server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
        server.enqueue(MockResponse().setBody(result(MODEL_CATALOG)))
        store.locked = true
        phone.openProject(HostProject("p", "/p", "Project"))
        phone.openNewSession()
        awaitIo { phone.newSession.value?.loading == false }
        assertNotNull(phone.newSession.value?.pick)
        assertNull(phone.notice.value)
        pauseAndWait(phone)
    }

    @Test fun pairsRestoresProjectsBeforeNetworkAndUnpairs() = runBlocking {
        Dispatchers.setMain(main)
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
                server.enqueue(MockResponse().setBody(result("""[{"id":"p","cwd":"/p","name":"Project"}]""")))
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
                val url = server.url("/").toString().trimEnd('/')
                val projects = listOf(HostProject("p", "/p", "Project"))
                val first = RealPhoneModel(store, folder.root.path)
                first.resume()
                first.pair(url, token, "Phone")
                awaitIo { first.projects.value != null }
                assertEquals(Screen.Projects, first.screen.value)
                assertEquals(projects, first.projects.value)
                assertEquals(setOf("pairing", "host", "cacheId"), store.saved.keys)
                assertTrue(HostJson.decodeFromString<Pairing>(store.get("pairing")!!) == Pairing(url, token, "Phone"))
                val cacheId = store.get("cacheId")!!
                awaitIo { File(folder.root, "$cacheId/projects.json").isFile }
                first.pause()

                val restored = RealPhoneModel(store, folder.root.path)
                assertEquals(Screen.Projects, restored.screen.value)
                assertTrue(restored.pairing.value == first.pairing.value)
                assertEquals("Mac.local", restored.host.value?.name)
                assertEquals(projects, restored.projects.value)
                restored.resume()
                awaitIo { server.requestCount == 3 }
                assertEquals(projects, restored.projects.value)

                restored.unpair()
                awaitIo { restored.screen.value == Screen.Pair }
                assertTrue(store.saved.isEmpty())
                restored.pause()
            }
        } finally {
            drain()
            Dispatchers.resetMain()
        }
    }
}
