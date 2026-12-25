package com.clupai.monocode

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.clupai.monocode.model.PhoneStore
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val ALIAS = "monocode-phone"
private const val SEALED = "sealed:"
private const val IV_BYTES = 12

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

    /** Null when the keystore lost the key: the machines have to be connected again. */
    private fun open(key: String, text: String): String?
    {
        return try {
            val sealed = Base64.decode(text, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, sealed, 0, IV_BYTES))
            cipher.updateAAD(key.encodeToByteArray())
            cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES).decodeToString()
        } catch (_: Exception) {
            null
        }
    }

    private fun secretKey(): SecretKey
    {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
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
