package com.clupai.monocode

import com.clupai.monocode.core.Pairing
import java.net.URI
import kotlinx.coroutines.flow.MutableStateFlow

class PairingConfirmation(val address: String, val respond: (Boolean) -> Unit)

internal class PairingLinks(private val pair: (String, String, String) -> Unit)
{
    val confirmation = MutableStateFlow<PairingConfirmation?>(null)

    fun receive(current: Pairing?, candidate: Pairing): Boolean
    {
        // Never use the link's display name to identify a host. Reject
        // ambiguous addresses before offering a choice or sending a token.
        val uri = runCatching { URI(candidate.baseUrl.trim()) }.getOrNull() ?: return false
        if (uri.scheme !in listOf("http", "https") || uri.host.isNullOrBlank() ||
            uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
            uri.port == 0 || uri.port > 65535) {
            return false
        }
        fun connect()
        {
            pair(candidate.baseUrl, candidate.token, candidate.name)
        }
        if (current == null) {
            confirmation.value = null
            connect()
        } else {
            lateinit var prompt: PairingConfirmation
            prompt = PairingConfirmation("${uri.scheme}://${uri.rawAuthority}") { accepted ->
                if (confirmation.compareAndSet(prompt, null) && accepted) {
                    connect()
                }
            }
            confirmation.value = prompt
        }
        return true
    }
}
