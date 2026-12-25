package com.clupai.monocode.ui

import android.net.Uri
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.RealPhoneModel

/** Opens a tapped `monocode://` link. It asks before it connects. */
fun RealPhoneModel.receive(link: Uri)
{
    when (link.host) {
        "pair" -> pairFromLink(
            link.getQueryParameter("url"),
            link.getQueryParameter("token"),
            link.getQueryParameter("name"),
        )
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
