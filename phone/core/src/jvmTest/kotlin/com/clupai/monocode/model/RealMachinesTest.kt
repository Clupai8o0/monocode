package com.clupai.monocode.model

import com.clupai.monocode.core.Link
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
 * the first engine's link in MONOCODE_CONNECT_ALL and the number of engines in MONOCODE_CONNECT_COUNT. With a path in
 * MONOCODE_CONNECT_AGAIN the phone is removed in between: the file appears then, with a new link of the first engine.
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

    private suspend fun scanAgain(phone: RealPhoneModel, file: java.io.File, count: Int)
    {
        withTimeout(60_000) {
            while (!file.exists()) {
                delay(50)
            }
            var start = System.nanoTime()
            fun passed() = (System.nanoTime() - start) / 1_000_000
            fun online() = phone.feed.value.machines.count { it.link is Link.Online }
            // Scanned at once, the phone finds out about the others only after that.
            val early = System.getenv("MONOCODE_CONNECT_EARLY") != null
            while (!early && online() > 0) {
                delay(5)
            }
            println("removed: noticed in ${passed()} ms")
            start = System.nanoTime()
            val code = ConnectCode.parse(file.readText().trim())!!
            phone.connectFromLink("1", code.relay, code.room, code.machineKey, code.secret, code.name)
            phone.pairingConfirmation.value!!.respond(true)
            var back = 0L
            while (early && passed() < 20_000) {
                if (online() < count) {
                    back = 0
                } else if (back == 0L) {
                    back = passed()
                }
                delay(5)
            }
            while (online() < count) {
                delay(5)
            }
            println("all back: ${if (early) back else passed()} ms")
        }
        assertEquals(count, phone.machines.value.size)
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
                    System.getenv("MONOCODE_CONNECT_AGAIN")?.let { scanAgain(phone, java.io.File(it), count) }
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
