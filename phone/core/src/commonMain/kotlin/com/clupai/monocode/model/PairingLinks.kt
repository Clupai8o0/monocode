package com.clupai.monocode.model

import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.relay.ConnectCode
import kotlinx.coroutines.flow.MutableStateFlow

internal expect fun validPairingUrl(url: String, authority: String): Boolean

/** [name] is what the link calls the machine: shown, never trusted. [address] is where it really connects. */
class PairingConfirmation(val address: String, val name: String? = null, val respond: (Boolean) -> Unit)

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
            ask("$scheme://$authority", null, ::connect)
        }
        return true
    }

    /** Any page can open such a link, so even the first one asks. */
    fun receive(code: ConnectCode, connect: (ConnectCode) -> Unit)
    {
        ask(code.relay, code.name) { connect(code) }
    }

    private fun ask(address: String, name: String?, connect: () -> Unit)
    {
        lateinit var prompt: PairingConfirmation
        prompt = PairingConfirmation(address, name) { accepted ->
            if (confirmation.compareAndSet(prompt, null) && accepted) {
                connect()
            }
        }
        confirmation.value = prompt
    }
}
