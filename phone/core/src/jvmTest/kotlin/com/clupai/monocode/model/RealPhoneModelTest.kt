package com.clupai.monocode.model

import com.clupai.monocode.core.DESCRIPTOR
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.result
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class RealPhoneModelTest
{
    @get:Rule val folder = TemporaryFolder()

    private class MemoryStore : PhoneStore
    {
        val saved = mutableMapOf<String, String>()

        override fun get(key: String) = saved[key]

        override fun put(values: Map<String, String?>)
        {
            for ((key, value) in values) {
                if (value == null) {
                    saved.remove(key)
                } else {
                    saved[key] = value
                }
            }
        }

        override fun clear() = saved.clear()
    }

    @Test fun pairsRestoresProjectsBeforeNetworkAndUnpairs() = runBlocking {
        val main = StandardTestDispatcher()
        // Network and cache IO use real threads. Only drain the model's main queue.
        suspend fun awaitIo(ready: () -> Boolean)
        {
            withTimeout(5_000) {
                while (!ready()) {
                    main.scheduler.runCurrent()
                    delay(5)
                }
            }
        }

        Dispatchers.setMain(main)
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setBody(result(DESCRIPTOR)))
                server.enqueue(MockResponse().setBody(result("""[{"id":"p","cwd":"/p","name":"Project"}]""")))
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
                val url = server.url("/").toString().trimEnd('/')
                val token = "a".repeat(43)
                val projects = listOf(HostProject("p", "/p", "Project"))
                val store = MemoryStore()
                val first = RealPhoneModel(store, folder.root.path)
                first.resume()
                first.pair(url, token, "Phone")
                awaitIo { first.projects.value != null }
                assertEquals(Screen.Projects, first.screen.value)
                assertEquals(projects, first.projects.value)
                assertEquals(setOf("pairing", "host", "cacheId"), store.saved.keys)
                assertTrue(HostJson.decodeFromString<Pairing>(store.get("pairing")!!) == Pairing(url, token, "Phone"))
                val cacheId = store.get("cacheId")!!
                awaitIo { File(folder.root, "$cacheId/projects.json").isFile }
                first.pause()

                val restored = RealPhoneModel(store, folder.root.path)
                assertEquals(Screen.Projects, restored.screen.value)
                assertTrue(restored.pairing.value == first.pairing.value)
                assertEquals("Mac.local", restored.host.value?.name)
                assertEquals(projects, restored.projects.value)
                restored.resume()
                awaitIo { server.requestCount == 3 }
                assertEquals(projects, restored.projects.value)

                restored.unpair()
                awaitIo { restored.screen.value == Screen.Pair }
                assertTrue(store.saved.isEmpty())
                restored.pause()
            }
        } finally {
            Dispatchers.resetMain()
        }
    }
}
