@file:OptIn(
    kotlinx.cinterop.ExperimentalForeignApi::class,
    kotlinx.cinterop.BetaInteropApi::class,
)

package com.clupai.monocode.core.relay

import kotlin.concurrent.Volatile
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.usePinned
import platform.CoreCrypto.CCHmac
import platform.CoreCrypto.CC_SHA256
import platform.CoreCrypto.CC_SHA256_DIGEST_LENGTH
import platform.CoreCrypto.kCCHmacAlgSHA256
import platform.Foundation.NSData
import platform.Foundation.create
import platform.Security.SecRandomCopyBytes
import platform.Security.kSecRandomDefault
import platform.posix.memcpy

/** CryptoKit, which Kotlin cannot call. The app sets one implementation before anything connects. */
interface AppleSeal
{
    fun agree(privateKey: NSData, publicKey: NSData): NSData?

    fun seal(key: NSData, nonce: NSData, plain: NSData, associated: NSData): NSData?

    fun open(key: NSData, nonce: NSData, sealed: NSData, associated: NSData): NSData?
}

@Volatile
private var appleSeal: AppleSeal? = null

/** The app sets this once, before anything connects. */
fun useAppleSeal(seal: AppleSeal)
{
    appleSeal = seal
}

internal actual fun relayCrypto(): RelayCrypto = IosRelayCrypto

private object IosRelayCrypto : RelayCrypto
{
    override fun agree(privateKey: ByteArray, publicKey: ByteArray): ByteArray
    {
        if (privateKey.size != 32 || publicKey.size != 32) {
            throw RelayCryptoException("Invalid key")
        }
        val shared = seal().agree(privateKey.toNSData(), publicKey.toNSData()).orCrypto("Invalid public key")
        if (shared.size != 32 || shared.all { it == 0.toByte() }) {
            throw RelayCryptoException("Invalid public key")
        }
        return shared
    }

    override fun seal(key: ByteArray, nonce: ByteArray, plain: ByteArray, associated: ByteArray): ByteArray
    {
        requireSeal(key, nonce)
        return seal().seal(key.toNSData(), nonce.toNSData(), plain.toNSData(), associated.toNSData())
            .orCrypto("The record could not be sealed")
    }

    override fun open(key: ByteArray, nonce: ByteArray, sealed: ByteArray, associated: ByteArray): ByteArray
    {
        requireSeal(key, nonce)
        if (sealed.size < 16) {
            throw RelayCryptoException("Sealed record is too short")
        }
        return seal().open(key.toNSData(), nonce.toNSData(), sealed.toNSData(), associated.toNSData())
            .orCrypto("The record could not be opened")
    }

    override fun sha256(data: ByteArray): ByteArray
    {
        val digest = ByteArray(CC_SHA256_DIGEST_LENGTH)
        digest.usePinned { output ->
            if (data.isEmpty()) {
                CC_SHA256(null, 0u, output.addressOf(0).reinterpret())
            } else {
                data.usePinned { input ->
                    CC_SHA256(input.addressOf(0), data.size.toUInt(), output.addressOf(0).reinterpret())
                }
            }
        }
        return digest
    }

    override fun hmac(key: ByteArray, data: ByteArray): ByteArray
    {
        val out = ByteArray(32)
        out.usePinned { mac ->
            useAddress(key) { keyPointer, keyLength ->
                useAddress(data) { dataPointer, dataLength ->
                    CCHmac(
                        kCCHmacAlgSHA256,
                        keyPointer,
                        keyLength,
                        dataPointer,
                        dataLength,
                        mac.addressOf(0),
                    )
                }
            }
        }
        return out
    }

    override fun random(size: Int): ByteArray
    {
        if (size < 0) {
            throw RelayCryptoException("Invalid length")
        }
        if (size == 0) {
            return ByteArray(0)
        }
        val bytes = ByteArray(size)
        val status = bytes.usePinned { pinned ->
            SecRandomCopyBytes(kSecRandomDefault, size.toULong(), pinned.addressOf(0))
        }
        if (status != 0) {
            throw RelayCryptoException("Random bytes are not available")
        }
        return bytes
    }

    private fun seal(): AppleSeal
    {
        return appleSeal ?: throw RelayCryptoException("This phone is too old for a direct connection")
    }

    private fun requireSeal(key: ByteArray, nonce: ByteArray)
    {
        if (key.size != 32 || nonce.size != 12) {
            throw RelayCryptoException("Invalid key")
        }
    }
}

private fun NSData?.orCrypto(message: String): ByteArray
{
    val data = this ?: throw RelayCryptoException(message)
    return data.toByteArray()
}

private inline fun useAddress(bytes: ByteArray, block: (kotlinx.cinterop.CPointer<kotlinx.cinterop.ByteVar>?, ULong) -> Unit)
{
    if (bytes.isEmpty()) {
        block(null, 0u)
        return
    }
    bytes.usePinned { pinned ->
        block(pinned.addressOf(0), bytes.size.toULong())
    }
}

internal fun ByteArray.toNSData(): NSData
{
    if (isEmpty()) {
        return NSData.create(bytes = null, length = 0u)
    }
    return usePinned { pinned ->
        NSData.create(bytes = pinned.addressOf(0), length = size.toULong())
    }
}

internal fun NSData.toByteArray(): ByteArray
{
    val count = length.toInt()
    if (count <= 0 || bytes == null) {
        return ByteArray(0)
    }
    val out = ByteArray(count)
    out.usePinned { pinned ->
        memcpy(pinned.addressOf(0), bytes, length)
    }
    return out
}
