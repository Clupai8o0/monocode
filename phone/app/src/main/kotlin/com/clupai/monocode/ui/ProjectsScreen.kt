package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridItemSpanScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.FeedProject
import com.clupai.monocode.ui.Type.medium
import com.clupai.monocode.ui.Type.semibold

@Composable
fun ProjectsScreen(ui: PhoneUi, bottom: Dp)
{
    val feed by ui.model.feed.collectAsState()
    var wanted by rememberSaveable { mutableStateOf<String?>(null) }
    val all = feed.projects
    val mayAdd = feed.machines.any { it.full }
    val machines = all.map { it.machine }.distinct()
    // The machine that was picked can leave while the phone looks at it.
    val machine = wanted?.takeIf { it in machines }
    val shown = if (machine == null) all else all.filter { it.machine == machine }
    val whole: LazyGridItemSpanScope.() -> GridItemSpan = { GridItemSpan(maxLineSpan) }
    Refreshable(ui.model, Modifier.fillMaxSize()) {
        LazyVerticalGrid(
            GridCells.Adaptive(if (largeText) 300.dp else 150.dp),
            Modifier.fillMaxSize().testTag("projects-list"),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = bottom),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item("title", span = whole) {
                Column(Modifier.pastEdges(16.dp)) {
                    PageTitle("Projects") {
                        if (mayAdd) {
                            Box(
                                Modifier.size(48.dp).testTag("new-project").tap(onClick = ui::addProject)
                                    .semantics { contentDescription = "New project" },
                                contentAlignment = Alignment.Center,
                            ) {
                                RoundIcon(R.drawable.ic_plus, size = 44.dp)
                            }
                        }
                    }
                    if (machines.size > 1) {
                        MachineFilter(machines, machine) { wanted = it }
                    }
                }
            }
            items(shown, key = { it.id }) { project -> ProjectCard(project) { ui.open(project) } }
            if (all.isEmpty() && feed.machines.any { it.loaded }) {
                item("nothing", span = whole) {
                    Nothing("No projects yet", noProjectsText(mayAdd), Modifier.padding(top = 84.dp))
                }
            }
        }
    }
}

internal fun noProjectsText(mayAdd: Boolean): String =
    if (mayAdd) "Add one with the plus button." else "Add one in MonoCode on your computer."

/** As wide as the list itself, past the [by] its content is set in from each side. */
private fun Modifier.pastEdges(by: Dp): Modifier = layout { content, constraints ->
    val extra = by.roundToPx()
    val placed = content.measure(Constraints.fixedWidth(constraints.maxWidth + 2 * extra))
    layout(constraints.maxWidth, placed.height) { placed.place(-extra, 0) }
}

@Composable
private fun MachineFilter(machines: List<String>, picked: String?, pick: (String?) -> Unit)
{
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Chip("All", picked == null) { pick(null) }
        for (name in machines) {
            Chip(name, picked == name) { pick(name) }
        }
    }
}

@Composable
private fun Chip(name: String, on: Boolean, pick: () -> Unit)
{
    Box(
        Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).tap(role = Role.RadioButton, onClick = pick)
            .semantics { selected = on },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.background(if (on) Mono.Primary else Mono.Surface, CircleShape).heightIn(min = 36.dp)
                .padding(horizontal = 14.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(name, color = if (on) Mono.OnPrimary else Mono.TextMuted, style = Type.Subheadline.semibold, maxLines = 1)
        }
    }
}

internal fun activityText(needsYou: Int, working: Int): String = when {
    needsYou == 1 -> "1 needs you"
    needsYou > 1 -> "$needsYou need you"
    working > 0 -> "$working working"
    else -> "Quiet"
}

@Composable
private fun ProjectCard(project: FeedProject, open: () -> Unit)
{
    val activity = activityText(project.needsYou, project.working)
    val spoken = listOfNotNull(project.project.displayName, activity, project.machine, "off".takeIf { project.offline })
    Box(
        Modifier.fillMaxWidth().testTag("project-${project.project.id}").tap(onClick = open)
            .panel(Mono.CardShape).semantics { contentDescription = spoken.joinToString(", ") }
            .heightIn(min = 176.dp).padding(16.dp),
        propagateMinConstraints = true,
    ) {
        Column(Modifier.clearAndSetSemantics {}, verticalArrangement = Arrangement.SpaceBetween) {
            Column {
                ProjectMascot(project.project.cwd, 56.dp, Modifier.padding(bottom = 14.dp))
                Text(project.project.displayName, style = Type.Headline, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(activity, Modifier.padding(top = 2.dp),
                    color = if (project.needsYou > 0) Mono.NeedsYou else Mono.TextMuted, style = Type.Footnote.medium)
            }
            MachineName(project.machine, !project.offline, Type.Footnote, Modifier.padding(top = 10.dp))
        }
    }
}

@Composable
private fun MachineName(name: String, on: Boolean, style: TextStyle, modifier: Modifier = Modifier)
{
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Dot(if (on) Mono.Success else Mono.TextFaint)
        Text(name, color = Mono.TextMuted, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun ProjectScreen(ui: PhoneUi, opened: FeedProject)
{
    val model = ui.model
    val feed by model.feed.collectAsState()
    val current by model.sessions.collectAsState()
    // The model drops the list the moment a chat opens over it. The page keeps it until it has slid away.
    var sessions by remember(opened.id) { mutableStateOf<List<SessionSummary>?>(null) }
    val fresh = current?.takeIf { rows -> rows.all { it.projectId == opened.project.id } }
    if (fresh != null && fresh !== sessions) {
        sessions = fresh
    }
    val now = rememberMinute()
    val project = feed.projects.firstOrNull { it.id == opened.id } ?: opened
    val chats = (feed.needsYou + feed.working + feed.earlier).filter {
        it.machineId == opened.machineId && it.row.projectId == opened.project.id
    }
    // The feed only carries each machine's newest chats. Its older ones come from the project itself.
    val known = chats.mapTo(mutableSetOf()) { it.row.id }
    val older = sessions.orEmpty().filter { it.id !in known && !it.archived }
    val work = rememberFolderWork(model, opened.machineId, opened.project.id, null)
    val changes = work.changes?.run { state.collectAsState().value }
    val files = work.files?.run { state.collectAsState().value }
    var wanted by rememberSaveable { mutableStateOf(FolderPart.Chats) }
    val part = if (project.rights.files) wanted else FolderPart.Chats
    FolderPage(
        model,
        work,
        changes,
        files,
        part,
        edit = project.rights.edit,
        // Only the feed knows whether the phone may look: [opened] is how the project once was.
        allowed = feed.projects.any { it.id == opened.id && it.rights.files },
        working = project.working,
        tag = "project-chats",
        bottom = if (part == FolderPart.Chats) 112.dp else 24.dp,
        bar = {
            PageBar("", ui::back) {
                // As with [allowed]: a project the feed no longer has gets no terminal.
                if (feed.projects.any { it.id == opened.id && it.rights.terminal }) {
                    TerminalButton {
                        ui.openTerminal(WorkPlace(project.machineId, project.machine, project.project.id,
                            project.project.displayName, null, project.rights))
                    }
                }
            }
        },
        floating = {
            if (part == FolderPart.Chats) {
                NewChatButton(Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(end = 16.dp, bottom = 8.dp)) {
                    model.openNewChat(project)
                }
            }
        },
    ) {
        item("header") { ProjectHeader(project, changes?.index?.branch) }
        if (project.rights.files) {
            stickyHeader("parts") { PartPicker(FolderPart.entries, part) { wanted = it } }
        }
        when (part) {
            FolderPart.Chats -> {
                items(chats, key = { it.id }, contentType = { "chat" }) { chat ->
                    FeedChatRow(chat, now, showsProject = false) { ui.openChat(chat) }
                }
                items(older, key = { "older/${it.id}" }, contentType = { "chat" }) { summary ->
                    OlderChatRow(
                        summary,
                        project.machine.takeIf { project.offline },
                        { model.modelDisplayName(summary.projectId, summary.harness, summary.model) },
                        now,
                    ) {
                        ui.openSession(summary)
                    }
                }
                if (chats.isEmpty() && older.isEmpty()) {
                    item("nothing") { NoProjectChats(projectEmptyText(project.machine, project.offline, sessions != null)) }
                }
            }
            FolderPart.Changes -> changesRows(work.changes, changes, opened.machine)
            FolderPart.Files -> filesRows(work.files, files, opened.machine)
        }
    }
}

@Composable
private fun ProjectHeader(project: FeedProject, branch: String?)
{
    val spoken = listOfNotNull(project.project.displayName, project.machine, "off".takeIf { project.offline },
        branch?.let { "branch $it" })
    Box(Modifier.fillMaxWidth().semantics { heading(); contentDescription = spoken.joinToString(", ") }) {
        Row(
            Modifier.clearAndSetSemantics {}.padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 20.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            ProjectMascot(project.project.cwd, 64.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(project.project.displayName, style = Type.Title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                MachineName(listOfNotNull(project.machine, branch).joinToString(" · "), !project.offline, Type.Subheadline)
            }
        }
    }
}

/** What a project page with no chats says. Null while its chats are still on their way. */
internal fun projectEmptyText(machine: String, offline: Boolean, loaded: Boolean): String? = when {
    loaded -> "No chats here yet. Start one with the pencil button."
    offline -> "$machine can't be reached, so its chats here can't be loaded now."
    else -> null
}

@Composable
private fun NoProjectChats(text: String?)
{
    Box(Modifier.fillMaxWidth().padding(horizontal = 40.dp, vertical = 60.dp), contentAlignment = Alignment.Center) {
        if (text == null) {
            Spinner(22.dp, Mono.TextMuted)
        } else {
            Text(text, Modifier.testTag("project-empty"), color = Mono.TextMuted, style = Type.Subheadline,
                textAlign = TextAlign.Center)
        }
    }
}
