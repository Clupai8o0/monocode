package com.clupai.monocode.ui

import com.clupai.monocode.core.Pairing
import com.clupai.monocode.model.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReviewFixesTest
{
    @Test
    fun plainHttpStaysClose()
    {
        for (address in listOf(
            "http://127.0.0.1:3794", "http://192.168.1.4", "http://[::1]:3794", "http://[fe80::1%25en0]",
            "http://vivobook", "http://vivobook:3775/path", "http://mac.local", "http://Mac.LOCAL.:80",
            "https://example.com", "https://anything",
        )) {
            assertTrue(address, permitsAddress(address))
        }
    }

    @Test
    fun plainHttpToAPublicHostIsRefused()
    {
        for (address in listOf(
            "http://example.com", "HTTP://example.com", "http://1.2.3.4.example.com", "http://999.1.1.1",
            "http://user@example.com", "http://example.com\\@mac", "http://example%2ecom", "http://example。com",
            "http:////example.com", "http://mac.local.example.com",
        )) {
            assertFalse(address, permitsAddress(address))
        }
    }

    @Test
    fun sendWaitsForEveryQuestion()
    {
        val first = question("one")
        val second = question("two")
        val both = listOf(first, second)
        val picked = QuestionAnswers().pick("a", first)
        assertFalse(QuestionAnswers().complete(both))
        assertFalse(picked.complete(both))
        assertFalse(picked.type("  ", second).complete(both))
        assertTrue(picked.type("mine", second).complete(both))
        assertTrue(picked.pick("b", second).complete(both))
    }

    @Test
    fun aChatsRequestsAreItsApprovalsAndItsQuestion()
    {
        assertEquals(emptyList<String>(), standingRequests(emptyList(), "run", null))
        assertEquals(listOf("question run/3"), standingRequests(emptyList(), "run", 3))
    }

    @Test
    fun aSecondChatDoesNotOpenOverTheFirst()
    {
        assertTrue(mayOpenChat(Screen.Chats))
        assertTrue(mayOpenChat(Screen.Projects))
        assertFalse(mayOpenChat(Screen.Chat("p", "s", "Title")))
    }

    @Test
    fun backCountsOnceThePageHasSettled()
    {
        assertTrue(backCounts("chat/s", "chat/s", slideDone = true))
        assertFalse(backCounts("chat/s", "home", slideDone = true))
        assertFalse(backCounts("chat/s", "chat/s", slideDone = false))
    }

    @Test
    fun thePairPageClosesOnlyOnAChange()
    {
        val old = Pairing("https://a", "token", "Phone")
        val new = Pairing("https://b", "token", "Phone")
        assertTrue(pairingDone(true, false, null, old, new))
        assertFalse(pairingDone(true, false, null, old, old))
        assertFalse(pairingDone(true, false, "No.", old, new))
        assertFalse(pairingDone(false, false, null, old, new))
    }
}
