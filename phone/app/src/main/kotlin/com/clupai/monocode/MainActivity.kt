package com.clupai.monocode

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.model.Screen
import com.clupai.monocode.ui.AppRoot
import com.clupai.monocode.ui.Locked

class MainActivity : ComponentActivity()
{
    /** Null while the keystore can't open the saved machines. */
    private val model get() = runCatching { (application as MonoApp).model }.getOrNull()
    private var demo = false
    /** A link that came while the keystore was closed; it is opened after "Try again". */
    private var waiting: Uri? = null
    private var locked = false

    override fun onCreate(savedInstanceState: Bundle?)
    {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Debug builds only: `adb shell am start -n com.clupai.monocode/.MainActivity --ez demo true`
        // shows sample data, for screenshots without a host.
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        demo = debuggable && intent?.getBooleanExtra("demo", false) == true
        if (!demo) {
            // From the recent apps comes the link that once started it, long used.
            val old = (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
            handle(when {
                savedInstanceState != null -> savedInstanceState.getString(WAITING)?.let(Uri::parse)
                old -> null
                else -> intent?.data
            })
        }
        val phone = if (demo) FakePhoneModel(Screen.Chats) else model
        locked = phone == null
        // The keystore can open between the two looks at it.
        if (!locked) {
            handle(waiting)
        }
        setContent {
            if (phone == null) {
                Locked(onRetry = { recreate() })
            } else {
                AppRoot(phone, onExit = { finish() })
            }
        }
    }

    override fun onNewIntent(intent: Intent)
    {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!demo) {
            handle(intent.data)
            // The keystore opened since: show what the link asks.
            if (locked && model != null) {
                recreate()
            }
        }
    }

    override fun onStart()
    {
        super.onStart()
        if (!demo) {
            model?.resume()
        }
    }

    override fun onStop()
    {
        if (!demo) {
            model?.pause()
        }
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle)
    {
        super.onSaveInstanceState(outState)
        outState.putString(WAITING, waiting?.toString())
    }

    private fun handle(data: Uri?)
    {
        // Opening the app from its icon brings no link, and leaves a waiting one alone.
        if (data?.scheme != "monocode") {
            return
        }
        val model = model
        waiting = if (model == null) data else null
        if (model == null) {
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

    private companion object
    {
        const val WAITING = "link-waiting"
    }
}
