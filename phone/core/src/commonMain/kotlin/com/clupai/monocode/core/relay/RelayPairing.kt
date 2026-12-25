package com.clupai.monocode.core.relay

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlinx.serialization.Serializable

/** How a phone reaches one machine through a relay. The phone key is secret: it only goes into the Keychain. */
@Serializable
data class RelayPairing(
    val relay: String,
    val room: String,
    val machineKey: String,
    val phoneKey: String,
    val device: String = "",
    /** What the machine calls its engine. Every request names it. */
    val environment: String = "",
)
{
    override fun toString(): String
    {
        return "RelayPairing(relay=$relay, room=$room, machineKey=$machineKey, device=$device)"
    }
}

/** What a machine's code says (PROTOCOL.md section 2). [secret] works once. */
data class ConnectCode(
    val relay: String,
    val room: String,
    val machineKey: String,
    val secret: String,
    val name: String,
)
{
    override fun toString(): String
    {
        return "ConnectCode(relay=$relay, room=$room, machineKey=$machineKey, name=$name)"
    }

    companion object
    {
        private val keyPattern = Regex("^[A-Za-z0-9_-]{43}$")
        private val hostPattern = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*")

        /** The parts of a `monocode://connect` link, already percent-decoded. Null when anything is missing or malformed. */
        fun of(
            version: String?,
            relay: String?,
            room: String?,
            machineKey: String?,
            secret: String?,
            name: String?,
        ): ConnectCode?
        {
            if (version != "1" || relay == null || room == null || machineKey == null || secret == null) {
                return null
            }
            if (!isKey(room) || !isKey(machineKey) || !isKey(secret)) {
                return null
            }
            val address = normalizeRelay(relay) ?: return null
            return ConnectCode(address, room, machineKey, secret, cleanName(name))
        }

        /** A whole link, the way a machine passes one on. */
        fun parse(link: String): ConnectCode?
        {
            if (link.length > 2_048 || !link.startsWith("monocode://connect?")) {
                return null
            }
            val parts = link.substringAfter('?').split('&')
                .associate { it.substringBefore('=') to percentDecoded(it.substringAfter('=', "")) }
            return of(parts["v"], parts["r"], parts["i"], parts["m"], parts["s"], parts["n"])
        }

        private fun percentDecoded(value: String): String?
        {
            val raw = value.encodeToByteArray()
            val bytes = ByteArray(raw.size)
            var size = 0
            var at = 0
            while (at < raw.size) {
                if (raw[at] == '%'.code.toByte()) {
                    if (at + 2 >= raw.size) {
                        return null
                    }
                    val high = raw[at + 1].toInt().toChar().digitToIntOrNull(16) ?: return null
                    val low = raw[at + 2].toInt().toChar().digitToIntOrNull(16) ?: return null
                    bytes[size++] = (high * 16 + low).toByte()
                    at += 3
                } else {
                    bytes[size++] = raw[at++]
                }
            }
            return bytes.decodeToString(0, size)
        }

        private fun isKey(value: String): Boolean
        {
            if (!keyPattern.matches(value)) {
                return false
            }
            val bytes = decodeKey(value) ?: return false
            return bytes.size == 32
        }

        private fun normalizeRelay(value: String): String?
        {
            if (value.any { it.code > 127 || it == '@' || it == '?' || it == '#' || it.isWhitespace() }) {
                return null
            }
            if (value.endsWith("//") && value.count { it == '/' } > 3) {
                return null
            }
            val trimmed = if (value.endsWith("/")) value.dropLast(1) else value
            val rest = when {
                trimmed.startsWith("https://") -> trimmed.substring("https://".length)
                trimmed.startsWith("http://") -> trimmed.substring("http://".length)
                else -> return null
            }
            if (rest.isEmpty() || rest.contains('/')) {
                return null
            }
            val (host, port) = splitHost(rest) ?: return null
            if (port != null) {
                val number = port.toIntOrNull()
                if (port.isEmpty() || port.any { !it.isDigit() } || number == null || number !in 1..65535) {
                    return null
                }
            }
            val loopback = host == "127.0.0.1" || host == "localhost" || host == "[::1]"
            val https = trimmed.startsWith("https://")
            if (!https && !loopback) {
                return null
            }
            if (host != "[::1]" && !hostPattern.matches(host)) {
                return null
            }
            return trimmed
        }

        private fun splitHost(rest: String): Pair<String, String?>?
        {
            if (rest.startsWith("[")) {
                val end = rest.indexOf(']')
                if (end < 0) {
                    return null
                }
                val host = rest.substring(0, end + 1)
                val after = rest.substring(end + 1)
                if (after.isEmpty()) {
                    return host to null
                }
                if (!after.startsWith(":") || after.indexOf(':') != 0) {
                    return null
                }
                return host to after.substring(1)
            }
            val colon = rest.lastIndexOf(':')
            if (colon < 0) {
                return rest to null
            }
            if (rest.indexOf(':') != colon) {
                return null
            }
            return rest.substring(0, colon) to rest.substring(colon + 1)
        }

        private fun cleanName(name: String?): String
        {
            if (name == null) {
                return "Machine"
            }
            val kept = StringBuilder()
            for (ch in name) {
                val kind = ch.category
                val drop = ch.isISOControl() ||
                    kind == CharCategory.CONTROL ||
                    // The rest of these can turn text around. This one only joins emoji.
                    (kind == CharCategory.FORMAT && ch != '\u200D') ||
                    kind == CharCategory.PRIVATE_USE ||
                    kind == CharCategory.UNASSIGNED ||
                    kind == CharCategory.LINE_SEPARATOR ||
                    kind == CharCategory.PARAGRAPH_SEPARATOR
                if (!drop) {
                    kept.append(ch)
                }
            }
            return cutName(kept.toString()).ifEmpty { "Machine" }
        }
    }
}

/** At most 64 characters, never half of one. */
internal fun cutName(name: String): String
{
    val cut = name.trim().take(64)
    return if (cut.lastOrNull()?.isHighSurrogate() == true) cut.dropLast(1) else cut
}

data class Joined(val pairing: RelayPairing, val environmentId: String, val name: String)

@OptIn(ExperimentalEncodingApi::class)
private val keyEncoding = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT)

@OptIn(ExperimentalEncodingApi::class)
internal fun encodeKey(bytes: ByteArray): String
{
    return keyEncoding.encode(bytes)
}

@OptIn(ExperimentalEncodingApi::class)
internal fun decodeKey(value: String): ByteArray?
{
    return try {
        val bytes = keyEncoding.decode(value)
        if (bytes.size == 32) bytes else null
    } catch (_: IllegalArgumentException) {
        null
    }
}
