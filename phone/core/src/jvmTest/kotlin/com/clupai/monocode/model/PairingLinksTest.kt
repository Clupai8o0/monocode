package com.clupai.monocode.model

import com.clupai.monocode.core.Pairing
import org.junit.Assert.*
import org.junit.Test

class PairingLinksTest
{
    private val current = Pairing("https://old", "a".repeat(43))
    private val next = Pairing("https://new.example:3790/", "b".repeat(43), "Old trusted name")
    private val attempts = mutableListOf<Pairing>()
    private val links = PairingLinks { url, token, name -> attempts.add(Pairing(url, token, name)) }

    @Test fun anExistingPairingRequiresConsentBeforeConnectingToTheActualHost()
    {
        links.receive(current, next)
        assertTrue(attempts.isEmpty())
        val prompt = links.confirmation.value!!
        assertEquals("https://new.example:3790", prompt.address)
        prompt.respond(false)
        prompt.respond(true)
        assertNull(links.confirmation.value)
        assertTrue(attempts.isEmpty())
    }

    @Test fun confirmationAppliesOnlyToTheDisplayedLinkAndOnlyOnce()
    {
        links.receive(current, next)
        val old = links.confirmation.value!!
        val other = next.copy(baseUrl = "https://another")
        links.receive(current, other)
        old.respond(true)
        assertTrue(attempts.isEmpty())
        val prompt = links.confirmation.value!!
        prompt.respond(true)
        prompt.respond(true)
        assertEquals(listOf(other), attempts)
        assertNull(links.confirmation.value)
    }

    @Test fun theFirstPairingStillStartsImmediately()
    {
        links.receive(null, next)
        assertEquals(listOf(next), attempts)
        assertNull(links.confirmation.value)
    }

    @Test fun rejectsAnAddressDisguisedWithUserInfo()
    {
        assertFalse(links.receive(current, next.copy(baseUrl = "https://trusted@other.example")))
        assertTrue(attempts.isEmpty())
        assertNull(links.confirmation.value)
    }
}
