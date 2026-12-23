package com.clupai.monocode.model

import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.ProjectMachine
import com.clupai.monocode.core.SessionSummary
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.advanceUntilIdle
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ProjectActivityTest
{
    @Test fun retriesNetworkFailuresWithBoundedBackoffUntilUnauthorized() = runTest {
        val calls = mutableListOf<Long>()
        val errors = mutableListOf<HostError>()
        watchProjects(failed = { errors.add(it) }) { healthy ->
            calls.add(testScheduler.currentTime)
            when (calls.size) {
                8 -> healthy()
                9 -> throw HostError.Unauthorized("revoked")
                10 -> error("retried a revoked token")
            }
            throw HostError.Network("offline")
        }
        assertEquals(listOf(0L, 1000L, 3000L, 7000L, 15000L, 31000L, 61000L, 91000L, 92000L), calls)
        assertTrue(errors.last() is HostError.Unauthorized)
    }

    @Test fun leavingProjectsCancelsTheRetry() = runTest {
        var attempts = 0
        val job = launch {
            watchProjects(failed = {}) {
                attempts++
                throw HostError.Network("offline")
            }
        }
        runCurrent()
        assertTrue(job.isActive)
        job.cancel()
        advanceUntilIdle()
        assertEquals(1, attempts)
    }

    @Test fun ranksAcrossMachinesByVisibleSessionTimeAndKeepsTiesStable() = runTest {
        val local = HostProject("p", "/p", "Project", ProjectMachine("v", "vivobook", lastSeenAt = 999))
        val remote = HostProject("node:m:p", "/p", "Project", ProjectMachine("m", "Mac", online = false))
        val empty = local.copy(id = "q")
        val projects = listOf(empty, local, remote)
        val activity = ProjectActivity()
        val loaded = mutableListOf<String>()
        activity.fillMissing(projects) { id ->
            loaded.add(id)
            when (id) {
                local.id -> listOf(
                    SessionSummary("s", id, updatedAt = 100),
                    SessionSummary("a", id, updatedAt = 300, archived = true),
                )
                remote.id -> listOf(
                    SessionSummary("node:m:s1", id, updatedAt = 50, pinned = true),
                    SessionSummary("node:m:s2", id, updatedAt = 200),
                )
                else -> emptyList()
            }
        }
        assertEquals(listOf(remote, local, empty), activity.sorted(projects))
        activity.record(local.id, listOf(SessionSummary("s", local.id, updatedAt = 200)))
        activity.fillMissing(projects) { error("A watch refresh must not reload known summaries") }
        assertEquals(projects.map { it.id }, loaded)
        assertEquals(listOf(local, remote, empty), activity.sorted(projects))
    }

    @Test fun legacyHostKeepsItsOrderWithoutExtraRequests() = runTest {
        val projects = listOf(HostProject("b", "/b", "B"), HostProject("a", "/a", "A"))
        val activity = ProjectActivity()
        activity.record("a", listOf(SessionSummary("s", "a", updatedAt = 200)))
        activity.fillMissing(projects) { error("Legacy hosts do not need a merged list") }
        assertEquals(projects, activity.sorted(projects))
    }
}
