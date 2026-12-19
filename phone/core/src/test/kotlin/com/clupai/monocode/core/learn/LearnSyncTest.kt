package com.clupai.monocode.core.learn

import com.clupai.monocode.core.*
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LearnSyncTest
{
    @get:Rule val folder = TemporaryFolder()
    private val server = MockWebServer()
    private lateinit var store: LearnStore
    private lateinit var sync: LearnSync
    private val deck = """{"schema":1,"updatedAt":12,"newPerDay":1,"packs":[{"slug":"p","title":"Paint",
        "units":[{"id":"u","title":"Colors","steps":[{"id":"s","title":"Tiles","cards":[
        {"id":"a","kind":"pattern","prompt":"Which tile?","answer":"Red"}]}]}]}]}"""
    private val other = """{"id":"x","at":1,"type":"future","extra":[1,{"key":"value"}]}"""

    @Before fun setUp()
    {
        server.start()
        val client = HostClient(Pairing(server.url("/").toString(), "phone"))
        store = LearnStore(folder.root)
        sync = LearnSync(client, store)
        enqueue(DESCRIPTOR)
    }

    @After fun tearDown()
    {
        server.shutdown()
    }

    private fun enqueue(value: String)
    {
        server.enqueue(MockResponse().setBody(result(value)))
    }

    private fun reads(log: String? = null, deckBody: String = deck)
    {
        enqueue("""{"rev":2,"body":${JsonPrimitive(deckBody)}}""")
        enqueue("""{"rev":${if (log == null) 0 else 7},"body":${JsonPrimitive(log)}}""")
    }

    private fun request(method: String): JsonObject
    {
        val request = checkNotNull(server.takeRequest(2, TimeUnit.SECONDS))
        assertEquals("Bearer phone", request.getHeader("Authorization"))
        val body = parseObject(request.body.readUtf8())
        assertEquals(JsonPrimitive(method), body["method"])
        return body.params()
    }

    @Test fun diskFirstAnswerSurvivesRestartAndSyncsOnlyOnce() = runBlocking {
        reads()
        sync.sync()
        request("environment.describe")
        assertEquals(json("""{"name":"learn-deck"}"""), request("sync.get"))
        assertEquals(json("""{"name":"learn-log"}"""), request("sync.get"))
        val offline = LearnStore(folder.root)
        val cachedDeck = offline.snapshot().deck!!
        assertEquals("a", cachedDeck.review(emptyList(), 100).items.single().card.id)
        offline.answer("p", "a", CardResult.Had, 100)
        val reopened = LearnStore(folder.root)
        val local = reopened.snapshot()
        val event = local.outbox.single()
        UUID.fromString(event.eventId)
        assertEquals(event, local.events.single())
        assertEquals(json("""{"id":"${event.eventId}","at":100,"type":"card","pack":"p","card":"a","result":"had"}"""), event)
        assertTrue(cachedDeck.review(local.events, 100).items.isEmpty())
        assertEquals(setOf("learn-deck.json", "learn-log.json", "learn-outbox.json"), folder.root.list()!!.toSet())

        val sender = LearnSync(HostClient(Pairing(server.url("/").toString(), "phone")), reopened)
        enqueue(DESCRIPTOR)
        reads()
        enqueue("""{"ok":true,"rev":1}""")
        sender.sync()
        repeat(3) { server.takeRequest() }
        val put = request("sync.put")
        assertEquals(JsonPrimitive("learn-log"), put["name"])
        assertEquals(JsonPrimitive(0), put["baseRev"])
        assertTrue(LearnStore(folder.root).snapshot().outbox.isEmpty())
        reads(put.getValue("body").jsonPrimitive.content)
        sender.sync()
        assertEquals(9, server.requestCount)
        assertEquals(listOf(event), reopened.snapshot().events)
    }

    @Test fun badDeckKeepsTheCachedDeckAndStillUploadsAnswers() = runBlocking {
        store.saveDeck(deck)
        val cached = store.snapshot().deck!!
        val unsupported = deck.replace("\"schema\":1", "\"schema\":2")
        for (bad in listOf(unsupported, deck.dropLast(1), """{"schema":1}""")) {
            store.answer("p", "a", CardResult.Had)
            val event = store.snapshot().outbox.single()
            reads("""{"schema":1,"events":[$other]}""", deckBody = bad)
            enqueue("""{"ok":true,"rev":8}""")
            sync.sync()
            val saved = LearnStore(folder.root).snapshot()
            assertEquals(cached, store.snapshot().deck)
            assertEquals(cached, saved.deck)
            assertEquals(listOf(json(other), event), saved.events)
            assertTrue(saved.outbox.isEmpty())
        }
    }

    @Test fun failedDeckWriteDoesNotBlockTheLog() = runBlocking {
        folder.newFolder("learn-deck.json")
        store.answer("p", "a", CardResult.Had)
        val event = store.snapshot().outbox.single()
        reads()
        enqueue("""{"ok":true,"rev":1}""")
        sync.sync()
        repeat(3) { server.takeRequest() }
        val put = request("sync.put")
        assertEquals(JsonPrimitive("learn-log"), put["name"])
        assertEquals(listOf(event), LearnLog(put.getValue("body").jsonPrimitive.content).events)
        assertTrue(LearnStore(folder.root).snapshot().outbox.isEmpty())
    }

    @Test fun conflictMergesUnknownEventsAndUnknownFieldsIntoTheNewRevision() = runBlocking {
        store.answer("p", "a", CardResult.Missed)
        val laptop = """{"id":"z","at":2,"type":"card","pack":"p","card":"b","result":"had","future":true}"""
        reads("""{"schema":1,"events":[$other]}""")
        val newer = """{"schema":1,"events":[$other,$laptop],"extra":true}"""
        enqueue("""{"ok":false,"conflict":true,"rev":8,"body":${JsonPrimitive(newer)}}""")
        enqueue("""{"ok":true,"rev":9}""")
        sync.sync()
        repeat(3) { server.takeRequest() }
        assertEquals(JsonPrimitive(7), request("sync.put")["baseRev"])
        val put = request("sync.put")
        assertEquals(JsonPrimitive(8), put["baseRev"])
        val log = parseObject(put.getValue("body").jsonPrimitive.content)
        assertEquals(JsonPrimitive(true), log["extra"])
        val events = log.getValue("events").jsonArray
        assertEquals(json(other), events[0])
        assertEquals(json(laptop), events[1])
        assertEquals(3, events.size)
        assertEquals(events, LearnStore(folder.root).snapshot().events)
        assertTrue(store.snapshot().outbox.isEmpty())
    }

    @Test fun lostResponseKeepsAnswerUntilHubConfirmsItsId() = runBlocking {
        store.answer("p", "a", CardResult.Had)
        val event = store.snapshot().outbox.single()
        reads()
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"error":"unavailable"}"""))
        assertThrowsSuspend<HostError.Remote> { sync.sync() }
        assertEquals(listOf(event), LearnStore(folder.root).snapshot().outbox)
        reads("""{"schema":1,"events":[$event,$event]}""")
        sync.sync()
        assertEquals(6, server.requestCount)
        assertEquals(listOf(event), store.snapshot().events)
        assertTrue(store.snapshot().outbox.isEmpty())
    }

    @Test fun thirdConflictAndUnsupportedSchemaNeverClearOrOverwritePendingWork() = runBlocking {
        store.answer("p", "a", CardResult.Had)
        val before = store.snapshot()
        reads()
        repeat(3) {
            val log = """{"schema":1,"events":[$other]}"""
            enqueue("""{"ok":false,"conflict":true,"rev":${it + 1},"body":${JsonPrimitive(log)}}""")
        }
        assertThrowsSuspend<IllegalStateException> { sync.sync() }
        assertEquals(6, server.requestCount)
        reads("""{"schema":2,"events":[]}""")
        assertThrowsSuspend<IllegalArgumentException> { sync.sync() }
        assertEquals(8, server.requestCount)
        val after = LearnStore(folder.root).snapshot()
        assertEquals(before.outbox, after.outbox)
        assertEquals(before.events, after.events)
    }

    @Test fun finalConflictCanConfirmReceiptWithoutAFourthWrite() = runBlocking {
        store.answer("p", "a", CardResult.Had)
        val event = store.snapshot().outbox.single()
        reads()
        repeat(3) {
            val log = if (it == 2) """{"schema":1,"events":[$event]}""" else """{"schema":1,"events":[]}"""
            enqueue("""{"ok":false,"conflict":true,"rev":${it + 1},"body":${JsonPrimitive(log)}}""")
        }
        sync.sync()
        assertEquals(6, server.requestCount)
        assertTrue(store.snapshot().outbox.isEmpty())
        assertEquals(listOf(event), store.snapshot().events)
    }

    @Test fun malformedSingletonNeverPoisonsTheLocalLog() = runBlocking {
        val bad = """{"schema":1,"events":[{"id":"x","type":"card","pack":"p","card":"a","result":"had"}]}"""
        reads(bad)
        assertThrowsSuspend<IllegalArgumentException> { sync.sync() }
        assertTrue(store.snapshot().events.isEmpty())
        File(folder.root, "learn-log.json").writeText(bad)
        assertTrue(LearnStore(folder.root).snapshot().events.isEmpty())
    }

    @Test fun truncatedOutboxIsPreservedAndTheNextAnswerStartsAFreshOutbox()
    {
        store.saveDeck(deck)
        store.answer("p", "a", CardResult.Had, 100)
        val before = store.snapshot()
        val outbox = File(folder.root, "learn-outbox.json")
        val truncated = outbox.readBytes().dropLast(2).toByteArray()
        outbox.writeBytes(truncated)

        val reopened = LearnStore(folder.root)
        assertEquals(before.copy(outbox = emptyList()), reopened.snapshot())
        reopened.answer("p", "b", CardResult.Missed, 200)
        val saved = LearnStore(folder.root).snapshot()
        assertEquals(JsonPrimitive("b"), saved.outbox.single()["card"])
        assertEquals(before.events + saved.outbox, saved.events)
        val backup = folder.root.listFiles()!!.single { it.name.startsWith("learn-outbox.bad-") }
        assertArrayEquals(truncated, backup.readBytes())
    }

    @Test fun outboxReadFailureIsRetriedWithoutLosingValidAnswers()
    {
        store.saveDeck(deck)
        store.answer("p", "a", CardResult.Had)
        val before = store.snapshot()
        val outbox = File(folder.root, "learn-outbox.json")
        val saved = File(folder.root, "saved")
        assertTrue(outbox.renameTo(saved))
        assertTrue(outbox.mkdir())

        val reopened = LearnStore(folder.root)
        assertEquals(before.copy(outbox = emptyList()), reopened.snapshot())
        assertTrue(outbox.delete())
        assertTrue(saved.renameTo(outbox))
        assertEquals(before, reopened.snapshot())
    }

    @Test fun answerDuringUploadRemainsPendingAndAnInterruptedWriteReplaysOnce()
    {
        store.answer("p", "a", CardResult.Had)
        val sent = store.snapshot().outbox
        store.answer("p", "b", CardResult.Missed)
        store.acknowledge(sent, sent.map { it.eventId }.toSet())
        val after = LearnStore(folder.root).snapshot()
        assertEquals(2, after.events.size)
        assertEquals(JsonPrimitive("b"), after.outbox.single()["card"])
        File(folder.root, "learn-log.json").writeText("""{"schema":1,"events":[${sent.single()}]}""")
        assertEquals(after.events, LearnStore(folder.root).snapshot().events)
    }
}
