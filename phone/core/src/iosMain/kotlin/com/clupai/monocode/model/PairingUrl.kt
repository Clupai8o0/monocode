@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.clupai.monocode.model

import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import platform.Foundation.NSURL
import platform.darwin.inet_pton
import platform.posix.AF_INET
import platform.posix.AF_INET6
import platform.posix.in6_addr
import platform.posix.in_addr

private val dnsLabel = Regex("[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?")

internal actual fun validPairingUrl(url: String, authority: String): Boolean
{
    // Foundation accepts escaped hosts, underscores and overflowing ports that URI.host rejects.
    val address = NSURL.URLWithString(url, encodingInvalidCharacters = false) ?: return false
    val host = if (authority.endsWith(']')) authority else authority.substringBeforeLast(':')
    if (host != authority) {
        val port = authority.substringAfterLast(':')
        if (port.any { it !in '0'..'9' } || port.toIntOrNull() !in 1..65535) {
            return false
        }
    }
    val literal = host.removeSurrounding("[", "]")
    if (!literal.equals(address.host?.removeSurrounding("[", "]"), ignoreCase = true)) {
        return false
    }
    if (host.startsWith('[')) {
        return memScoped { inet_pton(AF_INET6, literal, alloc<in6_addr>().ptr) == 1 }
    }
    val labels = host.removeSuffix(".").split('.')
    if (labels.size > 1 && labels.last().firstOrNull()?.isLetter() != true) {
        return memScoped { inet_pton(AF_INET, host, alloc<in_addr>().ptr) == 1 }
    }
    return labels.all { dnsLabel.matches(it) }
}
