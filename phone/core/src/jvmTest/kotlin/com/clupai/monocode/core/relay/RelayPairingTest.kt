package com.clupai.monocode.core.relay

import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class RelayPairingTest
{
    private val room = "r".repeat(42) + "A"
    private val machine = "m".repeat(42) + "A"
    private val secret = "s".repeat(42) + "A"

    private fun code(
        version: String? = "1",
        relay: String? = "https://relay.example.com",
        i: String? = room,
        m: String? = machine,
        s: String? = secret,
        n: String? = "Studio",
    ): ConnectCode? = ConnectCode.of(version, relay, i, m, s, n)

    private fun name(value: String?): String = code(n = value)!!.name

    @Test fun goodCode()
    {
        assertEquals(ConnectCode("https://relay.example.com", room, machine, secret, "Studio"), code())
    }

    @Test fun missingPartsAndOtherVersions()
    {
        assertNull(code(version = null))
        assertNull(code(relay = null))
        assertNull(code(i = null))
        assertNull(code(m = null))
        assertNull(code(s = null))
        for (version in listOf("", "0", "2", "01", "1 ")) {
            assertNull(version, code(version = version))
        }
    }

    @Test fun badKeys()
    {
        val bad = listOf(
            "", "A".repeat(42), "A".repeat(44), "A".repeat(43) + "=", "A".repeat(42) + "=",
            "A".repeat(42) + "+", "A".repeat(42) + "/", "A".repeat(42) + " ", "é" + "A".repeat(42),
            "A".repeat(43) + "\n",
        )
        for (value in bad) {
            assertNull("room $value", code(i = value))
            assertNull("machine $value", code(m = value))
            assertNull("secret $value", code(s = value))
        }
    }

    @Test fun keysThatPassThePatternDecodeTo32Bytes()
    {
        // The last character of 43 carries two bits that may be set or not: whatever is accepted must decode.
        for (last in "ABQg_-9") {
            val value = "A".repeat(42) + last
            val accepted = code(i = value) != null
            assertEquals(value, decodeKey(value) != null, accepted)
            if (accepted) {
                assertEquals(32, decodeKey(value)!!.size)
            }
        }
    }

    @Test fun refusedRelayAddresses()
    {
        val bad = listOf(
            "", "relay.example.com", "http://relay.example.com", "http://127.0.0.2", "http://localhost.example.com",
            "https://", "https:///", "https://:443", "https://host/path", "https://host//", "https://host/path/",
            "https://user@host", "https://host?q=1", "https://host#f", "https://ho st", " https://host",
            "https://host ", "https://host\t", "https://höst", "https://host:0", "https://host:99999",
            "https://host:65536", "https://host:", "https://host:+80", "https://host:8a", "https://a:1:2",
            "ftp://host", "ws://localhost", "wss://host", "HTTPS://host", "file:///etc", "https://[::2]",
            "http://[::1]x", "https://host\\path", "https://-host", "https://host%41",
        )
        for (relay in bad) {
            assertNull(relay, code(relay = relay))
        }
    }

    @Test fun acceptedRelayAddresses()
    {
        val good = listOf(
            "https://host" to "https://host",
            "https://host:443" to "https://host:443",
            "https://relay.example.com:65535/" to "https://relay.example.com:65535",
            "https://host/" to "https://host",
            "http://127.0.0.1" to "http://127.0.0.1",
            "http://127.0.0.1:8787" to "http://127.0.0.1:8787",
            "http://localhost:1/" to "http://localhost:1",
            "http://[::1]" to "http://[::1]",
            "http://[::1]:8787" to "http://[::1]:8787",
        )
        for ((given, kept) in good) {
            assertEquals(given, kept, code(relay = given)?.relay)
        }
    }

    @Test fun namesAreCleaned()
    {
        assertEquals("Machine", name(null))
        assertEquals("Machine", name(""))
        assertEquals("Machine", name("\u0000\r\n\t\u007f\u0085"))
        assertEquals("ab c", name("a\u0000b\n c\u001b"))
        assertEquals("Mac 🚀 ünï", name("Mac 🚀 ünï"))
        assertEquals("x".repeat(64), name("x".repeat(100)))
        assertEquals("x".repeat(62) + "🚀", name("x".repeat(62) + "🚀tail"))
        assertEquals("x".repeat(63), name("x".repeat(63) + "🚀"))
    }

    @Test fun joinedEmojiStayWhole()
    {
        // Built with zero-width joiners, which are not control characters.
        val family = "👨\u200d👩\u200d👧"
        assertEquals(family, name(family))
    }

    @Test fun textNeverShowsSecrets()
    {
        val phoneKey = "p".repeat(42) + "A"
        val pairing = RelayPairing("https://host", room, machine, phoneKey, "device-1", "env-1")
        val code = code()!!
        assertFalse(code.toString().contains(secret))
        assertFalse(pairing.toString().contains(phoneKey))
        val joined = Joined(pairing, "env-1", "Studio").toString()
        assertFalse(joined.contains(phoneKey))
        assertFalse(joined.contains(secret))
    }

    @Test fun pairingSurvivesJson()
    {
        val pairing = RelayPairing("https://host", room, machine, secret, "device-1", "env-1")
        val text = Json.encodeToString(RelayPairing.serializer(), pairing)
        assertEquals(pairing, Json.decodeFromString(RelayPairing.serializer(), text))
        val old = """{"relay":"https://host","room":"$room","machineKey":"$machine","phoneKey":"$secret"}"""
        assertEquals(
            RelayPairing("https://host", room, machine, secret),
            Json.decodeFromString(RelayPairing.serializer(), old),
        )
    }

    @Test fun phoneKeysAreFresh()
    {
        val keys = List(50) { newPhoneKey() }
        assertTrue(keys.all { Regex("[A-Za-z0-9_-]{43}").matches(it) && decodeKey(it)?.size == 32 })
        assertEquals(keys.size, keys.toSet().size)
    }

    @Test fun readsAWholeLink()
    {
        val key = "k".repeat(42) + "A"
        val link = "monocode://connect?v=1&r=https%3A%2F%2Frelay.example&i=$key&m=$key&s=$key&n=Caf%C3%A9%20%26%20Co"
        val code = ConnectCode.parse(link)!!
        assertEquals("https://relay.example", code.relay)
        assertEquals("Café & Co", code.name)
        assertEquals(key, code.secret)
        for (bad in listOf("", link.drop(1), link.replace("connect", "pair"), link.replace("&s=$key", ""),
            link.replace("%2F%2F", "%2F%"), link.replace("https", "%zz"), link + "x".repeat(2_048))) {
            assertNull(bad, ConnectCode.parse(bad))
        }
    }
}
