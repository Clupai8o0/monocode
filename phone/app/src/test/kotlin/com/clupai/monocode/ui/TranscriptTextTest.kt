package com.clupai.monocode.ui

import com.clupai.monocode.core.Block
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
    fun aRefusedMessageGoesAheadOfTheDraft()
    {
        assertEquals("sent", restored("sent", ""))
        assertEquals("sent", restored("sent", " \n "))
        assertEquals("sent\n\ntyped", restored("sent", "typed"))
        assertEquals("\n\ntyped", restored("", "typed"))
    }
}
