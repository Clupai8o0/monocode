package com.clupai.monocode

import android.app.Application
import android.content.Context
import android.os.Build
import com.clupai.monocode.model.PhoneStore
import com.clupai.monocode.model.RealPhoneModel
import java.io.File

/** Holds the one model so it outlives activity restarts (rotation, theme change). */
class MonoApp : Application()
{
    val model: RealPhoneModel by lazy {
        RealPhoneModel(AndroidPhoneStore(this), File(filesDir, "host-cache").path, Build.MODEL)
    }
}

private class AndroidPhoneStore(context: Context) : PhoneStore
{
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    override fun get(key: String): String? = prefs.getString(key, null)

    override fun put(values: Map<String, String?>)
    {
        val edit = prefs.edit()
        for ((key, value) in values) {
            edit.putString(key, value)
        }
        edit.apply()
    }

    override fun clear()
    {
        prefs.edit().clear().apply()
    }
}
