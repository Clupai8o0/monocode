package com.clupai.monocode.core.relay

import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.NoSuchAlgorithmException
import java.security.SecureRandom
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

internal actual fun relayCrypto(): RelayCrypto = JvmRelayCrypto

private object JvmRelayCrypto : RelayCrypto
{
    private val random = SecureRandom()
    private val privatePrefix = byteArrayOf(
        0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
    )
    private val publicPrefix = byteArrayOf(
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
    )
    private val agreements = arrayOf("XDH", "X25519")
    private val ciphers = arrayOf("ChaCha20-Poly1305", "ChaCha20/Poly1305/NoPadding")

    @Volatile private var cipherChoice: Pair<String, String>? = null

    override fun agree(privateKey: ByteArray, publicKey: ByteArray): ByteArray
    {
        if (privateKey.size != 32 || publicKey.size != 32) {
            throw RelayCryptoException("Invalid key")
        }
        var missing = 0
        var rejected = false
        for (name in agreements) {
            try {
                val shared = agreeNamed(name, privateKey, publicKey)
                if (shared.size != 32 || shared.all { it == 0.toByte() }) {
                    throw RelayCryptoException("Invalid public key")
                }
                return shared.copyOf()
            } catch (_: NoSuchAlgorithmException) {
                missing += 1
            } catch (_: GeneralSecurityException) {
                rejected = true
            }
        }
        if (missing == agreements.size || !rejected) {
            throw RelayCryptoException("This phone is too old for a direct connection")
        }
        throw RelayCryptoException("Invalid public key")
    }

    override fun seal(key: ByteArray, nonce: ByteArray, plain: ByteArray, associated: ByteArray): ByteArray
    {
        return crypt(encrypt = true, key = key, nonce = nonce, data = plain, associated = associated)
    }

    override fun open(key: ByteArray, nonce: ByteArray, sealed: ByteArray, associated: ByteArray): ByteArray
    {
        if (sealed.size < 16) {
            throw RelayCryptoException("Sealed record is too short")
        }
        return crypt(encrypt = false, key = key, nonce = nonce, data = sealed, associated = associated)
    }

    override fun sha256(data: ByteArray): ByteArray
    {
        return try {
            java.security.MessageDigest.getInstance("SHA-256").digest(data)
        } catch (_: GeneralSecurityException) {
            throw RelayCryptoException("This phone is too old for a direct connection")
        }
    }

    override fun hmac(key: ByteArray, data: ByteArray): ByteArray
    {
        return try {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(key, "HmacSHA256"))
            mac.doFinal(data)
        } catch (_: GeneralSecurityException) {
            throw RelayCryptoException("This phone is too old for a direct connection")
        }
    }

    override fun random(size: Int): ByteArray
    {
        if (size < 0) {
            throw RelayCryptoException("Invalid length")
        }
        val bytes = ByteArray(size)
        if (size > 0) {
            random.nextBytes(bytes)
        }
        return bytes
    }

    private fun agreeNamed(name: String, privateKey: ByteArray, publicKey: ByteArray): ByteArray
    {
        val factory = KeyFactory.getInstance(name)
        val priv = factory.generatePrivate(PKCS8EncodedKeySpec(privatePrefix + privateKey))
        val pub = factory.generatePublic(X509EncodedKeySpec(publicPrefix + publicKey))
        val agreement = KeyAgreement.getInstance(name)
        agreement.init(priv)
        agreement.doPhase(pub, true)
        return agreement.generateSecret()
    }

    private fun crypt(
        encrypt: Boolean,
        key: ByteArray,
        nonce: ByteArray,
        data: ByteArray,
        associated: ByteArray,
    ): ByteArray
    {
        if (key.size != 32 || nonce.size != 12) {
            throw RelayCryptoException("Invalid key")
        }
        val cached = cipherChoice
        if (cached != null) {
            return try {
                cryptNamed(cached.first, cached.second, encrypt, key, nonce, data, associated)
            } catch (_: GeneralSecurityException) {
                throw RelayCryptoException("The record could not be processed")
            }
        }
        for (name in ciphers) {
            for (keyName in arrayOf("ChaCha20", name)) {
                try {
                    val out = cryptNamed(name, keyName, encrypt, key, nonce, data, associated)
                    cipherChoice = name to keyName
                    return out
                } catch (_: GeneralSecurityException) {
                    // Android and the JVM name this cipher differently.
                }
            }
        }
        throw RelayCryptoException("This phone is too old for a direct connection")
    }

    private fun cryptNamed(
        name: String,
        keyName: String,
        encrypt: Boolean,
        key: ByteArray,
        nonce: ByteArray,
        data: ByteArray,
        associated: ByteArray,
    ): ByteArray
    {
        val cipher = Cipher.getInstance(name)
        val mode = if (encrypt) Cipher.ENCRYPT_MODE else Cipher.DECRYPT_MODE
        cipher.init(mode, SecretKeySpec(key, keyName), IvParameterSpec(nonce))
        cipher.updateAAD(associated)
        return try {
            cipher.doFinal(data)
        } catch (_: AEADBadTagException) {
            throw RelayCryptoException("The record could not be opened")
        }
    }
}
