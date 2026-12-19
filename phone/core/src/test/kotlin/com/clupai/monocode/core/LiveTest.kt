package com.clupai.monocode.core

import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LiveTest
{
    private lateinit var server: MockWebServer
    private lateinit var client: HostClient
    private lateinit var scope: TestScope

    @Before fun setUp()
    {
        server = MockWebServer()
        server.start()
        scope = TestScope()
        client = HostClient(
            Pairing(server.url("/").toString().trimEnd('/'), "token"),
            HostClient.defaultHttp().newBuilder().retryOnConnectionFailure(false).build(),
        )
        enqueue(DESCRIPTOR)
    }

    @After fun tearDown()
    {
        scope.backgroundScope.cancel()
        scope.runCurrent()
        server.shutdown()
    }

    private fun enqueue(value: String)
    {
        server.enqueue(MockResponse().setBody(result(value)))
    }

    private fun holdWatch()
    {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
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

    private fun request() = parseObject(server.takeRequest(1, TimeUnit.SECONDS)!!.body.readUtf8())

    @Test fun initialSyncAndWatchChangePublishTheMergedSession() = runBlocking {
        enqueue(snapshot())
        enqueue(watchResult())
        enqueue(watchResult(2, """[{"id":"s","revision":2}]"""))
        enqueue(delta())
        holdWatch()
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { live.state.value?.revision == 2L && server.requestCount == 6 }
        assertEquals(Link.Online, live.link.value)
        assertEquals(listOf("a", "b"), live.state.value!!.blocks.map { it.id })
        request()
        assertEquals(json("\"sessions.sync\""), request()["method"])
        val firstWatch = request().params()
        assertEquals(json("""{"s":1}"""), firstWatch["known"])
        assertFalse(firstWatch.containsKey("listRevision"))
        assertFalse(firstWatch.containsKey("bootId"))
        val secondWatch = request().params()
        assertEquals(json("1"), secondWatch["listRevision"])
        assertEquals(json("\"boot-1\""), secondWatch["bootId"])
        assertEquals(json("""{"sessionId":"s","revision":1}"""), request().params())
        live.stop()
    }

    @Test fun diskStateIsImmediateAndBaseMismatchFallsBackToSnapshot() = runBlocking {
        enqueue(delta(base = 9))
        enqueue(snapshot(3))
        holdWatch()
        val live = LiveSession(client, "s", scope.backgroundScope)
        val cached = session()
        live.start(cached)
        assertSame(cached, live.state.value)
        until { live.state.value?.revision == 3L }
        request()
        assertEquals(json("""{"sessionId":"s","revision":1}"""), request().params())
        assertEquals(json("""{"sessionId":"s"}"""), request().params())
        live.stop()
    }

    @Test fun networkFailureGoesOfflineAndRecoversAfterScheduledBackoff() = runBlocking {
        server.enqueue(MockResponse().setBody("not json"))
        enqueue(snapshot())
        holdWatch()
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { live.link.value is Link.Offline }
        val requestsBeforeRetry = server.requestCount
        scope.advanceTimeBy(999)
        scope.runCurrent()
        assertEquals(requestsBeforeRetry, server.requestCount)
        assertTrue(live.link.value is Link.Offline)
        scope.advanceTimeBy(1)
        until { live.state.value != null && live.link.value == Link.Online }
        live.stop()
    }

    @Test fun consecutiveFailuresBackOffOneTwoFourEightThenFifteenSeconds() = runBlocking {
        repeat(6) { server.enqueue(MockResponse().setBody("""{"error":"failure-$it"}""")) }
        enqueue(snapshot())
        holdWatch()
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { live.link.value is Link.Offline }
        var previousOffline = live.link.value
        for (seconds in listOf(1, 2, 4, 8, 15, 15)) {
            val previousCount = server.requestCount
            scope.advanceTimeBy(seconds * 1_000L - 1)
            scope.runCurrent()
            assertEquals(previousCount, server.requestCount)
            scope.advanceTimeBy(1)
            until { server.requestCount > previousCount }
            // Let the response reach the polling loop before advancing its next timer.
            until { live.link.value == Link.Online || live.link.value is Link.Offline && live.link.value != previousOffline }
            previousOffline = live.link.value
        }
        until { live.state.value != null && live.link.value == Link.Online }
        live.stop()
    }

    @Test fun unauthorizedStopsPollingUntilExplicitlyStartedAgain() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"revoked"}"""))
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { live.link.value == Link.Unauthorized }
        val count = server.requestCount
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        assertEquals(count, server.requestCount)
        live.refresh()
        scope.runCurrent()
        assertEquals(count, server.requestCount)
    }

    @Test fun refreshCancelsAnOutstandingWatchAndSyncsImmediately() = runBlocking {
        enqueue(snapshot())
        holdWatch()
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { server.requestCount == 3 && live.state.value != null }
        enqueue(delta())
        holdWatch()
        live.refresh()
        until { live.state.value?.revision == 2L }
        live.stop()
        val count = server.requestCount
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        assertEquals(count, server.requestCount)
    }

    @Test fun bootChangeResyncsAndDeletionClearsStateAndStops() = runBlocking {
        enqueue(snapshot())
        enqueue(watchResult())
        enqueue(watchResult(1, bootId = "boot-2"))
        enqueue(delta())
        enqueue(watchResult(2, """[{"id":"s","revision":-1}]""", "boot-2"))
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { server.requestCount == 6 && live.state.value == null && live.link.value == Link.Online }
        val count = server.requestCount
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        assertEquals(count, server.requestCount)
    }

    @Test fun listRefetchesOnRevisionChangeFiltersArchivedAndSorts() = runBlocking {
        val first = listOf(SessionSummary("old", "p", updatedAt = 10))
        val next = listOf(
            SessionSummary("newest", "p", updatedAt = 90),
            SessionSummary("archived", "p", updatedAt = 100, archived = true, pinned = true),
            SessionSummary("pinned-old", "p", updatedAt = 1, pinned = true),
            SessionSummary("pinned-new", "p", updatedAt = 20, pinned = true),
            SessionSummary("old", "p", updatedAt = 10),
        )
        enqueue(HostJson.encodeToString(first))
        enqueue(watchResult())
        enqueue(HostJson.encodeToString(first))
        enqueue(watchResult(2))
        enqueue(HostJson.encodeToString(next))
        holdWatch()
        val live = LiveSessionList(client, "p", scope.backgroundScope)
        live.start(listOf(SessionSummary("cached", "p")))
        assertEquals("cached", live.state.value!!.single().id)
        until { live.state.value?.size == 4 }
        assertEquals(listOf("pinned-new", "pinned-old", "newest", "old"), live.state.value!!.map { it.id })
        assertEquals(Link.Online, live.link.value)
        live.stop()
    }

    @Test fun listRefetchesForKnownChangesAndNewBootAndStopsOnUnauthorized() = runBlocking {
        val rows = HostJson.encodeToString(listOf(SessionSummary("s", "p", revision = 1)))
        enqueue(rows)
        enqueue(watchResult())
        enqueue(rows)
        enqueue(watchResult(1, """[{"id":"s","revision":2}]"""))
        enqueue(rows)
        enqueue(watchResult(1, bootId = "boot-2"))
        enqueue(rows)
        server.enqueue(MockResponse().setResponseCode(401))
        val live = LiveSessionList(client, "p", scope.backgroundScope)
        live.start()
        until { live.link.value == Link.Unauthorized }
        assertEquals(9, server.requestCount)
        val requests = (1..9).map { request() }
        assertEquals(4, requests.count { it["method"] == json("\"sessions.list\"") })
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        assertEquals(9, server.requestCount)
    }

    @Test fun listRetriesNetworkFailuresWithVirtualTime() = runBlocking {
        server.enqueue(MockResponse().setBody("not json"))
        enqueue("[]")
        holdWatch()
        val live = LiveSessionList(client, "p", scope.backgroundScope)
        live.start()
        until { live.link.value is Link.Offline }
        scope.advanceTimeBy(1_000)
        until { live.state.value != null && live.link.value == Link.Online }
        assertTrue(live.state.value!!.isEmpty())
        live.stop()
    }

    @Test fun deletionBeforeInitialSyncClearsCachedStateAndStops() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"error":"Session not found on this machine"}"""))
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start(session())
        until { server.requestCount == 2 && live.state.value == null && live.link.value == Link.Online }
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        assertEquals(2, server.requestCount)
    }

    @Test fun deletionBetweenWatchAndSyncClearsStateAndStops() = runBlocking {
        enqueue(snapshot())
        enqueue(watchResult(1, """[{"id":"s","revision":2}]"""))
        server.enqueue(MockResponse().setBody("""{"error":"Session not found on this machine"}"""))
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start()
        until { server.requestCount == 4 && live.state.value == null && live.link.value == Link.Online }
        scope.advanceTimeBy(60_000)
        scope.runCurrent()
        assertEquals(4, server.requestCount)
    }

    @Test fun invalidSnapshotFallbackRetriesWithoutCancellingTheParent() = runBlocking {
        enqueue(delta(base = 9))
        enqueue("""{"kind":"unchanged","revision":1}""")
        enqueue(snapshot(3))
        holdWatch()
        val live = LiveSession(client, "s", scope.backgroundScope)
        live.start(session())
        until { live.link.value is Link.Offline }
        scope.advanceTimeBy(1_000)
        until { live.state.value?.revision == 3L && live.link.value == Link.Online }
        live.stop()
    }

    @Test fun largeListsWatchEveryIdInGroupsOfAtMostFiveHundred() = runBlocking {
        val rows = (1..501).map { SessionSummary("s$it", "p", revision = it.toLong()) }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse
            {
                return when (parseObject(request.body.clone().readUtf8())["method"]) {
                    json("\"environment.describe\"") -> MockResponse().setBody(result(DESCRIPTOR))
                    json("\"sessions.list\"") -> MockResponse().setBody(result(HostJson.encodeToString(rows)))
                    else -> MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                }
            }
        }
        val live = LiveSessionList(client, "p", scope.backgroundScope)
        live.start()
        until { server.requestCount >= 3 }
        request()
        request()
        val first = request().params()["known"] as kotlinx.serialization.json.JsonObject
        assertTrue(first.size <= 500)
        until { server.requestCount >= 4 }
        val second = request().params()["known"] as kotlinx.serialization.json.JsonObject
        assertTrue(second.size <= 500)
        assertEquals(rows.map { it.id }.toSet(), first.keys + second.keys)
        assertEquals(Link.Online, live.link.value)
        live.stop()
    }

    @Test fun groupedWatchTimeoutRefetchesIdsQueuedBehindTheHttpLimit() = runBlocking {
        val rows = (1..501).map { SessionSummary("s$it", "p", revision = 1) }
        val updated = rows.dropLast(1) + rows.last().copy(revision = 2)
        val lists = AtomicInteger()
        val watches = AtomicInteger()
        client = HostClient(client.pairing, HostClient.defaultHttp().newBuilder()
            .dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 1 })
            .build())
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse
            {
                val body = parseObject(request.body.clone().readUtf8())
                return when (body["method"]) {
                    json("\"environment.describe\"") -> MockResponse().setBody(result(DESCRIPTOR))
                    json("\"sessions.list\"") -> {
                        val value = if (lists.incrementAndGet() >= 3) updated else rows
                        MockResponse().setBody(result(HostJson.encodeToString(value)))
                    }
                    else -> {
                        if (lists.get() >= 3 || watches.incrementAndGet() > 6) {
                            MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                        } else {
                            val timedOut = body.params().containsKey("listRevision")
                            MockResponse().setBody(result("""{"bootId":"boot-1","listRevision":1,"changed":[],"timedOut":$timedOut}"""))
                        }
                    }
                }
            }
        }
        val live = LiveSessionList(client, "p", scope.backgroundScope)
        live.start()
        until { live.state.value?.lastOrNull()?.revision == 2L }
        assertEquals(Link.Online, live.link.value)
        live.stop()
    }
}
