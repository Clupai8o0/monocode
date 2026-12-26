package com.clupai.monocode.model

import com.clupai.monocode.core.ChatRequest
import com.clupai.monocode.core.ChatRow
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.ProjectLook
import com.clupai.monocode.core.Question
import com.clupai.monocode.core.QuestionOption
import com.clupai.monocode.core.sha256
import kotlin.io.encoding.Base64

private const val MINUTE = 60_000L

/** A 32-pixel M for the demo, small enough to ship with the sample data on both phones. */
internal val demoIcon = Base64.decode(
    "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAASklEQVR4nGMQkTOnKWIYtWDUgiFmgf+dS3BEqkGffvyHo1EL" +
        "qGMBMZYhGzpqAfUtwCWOy6BRC2hrATFo1ALqWEALNGrBqAVDwAIA8CErrklNoDQAAAAASUVORK5CYII=",
)
internal val monocodeLook = ProjectLook("#4fdcd2", "247edbff7e5aa500", sha256(demoIcon).toHexString())
internal val tempoLook = ProjectLook("#df9654", "3c42819189423c00")
internal val curioLook = ProjectLook("#af90ed", "183c7edbff7e3c18")

/** Three machines, one of them off, for the demo, the previews and the tests that look at screens. */
internal fun demoFeed(now: Long): Feed
{
    val monocode = HostProject("proj-monocode", "/Users/sam/projects/monocode", "monocode", look = monocodeLook)
    val tempo = HostProject("proj-tempo", "/Users/sam/projects/tempo", "tempo", look = tempoLook)
    val curio = HostProject("proj-curio", "/home/sam/projects/curio", "curio", look = curioLook)
    val recall = HostProject("proj-recall", "/home/pi/projects/recall", "recall")

    fun chat(
        machine: String,
        project: HostProject,
        row: ChatRow,
        finished: Boolean = false,
    ) = FeedChat(machine, NAMES.getValue(machine), project, row.copy(projectId = project.id), finished,
        offline = machine == "pi", answering = false)

    val needsYou = listOf(
        chat("mac", monocode, ChatRow(
            "sess-1", "", "Phone shows one machine", "claude", "claude:opus-5.5", "running", 18, "run-9", now - MINUTE,
            needsInput = true, runtimeMode = "supervised", line = "npm test -- phone",
            request = ChatRequest("approval", "run-9", 11, "npm test -- phone"),
        )),
        chat("vivo", curio, ChatRow(
            "sess-ask", "", "Pick the export format", "codex", "codex:gpt-6.1-sol", "running", 4, "run-3", now - 4 * MINUTE,
            needsInput = true,
            request = ChatRequest("question", "run-3", 42, question = Question(
                "q", null, "Which format should the export use?", multiSelect = false, allowCustom = true,
                options = listOf(QuestionOption("csv", "CSV"), QuestionOption("json", "JSON")),
            )),
        )),
    )
    val working = listOf(
        chat("mac", tempo, ChatRow(
            "sess-2", "", "Week view drops the last day", "codex", "codex:gpt-6.1-sol", "running", 9, "run-5", now - 20_000L,
            line = "Running the calendar tests",
        )),
        chat("vivo", curio, ChatRow(
            "sess-5", "", "Search across notes", "claude", "claude:sonnet-5.5", "running", 2, "run-6", now - 4 * MINUTE,
            line = "Reading the index code",
        )),
    )
    val earlier = listOf(
        chat("mac", monocode, ChatRow(
            "sess-3", "", "Checklist folds by heading", "claude", "claude:opus-5.5", "idle", 14, null, now - 22 * MINUTE,
            line = "Done. Headings fold, and the state is kept.",
        ), finished = true),
        chat("pi", recall, ChatRow(
            "sess-4", "", "Cards due at midnight", "agy", "agy:gemini-4-neon", "idle", 4, null, now - 3 * 60 * MINUTE,
            line = "The next review is counted from the local day now.",
        )),
        chat("mac", tempo, ChatRow(
            "sess-6", "", "Tidy the dark theme", "claude", "claude:sonnet-5.5", "interrupted", 4, null, now - 26 * 60 * MINUTE,
            line = "Stopped before the last file",
        )),
    )
    val all = needsYou + working + earlier
    return Feed(
        needsYou, working, earlier,
        projects = listOf("mac" to monocode, "mac" to tempo, "vivo" to curio, "pi" to recall).map { (machine, project) ->
            val own = all.filter { it.machineId == machine && it.project == project }
            FeedProject(machine, NAMES.getValue(machine), project, machine == "pi",
                own.count { it.row.needsInput }, own.count { it.working && !it.row.needsInput },
                ProjectRights(files = true, edit = true, terminal = true))
        },
        machines = NAMES.map { (id, name) ->
            FeedMachine(id, name, if (id == "pi") Link.Offline("Can't reach the host") else Link.Online,
                outdated = false, loaded = true, full = true)
        },
    )
}

internal val NAMES = linkedMapOf("mac" to "MacBook Pro", "vivo" to "vivobook", "pi" to "Pi")
