package com.clupai.monocode

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.clupai.monocode.ui.AppRoot
import com.clupai.monocode.ui.FakePhoneModel

class MainActivity : ComponentActivity()
{
    private val model get() = (application as MonoApp).model

    override fun onCreate(savedInstanceState: Bundle?)
    {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            handle(intent)
        }
        // Debug builds only: `adb shell am start -n com.clupai.monocode/.MainActivity --ez demo true`
        // shows sample data, for screenshots without a host.
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val demo = debuggable && intent?.getBooleanExtra("demo", false) == true
        setContent {
            AppRoot(if (demo) FakePhoneModel() else model, onExit = { finish() })
        }
    }

    override fun onNewIntent(intent: Intent)
    {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onStart()
    {
        super.onStart()
        model.resume()
    }

    override fun onStop()
    {
        model.pause()
        super.onStop()
    }

    private fun handle(intent: Intent?)
    {
        val data = intent?.data ?: return
        if (data.scheme == "monocode" && data.host == "pair") {
            model.pairFromLink(
                data.getQueryParameter("url"),
                data.getQueryParameter("token"),
                data.getQueryParameter("name"),
            )
        }
    }
}
