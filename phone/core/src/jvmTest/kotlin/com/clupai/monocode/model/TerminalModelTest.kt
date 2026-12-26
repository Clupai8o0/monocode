package com.clupai.monocode.model

import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.OpenTerminal
import com.clupai.monocode.core.TerminalOutput
import com.clupai.monocode.core.WorkFolder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.io.IOException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class TerminalModelTest
{
    private class Machine
    {
        @Volatile var output = ""
        @Volatile var ended = false
        @Volatile var skip = false
        @Volatile var failReads = 0
        @Volatile var busyReads = 0
        @Volatile var loseWrite = 0
        @Volatile var beforeList: () -> Unit = {}
        @Volatile var hold: CompletableDeferred<Unit>? = null
        @Volatile var refuseOpen = false
        @Volatile var busyWrites = false
        @Volatile var busyClose = false
        val terminals = CopyOnWriteArrayList<OpenTerminal>()
        /** By command id: asked for again, it is the same one. */
        val opened = ConcurrentHashMap<String, OpenTerminal>()

        val hub = FakeHub { method, params ->
            when (method) {
                "terminal.open" -> {
                    if (refuseOpen) {
                        throw Refused("Close a terminal first")
                    }
                    fun made() = (terminals.size + 1).let { OpenTerminal("t$it", "p", "/p", startedAt = it.toLong()) }
                        .also { terminals += it }
                    val terminal = if (params.text("reuse") == "true") {
                        terminals.lastOrNull() ?: made()
                    } else {
                        opened.getOrPut(params.text("commandId")) { made() }
                    }
                    HostJson.encodeToString(terminal.copy(length = output.length.toLong()))
                }
                "terminal.list" -> {
                    beforeList()
                    HostJson.encodeToString(terminals.toList())
                }
                "terminal.read" -> read(params.text("from").toInt(), params.text("timeoutMs").toLong())
                "terminal.write" -> {
                    hold?.await()
                    if (loseWrite > 0 && --loseWrite == 0) {
                        throw IOException("lost")
                    }
                    if (busyWrites) {
                        throw Busy()
                    }
                    "null"
                }
                "terminal.close" -> if (busyClose) throw Busy() else "null"
                else -> "null"
            }
        }

        private suspend fun read(from: Int, timeoutMs: Long): String
        {
            var waited = 0L
            while (true) {
                if (busyReads > 0) {
                    busyReads--
                    throw Busy()
                }
                if (failReads > 0) {
                    failReads--
                    throw IOException("lost")
                }
                if (output.length > from || ended || waited >= timeoutMs) {
                    break
                }
                delay(5)
                waited += 5
            }
            val skipped = skip
            skip = false
            val now = output
            return HostJson.encodeToString(TerminalOutput(now.substring(from), now.length.toLong(), ended, skipped))
        }

        fun written() = hub.calls("terminal.write").map { it.text("data") }
    }

    private class Screen : TerminalScreen
    {
        val log = mutableListOf<Pair<String, Boolean>>()
        var clears = 0
        /** What is on it since it was cleared last. */
        var text = ""

        override fun write(text: String, old: Boolean)
        {
            log += text to old
            this.text += text
        }

        override fun clear()
        {
            clears++
            text = ""
        }
    }

    private val awake = MutableStateFlow(true)
    private val failures = mutableListOf<String>()
    private val screen = Screen()

    private fun model(machine: Machine, scope: CoroutineScope): TerminalModel
    {
        val model = TerminalModel(machine.hub.host, scope, WorkFolder("p"), awake) { failures += it }
        model.show(screen)
        return model
    }

    private suspend fun opened(machine: Machine, scope: CoroutineScope): TerminalModel
    {
        val model = model(machine, scope)
        model.resize(80, 24)
        until { model.state.value.id != null && machine.hub.calls("terminal.read").isNotEmpty() }
        return model
    }

    @Test fun itOpensAtTheFirstSizeOnly() = modelTest { scope ->
        val machine = Machine()
        val model = model(machine, scope)
        model.resize(1, 1)
        delay(100)
        assertTrue(machine.hub.asked.isEmpty())
        model.resize(80, 24)
        model.resize(90, 30)
        until { machine.hub.calls("terminal.read").isNotEmpty() }
        delay(150)
        assertEquals(listOf("true"), machine.hub.calls("terminal.open").map { it.text("reuse") })
        assertEquals("t1", model.state.value.id)
        assertEquals(listOf("t1"), model.state.value.all)
    }

    @Test fun outputArrivesInOrderAndOnlyOnce() = modelTest { scope ->
        val machine = Machine()
        opened(machine, scope)
        machine.output = "one "
        until { screen.text == "one " }
        machine.output = "one two"
        until { screen.text == "one two" }
        delay(50)
        assertEquals(listOf("one " to false, "two" to false), screen.log)
        assertEquals("7", machine.hub.calls("terminal.read").last().text("from"))
    }

    @Test fun whatWasPutOutBeforeIsMarkedOld() = modelTest { scope ->
        val machine = Machine()
        machine.output = "before"
        opened(machine, scope)
        until { screen.text == "before" }
        machine.output = "before after"
        until { screen.text == "before after" }
        assertEquals(listOf("before" to true, " after" to false), screen.log)
    }

    @Test fun whatIsTypedMeanwhileGoesInOneWrite() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        val gate = CompletableDeferred<Unit>()
        machine.hold = gate
        model.type("a")
        until { machine.written().size == 1 }
        model.type("b")
        model.type("c")
        model.type("d")
        gate.complete(Unit)
        until { machine.written().size == 2 }
        delay(50)
        assertEquals(listOf("a", "bcd"), machine.written())
    }

    @Test fun whatWasTypedIsNotSentTwiceAfterALostWrite() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        val gate = CompletableDeferred<Unit>()
        machine.hold = gate
        machine.loseWrite = 1
        model.type("a")
        until { machine.written().size == 1 }
        model.type("b")
        gate.complete(Unit)
        until { failures.isNotEmpty() }
        assertEquals(listOf("What you typed may not have arrived."), failures)
        model.type("c")
        until { machine.written().size == 2 }
        delay(50)
        assertEquals(listOf("a", "c"), machine.written())
        assertEquals(listOf("1", "2"), machine.hub.calls("terminal.write").map { it.text("seq") })
    }

    @Test fun onlyAnUnsureRepeatReusesTheWriteNumber() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        machine.busyWrites = true
        model.type("ls\r")
        until { failures.size == 1 }
        machine.busyWrites = false
        // The second command is already queued when the retry goes out.
        model.type("ls\r")
        model.type("ls\r")
        until { machine.written().size == 3 }
        model.another()
        until { model.state.value.id == "t2" }
        model.type("ls\r")
        until { machine.written().size == 4 }
        model.pick("t1")
        until { model.state.value.id == "t1" }
        model.type("pwd\r")
        until { machine.written().size == 5 }
        val writes = machine.hub.calls("terminal.write")
        val writer = writes.first().text("writer")
        assertTrue(writer.length in 1..64)
        assertEquals(JsonPrimitive(1), writes.first()["seq"])
        assertEquals(writes.first(), writes[1])
        assertNotEquals(writer, writes[3].text("writer"))
        assertTrue(writes.filter { it.text("id") == "t1" }.all { it.text("writer") == writer })
        assertEquals(listOf("1", "1", "2", "1", "3"), writes.map { it.text("seq") })
    }

    @Test fun aPasteKeepsItsNumberEvenWithOtherTypingQueued() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        val gate = CompletableDeferred<Unit>()
        machine.hold = gate
        machine.loseWrite = 2
        model.type("x")
        until { machine.written().size == 1 }
        model.type("ls\r")
        model.type("y")
        gate.complete(Unit)
        until { failures.isNotEmpty() }
        model.type("ls\r")
        until { machine.written().size == 3 }
        assertEquals(listOf("x", "ls\r", "ls\r"), machine.written())
        val writes = machine.hub.calls("terminal.write")
        assertEquals(writes[1], writes[2])
    }

    @Test fun repeatingALargePasteResumesAtTheUnansweredPiece() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        val paste = "a".repeat(TerminalModel.MAX_WRITE * 2) + "\r"
        machine.loseWrite = 2
        model.type(paste)
        until { failures.isNotEmpty() }
        model.type(paste)
        until { machine.written().last() == "\r" }
        val writes = machine.hub.calls("terminal.write")
        assertEquals(listOf("1", "2", "2", "3"), writes.map { it.text("seq") })
        assertEquals(writes[1], writes[2])
    }

    @Test fun aLostReadIsOfflineAndGoesOnWithoutRepeating() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        machine.output = "abc"
        until { screen.text == "abc" }
        machine.failReads = 1
        until { model.state.value.offline }
        machine.output = "abcdef"
        until { screen.text == "abcdef" }
        assertFalse(model.state.value.offline)
        assertEquals(listOf("abc", "def"), screen.log.map { it.first })
    }

    @Test fun lostOutputClearsTheScreenFirst() = modelTest { scope ->
        val machine = Machine()
        opened(machine, scope)
        machine.output = "abc"
        until { screen.text == "abc" }
        val clears = screen.clears
        machine.skip = true
        machine.output = "abcdef"
        until { screen.text == "def" }
        assertEquals(clears + 1, screen.clears)
    }

    @Test fun anEndedShellTakesNoMoreTyping() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        machine.ended = true
        until { model.state.value.ended }
        model.type("x")
        delay(50)
        assertTrue(machine.written().isEmpty())
    }

    @Test fun anotherOneIsNotTheSameShell() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        model.another()
        until { model.state.value.id == "t2" }
        assertEquals(listOf("true", ""), machine.hub.calls("terminal.open").map { it.text("reuse") })
        assertEquals(listOf("t1", "t2"), model.state.value.all)
    }

    @Test fun aNewOneIsNotOpenedTwiceWhenItsAnswerIsLost() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        var lists = 0
        machine.beforeList = {
            if (++lists == 1) {
                throw IOException("lost")
            }
        }
        model.another()
        until { lists == 1 }
        // The app goes away and comes back before the next try.
        awake.value = false
        delay(20)
        awake.value = true
        until { model.state.value.id == "t2" }
        val (first, second, third) = machine.hub.calls("terminal.open").map { it.text("commandId") }
        assertEquals("", first)
        assertEquals(second, third)
        assertEquals(2, machine.terminals.size)
        model.another()
        until { model.state.value.id == "t3" }
    }

    @Test fun whatIsTypedBeforeItIsOpenArrivesWhenItIs() = modelTest { scope ->
        val machine = Machine()
        val model = model(machine, scope)
        model.type("ls")
        model.type("\r")
        model.resize(80, 24)
        until { machine.written().isNotEmpty() }
        delay(50)
        assertEquals(listOf("ls\r"), machine.written())
        assertEquals("t1", machine.hub.calls("terminal.write").single().text("id"))
    }

    @Test fun whatWasTypedBeforeThePageClosedTooEarlyIsNotLostInSilence() = modelTest { scope ->
        val machine = Machine()
        val model = model(machine, scope)
        model.type("ls\r")
        model.close()
        assertEquals(1, failures.size)
        assertTrue("didn't arrive" in failures.single())
        model(machine, scope).close()
        assertEquals(1, failures.size)
        assertTrue(machine.written().isEmpty())
    }

    @Test fun whatWasTypedForOneThatDidNotOpenIsForgotten() = modelTest { scope ->
        val machine = Machine()
        machine.refuseOpen = true
        val model = model(machine, scope)
        model.type("a")
        model.resize(80, 24)
        until { model.state.value.problem != null }
        assertEquals("Close a terminal first", model.state.value.problem)
        model.type("b")
        machine.refuseOpen = false
        model.another()
        until { model.state.value.id != null }
        model.type("c")
        until { machine.written().isNotEmpty() }
        assertEquals(listOf("c"), machine.written())
    }

    @Test fun whatWasTypedLastStillArrivesWhenThePageCloses() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        val gate = CompletableDeferred<Unit>()
        machine.hold = gate
        model.type("a")
        until { machine.written().size == 1 }
        model.type("b\r")
        model.close()
        gate.complete(Unit)
        until { machine.written().size == 2 }
        assertEquals(listOf("a", "b\r"), machine.written())
        // Nothing of it stays behind.
        scope.coroutineContext[Job]!!.children.forEach { it.join() }
    }

    @Test fun aMachineThatIsTooBusyIsAskedAgain() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        machine.busyReads = 1
        machine.output = "abc"
        until { machine.busyReads == 0 }
        delay(50)
        assertFalse(model.state.value.ended)
        until { screen.text == "abc" }
        machine.busyWrites = true
        model.type("x")
        until { failures.isNotEmpty() }
        assertEquals(listOf("What you typed may not have arrived."), failures)
        assertFalse(model.state.value.ended)
    }

    @Test fun asleepItStopsReadingAndGoesOnFromTheSamePlace() = modelTest { scope ->
        val machine = Machine()
        opened(machine, scope)
        machine.output = "abc"
        until { screen.text == "abc" }
        awake.value = false
        delay(50)
        val reads = machine.hub.calls("terminal.read").size
        machine.output = "abcdef"
        delay(100)
        assertEquals("abc", screen.text)
        assertEquals(reads, machine.hub.calls("terminal.read").size)
        awake.value = true
        until { screen.text == "abcdef" }
        assertEquals("3", machine.hub.calls("terminal.read")[reads].text("from"))
    }

    @Test fun endStopsTheShell() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        model.end()
        until { machine.hub.calls("terminal.close").isNotEmpty() }
        assertEquals("t1", machine.hub.calls("terminal.close").single().text("id"))
        assertTrue(failures.isEmpty())
    }

    @Test fun aShellThatCouldNotBeEndedIsSaid() = modelTest { scope ->
        val machine = Machine()
        val model = opened(machine, scope)
        machine.busyClose = true
        model.end()
        until { failures.isNotEmpty() }
        assertTrue(failures.single().startsWith("Couldn't end the terminal"))
    }

    @Test fun pickingAShellWhileTheMachineDropsOutDoesNotCrash()
    {
        val uncaught = mutableListOf<Throwable>()
        modelTest(uncaught) { scope ->
            val machine = Machine()
            val model = opened(machine, scope)
            model.another()
            until { model.state.value.id == "t2" && model.state.value.all.size == 2 }
            awake.value = false
            delay(150)
            var lists = 0
            machine.beforeList = {
                lists++
                throw IOException("lost")
            }
            model.pick("t1")
            until { failures.isNotEmpty() }
            assertEquals(1, lists)
            assertEquals("t2", model.state.value.id)
            machine.beforeList = {}
            model.pick("t1")
            until { model.state.value.id == "t1" }
        }
        assertEquals(emptyList<Throwable>(), uncaught)
    }

    @Test fun piecesNeverCutASignInTwo()
    {
        val text = "a".repeat(TerminalModel.MAX_WRITE - 1) + "😀" + "b".repeat(10)
        val pieces = TerminalModel.pieces(text)
        assertEquals(text, pieces.joinToString(""))
        assertEquals(listOf(TerminalModel.MAX_WRITE - 1, 12), pieces.map { it.length })
        assertTrue(TerminalModel.pieces("").isEmpty())
    }
}
