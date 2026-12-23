package com.clupai.monocode.core

import java.io.File
import java.security.MessageDigest
import kotlinx.io.files.Path

fun DiskCache(dir: File): DiskCache = DiskCache(dir.path)

internal actual fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

// kotlinx-io 0.9.3 on JVM returns an empty list even when File.list() fails.
internal actual fun listCacheFiles(dir: Path): Collection<Path>? =
    File(dir.toString()).list()?.map { Path(dir, it) }

// Android disables backups in its manifest.
internal actual fun excludeDraftsFromBackup(directory: Path): Boolean = true

internal actual fun writeSynced(file: Path, text: String)
{
    File(file.toString()).outputStream().use { output ->
        output.write(text.toByteArray(Charsets.UTF_8))
        output.fd.sync()
    }
}
