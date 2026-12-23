package com.clupai.monocode.model

import java.net.URI

internal actual fun validPairingUrl(url: String, authority: String): Boolean
{
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    return uri.rawAuthority == authority && !uri.host.isNullOrBlank() && uri.port != 0 && uri.port <= 65535
}
