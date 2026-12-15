package com.clupai.monocode

import android.app.Application

/** Holds the one model so it outlives activity restarts (rotation, theme change). */
class MonoApp : Application()
{
    val model: RealPhoneModel by lazy { RealPhoneModel(this) }
}
