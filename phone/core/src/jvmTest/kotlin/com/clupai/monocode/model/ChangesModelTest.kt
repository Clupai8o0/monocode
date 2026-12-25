package com.clupai.monocode.model

import com.clupai.monocode.core.GitFile
import com.clupai.monocode.core.GitIndex
import com.clupai.monocode.core.GitPatch
import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HubAnswer
import com.clupai.monocode.core.HubTransport
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.parseObject
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.io.IOException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test

internal class Refused(message: String) : Exception(message)

/** The machine has no room for one more question. */
internal class Busy : Exception()

/** [handle] gives the result's JSON. It may throw [Refused], [Busy] or [IOException]. */
internal class FakeHub(private val handle: suspend (String, JsonObject) -> String) : HubTransport
{
    val asked = CopyOnWriteArrayList<Pair<String, JsonObject>>()
    val host = HostClient(Pairing("http://fake", "token", "Fake"), this)

    fun calls(method: String) = asked.filter { it.first == method }.map { it.second }

    override suspend fun post(url: String, token: String, body: String): HubAnswer
    {
        val request = parseObject(body)
        val method = request.getValue("method").jsonPrimitive.content
        if (method == "environment.describe") {
            return HubAnswer(200, """{"result":{"protocolVersion":1,"environmentId":"fake","name":"Fake"}}""")
        }
        val params = request.getValue("params").jsonObject
        asked += method to params
        return try {
            HubAnswer(200, """{"result":${handle(method, params)}}""")
        } catch (error: Refused) {
            HubAnswer(400, buildJsonObject { put("error", error.message) }.toString())
        } catch (_: Busy) {
            HubAnswer(503, """{"error":"Host is busy; retry shortly"}""")
        }
    }
}

internal fun JsonObject.text(name: String): String = get(name)?.jsonPrimitive?.content.orEmpty()

/** A scope on the test's own thread, which stands in for the main thread. */
internal fun modelTest(
    uncaught: MutableList<Throwable> = mutableListOf(),
    block: suspend (CoroutineScope) -> Unit,
) = runBlocking {
    val job = SupervisorJob()
    val scope = CoroutineScope(coroutineContext + job + CoroutineExceptionHandler { _, error -> uncaught += error })
    try {
        block(scope)
    } finally {
        job.cancelAndJoin()
    }
}

internal suspend fun until(done: () -> Boolean)
{
    withTimeout(3_000) {
        while (!done()) {
            delay(5)
        }
    }
}

class ChangesModelTest
{
    private val file = GitFile("a.kt", "modified")
    private val clean = GitIndex(
        branch = "work", head = "h1", remote = "origin", upstream = "origin/work", defaultBranch = "main",
        headPushed = true,
    )

    private class Repo(@Volatile var index: GitIndex)
    {
        @Volatile var act: suspend (String) -> String = { "null" }

        val hub = FakeHub { method, params ->
            when (method) {
                "git.index" -> HostJson.encodeToString(index)
                "git.patch" -> HostJson.encodeToString(GitPatch(params.text("path"), "@@ -1 +1 @@\n+x"))
                "git.action" -> act(params.text("action"))
                else -> throw Refused("not here")
            }
        }

        fun actions() = hub.calls("git.action").map { it.text("action") }
    }

    private class Kept : ChangesKeeper
    {
        override var message = ""
        val over = mutableListOf<ChangesModel>()
        val failures = mutableListOf<String>()

        override fun over(model: ChangesModel)
        {
            over += model
        }

        override fun failed(said: String)
        {
            failures += said
        }
    }

    private val kept = Kept()

    private suspend fun model(repo: Repo, scope: CoroutineScope): ChangesModel
    {
        val model = ChangesModel(repo.hub.host, scope, WorkFolder("p"), kept, 100.milliseconds)
        model.load()
        until { model.state.value.index != null }
        return model
    }

    private fun ChangesModel.commit(text: String)
    {
        message = text
        commit()
    }

    private fun next(index: GitIndex, pullRequest: String? = null) =
        ChangesState(index = index, pullRequest = pullRequest).next

    @Test fun theNextStepFollowsTheFolder()
    {
        assertEquals(GitStep.COMMIT, next(clean.copy(files = listOf(file))))
        assertNull(next(clean.copy(remote = null)))
        assertEquals(GitStep.PUSH, next(clean.copy(ahead = 1)))
        assertEquals(GitStep.PULL_REQUEST, next(clean.copy(aheadOfDefault = 2)))
        assertNull(next(clean.copy(branch = "main", upstream = "origin/main", aheadOfDefault = 2)))
        assertEquals(GitStep.PUSH, next(clean.copy(upstream = null, headPushed = false)))
        assertNull(next(clean.copy(aheadOfDefault = 2), "https://github.com/a/b/pull/1"))
        assertNull(next(clean))
        assertNull(ChangesState().next)
    }

    @Test fun commitTakesTheListThatWasSeenAndReadsAgain() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file), stamp = "s1"))
        repo.act = {
            repo.index = clean.copy(head = "h2", ahead = 1)
            "null"
        }
        val model = model(repo, scope)
        model.commit("  Fix it \n")
        assertEquals(GitStep.COMMIT, model.state.value.busy)
        until { model.state.value.busy == null }
        val sent = repo.hub.calls("git.action").single()
        assertEquals(listOf("commitAll", "Fix it", "s1"), listOf("action", "message", "stamp").map { sent.text(it) })
        assertEquals(2, repo.hub.calls("git.index").size)
        assertEquals(1, model.state.value.commits)
        assertEquals("h2", model.state.value.index?.head)
        assertNull(model.state.value.error)
        assertEquals("", kept.message)
    }

    @Test fun aRefusedCommitShowsOnlyTheUsefulLine() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file)))
        repo.act = { throw Refused("Command failed: git commit -m x\nhint: something\npre-commit: tests failed") }
        val model = model(repo, scope)
        model.commit("x")
        until { model.state.value.busy == null }
        assertEquals("pre-commit: tests failed", model.state.value.error)
        assertEquals(0, model.state.value.commits)
        assertEquals("x", kept.message)
        assertTrue(kept.failures.isEmpty())
        model.dismissError()
        assertNull(model.state.value.error)
    }

    @Test fun aStepWhoseAnswerIsLostIsAskedForAgainAsTheSameOne() = modelTest { scope ->
        val repo = Repo(clean.copy(ahead = 1))
        repo.act = {
            if (repo.actions().size == 1) {
                throw IOException("lost")
            }
            repo.index = clean
            "null"
        }
        val model = model(repo, scope)
        model.push()
        until { model.state.value.busy == null }
        assertNull(model.state.value.error)
        assertNull(model.state.value.next)
        val (first, second) = repo.hub.calls("git.action").map { it.text("commandId") }
        assertEquals(first, second)
        assertTrue(first.isNotEmpty())
        model.push()
        until { repo.actions().size == 3 }
        assertNotEquals(first, repo.hub.calls("git.action").last().text("commandId"))
    }

    @Test fun aMachineThatIsGoneIsGivenUp() = modelTest { scope ->
        val gone = AtomicBoolean()
        val hub = FakeHub { method, _ ->
            if (gone.get() || method == "git.action") {
                gone.set(true)
                throw IOException("lost")
            }
            HostJson.encodeToString(clean.copy(ahead = 1))
        }
        val model = ChangesModel(hub.host, scope, WorkFolder("p"), kept, Duration.ZERO)
        model.load()
        until { model.state.value.index != null }
        model.push()
        until { model.state.value.busy == null }
        assertNotNull(model.state.value.error)
        assertEquals(1, hub.calls("git.action").size)
    }

    @Test fun aStepGoesOnWithoutItsPageAndSaysWhatWentWrong() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file)))
        val gate = CompletableDeferred<Unit>()
        repo.act = {
            gate.await()
            throw Refused("tests failed")
        }
        val model = model(repo, scope)
        model.commit("x")
        until { repo.actions().isNotEmpty() }
        model.close()
        assertTrue(kept.over.isEmpty())
        gate.complete(Unit)
        until { model.state.value.busy == null }
        assertEquals(listOf("Couldn't commit: tests failed"), kept.failures)
        assertEquals(listOf(model), kept.over)
        assertEquals("x", kept.message)
    }

    @Test fun aPageThatComesBackShowsTheStepThatRuns() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file)))
        val gate = CompletableDeferred<Unit>()
        repo.act = {
            gate.await()
            repo.index = clean
            "null"
        }
        val model = model(repo, scope)
        model.commit("x")
        model.close()
        model.open()
        assertEquals(GitStep.COMMIT, model.state.value.busy)
        gate.complete(Unit)
        until { model.state.value.busy == null }
        assertEquals("", kept.message)
        // It is a page like any other again.
        repo.index = clean.copy(head = "h9")
        model.load()
        until { model.state.value.index?.head == "h9" }
        // A second page on it goes. The first one stays as it was.
        model.open()
        model.close()
        assertTrue(kept.over.isEmpty())
        repo.index = clean.copy(head = "h10")
        model.load()
        until { model.state.value.index?.head == "h10" }
        model.close()
        assertEquals(listOf(model), kept.over)
    }

    @Test fun anErrorStaysUntilTheFolderIsAnotherOne() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file), stamp = "s1"))
        repo.act = { throw Refused("The files changed since you looked. Check them, then commit again.") }
        val model = model(repo, scope)
        model.commit("x")
        until { model.state.value.busy == null }
        model.load()
        until { repo.hub.calls("git.index").size == 3 }
        delay(50)
        assertNotNull(model.state.value.error)
        repo.index = repo.index.copy(stamp = "s2")
        model.load()
        until { model.state.value.error == null }
    }

    @Test fun aPullRequestThatIsThereAlreadyIsTaken() = modelTest { scope ->
        val repo = Repo(clean.copy(aheadOfDefault = 1))
        repo.act = {
            throw Refused("a pull request for branch \"work\" already exists:\nhttps://github.com/a/b/pull/7")
        }
        val model = model(repo, scope)
        model.openPullRequest()
        until { model.state.value.busy == null }
        assertEquals("https://github.com/a/b/pull/7", model.state.value.pullRequest)
        assertNull(model.state.value.error)
        assertNull(model.state.value.next)
    }

    @Test fun twoTapsSendOneCommit() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file)))
        val model = model(repo, scope)
        model.commit("x")
        model.commit("x")
        until { model.state.value.busy == null }
        assertEquals(listOf("commitAll"), repo.actions())
    }

    @Test fun aFoldedOutFileThatIsCommittedIsGone() = modelTest { scope ->
        val repo = Repo(clean.copy(files = listOf(file)))
        repo.act = {
            repo.index = clean
            "null"
        }
        val model = model(repo, scope)
        model.fold("a.kt")
        until { model.state.value.open["a.kt"]?.loading == false }
        assertEquals(PatchMark.ADDED, model.state.value.open.getValue("a.kt").lines.single().mark)
        model.commit("x")
        until { model.state.value.busy == null }
        assertTrue(model.state.value.open.isEmpty())
    }

    @Test fun closeStopsFollowing() = modelTest { scope ->
        val gate = CompletableDeferred<Unit>()
        val hub = FakeHub { _, _ ->
            withContext(NonCancellable) { gate.await() }
            HostJson.encodeToString(clean)
        }
        val model = ChangesModel(hub.host, scope, WorkFolder("p"), kept)
        model.load()
        until { hub.asked.isNotEmpty() }
        model.close()
        gate.complete(Unit)
        scope.coroutineContext[Job]!!.children.forEach { it.join() }
        assertNull(model.state.value.index)
    }
}
