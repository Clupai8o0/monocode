package com.clupai.monocode.model

import com.clupai.monocode.core.relay.ConnectCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.newSingleThreadContext
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * One scan against a real relay and real engines, with a MonoCode window passing on the codes of the others. Runs only with
 * the first engine's link in MONOCODE_CONNECT_ALL and the number of engines in MONOCODE_CONNECT_COUNT.
 */
@OptIn(ExperimentalCoroutinesApi::class, kotlinx.coroutines.DelicateCoroutinesApi::class)
class RealMachinesTest
{
    @get:Rule val folder = TemporaryFolder()

    private class Store : PhoneStore
    {
        private val saved = mutableMapOf<String, String>()

        override fun get(key: String) = saved[key]

        override fun put(values: Map<String, String?>)
        {
            for ((key, value) in values) {
                if (value == null) {
                    saved -= key
                } else {
                    saved[key] = value
                }
            }
        }

        override fun clear() = saved.clear()
    }

    @Test fun oneScanConnectsEveryMachine() = runBlocking {
        val code = ConnectCode.parse(System.getenv("MONOCODE_CONNECT_ALL").orEmpty())
        assumeTrue(code != null)
        val count = System.getenv("MONOCODE_CONNECT_COUNT").toInt()
        newSingleThreadContext("main").use { main ->
            Dispatchers.setMain(main)
            try {
                withContext(main) {
                    val phone = RealPhoneModel(Store(), folder.root.path, "Test phone", chatsFirst = true)
                    phone.resume()
                    val start = System.nanoTime()
                    fun passed() = (System.nanoTime() - start) / 1_000_000
                    val it = code!!
                    phone.connectFromLink("1", it.relay, it.room, it.machineKey, it.secret, it.name)
                    phone.pairingConfirmation.value!!.respond(true)
                    withTimeout(25_000) {
                        while (phone.pairing.value == null) {
                            delay(5)
                        }
                        println("scanned machine: ${passed()} ms")
                        while (phone.machines.value.size < count) {
                            delay(5)
                        }
                        println("all $count machines: ${passed()} ms")
                        while (phone.feed.value.machines.any { !it.loaded }) {
                            delay(5)
                        }
                        println("all lists: ${passed()} ms, notice: ${phone.notice.value}")
                    }
                    assertEquals(count, phone.feed.value.machines.size)
                    delay(2_000)
                    phone.pause()
                    delay(500)
                }
            } finally {
                Dispatchers.resetMain()
            }
        }
    }
}
