package com.clupai.monocode.core

import java.io.File

/**
 * Last-known host data as JSON files under [dir], so screens draw before the network answers.
 * Files: `projects.json`, `sessions-<projectId>.json`, `session-<sessionId>.json` (ids are sanitised to
 * `[A-Za-z0-9_-]`). Writes go to a temp file then rename, so a crash never leaves half a file.
 * Reads return null on a missing or unreadable file (and delete an unreadable one). Thread-safe.
 * [clear] removes everything (used on unpair).
 */
class DiskCache(private val dir: File)
{
    fun projects(): List<HostProject>? = TODO()
    fun putProjects(value: List<HostProject>): Unit = TODO()
    fun sessions(projectId: String): List<SessionSummary>? = TODO()
    fun putSessions(projectId: String, value: List<SessionSummary>): Unit = TODO()
    fun session(sessionId: String): HostSession? = TODO()
    fun putSession(value: HostSession): Unit = TODO()
    fun clear(): Unit = TODO()
}
