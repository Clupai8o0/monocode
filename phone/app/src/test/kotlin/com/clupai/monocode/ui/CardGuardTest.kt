package com.clupai.monocode.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CardGuardTest
{
    private var now = 10_000L
    private val guard = CardGuard { now }

    @Test
    fun `the first look at the cards is no change`()
    {
        assertTrue(guard.settled)
        guard.seen(listOf("a"))
        assertTrue(guard.settled)
    }

    @Test
    fun `a page that opens with a request on it has only just shown it`()
    {
        val opening = CardGuard(opening = true) { now }
        assertTrue(opening.settled)
        opening.seen(listOf("a"))
        assertFalse(opening.settled)
        now += 501
        assertTrue(opening.settled)
        // Opening with nothing to answer holds nothing back, and what comes later is a change as usual.
        val empty = CardGuard(opening = true) { now }
        empty.seen(emptyList())
        assertTrue(empty.settled)
        empty.seen(listOf("a"))
        assertFalse(empty.settled)
    }

    @Test
    fun `the same cards drawn again are no change`()
    {
        guard.seen(listOf("a", "b"))
        guard.seen(listOf("a", "b"))
        assertTrue(guard.settled)
    }

    @Test
    fun `an answer right after the cards moved does not count`()
    {
        guard.seen(listOf("a", "b"))
        guard.seen(listOf("b"))
        assertFalse(guard.settled)
        now += 500
        assertFalse(guard.settled)
        now += 1
        assertTrue(guard.settled)
    }

    @Test
    fun `each move starts the wait again`()
    {
        guard.seen(listOf("a"))
        guard.seen(listOf("b"))
        now += 400
        guard.seen(listOf("c"))
        now += 400
        assertFalse(guard.settled)
        now += 101
        assertTrue(guard.settled)
    }

    @Test
    fun `cards that went away and came back still count as a move`()
    {
        guard.seen(listOf("a"))
        guard.seen(emptyList())
        now += 1_000
        guard.seen(listOf("a"))
        assertFalse(guard.settled)
    }

    @Test
    fun `a card stands differently for another request, count or reach`()
    {
        val first = chat(row(needsInput = true, request = request(kind = "approval")))
        assertEquals("run/1", first.requestKey)
        assertEquals("", chat(row()).requestKey)
        val next = first.copy(row = first.row.copy(request = first.row.request!!.copy(requestId = 2)))
        val more = first.copy(row = first.row.copy(request = first.row.request!!.copy(count = 2)))
        assertNotEquals(first.standing, next.standing)
        assertNotEquals(first.standing, more.standing)
        assertNotEquals(first.standing, first.copy(offline = true).standing)
        assertEquals(first.standing, first.copy(answering = true).standing)
    }

    @Test
    fun `an empty project page says why`()
    {
        assertNull(projectEmptyText("Mac", offline = false, loaded = false))
        assertEquals("Mac can't be reached, so its chats here can't be loaded now.",
            projectEmptyText("Mac", offline = true, loaded = false))
        assertEquals("No chats here yet. Start one with the pencil button.",
            projectEmptyText("Mac", offline = true, loaded = true))
    }
}
