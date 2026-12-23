package com.clupai.monocode.core.learn

import platform.Foundation.NSURL

internal actual fun linkHost(url: String): String? = NSURL.URLWithString(url)?.host
