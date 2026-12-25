package com.clupai.monocode

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.ui.AppRoot

class MainActivity : ComponentActivity()
{
    private val model get() = (application as MonoApp).model
    private var demo = false

    override fun onCreate(savedInstanceState: Bundle?)
    {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Debug builds only: `adb shell am start -n com.clupai.monocode/.MainActivity --ez demo true`
        // shows sample data, for screenshots without a host.
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        demo = debuggable && intent?.getBooleanExtra("demo", false) == true
        if (!demo && savedInstanceState == null) {
            handle(intent)
        }
        val phone = if (demo) FakePhoneModel() else model
        setContent {
            AppRoot(phone, onExit = { finish() })
        }
    }

    override fun onNewIntent(intent: Intent)
    {
        super.onNewIntent(intent)
        if (!demo) {
            handle(intent)
        }
    }

    override fun onStart()
    {
        super.onStart()
        if (!demo) {
            model.resume()
        }
    }

    override fun onStop()
    {
        if (!demo) {
            model.pause()
        }
        super.onStop()
    }

    private fun handle(intent: Intent?)
    {
        val data = intent?.data ?: return
        if (data.scheme != "monocode") {
            return
        }
        when (data.host) {
            "pair" -> model.pairFromLink(
                data.getQueryParameter("url"),
                data.getQueryParameter("token"),
                data.getQueryParameter("name"),
            )
            "connect" -> model.connectFromLink(
                data.getQueryParameter("v"),
                data.getQueryParameter("r"),
                data.getQueryParameter("i"),
                data.getQueryParameter("m"),
                data.getQueryParameter("s"),
                data.getQueryParameter("n"),
            )
        }
    }
}
