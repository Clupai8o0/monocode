package com.clupai.monocode.ui

import com.clupai.monocode.core.Link
import com.clupai.monocode.core.learn.Card
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.learn.ReviewQueue
import com.clupai.monocode.model.Feed
import com.clupai.monocode.model.PairingConfirmation
import com.clupai.monocode.model.RecallState
import org.junit.Assert.assertEquals
import org.junit.Test

class MachineTextTest
{
    private val off = Link.Offline("gone")

    @Test
    fun noNotesWithoutMachinesOrTrouble()
    {
        assertEquals(emptyList<String>(), machineNotes(emptyList()))
        assertEquals(emptyList<String>(), machineNotes(listOf(machine(), machine("Pi", off))))
        assertEquals(emptyList<String>(), machineNotes(listOf(machine(link = Link.Connecting))))
    }

    @Test
    fun outdatedComesBeforeUnauthorized()
    {
        val notes = machineNotes(listOf(machine("Pi", Link.Unauthorized), machine("Mac", outdated = true)))
        assertEquals(
            listOf(
                "MonoCode on Mac needs an update before its chats show here.",
                "Pi no longer lets this phone in. Connect it again with a new code.",
            ),
            notes,
        )
    }

    @Test
    fun allOfflineSaysSoForOneOrMany()
    {
        assertEquals(listOf("Mac can't be reached. This is what it showed last."), machineNotes(listOf(machine(link = off))))
        assertEquals(
            listOf("None of your machines can be reached. This is what they showed last."),
            machineNotes(listOf(machine(link = off), machine("Pi", off))),
        )
    }

    @Test
    fun theSameNoteShowsOnce()
    {
        val twins = listOf(machine(outdated = true, id = "a"), machine(outdated = true, id = "b"))
        assertEquals(1, machineNotes(twins).size)
    }

    @Test
    fun statusNamesEachLink()
    {
        assertEquals("On", machine().status)
        assertEquals("Needs an update", machine(outdated = true).status)
        assertEquals("Connecting", machine(link = Link.Connecting).status)
        assertEquals("Off", machine(link = off).status)
        assertEquals("Not connected", machine(link = Link.Unauthorized).status)
    }

    @Test
    fun activityOfAMachineCountsOnlyItsOwnChats()
    {
        val mine = chat(row(), machineId = "Mac")
        val other = chat(row(), machineId = "Pi")
        assertEquals("1 needs you", machineActivity(machine(), Feed(needsYou = listOf(mine, other), working = listOf(mine))))
        assertEquals("1 working", machineActivity(machine(), Feed(needsYou = listOf(other), working = listOf(mine, other))))
        assertEquals("Quiet", machineActivity(machine(), Feed()))
        assertEquals("Off", machineActivity(machine(link = off), Feed(needsYou = listOf(mine))))
        assertEquals("Needs an update", machineActivity(machine(outdated = true), Feed(needsYou = listOf(mine))))
    }

    @Test
    fun dueTextCountsCards()
    {
        fun due(count: Int): String
        {
            val item = ReviewItem("pack", Card("c", "recall", "p", "a"), "step", isNew = false)
            return dueText(RecallState(queue = ReviewQueue(List(count) { item })))
        }
        assertEquals("Cards from your courses", dueText(RecallState()))
        assertEquals("Nothing due", due(0))
        assertEquals("1 card due", due(1))
        assertEquals("2 cards due", due(2))
    }

    @Test
    fun recallCountSplitsOutTheNewOnes()
    {
        assertEquals("0 due", recallCount(0, 0))
        assertEquals("15 due", recallCount(15, 0))
        assertEquals("12 due · 3 new", recallCount(15, 3))
        assertEquals("0 due · 3 new", recallCount(3, 3))
    }

    @Test
    fun onlyWatchCardsSplitIntoLines()
    {
        assertEquals(listOf("a", "b"), answerLines("watch", "a\r\nb\n\n"))
        assertEquals(listOf(""), answerLines("watch", ""))
        assertEquals(listOf("a\nb\n"), answerLines("recall", "a\nb\n"))
    }

    @Test
    fun connectTextSaysWhatConnects()
    {
        assertEquals(
            "This link connects your phone to host:1. Only continue if you made this code or link yourself.",
            connectText(PairingConfirmation("host:1") {}),
        )
        assertEquals(
            "This phone will use its projects and chats, through host:1. " +
                "Only continue if you made this code or link yourself.",
            connectText(PairingConfirmation("host:1", "Mac") {}),
        )
    }
}
