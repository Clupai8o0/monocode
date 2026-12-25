package com.clupai.monocode.core.relay

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.Pairing
import java.net.URI
import java.net.URLDecoder
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Against a real relay and a real engine. Runs only with a fresh code: start `relay/` and an engine, then put the link that
 * `monocode-host connect` prints in MONOCODE_CONNECT_LINK.
 */
class RealRelayTest
{
    @Test fun aScannedCodeGivesAWorkingMachine() = runBlocking {
        val link = System.getenv("MONOCODE_CONNECT_LINK").orEmpty()
        assumeTrue(link.isNotEmpty())
        val parts = URI(link).rawQuery.split("&").associate {
            it.substringBefore("=") to URLDecoder.decode(it.substringAfter("="), "UTF-8")
        }
        val code = ConnectCode.of(parts["v"], parts["r"], parts["i"], parts["m"], parts["s"], parts["n"])!!
        val key = newPhoneKey()
        withTimeout(40_000) {
            val joined = timed("connect") { join(code, "Test phone 📱", key) }
            assertEquals("the same phone gets the same place", joined, join(code, "Test phone 📱", key))
            assertThrows(HostError.Remote::class.java) { runBlocking { join(code, "Another", newPhoneKey()) } }

            val client = HostClient(Pairing("", "", joined.name, relay = joined.pairing))
            val project = timed("first request") { client.projects() }.first()
            assertEquals(joined.environmentId, client.describe().environmentId)
            val times = List(40) {
                val start = System.nanoTime()
                client.projects()
                (System.nanoTime() - start) / 1e6
            }.sorted()
            println("a request: median ${times[20]} ms, worst ${times.last()} ms")
            List(60) { async { client.projects() } }.awaitAll().forEach { assertEquals(project.id, it.first().id) }

            val pick = client.models(project.id)
            assertTrue(pick.toString().isNotEmpty())
            client.rest()
            timed("after a rest") { client.projects() }
            assertFalse(joined.toString().contains(joined.pairing.phoneKey))
            client.rest()
        }
    }

    private suspend fun <T> timed(what: String, block: suspend () -> T): T
    {
        val start = System.nanoTime()
        return block().also { println("$what: ${(System.nanoTime() - start) / 1_000_000} ms") }
    }
}
