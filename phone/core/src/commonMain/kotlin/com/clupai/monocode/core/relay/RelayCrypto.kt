package com.clupai.monocode.core.relay

/** A crypto failure. The message is safe to show: it never contains key material. */
internal class RelayCryptoException(message: String) : Exception(message)

internal interface RelayCrypto
{
    /** X25519. Throws on an all-zero result. A public key is agree(private, base point 9). */
    fun agree(privateKey: ByteArray, publicKey: ByteArray): ByteArray

    /** ChaCha20-Poly1305 with a 12-byte nonce; the 16-byte tag is at the end. */
    fun seal(key: ByteArray, nonce: ByteArray, plain: ByteArray, associated: ByteArray): ByteArray

    /** Throws when the tag is wrong. */
    fun open(key: ByteArray, nonce: ByteArray, sealed: ByteArray, associated: ByteArray): ByteArray

    fun sha256(data: ByteArray): ByteArray

    fun hmac(key: ByteArray, data: ByteArray): ByteArray

    fun random(size: Int): ByteArray
}

internal expect fun relayCrypto(): RelayCrypto

internal fun RelayCrypto.publicKey(privateKey: ByteArray): ByteArray
{
    val base = ByteArray(32)
    base[0] = 9
    return agree(privateKey, base)
}
