@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.clupai.monocode.core

import com.clupai.monocode.core.relay.toNSData
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.usePinned
import kotlinx.io.IOException
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.writeString
import platform.CoreCrypto.CC_SHA256
import platform.CoreCrypto.CC_SHA256_DIGEST_LENGTH
import platform.Foundation.NSData
import platform.Foundation.NSNumber
import platform.Foundation.NSURL
import platform.Foundation.NSURLIsExcludedFromBackupKey
import platform.posix.O_WRONLY
import platform.posix.close
import platform.posix.fsync
import platform.posix.open

/** One copy across the Swift bridge per new PNG, rather than a call for each byte. */
fun projectIconData(bytes: ByteArray): NSData = bytes.toNSData()

internal actual fun excludeDraftsFromBackup(directory: Path): Boolean
{
    val url = NSURL.fileURLWithPath(directory.toString(), isDirectory = true)
    return url.setResourceValue(NSNumber(bool = true), NSURLIsExcludedFromBackupKey, null)
}

internal actual fun sha256(bytes: ByteArray): ByteArray
{
    val digest = ByteArray(CC_SHA256_DIGEST_LENGTH)
    bytes.usePinned { input ->
        digest.usePinned { output ->
            val data = if (bytes.isEmpty()) null else input.addressOf(0)
            CC_SHA256(data, bytes.size.toUInt(), output.addressOf(0).reinterpret())
        }
    }
    return digest
}

internal actual fun listCacheFiles(dir: Path): Collection<Path>?
{
    return try {
        SystemFileSystem.list(dir)
    } catch (_: IOException) {
        null
    }
}

internal actual fun writeSynced(file: Path, text: String)
{
    SystemFileSystem.sink(file).buffered().use { it.writeString(text) }
    val fd = open(file.toString(), O_WRONLY)
    if (fd < 0) {
        throw IOException("Cannot open cache file for sync")
    }
    try {
        if (fsync(fd) != 0) {
            throw IOException("Cannot sync cache file")
        }
    } finally {
        close(fd)
    }
}
