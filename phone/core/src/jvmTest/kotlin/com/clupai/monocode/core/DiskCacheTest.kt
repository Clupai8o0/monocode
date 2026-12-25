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
    private val catalogFile = "catalog-v2.f64551fcd6f07823cb87971cfb91446425da18286b3ab1ef935e0cbd7a69f68a.json"

    @Test fun distinctFullIdsNeverShareCachedSessionsOrCatalogs()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        val first = "node:mac:foo.bar"
        val second = "node:mac:foobar"
        cache.putSessions(first, listOf(SessionSummary(first, first)))
        cache.putSessions(second, emptyList())
        cache.putSession(session().copy(meta = SessionMeta(first)))
        cache.putSession(session().copy(meta = SessionMeta(second)))
        cache.putCatalog(first, HostJson.decodeFromString<ModelCatalog>(MODEL_CATALOG))
        val reopened = DiskCache(dir)
        assertEquals(first, reopened.sessions(first)?.singleOrNull()?.id)
        assertEquals(first, reopened.session(first)?.meta?.id)
        assertEquals(second, reopened.session(second)?.meta?.id)
        assertNull(reopened.catalog(second))
    }

    @Test fun roundTripsCatalogAndLastPick()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        val catalog = HostJson.decodeFromString<ModelCatalog>(MODEL_CATALOG)
        val pick = NewSessionPick(
            "codex", "codex:fake-codex", mapOf("reasoningEffort" to "low", "fast" to "false"), "auto",
        )
        assertNull(cache.catalog("p1"))
        assertNull(cache.lastPick())
        cache.putCatalog("p1", catalog)
        cache.putLastPick(pick)
        val reopened = DiskCache(dir)
        assertEquals(catalog, reopened.catalog("p1"))
        assertEquals(pick, reopened.lastPick())
        assertEquals(setOf(catalogFile, "last-pick.json"), dir.list()!!.toSet())
    }

    @Test fun roundTripsTheChatList()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        val request = ChatRequest("question", "run-1", 2, "Pick", question = Question("q", prompt = "Color?"), count = 2)
        val value = MachineChats(
            listOf(HostProject("p", "/p", "Project")),
            listOf(ChatRow("s", "p", "Chat", status = "running", revision = 4, needsInput = true, request = request)),
            setOf("done"),
        )
        assertNull(cache.chats())
        cache.putChats(value)
        assertEquals(value, DiskCache(dir).chats())
    }

    @Test fun missingCatalogAndLastPickReturnNull()
    {
        val cache = DiskCache(folder.newFolder())
        assertNull(cache.catalog("p1"))
        assertNull(cache.lastPick())
    }

    @Test fun corruptCatalogAndLastPickReturnNullAndAreDeleted()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        for (invalid in listOf("{broken", "[]")) {
            File(dir, catalogFile).writeText(invalid)
            File(dir, "last-pick.json").writeText(invalid)
            assertNull(cache.catalog("p1"))
            assertNull(cache.lastPick())
            assertTrue(dir.list()!!.isEmpty())
        }
    }

    @Test fun unreadableCatalogAndLastPickReturnNull()
    {
        val dir = folder.newFolder()
        File(dir, catalogFile).mkdir()
        File(dir, "last-pick.json").mkdir()
        val cache = DiskCache(dir)
        assertNull(cache.catalog("p1"))
        assertNull(cache.lastPick())
    }

    @Test fun roundTripsProjectsListsAndFullSessionsAcrossInstances()
    {
        val dir = File(folder.root, "cache")
        val cache = DiskCache(dir)
        val projects = listOf(
            HostProject("p", "/p", "Project"),
            HostProject("node:m:p", "/p", "Project", ProjectMachine("m", "Mac", online = false, lastSeenAt = 1797508000000L)),
        )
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
        assertEquals(3, dir.list()!!.size)
    }

    @Test fun corruptFilesAreDeletedAndMissingFilesReturnNull()
    {
        val dir = folder.newFolder()
        val cache = DiskCache(dir)
        cache.putProjects(emptyList())
        cache.putSessions("p", emptyList())
        cache.putSession(session().copy(meta = SessionMeta("s")))
        dir.listFiles()!!.forEach { it.writeText("{broken") }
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
