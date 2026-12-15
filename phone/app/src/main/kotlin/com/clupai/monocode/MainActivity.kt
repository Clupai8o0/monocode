package com.clupai.monocode

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.clupai.monocode.ui.AppRoot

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
        setContent {
            AppRoot(model, onExit = { finish() })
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
