package com.clupai.monocode.core.relay

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class NoiseTest
{
    private val crypto = relayCrypto()

    private fun hex(value: String): ByteArray = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content

    private fun vectors(): List<JsonObject>
    {
        val start = File(System.getProperty("user.dir")).absoluteFile
        val file = generateSequence(start) { it.parentFile }
            .map { File(it, "host/relay/noise-vectors.json") }
            .first { it.isFile }
        return Json.parseToJsonElement(file.readText()).jsonObject.getValue("vectors").jsonArray.map { it.jsonObject }
    }

    private fun modeOf(vector: JsonObject): HandshakeMode
    {
        return if (vector.text("protocol_name").contains("psk1")) HandshakeMode.Code else HandshakeMode.Known
    }

    private fun messages(vector: JsonObject): List<Pair<String, String>>
    {
        return vector.getValue("messages").jsonArray.map { it.jsonObject.text("payload") to it.jsonObject.text("ciphertext") }
    }

    private fun start(vector: JsonObject, psk: ByteArray? = null): PhoneHandshake
    {
        val mode = modeOf(vector)
        val code = psk ?: vector["init_psks"]?.let { hex(it.jsonArray[0].jsonPrimitive.content) }
        return startHandshake(
            crypto, mode, hex(vector.text("init_prologue")), hex(vector.text("init_static")),
            hex(vector.text("init_remote_static")), hex(messages(vector)[0].first), code,
            hex(vector.text("init_ephemeral")),
        )
    }

    private fun flip(bytes: ByteArray, at: Int): ByteArray
    {
        return bytes.copyOf().also { it[at] = (it[at].toInt() xor 1).toByte() }
    }

    private fun refused(block: () -> Unit)
    {
        assertThrows(RelayCryptoException::class.java) { block() }
    }

    @Test fun publishedVectorsFromThePhonesSide()
    {
        val all = vectors()
        assertEquals(setOf(HandshakeMode.Known, HandshakeMode.Code), all.map { modeOf(it) }.toSet())
        for (vector in all) {
            val name = vector.text("protocol_name")
            val messages = messages(vector)
            val phone = start(vector)
            assertEquals(name, messages[0].second, hex(phone.message))
            val done = phone.finish(hex(messages[1].second))
            assertEquals(name, messages[1].first, hex(done.payload))
            assertEquals(name, vector.text("handshake_hash"), hex(done.hash))
            assertTrue(name, messages.size > 4)
            messages.drop(2).forEachIndexed { index, (payload, ciphertext) ->
                if (index % 2 == 0) {
                    assertEquals("$name $index", ciphertext, hex(done.seal(hex(payload))))
                } else {
                    assertEquals("$name $index", payload, hex(done.open(hex(ciphertext))))
                }
            }
        }
    }

    @Test fun changedMessageTwoDoesNotOpen()
    {
        for (vector in vectors()) {
            val answer = hex(messages(vector)[1].second)
            for (at in listOf(0, 32, answer.size - 1)) {
                refused { start(vector).finish(flip(answer, at)) }
            }
            refused { start(vector).finish(answer.copyOf(47)) }
        }
    }

    @Test fun changedRecordDoesNotOpenAndLeavesTheCounter()
    {
        for (vector in vectors()) {
            val messages = messages(vector)
            val done = start(vector).finish(hex(messages[1].second))
            val (payload, ciphertext) = messages[3]
            val record = hex(ciphertext)
            refused { done.open(flip(record, 0)) }
            refused { done.open(flip(record, record.size - 1)) }
            refused { done.open(record.copyOf(15)) }
            assertEquals(payload, hex(done.open(record)))
            refused { done.open(record) }
        }
    }

    @Test fun wrongCodeSecretFails()
    {
        val vector = vectors().first { modeOf(it) == HandshakeMode.Code }
        val messages = messages(vector)
        val phone = start(vector, ByteArray(32) { 8 })
        assertNotEquals(messages[0].second, hex(phone.message))
        refused { phone.finish(hex(messages[1].second)) }
        refused {
            answerHandshake(
                crypto, HandshakeMode.Code, hex(vector.text("resp_prologue")), hex(vector.text("resp_static")),
                phone.message, hex(vector.getValue("resp_psks").jsonArray[0].jsonPrimitive.content),
            )
        }
    }

    @Test fun allZeroPublicKeyIsRefused()
    {
        refused { crypto.agree(ByteArray(32) { 1 }, ByteArray(32)) }
        refused {
            startHandshake(
                crypto, HandshakeMode.Known, ByteArray(0), ByteArray(32) { 1 }, ByteArray(32), ByteArray(0),
            )
        }
        for (vector in vectors()) {
            val answer = hex(messages(vector)[1].second)
            refused { start(vector).finish(ByteArray(32) + answer.copyOfRange(32, answer.size)) }
        }
    }

    @Test fun x25519MatchesRfc7748()
    {
        val alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        val bob = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
        val alicePublic = "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"
        val bobPublic = "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f"
        val shared = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
        assertEquals(alicePublic, hex(crypto.publicKey(alice)))
        assertEquals(bobPublic, hex(crypto.publicKey(bob)))
        assertEquals(shared, hex(crypto.agree(alice, hex(bobPublic))))
        assertEquals(shared, hex(crypto.agree(bob, hex(alicePublic))))
    }

    @Test fun chaCha20Poly1305MatchesRfc8439()
    {
        val plain = (
            "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, " +
                "sunscreen would be it."
            ).encodeToByteArray()
        val key = ByteArray(32) { (0x80 + it).toByte() }
        val nonce = hex("070000004041424344454647")
        val associated = hex("50515253c0c1c2c3c4c5c6c7")
        val expected = "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6" +
            "3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36" +
            "92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc" +
            "3ff4def08e4b7a9de576d26586cec64b6116" +
            "1ae10b594f09e26a7e902ecbd0600691"
        val sealed = crypto.seal(key, nonce, plain, associated)
        assertEquals(expected, hex(sealed))
        assertArrayEquals(plain, crypto.open(key, nonce, sealed, associated))
        refused { crypto.open(key, nonce, sealed, ByteArray(0)) }
    }
}
