package com.clupai.monocode.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftPicksTest
{
    private val picks = DraftPicks()

    @Test
    fun onlyTheLastOwnerRemovesTheLine()
    {
        val text = "Run tests"
        val a = pickKey("reply", 0, text)
        val b = pickKey("reply", 1, text)
        val checked = pickKey("other", 0, text)
        assertNotEquals(a, pickKey("reply", 0, "Different"))
        assertTrue(picks.ticked.value.isEmpty())
        val both = picks.pick(a, text, true, "Keep this")
        assertEquals("Keep this\nRun tests", both)
        assertEquals(both, picks.pick(b, text, true, both))
        assertEquals(both, picks.pick(a, text, false, both))
        assertEquals(both, picks.pick(checked, text, false, both))
        assertEquals(mapOf(a to false, b to true, checked to false), picks.ticked.value)
        assertEquals("Keep this", picks.pick(b, text, false, both))
    }

    @Test
    fun typedLinesNeverBelongToABox()
    {
        for (draft in listOf("Ship", "  Ship  \nOther", "Intro\r\nShip")) {
            assertEquals(draft, picks.pick("a", "Ship", true, draft))
            assertEquals(draft, picks.pick("a", "Ship", false, draft))
        }
    }

    @Test
    fun editsAndSendingReleaseLinesWithoutChangingTicks()
    {
        for (edit in listOf("", "Run tests later", "  Run tests")) {
            assertEquals("Run tests", picks.pick("a", "Run tests", true, ""))
            picks.update(edit)
            assertEquals(mapOf("a" to true), picks.ticked.value)
            picks.update("Run tests")
            assertEquals("Run tests", picks.pick("a", "Run tests", false, "Run tests"))
        }
    }

    @Test
    fun untickingInEitherOrderPreservesSpacing()
    {
        for (before in listOf("", "  Intro  ", "Intro\n", "Intro\n\n", " Intro \r\n")) {
            for (first in listOf("A", "B")) {
                val second = if (first == "A") "B" else "A"
                val prefix = if (before.isEmpty() || before.endsWith('\n')) before else "$before\n"
                val a = picks.pick("A", "A", true, before)
                val b = picks.pick("B", "B", true, a)
                assertEquals("${prefix}A\nB", b)
                val left = picks.pick(first, first, false, b)
                assertEquals(prefix + second, left)
                assertEquals(before, picks.pick(second, second, false, left))
            }
        }
    }

    @Test
    fun anEqualLineTypedAheadStaysAndTheTappedOneGoes()
    {
        val line = picks.pick("a", "Ship", true, "Keep")
        assertEquals("Keep\nShip", line)
        picks.update("Ship\n\n$line")
        assertEquals("Ship\n\nKeep", picks.pick("a", "Ship", false, "Ship\n\n$line"))
    }

    @Test
    fun aRefusalAndFurtherTypingSurviveAnUntick()
    {
        val line = picks.pick("a", "Run tests", true, "Keep")
        val edited = "Refused\n\n$line\nThen more  "
        picks.update(edited)
        assertEquals("Refused\n\nKeep\nThen more  ", picks.pick("a", "Run tests", false, edited))
    }
}
