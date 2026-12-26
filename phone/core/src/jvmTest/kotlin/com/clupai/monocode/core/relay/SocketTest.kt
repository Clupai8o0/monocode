package com.clupai.monocode.core.relay

import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.io.IOException
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class SocketTest
{
    private val path = "/v1/phone/" + "r".repeat(43)
    private lateinit var server: MockWebServer

    /** What the server end saw: "bytes:..", "closing:code", and its socket. */
    private val seen = LinkedBlockingQueue<String>()
    private val peers = LinkedBlockingQueue<WebSocket>()

    @Before fun setUp()
    {
        server = MockWebServer()
        server.start()
    }

    @After fun tearDown()
    {
        generateSequence { peers.poll() }.forEach { it.cancel() }
        try {
            server.shutdown()
        } catch (_: java.io.IOException) {
            // A socket still winding down is not what a test is about.
        }
    }

    private fun url(): String = "ws://127.0.0.1:${server.port}$path"

    private fun accept()
    {
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response)
            {
                peers.add(webSocket)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString)
            {
                seen.add("bytes:" + bytes.utf8())
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String)
            {
                seen.add("closing:$code")
                webSocket.close(1000, null)
            }
        }))
    }

    private fun event(): String? = seen.poll(5, TimeUnit.SECONDS)

    private fun peer(): WebSocket = requireNotNull(peers.poll(5, TimeUnit.SECONDS)) { "no server socket" }

    private fun connected(block: suspend (RelaySocket, WebSocket) -> Unit) = runBlocking {
        accept()
        withTimeout(10_000) {
            val socket = openRelaySocket(url())
            try {
                block(socket, peer())
            } finally {
                socket.close()
            }
        }
    }

    private suspend fun closedBy(socket: RelaySocket): SocketClosed
    {
        try {
            socket.receive()
        } catch (closed: SocketClosed) {
            return closed
        }
        throw AssertionError("the socket is still open")
    }

    private fun refusedOpen()
    {
        runBlocking {
            withTimeout(10_000) {
                try {
                    openRelaySocket(url()).close()
                    fail("opened")
                } catch (_: IOException) {
                }
            }
        }
    }

    @Test fun binaryGoesBothWaysInOrderWithoutAnOrigin() = connected { socket, peer ->
        val words = List(20) { "record $it" }
        words.forEach { socket.send(it.encodeToByteArray()) }
        words.forEach { assertEquals("bytes:$it", event()) }
        words.forEach { peer.send(it.encodeToByteArray().toByteString()) }
        words.forEach { assertEquals(it, socket.receive().decodeToString()) }
        val request = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals(path, request.path)
        assertNull(request.getHeader("Origin"))
    }

    @Test fun anOversizedRecordClosesBeforeDelivery() = connected { socket, peer ->
        peer.send(ByteArray(32_801).toByteString())
        assertEquals(4413, closedBy(socket).code)
        assertEquals("closing:4413", event())
    }

    @Test fun aFullWindowFitsAgainAfterReadingIt() = connected { socket, peer ->
        val record = ByteArray(PART_BYTES + 5 + 16).toByteString()
        repeat(3) {
            repeat(WINDOW_BYTES / PART_BYTES) { peer.send(record) }
            repeat(WINDOW_BYTES / PART_BYTES) { assertEquals(record.size, socket.receive().size) }
        }
    }

    @Test fun aRelayThatKeepsSendingWithoutAReaderIsClosed() = connected { _, peer ->
        val record = ByteArray(32_800).toByteString()
        repeat(17) { peer.send(record) }
        assertEquals("closing:4429", event())
    }

    @Test fun emptyRecordsCannotFillTheQueue() = connected { socket, peer ->
        peer.send(ByteString.EMPTY)
        assertEquals(4400, closedBy(socket).code)
    }

    @Test fun serverCloseCodeAndReasonComeThrough() = connected { socket, peer ->
        peer.send("last".encodeToByteArray().toByteString())
        peer.close(4404, "1700000000000")
        assertEquals("last", socket.receive().decodeToString())
        val closed = closedBy(socket)
        assertEquals(4404, closed.code)
        assertEquals("1700000000000", closed.reason)
        assertEquals("closing:4404", event())
    }

    @Test fun textEndsItWith4400() = connected { socket, peer ->
        peer.send("hello")
        assertEquals(4400, closedBy(socket).code)
        assertEquals("closing:4400", event())
    }

    @Test fun closingTwiceIsFineAndSendThenThrows() = connected { socket, _ ->
        socket.close()
        socket.close()
        assertThrows(SocketClosed::class.java) { socket.send(byteArrayOf(1)) }
        assertEquals(1000, closedBy(socket).code)
        assertEquals("closing:1000", event())
    }

    @Test fun refusedUpgradeIsAnIOException()
    {
        server.enqueue(MockResponse().setResponseCode(429))
        refusedOpen()
    }

    @Test fun redirectIsNotFollowed()
    {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url(path).toString()))
        accept()
        refusedOpen()
        assertEquals(1, server.requestCount)
    }

    @Test fun cancellingWhileOpeningClosesTheConnection() = runBlocking {
        // A relay that takes the request and never answers, so the end of the connection can be watched.
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { silent ->
            silent.soTimeout = 5_000
            val opening = launch(Dispatchers.IO) { openRelaySocket("ws://127.0.0.1:${silent.localPort}$path") }
            silent.accept().use { accepted ->
                accepted.soTimeout = 3_000
                val input = accepted.getInputStream()
                val head = StringBuilder()
                while (!head.endsWith("\r\n\r\n")) {
                    val byte = input.read()
                    assertTrue("request cut short", byte >= 0)
                    head.append(byte.toChar())
                }
                withTimeout(5_000) { opening.cancelAndJoin() }
                val next = try {
                    input.read()
                } catch (_: java.net.SocketTimeoutException) {
                    throw AssertionError("still connected 3 s after the opening was cancelled")
                } catch (_: java.net.SocketException) {
                    -1
                }
                assertEquals(-1, next)
            }
        }
    }

    @Test fun onlyThePhonePathOverWssOrLoopback()
    {
        val room = "r".repeat(43)
        val good = listOf(
            "wss://host$path", "wss://host:8443$path", "ws://127.0.0.1$path", "ws://localhost:80$path",
            "ws://[::1]$path", "ws://[::1]:8787$path",
        )
        good.forEach { checkPhoneSocketUrl(it) }
        val bad = listOf(
            "ws://host$path", "ws://127.0.0.2$path", "http://localhost$path", "https://host$path", "wss://$path",
            "wss://host/v1/machine", "wss://host/v1/phone/", "wss://host/v1/phone/${room.dropLast(1)}",
            "wss://host/v1/phone/${room}r", "wss://host${path}/", "wss://host$path?x=1", "wss://host$path#f",
            "wss://host/x$path", "ws://[::1$path",
        )
        for (url in bad) {
            assertThrows(url, IOException::class.java) { checkPhoneSocketUrl(url) }
        }
    }

    @Test fun userInfoCannotDisguiseAPlainHostAsLoopback()
    {
        for (url in listOf("ws://127.0.0.1:80@example.com$path", "ws://localhost:x@example.com$path")) {
            assertThrows(url, IOException::class.java) { checkPhoneSocketUrl(url) }
        }
    }
}
