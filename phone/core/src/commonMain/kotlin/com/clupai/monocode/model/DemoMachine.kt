package com.clupai.monocode.model

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.HubAnswer
import com.clupai.monocode.core.HubTransport
import com.clupai.monocode.core.Pairing
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

/** A made-up machine for the demo and the tests that look at screens. It keeps what is done to it until the app closes. */
internal fun demoMachine(): HostClient = HostClient(Pairing("http://demo", "", "Demo"), DemoMachine())

private const val DIFF = """@@ -12,7 +12,9 @@ struct ChatRow: View {
     var body: some View {
         HStack(alignment: .top) {
-            StatusDot(running: true)
+            StatusDot(running: chat.running)
+                .padding(.top, 6)
             VStack(alignment: .leading) {
                 Text(chat.title)
                 Text(chat.line)
@@ -40,4 +42,5 @@ struct ChatRow: View {
     }
+    .contentShape(Rectangle())
 }"""

private class DemoMachine : HubTransport
{
    private var changed = true
    private var ahead = 0
    private var copying = -1
    private val shells = mutableListOf<DemoShell>()
    private var opened = 0

    override suspend fun post(url: String, token: String, body: String): HubAnswer
    {
        val request = HostJson.parseToJsonElement(body).jsonObject
        val params = request["params"]?.jsonObject ?: JsonObject(emptyMap())
        val answer = answer(request.getValue("method").jsonPrimitive.content, params)
        return if (answer == null) HubAnswer(400, """{"error":"Not in the demo"}""") else HubAnswer(200, """{"result":$answer}""")
    }

    private suspend fun answer(method: String, params: JsonObject): String?
    {
        fun text(name: String) = params[name]?.jsonPrimitive?.content.orEmpty()
        return when (method) {
            "environment.describe" -> """{"protocolVersion":1,"environmentId":"demo","name":"Demo"}"""
            "git.index" -> index()
            "git.patch" -> buildJsonObject {
                put("path", text("path"))
                put("patch", DIFF)
            }.toString()
            "git.action" -> act(text("action"))
            "files.list" -> files(text("path"))
            "files.read" -> buildJsonObject { put("text", SAMPLE) }.getValue("text").toString()
            "projects.sources" -> SOURCES
            "projects.browse" -> browse(text("path").ifEmpty { "/Users/sam" })
            "projects.open" -> project(text("cwd"))
            "projects.create" -> project("${text("folder")}/${text("name")}")
            "projects.clone" -> {
                copying = 0
                copy()
            }
            "projects.clones" -> {
                if (copying in 0..99) {
                    copying = minOf(copying + 34, 100)
                }
                if (copying < 0) "[]" else "[${copy()}]"
            }
            "projects.cloneStop" -> {
                copying = -1
                "[]"
            }
            "terminal.open" -> terminal(new = "commandId" in params)
            "terminal.list" -> shells.joinToString(",", "[", "]") { it.described() }
            "terminal.read" -> shells.find { it.id == text("id") }
                ?.read(params.getValue("from").jsonPrimitive.long.toInt())
            "terminal.write" -> {
                shells.find { it.id == text("id") }?.type(text("data"))
                "null"
            }
            "terminal.resize" -> "null"
            "terminal.close" -> {
                shells.removeAll { it.id == text("id") }
                "null"
            }
            else -> null
        }
    }

    private fun index(): String
    {
        val files = if (changed) {
            """{"relative":"ios/App/ChatRow.swift","status":"modified","additions":3,"deletions":1},
                {"relative":"core/ChatFeed.kt","status":"modified","additions":12,"deletions":4},
                {"relative":"README.md","status":"untracked","additions":8,"deletions":0}"""
        } else {
            ""
        }
        return """{"branch":"phone-cards","head":"a1b2c3","files":[$files],"remote":"origin","upstream":"origin/phone-cards",
            "defaultBranch":"main","ahead":$ahead,"behind":0,"aheadOfDefault":${3 + ahead},"headPushed":${ahead == 0}}"""
    }

    private suspend fun act(action: String): String
    {
        delay(600)
        when (action) {
            "commitAll" -> {
                changed = false
                ahead = 1
            }
            "push" -> ahead = 0
            "createPr" -> return "\"https://example.com/pull/12\""
        }
        return "null"
    }

    private fun files(path: String): String
    {
        fun row(name: String, folder: Boolean) =
            """{"name":"$name","path":"${if (path.isEmpty()) name else "$path/$name"}","isDir":$folder,"ignored":false}"""
        return if (path.isEmpty()) {
            "[${row("core", true)},${row("ios", true)},${row("README.md", false)},${row("package.json", false)}]"
        } else {
            "[${row("App.swift", false)},${row("ChatRow.swift", false)}]"
        }
    }

    private fun browse(path: String): String
    {
        val parent = path.substringBeforeLast('/', "").ifEmpty { "/" }
        val entries = listOf("projects", "Documents", "notes").joinToString(",") { """{"name":"$it","path":"$path/$it"}""" }
        return """{"path":"$path","parent":"$parent","entries":[$entries]}"""
    }

    private fun project(cwd: String): String = """{"id":"demo-new","cwd":"$cwd","name":"${cwd.substringAfterLast('/')}"}"""

    private fun copy(): String
    {
        val state = if (copying < 100) "running" else "done"
        return """{"id":"copy-1","name":"weather","cwd":"/Users/sam/projects/weather","state":"$state","percent":$copying,
            "projectId":"demo-new"}"""
    }

    private fun terminal(new: Boolean): String
    {
        if (new || shells.isEmpty()) {
            opened++
            shells += DemoShell("terminal-$opened", opened)
        }
        return shells.last().described()
    }

    private companion object
    {
        const val SAMPLE = "# MonoCode\n\nAll your coding agents in one window.\n\n## Start\n\n    npm install\n    npm run dev\n"
        const val SOURCES = """{"folder":"/Users/sam/projects","github":"ready","repos":[
            {"name":"sam/weather","description":"The week's weather on one page","private":false},
            {"name":"sam/recall","description":"Flash cards","private":true},
            {"name":"sam/dotfiles","private":true}]}"""
    }
}

/** A terminal that repeats what is typed. */
private class DemoShell(val id: String, private val startedAt: Int)
{
    private val output = StringBuilder("sam@demo monocode % ")
    private val typed = Channel<Unit>(Channel.CONFLATED)
    private var line = ""

    fun described(): String = """{"id":"$id","projectId":"demo","cwd":"/Users/sam/projects/monocode",
        "startedAt":$startedAt,"ended":false,"length":${output.length}}"""

    suspend fun read(from: Int): String
    {
        if (from >= output.length) {
            withTimeoutOrNull(20_000) { typed.receive() }
        }
        return buildJsonObject {
            put("data", output.substring(minOf(from, output.length)))
            put("next", output.length)
            put("ended", false)
        }.toString()
    }

    fun type(data: String)
    {
        for (letter in data) {
            when (letter) {
                '\r' -> {
                    val said = when (line.trim()) {
                        "" -> ""
                        "git status" -> "On branch \u001b[32mphone-cards\u001b[0m\r\nnothing to commit\r\n"
                        else -> "This is the demo, so nothing runs here.\r\n"
                    }
                    output.append("\r\n").append(said).append("sam@demo monocode % ")
                    line = ""
                }
                '\u007f' -> if (line.isNotEmpty()) {
                    line = line.dropLast(1)
                    output.append("\b \b")
                }
                else -> {
                    line += letter
                    output.append(letter)
                }
            }
        }
        typed.trySend(Unit)
    }
}
