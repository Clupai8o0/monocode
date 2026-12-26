@file:OptIn(ExperimentalCoroutinesApi::class)

package com.clupai.monocode.core.relay

import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HubAnswer
import com.clupai.monocode.core.READ_TIMEOUT_MS
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class RelayConnectionTest
{
    @Test fun theSocketHasRoomForAFullSealedRecordToGrow()
    {
        assertTrue(MAX_SOCKET_MESSAGE_BYTES >= MAX_RECORD_BYTES + 1_024)
    }

    private class Setup(val machine: TestMachine, val connection: RelayConnection)
    {
        val link = machine.links.single()
    }

    private suspend fun TestScope.setup(handler: suspend (String) -> HubAnswer = { HubAnswer(200, it) }): Setup
    {
        val machine = TestMachine(backgroundScope, handler)
        return Setup(machine, machine.connect(backgroundScope))
    }

    private fun TestScope.ask(connection: RelayConnection, body: String): Deferred<Result<HubAnswer>>
    {
        return async { runCatching { connection.call(body) } }
    }

    private fun lost(result: Result<HubAnswer>): RelayLost = result.exceptionOrNull() as RelayLost

    @Test fun handshakeOfAKnownPhone() = runTest {
        val s = setup()
        assertEquals("env-1", s.connection.environmentId)
        assertEquals("Desk", s.connection.name)
        assertEquals("device-1", s.connection.device)
        assertEquals("{}", s.link.greeting)
        assertEquals(encodeKey(relayCrypto().publicKey(decodeKey(s.machine.pairing.phoneKey)!!)), s.link.phoneKey)
    }

    @Test fun handshakeWithACodeSendsThePhonesName() = runTest {
        val machine = TestMachine(backgroundScope)
        val connection = RelayConnection.open(machine.pairing, machine.code, "My phone", backgroundScope, socket = machine::open)
        assertEquals("env-1", connection.environmentId)
        assertEquals("Desk", connection.name)
        assertEquals("device-1", connection.device)
        assertEquals("""{"name":"My phone"}""", machine.links.single().greeting)
        assertEquals("x", connection.call("x").text)
    }

    @Test fun manyCallsGetTheirOwnAnswers() = runTest {
        val s = setup {
            delay(100L - it.toInt())
            HubAnswer(200 + it.toInt(), "answer $it")
        }
        val answers = (0 until 20).map { ask(s.connection, "$it") }.awaitAll()
        assertEquals((0 until 20).map { HubAnswer(200 + it, "answer $it") }, answers.map { it.getOrThrow() })
    }

    @Test fun moreThan32CallsWaitTheirTurn() = runTest {
        val gate = CompletableDeferred<Unit>()
        val s = setup {
            gate.await()
            HubAnswer(200, it)
        }
        val calls = (0 until 80).map { ask(s.connection, "$it") }
        runCurrent()
        assertEquals(32, s.link.requests.size)
        gate.complete(Unit)
        assertEquals((0 until 80).map { "$it" }, calls.awaitAll().map { it.getOrThrow().text })
    }

    @Test fun largeRequestAndAnswerArriveWhole() = runTest {
        val request = "r".repeat(3 shl 20)
        val answer = "a".repeat(5 shl 20)
        val s = setup { HubAnswer(200, answer) }
        assertEquals(answer, s.connection.call(request).text)
        assertEquals(request, s.link.requests.single())
        runCurrent()
        // Everything but what is left under 64 KiB is acknowledged.
        assertTrue(s.link.acknowledged > answer.length - ACK_BYTES)
    }

    @Test fun thePhoneStopsAtTheWindow() = runTest {
        val s = setup()
        s.link.acknowledging = false
        val call = ask(s.connection, "r".repeat(1 shl 20))
        advanceTimeBy(30_000)
        assertEquals(WINDOW_BYTES, s.link.received)
        assertFalse(call.isCompleted)
        s.link.acknowledge()
        assertEquals(1 shl 20, call.await().getOrThrow().text.length)
    }

    @Test fun aSmallCallPassesALargeOne() = runTest {
        val s = setup()
        s.link.acknowledging = false
        s.connection.call("0123456789")
        val large = ask(s.connection, "r".repeat(1 shl 20))
        runCurrent()
        // Seven whole parts fit beside the first call; the eighth waits.
        assertEquals(10 + 7 * PART_BYTES, s.link.received)
        assertEquals("small", s.connection.call("small").text)
        assertFalse(large.isCompleted)
        s.link.acknowledge()
        assertEquals(1 shl 20, large.await().getOrThrow().text.length)
    }

    @Test fun cancellingACallSendsCancel() = runTest {
        val s = setup {
            if (it.startsWith("hang")) {
                awaitCancellation()
            }
            delay(10)
            HubAnswer(200, it)
        }
        val hanging = ask(s.connection, "hang")
        val other = ask(s.connection, "other")
        runCurrent()
        hanging.cancel()
        runCurrent()
        assertEquals(listOf(1), s.link.cancelled)
        assertEquals("other", other.await().getOrThrow().text)
        assertEquals("later", s.connection.call("later").text)
    }

    @Test fun cancellingACallThatWaitsForAPlaceLosesNoPlace() = runTest {
        var gate = CompletableDeferred<Unit>()
        val s = setup {
            gate.await()
            HubAnswer(200, it)
        }
        val running = (0 until 32).map { ask(s.connection, "$it") }
        val cancelled = ask(s.connection, "cancelled")
        val next = ask(s.connection, "next")
        runCurrent()
        cancelled.cancel()
        runCurrent()
        gate.complete(Unit)
        running.awaitAll()
        assertEquals("next", next.await().getOrThrow().text)
        assertFalse("cancelled" in s.link.requests)
        assertEquals(emptyList<Int>(), s.link.cancelled)
        gate = CompletableDeferred()
        val before = s.link.requests.size
        val again = (0 until 33).map { ask(s.connection, "again $it") }
        runCurrent()
        assertEquals(32, s.link.requests.size - before)
        gate.complete(Unit)
        again.awaitAll().forEach { it.getOrThrow() }
    }

    @Test fun aDeadMachineIsNoticedEightSecondsAfterAPing() = runTest {
        val s = setup()
        s.link.answering = false
        advanceTimeBy(6_000)
        val call = ask(s.connection, "x")
        advanceTimeBy(7_999)
        runCurrent()
        assertFalse(call.isCompleted)
        assertTrue(s.connection.alive)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1006, lost(call.await()).code)
        assertFalse(s.connection.alive)
    }

    @Test fun newCallsDoNotKeepADeadConnectionAlive() = runTest {
        val s = setup()
        s.link.answering = false
        advanceTimeBy(6_000)
        val calls = mutableListOf<Deferred<Result<HubAnswer>>>()
        repeat(4) {
            calls.add(ask(s.connection, "$it"))
            advanceTimeBy(2_000)
        }
        advanceTimeBy(2)
        runCurrent()
        assertFalse(s.connection.alive)
        calls.forEach { assertEquals(1006, lost(it.await()).code) }
    }

    @Test fun retireLetsARunningCallFinish() = runTest {
        val gate = CompletableDeferred<Unit>()
        val s = setup {
            gate.await()
            HubAnswer(200, it)
        }
        val running = ask(s.connection, "running")
        runCurrent()
        s.connection.retire()
        runCurrent()
        assertFalse(s.connection.alive)
        assertTrue(ask(s.connection, "new").await().exceptionOrNull() is RelayLost)
        assertNull(s.link.closedByPhone)
        gate.complete(Unit)
        assertEquals("running", running.await().getOrThrow().text)
        runCurrent()
        assertEquals(1000, s.link.closedByPhone)
        assertEquals(listOf("running"), s.link.requests)
    }

    @Test fun closeEndsRunningCalls() = runTest {
        val s = setup { awaitCancellation() }
        val calls = (0 until 34).map { ask(s.connection, "$it") }
        runCurrent()
        s.connection.close()
        calls.awaitAll().forEach { assertEquals(1000, lost(it).code) }
        assertEquals(1000, s.link.closedByPhone)
    }

    @Test fun aRevokedByeSaysSo() = runTest {
        val s = setup { awaitCancellation() }
        val call = ask(s.connection, "x")
        runCurrent()
        s.link.bye("revoked")
        val error = lost(call.await())
        assertTrue(error.revoked)
        assertEquals(4401, error.code)
    }

    @Test fun aCloseCodeAloneNeverMeansRemoved() = runTest {
        val s = setup { awaitCancellation() }
        val call = ask(s.connection, "x")
        runCurrent()
        s.link.end(SocketClosed(4401, "revoked"))
        val error = lost(call.await())
        assertEquals(4401, error.code)
        assertFalse(error.revoked)
        s.machine.refuse = SocketClosed(4401, "revoked")
        assertFalse(lost(runCatching { s.machine.connect(backgroundScope); HubAnswer(200, "") }).revoked)
    }

    @Test fun aRemovedPhoneIsToldSoUnderTheSeal() = runTest {
        val machine = TestMachine(backgroundScope)
        machine.removed = true
        val error = lost(runCatching { machine.connect(backgroundScope); HubAnswer(200, "") })
        assertTrue(error.revoked)
    }

    @Test fun anAnswerThatNeverComesEndsOnlyItsOwnCall() = runTest {
        val s = setup {
            if (it == "hang") {
                awaitCancellation()
            }
            HubAnswer(200, it)
        }
        val call = ask(s.connection, "hang")
        advanceTimeBy(READ_TIMEOUT_MS - 1)
        runCurrent()
        assertFalse(call.isCompleted)
        advanceTimeBy(2)
        runCurrent()
        val error = call.await().exceptionOrNull()
        assertTrue(error is HostError.Network)
        assertEquals("Desk took too long to answer", error!!.message)
        assertEquals(listOf(1), s.link.cancelled)
        assertEquals("next", s.connection.call("next").text)
    }

    @Test fun aSlowButMovingCallIsNotGivenUp() = runTest {
        val s = setup()
        s.link.acknowledging = false
        val call = ask(s.connection, "r".repeat(2 shl 20))
        repeat(3) {
            advanceTimeBy(30_000)
            s.link.acknowledge()
            s.link.acknowledging = false
        }
        advanceTimeBy(30_000)
        assertFalse(call.isCompleted)
        s.link.acknowledge()
        assertEquals(2 shl 20, call.await().getOrThrow().text.length)
    }

    @Test fun anAnswerWithoutAStatusEndsItsCallToo() = runTest {
        val s = setup { awaitCancellation() }
        val call = ask(s.connection, "x")
        runCurrent()
        s.link.tooShort(1)
        assertEquals(4400, lost(call.await()).code)
    }

    @Test fun aRecordThatDoesNotOpenEndsTheConnection() = runTest {
        val s = setup { awaitCancellation() }
        val call = ask(s.connection, "x")
        runCurrent()
        s.link.garbage()
        assertEquals(4400, lost(call.await()).code)
        assertFalse(s.connection.alive)
        runCurrent()
        assertEquals(4400, s.link.closedByPhone)
    }

    @Test fun cancellingTheOwnerEndsWaitingCalls() = runTest {
        val machine = TestMachine(backgroundScope) { awaitCancellation() }
        val owner = CoroutineScope(backgroundScope.coroutineContext + Job())
        val connection = machine.connect(owner)
        val calls = (0 until 34).map { ask(connection, "$it") }
        runCurrent()
        owner.cancel()
        calls.awaitAll().forEach { assertTrue(it.exceptionOrNull() is RelayLost) }
    }
}
