package com.clupai.monocode.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.clupai.monocode.model.ChangesModel
import com.clupai.monocode.model.ChangesState
import com.clupai.monocode.model.FilesModel
import com.clupai.monocode.model.FilesState
import com.clupai.monocode.model.GitStep
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.ui.Type.semibold

@Composable
internal fun PartPicker(parts: List<FolderPart>, picked: FolderPart, pick: (FolderPart) -> Unit)
{
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier.background(Mono.Background).padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 10.dp)
            .panel(Mono.FieldShape, Mono.SurfaceRaised).padding(4.dp).selectableGroup(),
    ) {
        for (part in parts) {
            val on = part == picked
            Box(
                Modifier.weight(1f).testTag("part-${part.name.lowercase()}").tap(role = Role.RadioButton) {
                    if (!on) {
                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        pick(part)
                    }
                }.semantics { selected = on }.clip(Mono.RowShape)
                    .background(if (on) Mono.Selected else Color.Transparent).heightIn(min = 44.dp),
                contentAlignment = Alignment.Center,
            ) {
                CappedText(1.5f) {
                    Text(part.name, color = if (on) Mono.Text else Mono.TextMuted, style = Type.Subheadline.semibold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/** One folder as a page looks into it. Both models are null once its machine is no longer on this phone. */
@Stable
internal class FolderWork(val changes: ChangesModel?, val files: FilesModel?)
{
    /** What is being written for the commit. The model keeps it for the folder, also after this page. */
    var message by mutableStateOf(changes?.message.orEmpty())
        private set

    fun write(text: String)
    {
        message = text
        changes?.message = text
    }

    /** Shows what the folder has now. */
    fun follow()
    {
        message = changes?.message.orEmpty()
    }

    fun load(part: FolderPart)
    {
        changes?.load()
        if (part == FolderPart.Files) {
            files?.load()
        }
    }

    fun close()
    {
        changes?.close()
        files?.close()
    }
}

@Composable
internal fun rememberFolderWork(model: PhoneModel, machineId: String, projectId: String, cwd: String?): FolderWork
{
    val work = remember(model, machineId, projectId, cwd) {
        FolderWork(model.changes(machineId, projectId, cwd), model.files(machineId, projectId, cwd))
    }
    DisposableEffect(work) {
        onDispose { work.close() }
    }
    return work
}

/** The changes and files of the folder a chat works in, opened from that chat. */
@Composable
internal fun FolderScreen(ui: PhoneUi, place: WorkPlace, first: FolderPart)
{
    val feed by ui.model.feed.collectAsState()
    val work = rememberFolderWork(ui.model, place.machineId, place.projectId, place.cwd)
    val changes = work.changes?.run { state.collectAsState().value }
    val files = work.files?.run { state.collectAsState().value }
    var part by rememberSaveable { mutableStateOf(first) }
    FolderPage(
        ui.model,
        work,
        changes,
        files,
        part,
        edit = place.rights.edit,
        allowed = true,
        working = feed.projects.firstOrNull { it.machineId == place.machineId && it.project.id == place.projectId }?.working,
        tag = "folder-page",
        bottom = 24.dp,
        bar = {
            PageBar(place.name, ui::back, listOfNotNull(place.machine, changes?.index?.branch).joinToString(" · ")) {
                if (place.rights.terminal) {
                    TerminalButton { ui.openTerminal(place) }
                }
            }
        },
    ) {
        stickyHeader("parts") { PartPicker(listOf(FolderPart.Changes, FolderPart.Files), part) { part = it } }
        if (part == FolderPart.Files) {
            filesRows(work.files, files, place.machine)
        } else {
            changesRows(work.changes, changes, place.machine)
        }
    }
}

/**
 * What a project's page and a chat's folder share: the list with its [rows], the next step for the changes below it
 * and an open file over both.
 */
@Composable
internal fun FolderPage(
    model: PhoneModel,
    work: FolderWork,
    changes: ChangesState?,
    files: FilesState?,
    part: FolderPart,
    edit: Boolean,
    allowed: Boolean,
    working: Int?,
    tag: String,
    bottom: Dp,
    bar: @Composable () -> Unit,
    floating: @Composable BoxScope.() -> Unit = {},
    rows: LazyListScope.() -> Unit,
)
{
    val load = {
        if (allowed) {
            work.load(part)
        }
    }
    // Also when the person comes back to the app, and when an agent that starts or stops leaves other changes behind.
    LifecycleResumeEffect(work, part, working, allowed) {
        load()
        onPauseOrDispose {}
    }
    CommitKeeper(work, changes, dockShown = part == FolderPart.Changes && edit)

    val file = files?.file
    // Back closes what is open before it leaves the page.
    BackHandler(part == FolderPart.Files && files?.folder?.isNotEmpty() == true) { work.files?.up() }
    BackHandler(file != null) { work.files?.closeFile() }

    val focus = LocalFocusManager.current
    val drags = remember(focus) { KeyboardAway(focus) }
    var dock by remember { mutableIntStateOf(0) }
    val floor = with(LocalDensity.current) { dock.toDp() }
    val bars = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    Box(Modifier.fillMaxSize()) {
        Column(
            Modifier.fillMaxSize().background(Mono.Background)
                .then(if (file != null) Modifier.clearAndSetSemantics {} else Modifier),
        ) {
            bar()
            Box(Modifier.weight(1f)) {
                Refreshable(model, Modifier.fillMaxSize(), then = load) {
                    LazyColumn(
                        Modifier.fillMaxSize().nestedScroll(drags).testTag(tag),
                        contentPadding = PaddingValues(bottom = bottom + if (dock > 0) floor else bars),
                        content = rows,
                    )
                }
                Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().onSizeChanged { dock = it.height }) {
                    if (part == FolderPart.Changes && edit) {
                        ChangesDock(work, changes)
                    }
                }
                floating()
            }
        }
        Over(file != null, Mono.Surface) { FileSheet(file) { work.files?.closeFile() } }
    }
}

/** The keyboard goes when the person scrolls the list behind it. */
internal class KeyboardAway(private val focus: FocusManager) : NestedScrollConnection
{
    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset
    {
        if (source == NestedScrollSource.UserInput && available.y != 0f) {
            focus.clearFocus()
        }
        return Offset.Zero
    }
}

/**
 * What was written for a commit stays with its folder, and how a step went is felt, also while the page shows another
 * part.
 */
@Composable
private fun CommitKeeper(work: FolderWork, changes: ChangesState?, dockShown: Boolean)
{
    val view = LocalView.current
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(work, changes?.commits) { work.follow() }
    var before by remember(work) { mutableStateOf<GitStep?>(null) }
    LaunchedEffect(work, changes?.busy) {
        val busy = changes?.busy
        if (before != null && busy == null) {
            haptics.performHapticFeedback(if (changes?.error == null) HapticFeedbackType.Confirm else HapticFeedbackType.Reject)
            // On its own page the error reads itself out.
            if (!dockShown) {
                @Suppress("DEPRECATION")
                changes?.error?.let(view::announceForAccessibility)
            }
        }
        before = busy
    }
}
