package com.clupai.monocode

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import com.clupai.monocode.model.PhoneStore
import java.io.IOException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val ALIAS = "monocode-phone"
private const val SEALED = "sealed:"
private const val IV_BYTES = 12
private const val TRIES = 3
private const val TRY_AGAIN_MS = 100L

/** The values that hold a token or this phone's own key. The others are names and ids. */
private val SECRET = setOf("pairing", "others")

/** Saved values. The secret ones are encrypted with a key that can't leave this phone's keystore. */
internal class AndroidPhoneStore(context: Context) : PhoneStore
{
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    override fun get(key: String): String?
    {
        val value = prefs.getString(key, null) ?: return null
        if (key !in SECRET) {
            return value
        }
        if (value.startsWith(SEALED)) {
            return open(key, value.removePrefix(SEALED))
        }
        // Saved by an older version. commit, so the plain one is gone from the disk now.
        try {
            prefs.edit().putString(key, seal(key, value)).commit()
        } catch (_: Exception) {
            // The keystore isn't ready. The next start tries again.
        }
        return value
    }

    override fun put(values: Map<String, String?>)
    {
        val edit = prefs.edit()
        for ((key, value) in values) {
            edit.putString(key, if (value != null && key in SECRET) seal(key, value) else value)
        }
        edit.apply()
    }

    override fun clear()
    {
        prefs.edit().clear().apply()
    }

    private fun seal(key: String, value: String): String
    {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        cipher.updateAAD(key.encodeToByteArray())
        val sealed = cipher.iv + cipher.doFinal(value.encodeToByteArray())
        return SEALED + Base64.encodeToString(sealed, Base64.NO_WRAP)
    }

    /**
     * Null when the key that sealed it is gone: the machines have to be connected again. Any other error may pass, and
     * must not look like a phone without machines.
     */
    private fun open(key: String, text: String): String?
    {
        var tries = 0
        while (true) {
            try {
                val sealed = Base64.decode(text, Base64.NO_WRAP)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, savedKey() ?: return null, GCMParameterSpec(128, sealed, 0, IV_BYTES))
                cipher.updateAAD(key.encodeToByteArray())
                return cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES).decodeToString()
            } catch (error: Exception) {
                if (error.meansLost()) {
                    return null
                }
                tries += 1
                if (tries == TRIES) {
                    throw IOException("Can't open this phone's saved machines", error)
                }
                Thread.sleep(TRY_AGAIN_MS)
            }
        }
    }

    private fun Exception.meansLost(): Boolean
    {
        return this is AEADBadTagException || this is BadPaddingException || this is UnrecoverableKeyException ||
            this is KeyPermanentlyInvalidatedException || this is IllegalArgumentException
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun savedKey(): SecretKey? = keyStore().getKey(ALIAS, null) as? SecretKey

    private fun secretKey(): SecretKey
    {
        try {
            savedKey()?.let { return it }
        } catch (_: UnrecoverableKeyException) {
            // It can never be used again, and would stop every save.
            keyStore().deleteEntry(ALIAS)
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, purposes)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }
}
