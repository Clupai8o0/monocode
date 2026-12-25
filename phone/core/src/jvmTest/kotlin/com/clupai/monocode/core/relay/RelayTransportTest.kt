@file:OptIn(ExperimentalCoroutinesApi::class)

package com.clupai.monocode.core.relay

import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HubAnswer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

private const val NOW = 1_000_000_000_000L

class RelayTransportTest
{
    private fun TestScope.transport(machine: TestMachine): RelayTransport
    {
        // Not backgroundScope itself: that one fails the test on a failed opening, the transport's own scope doesn't.
        val own = backgroundScope.coroutineContext + SupervisorJob(backgroundScope.coroutineContext[Job])
        return RelayTransport(
            machine.pairing,
            scope = CoroutineScope(own),
            idleMs = 30_000,
            now = { NOW },
            connect = { machine.connect(it) },
        )
    }

    private fun TestScope.post(transport: RelayTransport, body: String): Deferred<Result<HubAnswer>>
    {
        return async { runCatching { transport.post("", "", body) } }
    }

    private fun TestScope.gated(gate: CompletableDeferred<Unit>): TestMachine
    {
        return TestMachine(backgroundScope) {
            if (it.startsWith("slow")) {
                gate.await()
            }
            HubAnswer(200, it)
        }
    }

    @Test fun postsShareTheOpening() = runTest {
        val machine = TestMachine(backgroundScope)
        machine.openDelayMs = 100
        val transport = transport(machine)
        val posts = (0 until 3).map { post(transport, "$it") }
        assertEquals(listOf("0", "1", "2"), posts.map { it.await().getOrThrow().text })
        assertEquals(1, machine.links.size)
    }

    @Test fun aCancelledPostLeavesTheOpeningToTheOthers() = runTest {
        val machine = TestMachine(backgroundScope)
        machine.openDelayMs = 100
        val transport = transport(machine)
        val first = post(transport, "first")
        val second = post(transport, "second")
        advanceTimeBy(50)
        first.cancel()
        assertEquals("second", second.await().getOrThrow().text)
        assertEquals(1, machine.links.size)
        assertEquals(listOf("second"), machine.requests)
    }

    @Test fun afterAFailedOpeningTheNextPostTriesAgain() = runTest {
        val machine = TestMachine(backgroundScope)
        machine.refuse = SocketClosed(4404, "")
        val transport = transport(machine)
        val error = post(transport, "a").await().exceptionOrNull()
        assertTrue(error is HostError.Network)
        assertEquals("The machine is offline", error!!.message)
        assertEquals(1, machine.links.size)
        machine.refuse = null
        assertEquals("b", post(transport, "b").await().getOrThrow().text)
        assertEquals(2, machine.links.size)
    }

    @Test fun aConnectionThatWasLostIsReplacedOnce() = runTest {
        val machine = TestMachine(backgroundScope)
        val transport = transport(machine)
        post(transport, "a").await().getOrThrow()
        machine.links[0].dropOnRequest = true
        assertEquals("b", post(transport, "b").await().getOrThrow().text)
        assertEquals(2, machine.links.size)
        assertEquals(listOf("a", "b", "b"), machine.requests)
    }

    @Test fun aSilentlyDeadConnectionIsReplaced() = runTest {
        val machine = TestMachine(backgroundScope)
        val transport = transport(machine)
        post(transport, "a").await().getOrThrow()
        machine.links[0].answering = false
        advanceTimeBy(6_000)
        assertEquals("b", post(transport, "b").await().getOrThrow().text)
        assertEquals(2, machine.links.size)
    }

    @Test fun theBodyIsNotSentAThirdTime() = runTest {
        val machine = TestMachine(backgroundScope)
        val transport = transport(machine)
        post(transport, "a").await().getOrThrow()
        machine.links[0].dropOnRequest = true
        machine.onLink = { it.dropOnRequest = true }
        val error = post(transport, "b").await().exceptionOrNull()
        assertTrue(error is HostError.Network)
        assertEquals("Can't reach The machine", error!!.message)
        assertEquals(listOf("a", "b", "b"), machine.requests)
        assertEquals(2, machine.links.size)
    }

    @Test fun noRetryAfterRevoked() = runTest {
        val machine = TestMachine(backgroundScope)
        val transport = transport(machine)
        post(transport, "a").await().getOrThrow()
        machine.links[0].revokeOnRequest = true
        val error = post(transport, "b").await().exceptionOrNull()
        assertTrue(error is HostError.Unauthorized)
        assertEquals("The machine no longer accepts this phone", error!!.message)
        assertEquals(1, machine.links.size)
    }

    @Test fun aPhoneRemovedWhileAwayHearsItOnTheNextRequest() = runTest {
        val machine = TestMachine(backgroundScope)
        val transport = transport(machine)
        post(transport, "a").await().getOrThrow()
        machine.removed = true
        machine.links[0].end(SocketClosed(4401, ""))
        assertTrue(post(transport, "b").await().exceptionOrNull() is HostError.Unauthorized)
    }

    @Test fun restLetsARunningCallFinishAndTheNextPostConnectsAtOnce() = runTest {
        val gate = CompletableDeferred<Unit>()
        val machine = gated(gate)
        val transport = transport(machine)
        val running = post(transport, "slow")
        runCurrent()
        transport.rest()
        runCurrent()
        assertNull(machine.links[0].closedByPhone)
        assertEquals("next", post(transport, "next").await().getOrThrow().text)
        assertEquals(2, machine.links.size)
        assertFalse(running.isCompleted)
        gate.complete(Unit)
        assertEquals("slow", running.await().getOrThrow().text)
        runCurrent()
        assertEquals(1000, machine.links[0].closedByPhone)
        assertNull(machine.links[1].closedByPhone)
    }

    @Test fun restWhileOpeningStillAnswersTheWaitingPost() = runTest {
        val machine = TestMachine(backgroundScope)
        machine.openDelayMs = 100
        val transport = transport(machine)
        val waiting = post(transport, "a")
        advanceTimeBy(50)
        transport.rest()
        assertEquals("a", waiting.await().getOrThrow().text)
        runCurrent()
        assertEquals(1000, machine.links.single().closedByPhone)
    }

    @Test fun closesAfter30IdleSeconds() = runTest {
        val gate = CompletableDeferred<Unit>()
        val machine = gated(gate)
        val transport = transport(machine)
        post(transport, "a").await().getOrThrow()
        advanceTimeBy(20_000)
        val running = post(transport, "slow")
        advanceTimeBy(35_000)
        assertNull(machine.links.single().closedByPhone)
        gate.complete(Unit)
        running.await().getOrThrow()
        advanceTimeBy(29_999)
        runCurrent()
        assertNull(machine.links.single().closedByPhone)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1000, machine.links.single().closedByPhone)
    }

    @Test fun errorTable()
    {
        fun check(lost: Throwable, type: Class<out HostError>, message: String)
        {
            val error = relayError(lost, "Desk", NOW)
            assertEquals(message, type, error.javaClass)
            assertEquals(message, error.message)
        }
        fun offline(agoMs: Long) = RelayLost(4404, "${NOW - agoMs}", false)
        val unauthorized = HostError.Unauthorized::class.java
        val network = HostError.Network::class.java
        val remote = HostError.Remote::class.java
        val gone = "Desk no longer accepts this phone"
        check(RelayLost(4401, "revoked", true), unauthorized, gone)
        // Not under the seal, so the relay may have made it up.
        check(RelayLost(4401, "revoked", false), network, "Can't reach Desk")
        check(SocketClosed(4401, "revoked"), network, "Can't reach Desk")
        check(offline(59_999), network, "Desk is offline. Last seen just now")
        check(offline(60_000), network, "Desk is offline. Last seen 1 minute ago")
        check(offline(5 * 60_000), network, "Desk is offline. Last seen 5 minutes ago")
        check(offline(3_600_000), network, "Desk is offline. Last seen 1 hour ago")
        check(offline(2 * 3_600_000), network, "Desk is offline. Last seen 2 hours ago")
        check(offline(3 * 86_400_000L), network, "Desk is offline. Last seen 3 days ago")
        check(RelayLost(4404, "", false), network, "Desk is offline")
        check(SocketClosed(4404, ""), network, "Desk is offline")
        check(SocketClosed(4403, ""), remote, "That code was used or has expired. Show a new one on the machine")
        check(SocketClosed(4429, ""), network, "Too many tries. Wait a minute")
        check(RelayCryptoException("This phone is too old"), network, "This phone is too old")
        check(RelayLost(4410, "stopping", false), network, "Can't reach Desk")
        check(IllegalStateException("x"), network, "Can't reach Desk")
    }

    // join makes its own scope on real threads, so these run outside virtual time.
    private fun joining(block: suspend (TestMachine, suspend () -> Joined) -> Unit) = runBlocking {
        val served = CoroutineScope(Dispatchers.Default)
        try {
            val machine = TestMachine(served)
            val code = ConnectCode("https://relay.test", machine.pairing.room, machine.pairing.machineKey, machine.code, "Code name")
            withTimeout(20_000) {
                block(machine) {
                    join(code, "My phone", machine.pairing.phoneKey) { pairing, scope ->
                        RelayConnection.open(pairing, code.secret, "My phone", scope, socket = machine::open)
                    }
                }
            }
        } finally {
            served.cancel()
        }
    }

    @Test fun joinProvesThePhoneAndClosesTheConnection() = joining { machine, join ->
        val joined = join()
        assertEquals(machine.pairing.copy(device = "device-1", environment = "env-1"), joined.pairing)
        assertEquals("env-1", joined.environmentId)
        assertEquals("Desk", joined.name)
        val link = machine.links.single()
        assertEquals(1, link.pings)
        assertEquals(1000, link.closedByPhone)
        assertEquals("""{"name":"My phone"}""", link.greeting)
    }

    @Test fun joinWithASpentCodeSaysSo() = joining { machine, join ->
        machine.refuse = SocketClosed(4403, "")
        val error = runCatching { join() }.exceptionOrNull()
        assertTrue(error is HostError.Remote)
        assertEquals("That code was used or has expired. Show a new one on the machine", error!!.message)
    }
}
