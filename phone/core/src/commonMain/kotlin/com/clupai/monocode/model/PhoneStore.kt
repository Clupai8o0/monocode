package com.clupai.monocode.model

/** Small saved values for the current pairing. Only accessed on the main thread. */
interface PhoneStore
{
    fun get(key: String): String?

    /** Saves all of them in one step. A null value removes its key. */
    @Throws(Exception::class)
    fun put(values: Map<String, String?>)

    @Throws(Exception::class)
    fun clear()
}
