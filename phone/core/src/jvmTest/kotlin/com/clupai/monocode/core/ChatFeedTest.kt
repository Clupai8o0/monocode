package com.clupai.monocode.core

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ChatFeedTest
{
    private lateinit var server: MockWebServer
    private lateinit var client: HostClient
    private lateinit var scope: TestScope

    /** Answers in turn; a call with none left is held. */
    private val lists = LinkedBlockingQueue<MockResponse>()
    private val watches = LinkedBlockingQueue<MockResponse>()
    private val asked = CopyOnWriteArrayList<Pair<String, JsonObject>>()

    @Before fun setUp()
    {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse
            {
                val body = parseObject(request.body.readUtf8())
                val method = body.getValue("method").jsonPrimitive.content
                if (method == "environment.describe") {
                    return MockResponse().setBody(result(DESCRIPTOR))
                }
                asked.add(method to body.params())
                val queue = if (method == "chats.list") lists else watches
                return queue.poll() ?: MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
            }
        }
        server.start()
        scope = TestScope()
        client = HostClient(
            Pairing(server.url("/").toString().trimEnd('/'), "token"),
            HostClient.defaultHttp().newBuilder().retryOnConnectionFailure(false).build(),
        )
    }

    @After fun tearDown()
    {
        scope.backgroundScope.cancel()
        scope.runCurrent()
        server.shutdown()
    }

    private suspend fun until(condition: () -> Boolean)
    {
        withTimeout(5_000) {
            while (true) {
                scope.runCurrent()
                if (condition()) {
                    return@withTimeout
                }
                delay(1)
            }
        }
    }

    private fun row(id: String, status: String = "idle", revision: Long = 1, needsInput: Boolean = false) =
        ChatRow(id, "p", "Chat $id", status = status, revision = revision, needsInput = needsInput)

    private fun list(revision: Long, vararg rows: ChatRow, ids: List<String> = rows.map { it.id })
    {
        val answer = ChatsAnswer("boot-1", revision, ids = ids, chats = rows.toList())
        lists.add(MockResponse().setBody(result(HostJson.encodeToString(answer))))
    }

    private fun watched(revision: Long)
    {
        watches.add(MockResponse().setBody(result("""{"bootId":"boot-1","listRevision":$revision,"timedOut":true}""")))
    }

    private fun calls(method: String) = asked.filter { it.first == method }.map { it.second }

    private fun feed(saved: MachineChats? = null) = ChatFeed(client, scope.backgroundScope, saved)

    private fun ids(feed: ChatFeed) = feed.state.value?.chats?.map { it.id }

    @Test fun theSavedListShowsAtOnceAndItsRevisionsAreSentAsKnown() = runBlocking {
        val saved = MachineChats(chats = listOf(row("kept", revision = 3), row("gone", revision = 4), row("new", revision = 5)))
        list(1, row("new", revision = 6), ids = listOf("new", "kept"))
        val feed = feed(saved)
        assertSame(saved, feed.state.value)
        assertTrue(asked.isEmpty())
        feed.start()
        until { ids(feed) == listOf("new", "kept") }
        assertEquals(json("""{"kept":3,"gone":4,"new":5}"""), calls("chats.list").single()["known"])
        assertEquals(listOf(6L, 3L), feed.state.value!!.chats.map { it.revision })
        feed.stop()
    }

    @Test fun aLateCacheCannotReplaceALiveListEvenWhenItIsEmpty() = runBlocking {
        list(1)
        val feed = feed()
        feed.start()
        until { feed.link.value == Link.Online }
        feed.restore(MachineChats(chats = listOf(row("old"))))
        assertEquals(emptyList<String>(), ids(feed))
        feed.stop()
    }

    @Test fun aWorkingChatPausesOnceThenTheMovingOnesAreWatched() = runBlocking {
        list(1, row("work", "running", 2), row("wait", revision = 3, needsInput = true), row("idle", revision = 4))
        watched(1)
        val feed = feed()
        feed.start()
        until { calls("sessions.watch").size == 2 }
        val (short, long) = calls("sessions.watch")
        assertEquals(json("{}"), short["known"])
        assertEquals(json("${ChatFeed.LINE_PAUSE_MS}"), short["timeoutMs"])
        assertEquals(json("""{"work":2,"wait":3}"""), long["known"])
        assertEquals(json("$SESSION_WATCH_MAX_MS"), long["timeoutMs"])
        assertEquals(1, calls("chats.list").size)
        feed.stop()
    }

    @Test fun nothingWorkingMeansNoShortWatch() = runBlocking {
        list(1, row("idle"))
        val feed = feed()
        feed.start()
        until { calls("sessions.watch").size == 1 }
        assertEquals(json("$SESSION_WATCH_MAX_MS"), calls("sessions.watch").single()["timeoutMs"])
        assertEquals(Link.Online, feed.link.value)
        feed.stop()
    }

    @Test fun aChangedListDuringTheShortWatchIsFetchedAtOnce() = runBlocking {
        list(1, row("work", "running"))
        watched(2)
        list(2, row("work", "running", 2), row("other"))
        val feed = feed()
        feed.start()
        until { ids(feed) == listOf("work", "other") }
        assertEquals(json("${ChatFeed.LINE_PAUSE_MS}"), calls("sessions.watch").first()["timeoutMs"])
        assertEquals(2, calls("chats.list").size)
        feed.stop()
    }

    @Test fun aChatThatStopsWorkingIsFinishedUntilItIsOpenedEvenAfterARestart() = runBlocking {
        list(1, row("a", "running"), row("seen", "running"), row("first"))
        val feed = feed()
        feed.show("seen")
        feed.start()
        until { calls("sessions.watch").size == 1 }
        assertEquals(emptySet<String>(), feed.state.value!!.finished)
        list(2, row("a", revision = 2), row("seen", revision = 2), row("first"), row("late"))
        feed.refresh()
        until { ids(feed)?.size == 4 }
        assertEquals(setOf("a"), feed.state.value!!.finished)
        feed.stop()

        val saved = HostJson.decodeFromString<MachineChats>(HostJson.encodeToString(feed.state.value!!))
        val restored = feed(saved)
        assertEquals(setOf("a"), restored.state.value!!.finished)
        list(3, row("a", revision = 2), row("first"))
        restored.start()
        until { ids(restored)?.size == 2 }
        assertEquals(setOf("a"), restored.state.value!!.finished)
        restored.show("a")
        assertEquals(emptySet<String>(), restored.state.value!!.finished)
        restored.stop()
    }

    @Test fun aNetworkErrorGoesOfflineAndAsksTheListAgain() = runBlocking {
        lists.add(MockResponse().setBody("not json"))
        list(1, row("a"))
        val feed = feed()
        feed.start()
        until { feed.link.value is Link.Offline }
        scope.advanceTimeBy(999)
        scope.runCurrent()
        delay(100)
        assertEquals(1, calls("chats.list").size)
        scope.advanceTimeBy(1)
        until { feed.link.value == Link.Online && ids(feed) == listOf("a") }
        assertEquals(2, calls("chats.list").size)
        feed.stop()
    }

    @Test fun refreshRetriesAtOnce() = runBlocking {
        lists.add(MockResponse().setBody("not json"))
        list(1, row("a"))
        val feed = feed()
        feed.start()
        until { feed.link.value is Link.Offline }
        feed.refresh()
        // No virtual time passes here.
        until { feed.link.value == Link.Online && ids(feed) == listOf("a") }
        feed.stop()
    }

    @Test fun aRefusedTokenStopsAsking() = runBlocking {
        lists.add(MockResponse().setResponseCode(401).setBody("""{"error":"revoked"}"""))
        val feed = feed()
        feed.start()
        until { feed.link.value == Link.Unauthorized }
        feed.refresh()
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        delay(100)
        assertEquals(1, asked.size)
    }

    @Test fun aHostThatDoesntListTheMethodForPhonesIsOutdatedToo() = runBlocking {
        lists.add(MockResponse().setResponseCode(403).setBody("""{"error":"This can only be done on the computer"}"""))
        val feed = feed()
        feed.start()
        until { feed.outdated.value }
        assertEquals(Link.Online, feed.link.value)
        feed.stop()
    }

    @Test fun aWatchThatFailsEveryTimeIsAskedLessAndLess() = runBlocking {
        repeat(20) {
            list(1, row("a"))
            watches.add(MockResponse().setBody("not json"))
        }
        val feed = feed()
        feed.start()
        until { asked.count { it.first == "sessions.watch" } == 1 && feed.link.value is Link.Offline }
        // Five seconds hold two or three growing waits, and five when the count starts over each time.
        repeat(10) {
            scope.advanceTimeBy(500)
            scope.runCurrent()
            delay(60)
            scope.runCurrent()
        }
        assertTrue("asked ${asked.size} times", asked.count { it.first == "chats.list" } <= 4)
        feed.stop()
    }

    @Test fun anOldHostIsOutdatedUntilAskedAgain() = runBlocking {
        lists.add(MockResponse().setBody("""{"error":"Unsupported host method"}"""))
        val feed = feed()
        feed.start()
        until { feed.outdated.value }
        assertEquals(Link.Online, feed.link.value)
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        delay(100)
        assertEquals(1, asked.size)
        list(1, row("a"))
        feed.refresh()
        until { !feed.outdated.value && ids(feed) == listOf("a") }
        feed.stop()
    }
}
