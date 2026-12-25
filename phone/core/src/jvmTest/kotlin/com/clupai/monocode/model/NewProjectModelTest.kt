package com.clupai.monocode.model

import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.ProjectCopy
import com.clupai.monocode.core.ProjectSources
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.io.IOException
import kotlinx.serialization.encodeToString
import org.junit.Assert.*
import org.junit.Test

class NewProjectModelTest
{
    private val running = ProjectCopy("c1", "b", "/code/b", "running", percent = 40)
    private val done = running.copy(state = "done", percent = 100, projectId = "p1")

    private class Machine
    {
        @Volatile var copies = emptyList<ProjectCopy>()
        @Volatile var started: ProjectCopy? = null
        @Volatile var loseClone = false

        val hub = FakeHub { method, params ->
            when (method) {
                "projects.sources" -> HostJson.encodeToString(ProjectSources("/code", "ready"))
                "projects.clones" -> HostJson.encodeToString(copies)
                "projects.clone" -> {
                    val copy = started ?: throw Refused("No such repository")
                    copies = listOf(copy)
                    if (loseClone) {
                        throw IOException("lost")
                    }
                    HostJson.encodeToString(copy)
                }
                "projects.cloneStop" -> {
                    copies = copies.filter { it.id != params.text("id") }
                    HostJson.encodeToString(copies)
                }
                "projects.create" ->
                    HostJson.encodeToString(HostProject("p2", "/code/${params.text("name")}", params.text("name")))
                else -> throw Refused("not here")
            }
        }
    }

    private fun row(project: HostProject) = FeedProject("m", "Mac", project, false, 0, 0)

    private suspend fun loaded(machine: Machine, scope: CoroutineScope): NewProjectModel
    {
        val model = NewProjectModel(machine.hub.host, scope, MutableStateFlow(true), ::row)
        model.load()
        until { model.state.value.sources != null && machine.hub.calls("projects.clones").isNotEmpty() }
        return model
    }

    @Test fun loadReadsTheSources() = modelTest { scope ->
        val model = loaded(Machine(), scope)
        assertEquals("/code", model.state.value.sources?.folder)
        assertNull(model.state.value.problem)
    }

    @Test fun aCopyIsFollowedUntilTheProjectIsMade() = modelTest { scope ->
        val machine = Machine()
        machine.started = running
        val model = loaded(machine, scope)
        model.copy("  a/b ")
        until { model.state.value.copies == listOf(running) && !model.state.value.busy }
        val sent = machine.hub.calls("projects.clone").single()
        assertEquals("a/b", sent.text("from"))
        assertEquals("/code", sent.text("folder"))
        assertNull(model.state.value.made)
        machine.copies = listOf(done)
        until { model.state.value.made != null }
        assertEquals(row(HostProject("p1", "/code/b", "b")), model.state.value.made)
        assertTrue(model.state.value.copies.isEmpty())
    }

    @Test fun aCopyDoneBeforeTheSheetOpenedMakesNothing() = modelTest { scope ->
        val machine = Machine()
        machine.copies = listOf(done, running.copy(id = "c0", state = "failed"))
        val model = loaded(machine, scope)
        delay(100)
        assertNull(model.state.value.made)
        assertTrue(model.state.value.copies.isEmpty())
    }

    @Test fun aFailedCopyShowsItsError() = modelTest { scope ->
        val machine = Machine()
        machine.started = running
        val model = loaded(machine, scope)
        model.copy("a/b")
        until { model.state.value.copies.isNotEmpty() }
        machine.copies = listOf(running.copy(state = "failed", error = "No room left"))
        until { model.state.value.copies.singleOrNull()?.state == "failed" }
        assertEquals("No room left", model.state.value.copies.single().error)
        assertNull(model.state.value.made)
    }

    @Test fun stopTakesTheCopyAway() = modelTest { scope ->
        val machine = Machine()
        machine.started = running
        val model = loaded(machine, scope)
        model.copy("a/b")
        until { model.state.value.copies.isNotEmpty() && !model.state.value.busy }
        model.stop("c1")
        until { !model.state.value.busy }
        assertEquals("c1", machine.hub.calls("projects.cloneStop").single().text("id"))
        assertTrue(model.state.value.copies.isEmpty())
        assertNull(model.state.value.made)
    }

    @Test fun createTrimsTheName() = modelTest { scope ->
        val machine = Machine()
        val model = loaded(machine, scope)
        model.create("  notes \n")
        until { model.state.value.made != null }
        assertEquals("notes", machine.hub.calls("projects.create").single().text("name"))
        assertEquals("p2", model.state.value.made?.project?.id)
    }

    @Test fun aCopyWhoseAnswerIsLostIsFollowedWithoutAnError() = modelTest { scope ->
        val machine = Machine()
        machine.started = running
        machine.loseClone = true
        val model = loaded(machine, scope)
        model.copy("a/b")
        until { !model.state.value.busy }
        assertNull(model.state.value.error)
        assertEquals(listOf(running), model.state.value.copies)
        machine.copies = listOf(done)
        until { model.state.value.made != null }
    }

    @Test fun twoQuickTapsStartOneCopy() = modelTest { scope ->
        val machine = Machine()
        machine.started = running
        val model = loaded(machine, scope)
        model.copy("a/b")
        model.copy("a/b")
        until { !model.state.value.busy }
        delay(50)
        assertEquals(1, machine.hub.calls("projects.clone").size)
    }
}
