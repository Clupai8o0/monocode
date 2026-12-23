package com.clupai.monocode.model

import com.clupai.monocode.core.Pairing
import kotlinx.coroutines.flow.MutableStateFlow

internal expect fun validPairingUrl(url: String, authority: String): Boolean

class PairingConfirmation(val address: String, val respond: (Boolean) -> Unit)

internal class PairingLinks(private val pair: (String, String, String) -> Unit)
{
    val confirmation = MutableStateFlow<PairingConfirmation?>(null)

    fun receive(current: Pairing?, candidate: Pairing): Boolean
    {
        // Never use the link's display name to identify a host. Reject
        // ambiguous addresses before offering a choice or sending a token.
        val url = candidate.baseUrl.trim()
        val scheme = url.substringBefore("://", "")
        val authority = url.substringAfter("://").substringBefore('/')
        if (scheme !in listOf("http", "https") || authority.isBlank() ||
            '@' in authority || '?' in url || '#' in url || !validPairingUrl(url, authority)) {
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
            prompt = PairingConfirmation("$scheme://$authority") { accepted ->
                if (confirmation.compareAndSet(prompt, null) && accepted) {
                    connect()
                }
            }
            confirmation.value = prompt
        }
        return true
    }
}
