package com.clupai.monocode.model

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostError
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.WatchResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal suspend fun watchProjects(
    failed: (HostError) -> Unit,
    watch: suspend (onHealthy: () -> Unit) -> Unit,
)
{
    var retryMs = 1_000L
    while (currentCoroutineContext().isActive) {
        try {
            watch { retryMs = 1_000L }
            return // A legacy host without a watch needs only the initial list.
        } catch (error: HostError) {
            failed(error)
            if (error is HostError.Unauthorized) {
                return
            }
            delay(retryMs)
            retryMs = (retryMs * 2).coerceAtMost(30_000L)
        }
    }
}

/** Project ids include the node prefix. Machine heartbeats say nothing about recent work. */
internal class ProjectActivity
{
    private val latest = mutableMapOf<String, Long>()

    fun record(projectId: String, sessions: List<SessionSummary>)
    {
        latest[projectId] = sessions.filterNot { it.archived }.maxOfOrNull { it.updatedAt } ?: 0L
    }

    fun sorted(projects: List<HostProject>): List<HostProject>
    {
        if (projects.none { it.machine != null }) {
            return projects
        }
        return projects.sortedByDescending { latest[it.id] ?: 0L }
    }

    /** Only Projects needs its own watch. Sessions and Chat already watch the same list revision. */
    suspend fun watch(
        client: HostClient,
        watchEmpty: Boolean,
        onHealthy: () -> Unit,
        listed: (List<HostProject>) -> Unit,
        publish: suspend (List<HostProject>) -> Unit,
    ) =
        coroutineScope {
            var watch: WatchResult? = null
            var ranking: Job? = null
            var rows: List<HostProject>
            while (isActive) {
                rows = client.projects()
                listed(rows)
                publish(sorted(rows))
                if (rows.none { it.machine != null } && !(rows.isEmpty() && watchEmpty)) {
                    break
                }
                if (ranking?.isActive != true) {
                    ranking = launch {
                        fillMissing(rows, client::sessions)
                        // A watch may have refreshed the machines while the summaries loaded.
                        publish(sorted(rows))
                    }
                }
                // A quiet watch expires, so a Mac that simply lost power can still be marked offline.
                watch = client.watch(emptyMap(), watch?.listRevision, watch?.bootId)
                onHealthy()
            }
        }

    /**
     * projects.list has no activity timestamps. After drawing the merged list, read missing
     * summaries one project at a time. The live list keeps opened projects current thereafter.
     */
    suspend fun fillMissing(projects: List<HostProject>, sessions: suspend (String) -> List<SessionSummary>)
    {
        if (projects.size < 2 || projects.none { it.machine != null }) {
            return
        }
        for (project in projects) {
            if (project.id in latest) {
                continue
            }
            try {
                record(project.id, sessions(project.id))
            } catch (error: HostError) {
                // Ranking is best effort. The project watch owns the host link.
                println("Could not rank project ${project.id}")
                if (error !is HostError.Remote) {
                    return
                }
            }
        }
    }
}
