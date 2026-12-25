package com.clupai.monocode.ui

import com.clupai.monocode.core.Approval
import com.clupai.monocode.core.Block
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
            // Private ranges, and the one private networks between devices use.
            "http://10.0.2.2:3794", "http://172.16.0.1", "http://172.31.255.255", "http://169.254.10.1",
            "http://100.64.0.1:3775", "http://100.127.255.254", "http://[fd00::12]:3775", "http://[FEBF::1]",
            "https://8.8.8.8",
        )) {
            assertTrue(address, permitsAddress(address))
        }
    }

    @Test
    fun plainHttpToAPublicNumberIsRefused()
    {
        for (address in listOf(
            "http://8.8.8.8", "http://1.2.3.4:3794", "http://172.15.0.1", "http://172.32.0.1", "http://192.169.1.1",
            "http://169.253.1.1", "http://100.63.255.255", "http://100.128.0.1", "http://11.0.0.1", "http://0.0.0.0",
            "http://[2001:db8::1]", "http://[::]", "http://[::ffff:8.8.8.8]", "http://[fec0::1]", "http://[fe80]",
            "http://[fd::1]", "http://[fe800::1]", "http://[1::1]",
            // A whole address written as one number.
            "http://134744072", "http://134744072.:80", "http://0x08080808", "http://0X8080808/path", "http://010",
            // A private address written so that another reader takes it for a public one.
            "http://010.0.0.1", "http://10.01.0.1", "http://172.016.0.1", "http://0x0a.0.0.1", "http://10.1",
            "http://127.1", "http://192.168.001.1",
        )) {
            assertFalse(address, permitsAddress(address))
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
    fun whatArrivesUnderAWaitingCardCountsAsAMove()
    {
        val said = Block("a", "assistant", "text")
        val first = Block("b", "tool", approval = Approval(1))
        val second = Block("c", "tool", approval = Approval(2))
        val done = Block("d", "tool", approval = Approval(3, decided = "allow"))
        assertEquals(listOf("run/1", "run/2", "below 1/0"), standingRequests(listOf(said, first, second), "run", null))
        // The same two requests, pushed up by a block that came in under them.
        assertEquals(
            listOf("run/1", "run/2", "below 2/0", "question run/7"),
            standingRequests(listOf(said, first, second, done), "run", 7),
        )
        // A block still being written under them grows by a line: that moves them as well. A few letters do not.
        val writing = { letters: Int -> Block("e", "assistant", "x".repeat(letters), streaming = true) }
        val short = standingRequests(listOf(said, first, second, writing(5)), "run", null)
        assertEquals(short, standingRequests(listOf(said, first, second, writing(15)), "run", null))
        assertTrue(short != standingRequests(listOf(said, first, second, writing(70)), "run", null))
        // With nothing waiting, new blocks move no buttons.
        assertEquals(emptyList<String>(), standingRequests(listOf(said, done), "run", null))
    }

    @Test
    fun aPageHeldFurtherUpIsNotMovedByWhatArrives()
    {
        val first = Block("b", "tool", approval = Approval(1))
        val writing = { letters: Int -> Block("e", "assistant", "x".repeat(letters), streaming = true) }
        val held = { blocks: List<Block> -> standingRequests(blocks, "run", null, following = false) }
        // A reply written without end would otherwise keep the card from ever being answered.
        assertEquals(listOf("run/1"), held(listOf(first, writing(10))))
        assertEquals(held(listOf(first, writing(10))), held(listOf(first, writing(900), writing(40))))
        // Going back to the end of the page moves the card, so that counts as a change.
        assertTrue(held(listOf(first, writing(10))) != standingRequests(listOf(first, writing(10)), "run", null))
    }

    @Test
    fun plainHttpToAPublicNameIsRefused()
    {
        // That a tapped link really comes this way is checked on a device: maestro/link-refused.yaml.
        assertFalse(permitsAddress("http://example.com"))
        assertFalse(permitsAddress("http://192.168.1.1.example.com"))
        assertFalse(permitsAddress("http://local@example.com"))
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
