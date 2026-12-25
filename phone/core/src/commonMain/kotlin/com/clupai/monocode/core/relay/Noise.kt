package com.clupai.monocode.core.relay

/**
 * The phone's half of the Noise handshakes in relay/PROTOCOL.md section 5, and the machine's half
 * so tests can answer. Same order as `startHandshake` / `answerHandshake` in `host/relay/noise.ts`.
 */
internal enum class HandshakeMode { Known, Code }

internal class PhoneHandshake(val message: ByteArray, private val finishWith: (ByteArray) -> HandshakeDone)
{
    fun finish(answer: ByteArray): HandshakeDone
    {
        return finishWith(answer)
    }
}

internal class HandshakeDone(
    val payload: ByteArray,
    val hash: ByteArray,
    private val outgoing: RecordCipher,
    private val incoming: RecordCipher,
)
{
    fun seal(plain: ByteArray): ByteArray = outgoing.seal(plain, ByteArray(0))

    fun open(record: ByteArray): ByteArray = incoming.open(record, ByteArray(0))
}

internal class MachineHandshake(
    val phoneKey: ByteArray,
    val payload: ByteArray,
    private val replyWith: (ByteArray) -> MachineReply,
)
{
    fun reply(answer: ByteArray): MachineReply = replyWith(answer)
}

internal class MachineReply(
    val message: ByteArray,
    val hash: ByteArray,
    private val outgoing: RecordCipher,
    private val incoming: RecordCipher,
)
{
    fun seal(plain: ByteArray): ByteArray = outgoing.seal(plain, ByteArray(0))

    fun open(record: ByteArray): ByteArray = incoming.open(record, ByteArray(0))
}

internal fun startHandshake(
    crypto: RelayCrypto,
    mode: HandshakeMode,
    prologue: ByteArray,
    staticPrivate: ByteArray,
    remoteStatic: ByteArray,
    payload: ByteArray,
    psk: ByteArray? = null,
    ephemeralPrivate: ByteArray? = null,
): PhoneHandshake
{
    val code = codeOf(mode, psk)
    requireKey(staticPrivate, "Invalid key")
    requireKey(remoteStatic, "Invalid public key")
    if (payload.size > 4096) {
        throw RelayCryptoException("Handshake payload is too large")
    }
    val transcript = Transcript(crypto, mode, prologue, remoteStatic)
    val ephemeral = ephemeralPrivate ?: crypto.random(32)
    requireKey(ephemeral, "Invalid key")
    val ephemeralPublic = crypto.publicKey(ephemeral)
    val staticPublic = crypto.publicKey(staticPrivate)
    transcript.mixEphemeral(ephemeralPublic, mode)
    transcript.mix(crypto.agree(ephemeral, remoteStatic))
    val identity = transcript.seal(staticPublic)
    transcript.mix(crypto.agree(staticPrivate, remoteStatic))
    if (code != null) {
        transcript.mixCode(code)
    }
    val message = ephemeralPublic + identity + transcript.seal(payload)
    return PhoneHandshake(message) { answer ->
        if (answer.size < 32 + 16) {
            throw RelayCryptoException("Handshake answer is too short")
        }
        val remote = answer.copyOfRange(0, 32)
        transcript.mixEphemeral(remote, mode)
        transcript.mix(crypto.agree(ephemeral, remote))
        transcript.mix(crypto.agree(staticPrivate, remote))
        val opened = transcript.open(answer.copyOfRange(32, answer.size))
        val (out, incoming) = transcript.split(phone = true)
        HandshakeDone(opened, transcript.hash.copyOf(), out, incoming)
    }
}

internal fun answerHandshake(
    crypto: RelayCrypto,
    mode: HandshakeMode,
    prologue: ByteArray,
    staticPrivate: ByteArray,
    message: ByteArray,
    psk: ByteArray? = null,
    ephemeralPrivate: ByteArray? = null,
): MachineHandshake
{
    val code = codeOf(mode, psk)
    requireKey(staticPrivate, "Invalid key")
    if (message.size < 32 + 32 + 16 + 16) {
        throw RelayCryptoException("Handshake is too short")
    }
    val staticPublic = crypto.publicKey(staticPrivate)
    val transcript = Transcript(crypto, mode, prologue, staticPublic)
    val remote = message.copyOfRange(0, 32)
    transcript.mixEphemeral(remote, mode)
    transcript.mix(crypto.agree(staticPrivate, remote))
    val splitAt = 32 + 32 + 16
    val phoneKey = transcript.open(message.copyOfRange(32, splitAt))
    if (phoneKey.size != 32) {
        throw RelayCryptoException("Invalid public key")
    }
    transcript.mix(crypto.agree(staticPrivate, phoneKey))
    if (code != null) {
        transcript.mixCode(code)
    }
    val payload = transcript.open(message.copyOfRange(splitAt, message.size))
    return MachineHandshake(phoneKey, payload) { answer ->
        if (answer.size > 4096) {
            throw RelayCryptoException("Handshake payload is too large")
        }
        val ephemeral = ephemeralPrivate ?: crypto.random(32)
        requireKey(ephemeral, "Invalid key")
        val ephemeralPublic = crypto.publicKey(ephemeral)
        transcript.mixEphemeral(ephemeralPublic, mode)
        transcript.mix(crypto.agree(ephemeral, remote))
        transcript.mix(crypto.agree(ephemeral, phoneKey))
        val sealed = transcript.seal(answer)
        val (out, incoming) = transcript.split(phone = false)
        MachineReply(ephemeralPublic + sealed, transcript.hash.copyOf(), out, incoming)
    }
}

internal fun prologueFor(mode: HandshakeMode, room: String): ByteArray
{
    val which = if (mode == HandshakeMode.Known) "1" else "2"
    return "monocode-relay/1\n$which\n$room".encodeToByteArray()
}

internal class RecordCipher(private val crypto: RelayCrypto, private val key: ByteArray)
{
    private var used = 0L

    fun seal(plain: ByteArray, associated: ByteArray): ByteArray
    {
        val sealed = crypto.seal(key, nonce(), plain, associated)
        used += 1
        return sealed
    }

    fun open(sealed: ByteArray, associated: ByteArray): ByteArray
    {
        if (sealed.size < 16) {
            throw RelayCryptoException("Sealed record is too short")
        }
        val plain = crypto.open(key, nonce(), sealed, associated)
        used += 1
        return plain
    }

    private fun nonce(): ByteArray
    {
        val nonce = ByteArray(12)
        var left = used
        for (index in 0 until 8) {
            nonce[4 + index] = (left and 0xff).toByte()
            left = left ushr 8
        }
        return nonce
    }
}

private class Transcript(
    private val crypto: RelayCrypto,
    private val modeName: String,
    prologue: ByteArray,
    remoteOrLocalStatic: ByteArray,
)
{
    var hash: ByteArray
    private var chain: ByteArray
    private var cipher: RecordCipher? = null

    init
    {
        val name = modeName.encodeToByteArray()
        hash = if (name.size <= 32) {
            name + ByteArray(32 - name.size)
        } else {
            crypto.sha256(name)
        }
        chain = hash.copyOf()
        mixHash(prologue)
        mixHash(remoteOrLocalStatic)
    }

    constructor(crypto: RelayCrypto, mode: HandshakeMode, prologue: ByteArray, remoteOrLocalStatic: ByteArray) :
        this(crypto, protocolName(mode), prologue, remoteOrLocalStatic)

    fun mixEphemeral(key: ByteArray, mode: HandshakeMode)
    {
        if (key.size != 32) {
            throw RelayCryptoException("Invalid public key")
        }
        mixHash(key)
        if (mode == HandshakeMode.Code) {
            mix(key)
        }
    }

    fun mix(secret: ByteArray)
    {
        val (next, key) = derive(chain, secret)
        chain = next
        cipher = RecordCipher(crypto, key)
    }

    fun mixCode(psk: ByteArray)
    {
        val derived = deriveThree(chain, psk)
        chain = derived[0]
        mixHash(derived[1])
        cipher = RecordCipher(crypto, derived[2])
    }

    fun seal(plain: ByteArray): ByteArray
    {
        val sealed = cipher?.seal(plain, hash) ?: throw RelayCryptoException("Handshake failed")
        mixHash(sealed)
        return sealed
    }

    fun open(sealed: ByteArray): ByteArray
    {
        val plain = cipher?.open(sealed, hash) ?: throw RelayCryptoException("Handshake failed")
        mixHash(sealed)
        return plain
    }

    /** The phone seals with the first key and opens with the second. The machine does the opposite. */
    fun split(phone: Boolean): Pair<RecordCipher, RecordCipher>
    {
        val derived = deriveThree(chain, ByteArray(0))
        val first = RecordCipher(crypto, derived[0])
        val second = RecordCipher(crypto, derived[1])
        return if (phone) first to second else second to first
    }

    private fun mixHash(data: ByteArray)
    {
        hash = crypto.sha256(hash + data)
    }

    private fun derive(chainKey: ByteArray, input: ByteArray): Pair<ByteArray, ByteArray>
    {
        val derived = deriveThree(chainKey, input)
        return derived[0] to derived[1]
    }

    private fun deriveThree(chainKey: ByteArray, input: ByteArray): List<ByteArray>
    {
        val temporary = crypto.hmac(chainKey, input)
        val first = crypto.hmac(temporary, byteArrayOf(1))
        val second = crypto.hmac(temporary, first + byteArrayOf(2))
        val third = crypto.hmac(temporary, second + byteArrayOf(3))
        return listOf(first, second, third)
    }
}

private fun protocolName(mode: HandshakeMode): String
{
    return if (mode == HandshakeMode.Known) {
        "Noise_IK_25519_ChaChaPoly_SHA256"
    } else {
        "Noise_IKpsk1_25519_ChaChaPoly_SHA256"
    }
}

private fun codeOf(mode: HandshakeMode, psk: ByteArray?): ByteArray?
{
    if (mode == HandshakeMode.Known) {
        if (psk != null) {
            throw RelayCryptoException("Invalid code")
        }
        return null
    }
    if (psk == null || psk.size != 32) {
        throw RelayCryptoException("Invalid code")
    }
    return psk
}

private fun requireKey(bytes: ByteArray, message: String)
{
    if (bytes.size != 32) {
        throw RelayCryptoException(message)
    }
}

internal fun readIntBE(bytes: ByteArray, at: Int): Int
{
    return ((bytes[at].toInt() and 0xff) shl 24) or
        ((bytes[at + 1].toInt() and 0xff) shl 16) or
        ((bytes[at + 2].toInt() and 0xff) shl 8) or
        (bytes[at + 3].toInt() and 0xff)
}

internal fun writeIntBE(bytes: ByteArray, at: Int, value: Int)
{
    bytes[at] = (value ushr 24).toByte()
    bytes[at + 1] = (value ushr 16).toByte()
    bytes[at + 2] = (value ushr 8).toByte()
    bytes[at + 3] = value.toByte()
}
