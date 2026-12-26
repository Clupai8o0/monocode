package com.clupai.monocode.ui

import androidx.compose.runtime.mutableStateOf
import com.clupai.monocode.core.Block
import com.clupai.monocode.core.Link
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.model.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptTextTest
{
    @Test
    fun theStatusWinsOverTheDecision()
    {
        assertEquals(ToolState.Completed, toolState("completed", "deny"))
        assertEquals(ToolState.Failed, toolState("failed", "allow"))
        assertEquals(ToolState.Running, toolState("pending", "allow"))
        assertEquals(ToolState.Running, toolState("in_progress", "deny"))
    }

    @Test
    fun withoutAStatusTheDecisionCounts()
    {
        for (status in listOf(null, "", "unknown")) {
            assertEquals(ToolState.Completed, toolState(status, "allow"))
            assertEquals(ToolState.Failed, toolState(status, "deny"))
            assertEquals(ToolState.Failed, toolState(status, "cancelled"))
            assertEquals(ToolState.Running, toolState(status, null))
            assertEquals(ToolState.Running, toolState(status, "other"))
        }
    }

    @Test
    fun decisionTextNamesKnownDecisions()
    {
        assertEquals(" · allowed", decisionText("allow"))
        assertEquals(" · denied", decisionText("deny"))
        assertEquals(" · cancelled", decisionText("cancelled"))
        assertEquals("", decisionText(null))
        assertEquals("", decisionText("maybe"))
    }

    @Test
    fun approvalDetailDropsARepeatOfTheTitle()
    {
        assertNull(approvalDetail("npm test", null))
        assertNull(approvalDetail("npm test", "  "))
        assertNull(approvalDetail("npm test", "npm test"))
        assertNull(approvalDetail("npm test", "Bash: npm test"))
        assertEquals("Read: npm test", approvalDetail("npm test", "Read: npm test"))
        assertEquals("in /tmp", approvalDetail("npm test", "in /tmp"))
    }

    @Test
    fun anEmptyRowOfAnUnknownKindIsHidden()
    {
        assertTrue(Block("b", "assistant").visible)
        assertTrue(Block("b", "other", "text").visible)
        assertFalse(Block("b", "other", "  ").visible)
    }

    @Test
    fun aPickUsesTheLatestTextAndWaitsInTheDraftWhileAway()
    {
        val chat = Screen.Chat("p", "s", "Chat")
        val model = FakePhoneModel(chat, Link.Offline("Away"))
        val draft = ChatDraft(model, chat, mutableStateOf(""))
        draft.change("Just typed")
        draft.pick("a", "Ship?", true)
        assertEquals("Just typed\nShip?", draft.text)
        assertEquals(draft.text, model.draft("s"))
        draft.change(restored("Refused", draft.text))
        draft.pick("a", "Ship?", false)
        assertEquals("Refused\n\nJust typed", model.draft("s"))
        draft.pick("a", "Ship?", true)
        draft.change("")
        assertEquals(true, draft.picks.ticked.value["a"])
        draft.change("Ship?")
        draft.pick("a", "Ship?", false)
        assertEquals("Ship?", draft.text)
    }

    @Test
    fun aChatSlidingAwayCannotPick()
    {
        val chat = Screen.Chat("p", "s", "Chat")
        val model = FakePhoneModel(chat)
        val draft = ChatDraft(model, chat, mutableStateOf(""))
        model.openTab(Screen.Chats)
        draft.pick("a", "Ship?", true)
        assertTrue(draft.picks.ticked.value.isEmpty())
        assertEquals("", draft.text)
        assertEquals("", model.draft("s"))
    }

    @Test
    fun aRefusedMessageGoesAheadOfTheDraft()
    {
        assertEquals("sent", restored("sent", ""))
        assertEquals("sent", restored("sent", " \n "))
        assertEquals("sent\n\ntyped", restored("sent", "typed"))
        assertEquals("\n\ntyped", restored("", "typed"))
    }
}
