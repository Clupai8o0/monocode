package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.NewSessionPicker
import com.clupai.monocode.core.RUNTIME_MODES
import com.clupai.monocode.core.RUNTIME_MODE_LABELS
import com.clupai.monocode.model.FeedProject
import com.clupai.monocode.model.NewSessionState
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.ui.Type.semibold

/** "Opus 5.5 · High" */
internal fun modelTitle(pick: NewSessionPick, catalog: ModelCatalog): String
{
    val model = NewSessionPicker.model(pick, catalog) ?: return agentName(pick.harness)
    val setting = NewSessionPicker.effortSetting(model)
    val value = setting?.let { pick.modelSettings[it.id] } ?: return model.name
    val effort = setting.options.firstOrNull { it.value == value }?.label ?: effortName(value)
    return "${model.name} · $effort"
}

/** What the chat does by itself, in the words of its chip. */
internal fun permissionTitle(mode: String): String = when (mode) {
    "supervised" -> "Asks first"
    "auto-accept-edits" -> "Edits files"
    else -> RUNTIME_MODE_LABELS[mode] ?: mode
}

private fun permissionIcon(mode: String): Int = when (mode) {
    "supervised" -> R.drawable.ic_hand
    "auto-accept-edits" -> R.drawable.ic_pencil
    "full-access" -> R.drawable.ic_bolt
    else -> R.drawable.ic_wand
}

/**
 * Where a project lives: the machine this phone is paired with, and the one [behind] it when that machine passes others
 * on. The name is only shown: two machines can share one, and a machine can be renamed while the page is open.
 */
internal class Place(val machineId: String, val behind: String?, val name: String)
{
    override fun equals(other: Any?) = other is Place && other.machineId == machineId && other.behind == behind

    override fun hashCode() = 31 * machineId.hashCode() + behind.hashCode()

    override fun toString() = "Place($machineId, $behind)"
}

internal val FeedProject.place: Place get() = Place(machineId, project.machine?.id, machine)

internal fun places(projects: List<FeedProject>): List<Place> = projects.map { it.place }.distinct()

internal fun projectsAt(place: Place, projects: List<FeedProject>): List<FeedProject> =
    projects.filter { it.place == place }

/** The project to move to when another machine is picked: the one with the same name, else its first. */
internal fun projectOn(place: Place, from: FeedProject, projects: List<FeedProject>): FeedProject?
{
    val there = projectsAt(place, projects)
    return there.firstOrNull { it.project.displayName == from.project.displayName } ?: there.firstOrNull()
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NewChatSheet(model: PhoneModel, state: NewSessionState)
{
    val feed by model.feed.collectAsState()
    val haptics = LocalHapticFeedback.current
    var text by rememberSaveable(state.draftKey) { mutableStateOf(model.draft(state.draftKey)) }
    var pickingModel by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }

    fun move(project: FeedProject)
    {
        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        model.openNewChat(project)
    }

    Column(
        Modifier.fillMaxSize().testTag("new-chat-sheet")
            .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.ime)),
    ) {
        SheetBar(
            ready = text.isNotBlank() && state.pick != null && !state.starting,
            starting = state.starting,
            close = model::closeNewSession,
        ) {
            val now = model.newSession.value
            if (now?.pick != null && !now.starting) {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                model.startNewSession(text)
            }
        }
        MessageOverPicks(Modifier.weight(1f).fillMaxWidth(), message = {
            BasicTextField(
                value = text,
                onValueChange = {
                    val now = model.newSession.value
                    if (now != null && now.draftKey == state.draftKey && !now.starting) {
                        text = it
                        model.saveDraft(state.draftKey, it)
                    }
                },
                modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("new-chat-message")
                    .semantics { contentDescription = "Message" },
                readOnly = state.starting,
                textStyle = Type.Title2.copy(color = Mono.Text),
                cursorBrush = SolidColor(Mono.Accent),
            ) { field ->
                Box(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = MessagePadding)) {
                    if (text.isEmpty()) {
                        Text(
                            "What should it do?",
                            Modifier.clearAndSetSemantics {},
                            color = Mono.TextFaint,
                            style = Type.Title2,
                        )
                    }
                    field()
                }
            }
        }, picks = {
            Column(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Problems(state, model::openNewSession)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    state.project?.let { selected ->
                        val project = feed.projects.firstOrNull { it.id == selected.id } ?: selected
                        val same = projectsAt(project.place, feed.projects)
                        MenuChip(
                            project.project.displayName,
                            "Project: ${project.project.displayName}",
                            "new-chat-project",
                            same,
                            { it.project.displayName },
                            { it.project.id == project.project.id },
                            ::move,
                            !state.starting,
                        ) { ProjectMascot(project.project, 24.dp) }
                        val places = places(feed.projects)
                        if (places.size > 1) {
                            MenuChip(
                                project.machine,
                                "Machine: ${project.machine}",
                                "new-chat-machine",
                                places,
                                { it.name },
                                { it == project.place },
                                { place -> projectOn(place, project, feed.projects)?.let(::move) },
                                !state.starting,
                            ) { MonoIcon(R.drawable.ic_machine, 18.dp) }
                        }
                    }
                    val pick = state.pick
                    val catalog = state.catalog
                    if (pick != null && catalog != null) {
                        val title = modelTitle(pick, catalog)
                        Chip(title, "Model: $title", "new-chat-model", !state.starting, { pickingModel = true }) {
                            HarnessIcon(pick.harness, 18.dp)
                        }
                        // In sight before the first message goes: the last choice comes back by itself, full access too.
                        val mode = pick.runtimeMode
                        MenuChip(
                            permissionTitle(mode),
                            "May do without asking: ${modeName(mode)}",
                            "new-chat-permission",
                            RUNTIME_MODES,
                            ::permissionTitle,
                            { it == mode },
                            { picked ->
                                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                model.pickNewSession(NewSessionPicker.withRuntimeMode(pick, picked))
                            },
                            !state.starting,
                        ) {
                            MonoIcon(permissionIcon(mode), 18.dp, tint = if (mode == "full-access") Mono.NeedsYou else Mono.Text)
                        }
                    } else if (state.loading) {
                        Row(
                            Modifier.heightIn(min = 44.dp).padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Spinner(14.dp)
                            Hint("Loading models", style = Type.Subheadline)
                        }
                    }
                }
            }
        })
    }
    val pick = state.pick
    val catalog = state.catalog
    if (pickingModel && pick != null && catalog != null) {
        ModelSheet(model, catalog, state.harnesses, pick) { pickingModel = false }
    }
}

private val MessagePadding = 12.dp

/** How tall the message is: what the pickers leave of the room, but never less than one line of it. */
internal fun messageHeight(room: Int, picks: Int, line: Int): Int = maxOf(line, room - picks)

/**
 * The message with the pickers under it. In a tall window the message takes what the pickers leave. In a short one,
 * such as a phone on its side with the keyboard up, the message keeps a line to itself and the pickers scroll into
 * view below it, so what is being typed is never hidden.
 */
@Composable
private fun MessageOverPicks(modifier: Modifier, message: @Composable () -> Unit, picks: @Composable () -> Unit)
{
    BoxWithConstraints(modifier) {
        val room = constraints.maxHeight
        val line = with(LocalDensity.current) { Type.Title2.lineHeight.roundToPx() + (MessagePadding * 2).roundToPx() }
        Layout(
            content = {
                Box(propagateMinConstraints = true) { message() }
                Box(propagateMinConstraints = true) { picks() }
            },
            modifier = Modifier.verticalScroll(rememberScrollState()),
        ) { (field, chips), bounds ->
            val below = chips.measure(Constraints.fixedWidth(bounds.maxWidth))
            val above = field.measure(Constraints.fixed(bounds.maxWidth, messageHeight(room, below.height, line)))
            layout(bounds.maxWidth, above.height + below.height) {
                above.place(0, 0)
                below.place(0, above.height)
            }
        }
    }
}

@Composable
private fun SheetBar(ready: Boolean, starting: Boolean, close: () -> Unit, start: () -> Unit)
{
    Box(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        CappedText(1.5f) { Text("New chat", Modifier.semantics { heading() }, style = Type.Headline) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            CloseButton(close, enabled = !starting)
            Box(
                Modifier.size(48.dp).testTag("new-chat-start").tap(enabled = ready, onClick = start)
                    .semantics { contentDescription = if (starting) "Starting the chat" else "Start" }
                    .background(if (ready) Mono.Primary else Mono.SurfaceRaised, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                if (starting) {
                    Spinner(18.dp, Mono.TextMuted)
                } else {
                    MonoIcon(R.drawable.ic_send, 22.dp, tint = if (ready) Mono.OnPrimary else Mono.TextFaint)
                }
            }
        }
    }
}

@Composable
private fun Problems(state: NewSessionState, retry: () -> Unit)
{
    val live = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    state.error?.let { Hint(it, live, Mono.Error, Type.Subheadline) }
    state.loadError?.let {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Hint(it, live.weight(1f), Mono.Error, Type.Subheadline)
            TextTap("Try again", retry, Modifier.testTag("new-chat-retry"), enabled = !state.starting)
        }
    }
    val catalog = state.catalog
    if (catalog != null && state.harnesses.isEmpty() && !state.loading) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("No agent on ${state.project?.machine.nonBlank() ?: "this machine"} is ready.", style = Type.Subheadline)
            AgentErrors(catalog, emptyList())
        }
    }
}

@Composable
private fun Chip(
    title: String,
    name: String,
    tag: String,
    enabled: Boolean,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
)
{
    Row(
        Modifier.testTag(tag).tap(enabled = enabled, onClick = onClick).semantics { contentDescription = name }
            .background(Mono.SurfaceRaised, CircleShape).heightIn(min = 44.dp).padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        icon()
        Text(title, Modifier.weight(1f, fill = false).clearAndSetSemantics {}, style = Type.Subheadline.semibold, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
        MonoIcon(R.drawable.ic_down, 14.dp, tint = Mono.TextFaint)
    }
}

@Composable
internal fun <T> MenuChip(
    title: String,
    name: String,
    tag: String,
    options: List<T>,
    label: (T) -> String,
    isOn: (T) -> Boolean,
    pick: (T) -> Unit,
    enabled: Boolean,
    icon: @Composable () -> Unit,
)
{
    var open by remember { mutableStateOf(false) }
    Box {
        Chip(title, name, tag, enabled, { open = true }, icon)
        DropdownMenu(
            open && enabled,
            onDismissRequest = { open = false },
            Modifier.semantics { testTagsAsResourceId = true },
            shape = Mono.FieldShape,
            containerColor = Mono.SurfaceRaised,
        ) {
            for (option in options) {
                val on = isOn(option)
                DropdownMenuItem(
                    text = { Text(label(option), style = Type.Subheadline) },
                    onClick = {
                        open = false
                        if (!on) {
                            pick(option)
                        }
                    },
                    modifier = Modifier.semantics { selected = on },
                    trailingIcon = if (on) {
                        { MonoIcon(R.drawable.ic_check, 18.dp) }
                    } else {
                        null
                    },
                )
            }
        }
    }
}
