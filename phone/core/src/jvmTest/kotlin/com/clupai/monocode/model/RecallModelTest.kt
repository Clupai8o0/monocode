package com.clupai.monocode.model

import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.LearnStore
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class RecallModelTest
{
    @get:Rule val folder = TemporaryFolder()

    private fun store(): LearnStore
    {
        File(folder.root, "learn-deck.json").writeText(
            """{"schema":1,"updatedAt":0,"newPerDay":2,"packs":[{"slug":"p","title":"Pack",
            "units":[{"id":"u","title":"Unit","steps":[{"id":"s","title":"Step",
            "links":[{"url":"https://example.org/step"}],"cards":[
            {"id":"a","kind":"pattern","prompt":"One","answer":"A"},
            {"id":"b","kind":"watch","prompt":"Two","answer":"B\nC"}]}]}]}]}""",
        )
        return LearnStore(folder.root)
    }

    @Test fun cachedQueueDoesNotWaitForNetworkAndAnswersDebouncePastBack() = runTest {
        val store = store()
        val network = CompletableDeferred<Unit>()
        var calls = 0
        val model = RecallModel(StandardTestDispatcher(testScheduler), store, {
            calls++
            network.await()
            throw IOException()
        }, { fail(it) })
        try {
            model.open()
            runCurrent()
            val queue = model.state.value.queue!!
            assertEquals(2, queue.items.size)
            val course = model.state.value.courses.single()
            assertEquals("Pack", course.title)
            val step = course.units.single().steps.single()
            assertTrue(step.current)
            assertEquals("https://example.org/step", step.links.single().url)
            assertEquals(queue.items.first().links, step.links)
            assertEquals(1, calls)
            model.answer(queue.items.first(), CardResult.Had)
            model.answer(queue.items.first(), CardResult.Missed)
            runCurrent()
            assertEquals(1, store.snapshot().outbox.size)
            assertEquals("b", model.state.value.queue!!.items.single().card.id)
            assertEquals(listOf(course), model.state.value.courses)
            network.complete(Unit)
            advanceTimeBy(2_000)
            assertTrue(model.state.value.offline)
            model.answer(queue.items.last(), CardResult.Missed)
            model.hide()
            advanceTimeBy(2_999)
            assertEquals(1, calls)
            advanceTimeBy(2)
            assertEquals(2, calls)
            assertEquals(2, model.state.value.pending)
            assertTrue(model.state.value.queue!!.items.isEmpty())
            assertNotNull(model.state.value.queue!!.nextDue)
        } finally {
            model.close()
        }
    }

    @Test fun renewedCredentialKeepsRecallOnlyForSameAddressAndHostIdentity()
    {
        val pairing = Pairing("https://host", "old")
        val host = HostDescriptor(1, "env", "Home")
        val renewed = pairing.copy(token = "new")
        assertTrue(sameRecallHost(pairing, host, renewed, host))
        assertFalse(sameRecallHost(pairing, host, renewed, host.copy(environmentId = "other")))
        assertFalse(sameRecallHost(pairing, host, renewed.copy(baseUrl = "https://other"), host))
        assertFalse(sameRecallHost(null, null, renewed, host))
    }

    @Test fun changingPairingChecksForAnswersEvenBeforeWarmingTheCache() = runTest {
        val store = store()
        val model = RecallModel(StandardTestDispatcher(testScheduler), store, {}, { fail(it) })
        try {
            assertFalse(model.hasPendingAnswers())
            store.answer("p", "a", CardResult.Missed)
            assertTrue(model.hasPendingAnswers())
        } finally {
            model.close()
        }
    }

    @Test fun pairingCheckWaitsForQueuedAnswerWithoutWaitingForNetwork() = runTest {
        val network = CompletableDeferred<Unit>()
        val model = RecallModel(StandardTestDispatcher(testScheduler), store(), { network.await() }, { fail(it) })
        try {
            model.open()
            runCurrent()
            model.answer(model.state.value.queue!!.items.first(), CardResult.Had)
            assertTrue(model.needsDiscardConfirmation(renew = false))
            model.close()
            assertEquals(1, LearnStore(folder.root).snapshot().outbox.size)
        } finally {
            model.close()
        }
    }

    @Test fun renewalWaitsForQueuedAnswerButSkipsDiscardConfirmation() = runTest {
        val store = store()
        val model = RecallModel(StandardTestDispatcher(testScheduler), store, {}, { fail(it) })
        try {
            model.open()
            runCurrent()
            model.answer(model.state.value.queue!!.items.first(), CardResult.Had)
            assertTrue(store.snapshot().outbox.isEmpty())
            assertFalse(model.needsDiscardConfirmation(renew = true))
        } finally {
            model.close()
        }
        assertEquals(1, LearnStore(folder.root).snapshot().outbox.size)
    }

    @Test fun changingHostsStillWarnsAboutAnOutboxSetAsideBeforeRestart() = runTest {
        File(folder.root, "learn-outbox.json").writeText("{broken")
        assertTrue(store().snapshot().outbox.isEmpty())
        val model = RecallModel(StandardTestDispatcher(testScheduler), LearnStore(folder.root), {}, { fail(it) })
        try {
            assertTrue(model.needsDiscardConfirmation(renew = false))
            assertFalse(model.needsDiscardConfirmation(renew = true))
        } finally {
            model.close()
        }
    }

    @Test fun pauseStopsNetworkAndResumeRetriesPendingWork() = runTest {
        var calls = 0
        val model = RecallModel(StandardTestDispatcher(testScheduler), store(), { calls++ }, { fail(it) })
        try {
            model.open()
            runCurrent()
            model.answer(model.state.value.queue!!.items.first(), CardResult.Had)
            model.pause()
            advanceTimeBy(5_000)
            assertEquals(1, calls)
            model.resume()
            runCurrent()
            assertEquals(2, calls)
            model.refresh()
            runCurrent()
            assertEquals(3, calls)
        } finally {
            model.close()
        }
    }
}
