package com.clupai.monocode.ui

import android.net.Uri
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.RealPhoneModel

internal const val NEEDS_HTTPS = "This phone needs an https link."

private val plainName = Regex("[A-Za-z0-9_-]+\\.?|[A-Za-z0-9_.-]+\\.local\\.?", RegexOption.IGNORE_CASE)
// A bare number can be read as an address written another way, so it is no name.
private val number = Regex("(\\d+|0x[0-9a-f]*)\\.?", RegexOption.IGNORE_CASE)
// No part starts with a spare zero: "010" is ten to some readers and eight to others.
private val ipv4 = Regex("((25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)")
private val ipv6 = Regex("\\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(%[A-Za-z0-9_.-]+)?]")

/**
 * Plain http is only for addresses that stay close: an IP address from a private range or the range private
 * networks between devices use (100.64 to 100.127), a name without a dot, or a `.local` name, as on the iPhone.
 * Anything written another way (escapes, other alphabets) is refused, as it could be read as another host.
 */
internal fun permitsAddress(address: String): Boolean
{
    val url = address.trim()
    if (!url.startsWith("http://", ignoreCase = true)) {
        return true
    }
    // A backslash ends the host too, as the connection reads it.
    val authority = url.substring("http://".length).split('/', '\\', '?', '#').first().substringAfterLast('@')
    val host = if (authority.startsWith("[")) {
        authority.substringBefore(']') + "]"
    } else {
        authority.substringBefore(':')
    }
    return ipv4.matches(host) && closeV4(host) || ipv6.matches(host) && closeV6(host) ||
        plainName.matches(host) && !number.matches(host)
}

/** This device, the local network, or a private network between devices. */
private fun closeV4(host: String): Boolean
{
    val (first, second) = host.split('.').map { it.toInt() }
    return when (first) {
        10, 127 -> true
        172 -> second in 16..31
        192 -> second == 168
        169 -> second == 254
        100 -> second in 64..127
        else -> false
    }
}

/** The same for the longer addresses: this device (`::1`), one link (`fe80::/10`) or a private range (`fc00::/7`). */
private fun closeV6(host: String): Boolean
{
    val address = host.removeSurrounding("[", "]").substringBefore('%').lowercase()
    if (address == "::1") {
        return true
    }
    val first = address.substringBefore(':').takeIf { it.length == 4 }?.toIntOrNull(16) ?: return false
    return first and 0xffc0 == 0xfe80 || first and 0xfe00 == 0xfc00
}

/** Opens a tapped `monocode://` link. It asks before it connects. */
fun RealPhoneModel.receive(link: Uri)
{
    when (link.host) {
        "pair" -> {
            val url = link.getQueryParameter("url")
            if (url != null && !permitsAddress(url)) {
                showNotice(NEEDS_HTTPS)
                return
            }
            pairFromLink(url, link.getQueryParameter("token"), link.getQueryParameter("name"))
        }
        "connect" -> connectFromLink(
            link.getQueryParameter("v"),
            link.getQueryParameter("r"),
            link.getQueryParameter("i"),
            link.getQueryParameter("m"),
            link.getQueryParameter("s"),
            link.getQueryParameter("n"),
        )
    }
}

/** Text from a scanned code or a pasted link, treated like a tapped link. */
fun PhoneModel.receive(text: String)
{
    dismissNotice()
    val link = Uri.parse(text.trim())
    if (link.scheme != "monocode" || link.host != "connect" && link.host != "pair") {
        showNotice("That isn't a MonoCode code.")
        return
    }
    (this as? RealPhoneModel)?.receive(link)
}
