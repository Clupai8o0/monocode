package com.clupai.monocode.model

import com.clupai.monocode.core.HostFile
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.WorkFolder
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import org.junit.Assert.*
import org.junit.Test

class FilesModelTest
{
    private val src = HostFile("src", "src", isDir = true)
    private val deep = HostFile("deep", "src/deep", isDir = true)
    private val readme = HostFile("a.txt", "a.txt")

    private val tree = mapOf("" to listOf(src, readme), "src" to listOf(deep), "src/deep" to emptyList())

    private fun hub(gate: CompletableDeferred<Unit>? = null, slow: String? = null) = FakeHub { method, params ->
        val path = params.text("path")
        if (path == slow) {
            withContext(NonCancellable) { gate?.await() }
        }
        when (method) {
            "files.list" -> HostJson.encodeToString(tree[path] ?: throw Refused("No such folder"))
            "files.read" -> if (path == "a.txt") HostJson.encodeToString("one\r\ntwo\n") else throw Refused("Too big")
            else -> throw Refused("not here")
        }
    }

    @Test fun foldersOpenAndUpGoesBack() = modelTest { scope ->
        val model = FilesModel(hub().host, scope, WorkFolder("p"))
        model.load()
        until { model.state.value.entries != null }
        model.open(src)
        assertNull(model.state.value.entries)
        until { model.state.value.entries != null }
        model.open(deep)
        until { model.state.value.entries != null }
        model.up()
        assertEquals("src", model.state.value.folder)
        model.up()
        assertEquals("", model.state.value.folder)
        model.up()
        assertEquals("", model.state.value.folder)
    }

    @Test fun aFolderSeenBeforeIsThereAtOnce() = modelTest { scope ->
        val hub = hub()
        val model = FilesModel(hub.host, scope, WorkFolder("p"))
        model.load()
        until { model.state.value.entries != null }
        model.open(src)
        until { model.state.value.entries != null }
        model.up()
        assertEquals(listOf(src, readme), model.state.value.entries)
        until { hub.calls("files.list").size == 3 }
    }

    @Test fun aFileIsSplitInLines() = modelTest { scope ->
        val model = FilesModel(hub().host, scope, WorkFolder("p"))
        model.open(readme)
        assertEquals(FileView("a.txt"), model.state.value.file)
        until { model.state.value.file?.lines != null }
        assertEquals(listOf("one", "two"), model.state.value.file?.lines)
        model.closeFile()
        assertNull(model.state.value.file)
    }

    @Test fun whatTheMachineRefusesIsSaidOnTheFileAndTheFolder() = modelTest { scope ->
        val model = FilesModel(hub().host, scope, WorkFolder("p"))
        model.open(HostFile("big", "big"))
        until { model.state.value.file?.problem != null }
        assertEquals("Too big", model.state.value.file?.problem)
        model.open(HostFile("gone", "gone", isDir = true))
        until { model.state.value.problem != null }
        assertEquals("No such folder", model.state.value.problem)
    }

    @Test fun aSlowAnswerForAFolderAlreadyLeftIsDropped() = modelTest { scope ->
        val gate = CompletableDeferred<Unit>()
        val hub = hub(gate, slow = "src")
        val model = FilesModel(hub.host, scope, WorkFolder("p"))
        model.load()
        until { model.state.value.entries != null }
        model.open(src)
        until { hub.calls("files.list").size == 2 }
        model.up()
        until { model.state.value.entries != null }
        gate.complete(Unit)
        delay(100)
        assertEquals("", model.state.value.folder)
        assertEquals(listOf(src, readme), model.state.value.entries)
    }
}
