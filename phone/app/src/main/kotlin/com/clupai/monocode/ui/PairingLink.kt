package com.clupai.monocode.ui

import android.net.Uri
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.RealPhoneModel

internal const val NEEDS_HTTPS = "This phone needs an https link."

private val plainName = Regex("[A-Za-z0-9_-]+\\.?|[A-Za-z0-9_.-]+\\.local\\.?", RegexOption.IGNORE_CASE)
private val ipv4 = Regex("((25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(25[0-5]|2[0-4]\\d|1?\\d?\\d)")
private val ipv6 = Regex("\\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(%[A-Za-z0-9_.-]+)?]")

/**
 * Plain http is only for addresses that stay close: an IP address, a name without a dot, or a `.local` name, as on
 * the iPhone. Anything written another way (escapes, other alphabets) is refused, as it could be read as another host.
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
    return ipv4.matches(host) || ipv6.matches(host) || plainName.matches(host)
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
