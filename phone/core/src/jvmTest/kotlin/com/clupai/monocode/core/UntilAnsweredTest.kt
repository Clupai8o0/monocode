package com.clupai.monocode.core

import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.testTimeSource
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class UntilAnsweredTest
{
    private var asked = 0

    /** Each try takes one of [tries] and gets no answer. The one after the last of them does. */
    private suspend fun TestScope.ask(tries: List<Duration>, heard: suspend () -> Boolean = { false }): String
    {
        asked = 0
        return untilAnswered(45.seconds, { heard() }, testTimeSource) {
            val time = tries.getOrNull(asked++) ?: return@untilAnswered "done"
            delay(time)
            throw HostError.Network("lost")
        }
    }

    private suspend fun gaveUp(ask: suspend () -> String): Boolean
    {
        return try {
            ask()
            false
        } catch (_: HostError.Network) {
            true
        }
    }

    @Test fun aMachineThatIsGoneIsGivenUpAfterTheTime() = runTest {
        assertTrue(gaveUp { ask(List(99) { Duration.ZERO }) })
        assertEquals(45_000, currentTime)
        // Also when every try takes as long as it can.
        assertTrue(gaveUp { ask(List(99) { 50.seconds }) })
        assertEquals(3, asked)
    }

    @Test fun timeInAPocketIsNoReasonToGiveUp() = runTest {
        for (away in listOf(50.seconds, 2.minutes, 10.hours)) {
            assertEquals("done", ask(listOf(away)))
            // Also when most of the time was over already.
            assertEquals("done", ask(listOf(20.seconds, 20.seconds, away)))
        }
        // The network needs a few seconds after a break.
        assertEquals("done", ask(listOf(2.minutes) + List(3) { Duration.ZERO }))
        // After a long break there is as much time as at first.
        assertEquals("done", ask(listOf(30.seconds, 10.hours, 30.seconds, 10.seconds)))
        assertEquals("done", ask(listOf(43.seconds, 10.hours, 40.seconds)))
        // Also when it goes into the pocket while the machine is looked for.
        assertEquals("done", ask(List(4) { 40.seconds }) {
            if (asked == 3) {
                delay(1.hours)
            }
            false
        })
    }

    @Test fun anotherSignOfTheMachineStartsTheTimeAnew() = runTest {
        assertEquals("done", ask(List(9) { 40.seconds }) { true })
        assertTrue(gaveUp { ask(List(9) { 40.seconds }) { asked < 3 } })
        assertEquals(5, asked)
        // It is looked for before giving up: the last try can have taken long because the machine was at work.
        assertEquals("done", ask(List(5) { 40.seconds }) { asked == 3 })
    }
}
