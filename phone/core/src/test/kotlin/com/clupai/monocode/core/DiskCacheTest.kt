package com.clupai.monocode.core

import java.io.File
import java.util.concurrent.Executors
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DiskCacheTest
{
    @get:Rule val folder = TemporaryFolder()

    @Test fun roundTripsProjectsListsAndFullSessionsAcrossInstances()
    {
        val dir = File(folder.root, "cache")
        val cache = DiskCache(dir)
        val projects = listOf(HostProject("p", "/p", "Project"))
        val summaries = listOf(SessionSummary("s", "p", pinned = true, needsInput = true, revision = 9))
        val value = session().copy(meta = SessionMeta("s", pendingQuestion = QuestionPrompt(1, questions = listOf(Question("q", prompt = "Color?")))))
        assertNull(cache.projects())
        assertNull(cache.sessions("p"))
        assertNull(cache.session("s"))
        cache.putProjects(projects)
        cache.putSessions("p", summaries)
        cache.putSession(value)
        val reopened = DiskCache(dir)
        assertEquals(projects, reopened.projects())
        assertEquals(summaries, reopened.sessions("p"))
        assertEquals(value, reopened.session("s"))
        assertEquals(setOf("projects.json", "sessions-p.json", "session-s.json"), dir.list()!!.toSet())
    }

    @Test fun corruptFilesAreDeletedAndMissingFilesReturnNull()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        for (name in listOf("projects.json", "sessions-p.json", "session-s.json")) {
            File(dir, name).writeText("{broken")
        }
        assertNull(cache.projects())
        assertNull(cache.sessions("p"))
        assertNull(cache.session("s"))
        assertTrue(dir.list()!!.isEmpty())
    }

    @Test fun sanitizesIdsAndClearRemovesAllCacheContents()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        cache.putSessions("../../p!?_1-", emptyList())
        cache.putSession(session().copy(meta = SessionMeta("../../s")))
        assertEquals(emptyList<SessionSummary>(), cache.sessions("../../p!?_1-"))
        assertEquals("../../s", cache.session("../../s")!!.meta.id)
        assertTrue(dir.list()!!.all { it.matches(Regex("[A-Za-z0-9_.-]+")) })
        File(dir, "leftover.tmp").writeText("partial")
        File(dir, "nested").mkdir()
        File(dir, "nested/leftover").writeText("old")
        cache.clear()
        assertNull(cache.session("../../s"))
        assertNull(cache.projects())
        assertTrue(!dir.exists() || dir.list()!!.isEmpty())
        cache.putProjects(emptyList())
        assertEquals(emptyList<HostProject>(), cache.projects())
    }

    @Test fun concurrentReadersAndWritersNeverSeePartialJson()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        val value = listOf(HostProject("p", "/p", "Project"))
        cache.putProjects(value)
        val pool = Executors.newFixedThreadPool(4)
        try {
            val tasks = (1..4).map {
                pool.submit {
                    repeat(30) {
                        cache.putProjects(value)
                        assertEquals(value, cache.projects())
                    }
                }
            }
            tasks.forEach { it.get() }
        } finally {
            pool.shutdownNow()
        }
    }
}
