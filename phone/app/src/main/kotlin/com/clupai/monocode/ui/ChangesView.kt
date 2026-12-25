package com.clupai.monocode.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.GitFile
import com.clupai.monocode.core.GitIndex
import com.clupai.monocode.model.ChangesModel
import com.clupai.monocode.model.ChangesState
import com.clupai.monocode.model.GitStep
import com.clupai.monocode.model.PatchLine
import com.clupai.monocode.model.PatchMark
import com.clupai.monocode.model.PatchView

/** One row of the changes: a file, or a part of what is folded out below it. */
internal sealed class ChangeRow(val key: String)
{
    data class File(val file: GitFile, val open: Boolean) : ChangeRow("change/${file.relative}")
    data class Loading(val path: String) : ChangeRow("loading/$path")
    data class Line(val path: String, val place: Int, val line: PatchLine, val first: Boolean, val last: Boolean) :
        ChangeRow("line/$place/$path")
    data class Note(val path: String, val text: String) : ChangeRow("note/$path")
}

/** One flat list, so the page only makes the lines that are on screen. */
internal fun changeRows(files: List<GitFile>, open: Map<String, PatchView>): List<ChangeRow> = buildList {
    for (file in files.distinctBy { it.relative }) {
        val path = file.relative
        val view = open[path]
        add(ChangeRow.File(file, view != null))
        if (view == null) {
            continue
        }
        if (view.loading) {
            add(ChangeRow.Loading(path))
        }
        view.lines.forEachIndexed { place, line ->
            add(ChangeRow.Line(path, place, line, place == 0, place == view.lines.lastIndex))
        }
        view.note?.let { add(ChangeRow.Note(path, it)) }
    }
}

internal fun noChangesText(isRepository: Boolean): String =
    if (isRepository) "Nothing left to commit." else "This folder isn't kept in Git, so it has no list of changes."

/** "New · core/ui": what happened to the file when it wasn't just changed, and where it is. */
internal fun changeDetail(file: GitFile): String
{
    val word = when (file.status) {
        "added", "untracked" -> "New"
        "deleted" -> "Deleted"
        else -> null
    }
    return listOfNotNull(word, file.folder.nonBlank()).joinToString(" · ")
}

internal fun spokenLine(line: PatchLine): String = when (line.mark) {
    PatchMark.ADDED -> "Added, line ${line.number}: ${line.text}"
    PatchMark.REMOVED -> "Removed, line ${line.number}: ${line.text}"
    PatchMark.SAME -> "Line ${line.number}: ${line.text}"
    PatchMark.GAP -> "Lines left out"
}

internal fun commitTitle(files: Int): String = if (files == 1) "Commit 1 file" else "Commit $files files"

/** What a push would send. */
internal fun pushDetail(index: GitIndex): String?
{
    val branch = index.branch ?: return null
    return when (val count = if (index.ahead > 0) index.ahead else index.aheadOfDefault) {
        0 -> branch
        1 -> "1 commit on $branch"
        else -> "$count commits on $branch"
    }
}

internal fun pullRequestDetail(index: GitIndex): String?
{
    val into = index.defaultBranch?.trim()?.trimEnd('/')?.substringAfterLast('/') ?: "the main branch"
    return index.branch?.let { "$it into $into" }
}

/** The changed files, each with its lines folded out below it. */
internal fun LazyListScope.changesRows(model: ChangesModel?, state: ChangesState?, machine: String)
{
    val index = state?.index
    val problem = state?.problem
    when {
        model == null || state == null -> item("changes-note") { PageNote(goneText(machine)) }
        index == null && problem == null -> item("changes-loading") { PageSpinner() }
        else -> {
            if (problem != null) {
                item("changes-note") { PageNote(problem, model::load) }
            } else if (index?.files?.isEmpty() == true) {
                item("changes-note") { PageNote(noChangesText(state.isRepository)) }
            }
            items(changeRows(index?.files.orEmpty(), state.open), key = { it.key }, contentType = { it::class }) { row ->
                when (row) {
                    is ChangeRow.File -> ChangedFile(row.file, row.open) { model.fold(row.file.relative) }
                    is ChangeRow.Line -> PatchLineRow(row)
                    is ChangeRow.Note -> Hint(row.text,
                        Modifier.fillMaxWidth().background(Mono.Surface).padding(horizontal = 20.dp, vertical = 12.dp))
                    is ChangeRow.Loading -> Box(
                        Modifier.fillMaxWidth().background(Mono.Surface).padding(vertical = 14.dp)
                            .semantics { contentDescription = "Loading the changes" },
                        contentAlignment = Alignment.Center,
                    ) {
                        Spinner(16.dp)
                    }
                }
            }
        }
    }
}

@Composable
private fun ChangedFile(file: GitFile, open: Boolean, fold: () -> Unit)
{
    val detail = changeDetail(file)
    val turn by animateFloatAsState(if (open) 90f else 0f, label = "open")
    val spoken = listOf(file.name, detail, "${file.additions} added, ${file.deletions} removed", if (open) "Open" else "Closed")
        .filter { it.isNotEmpty() }.joinToString(", ")
    Box(
        Modifier.fillMaxWidth().testTag("change-${file.relative}").rowTap(onClick = fold)
            .semantics { contentDescription = spoken }.heightIn(min = 68.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Row(
            Modifier.clearAndSetSemantics {},
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(file.name, style = Type.Headline, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (detail.isNotEmpty()) {
                    Text(detail, color = Mono.TextMuted, style = Type.Footnote, maxLines = 1,
                        overflow = TextOverflow.StartEllipsis)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                if (file.additions > 0) {
                    Text("+${file.additions}", color = Mono.Success, style = Type.Subheadline, maxLines = 1)
                }
                if (file.deletions > 0) {
                    Text("−${file.deletions}", color = Mono.Error, style = Type.Subheadline, maxLines = 1)
                }
            }
            MonoIcon(R.drawable.ic_forward, 18.dp, Modifier.rotate(turn), Mono.TextFaint)
        }
    }
}

private val Added = Color(0xFF1B3A31)
private val AddedText = Color(0xFFA5E8CB)
private val Removed = Color(0xFF43242C)
private val RemovedText = Color(0xFFF6BEC6)

@Composable
private fun PatchLineRow(row: ChangeRow.Line)
{
    val line = row.line
    val (fill, color) = when (line.mark) {
        PatchMark.ADDED -> Added to AddedText
        PatchMark.REMOVED -> Removed to RemovedText
        PatchMark.SAME, PatchMark.GAP -> Color.Transparent to Mono.TextMuted
    }
    Box(Modifier.background(Mono.Surface).padding(top = if (row.first) 8.dp else 0.dp, bottom = if (row.last) 8.dp else 0.dp)) {
        CodeLine(if (line.mark == PatchMark.GAP) "⋯" else "${line.number}", line.text, color, spokenLine(line),
            Modifier.background(fill))
    }
}

/** Fades a list out behind what floats at the bottom. */
private val FloorFade = Brush.verticalGradient(0f to Mono.Background.copy(alpha = 0f), 0.5f to Mono.Background.copy(alpha = 0.94f))

/** What the changes need next, one step at a time: a commit, a push, then a pull request. */
@Composable
internal fun ChangesDock(work: FolderWork, state: ChangesState?)
{
    val model = work.changes
    val index = state?.index
    if (model == null || index == null ||
        state.next == null && state.busy == null && state.error == null && state.pullRequest == null) {
        return
    }
    // The next step takes the place of the one before it, right under the finger.
    val guard = remember(work) { CardGuard(opening = true) }
    val step = state.busy ?: state.next
    SideEffect { guard.seen(listOf(step?.name.orEmpty())) }
    Column(
        Modifier.fillMaxWidth().background(FloorFade)
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
            .padding(start = 12.dp, end = 12.dp, top = 20.dp, bottom = 4.dp)
            // A tap between the buttons must not reach the list behind them.
            .pointerInput(Unit) { detectTapGestures {} }
            .panel(Mono.CardShape).padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        state.error?.let {
            Text(
                it,
                Modifier.testTag("changes-error").semantics { liveRegion = LiveRegionMode.Polite }
                    .padding(start = 6.dp, end = 6.dp, top = 4.dp),
                color = Mono.Error,
                style = Type.Subheadline,
                maxLines = 8,
                overflow = TextOverflow.Ellipsis,
            )
        }
        NextStep(work, model, state, index, step, guard)
    }
}

@Composable
private fun NextStep(work: FolderWork, model: ChangesModel, state: ChangesState, index: GitIndex, step: GitStep?, guard: CardGuard)
{
    val focus = LocalFocusManager.current
    val busy = state.busy != null
    when (step) {
        GitStep.COMMIT -> {
            CommitField(work, editable = !busy)
            StepButton(commitTitle(index.files.size), "commit", null, "Committing".takeIf { busy }, work.message.isNotBlank()) {
                if (guard.settled) {
                    focus.clearFocus()
                    model.commit()
                }
            }
        }
        GitStep.PUSH -> StepButton("Push", "push", pushDetail(index), "Pushing".takeIf { busy }) {
            if (guard.settled) {
                model.push()
            }
        }
        GitStep.PULL_REQUEST -> StepButton("Open a pull request", "pull-request", pullRequestDetail(index),
            "Opening it".takeIf { busy }) {
            if (guard.settled) {
                model.openPullRequest()
            }
        }
        null -> state.pullRequest?.let { address ->
            val links = LocalUriHandler.current
            Row(
                Modifier.fillMaxWidth().testTag("see-pull-request").tap {
                    if (guard.settled) {
                        runCatching { links.openUri(address) }
                    }
                }.panel(Mono.FieldShape, Mono.SurfaceRaised).heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            ) {
                MonoIcon(R.drawable.ic_outside, 20.dp)
                Text("See the pull request", style = Type.Headline)
            }
        }
    }
}

@Composable
private fun CommitField(work: FolderWork, editable: Boolean)
{
    BasicTextField(
        value = work.message,
        onValueChange = work::write,
        modifier = Modifier.fillMaxWidth().testTag("commit-message").semantics { contentDescription = "What changed" },
        readOnly = !editable,
        textStyle = Type.Body.copy(color = Mono.Text),
        maxLines = 4,
        cursorBrush = SolidColor(Mono.Accent),
    ) { field ->
        Box(Modifier.heightIn(min = 44.dp).padding(horizontal = 8.dp, vertical = 10.dp)) {
            if (work.message.isEmpty()) {
                Text("What changed?", Modifier.clearAndSetSemantics {}, color = Mono.TextFaint)
            }
            field()
        }
    }
}

/** The one step that comes next. While it runs it says so in its own place. */
@Composable
private fun StepButton(title: String, tag: String, detail: String?, busy: String?, enabled: Boolean = true, action: () -> Unit)
{
    if (busy == null) {
        CardButton(title, action, Modifier.fillMaxWidth().testTag(tag).alpha(if (enabled) 1f else 0.6f), detail,
            main = enabled, enabled = enabled)
        return
    }
    Row(
        Modifier.fillMaxWidth().testTag(tag).semantics(mergeDescendants = true) {}
            .panel(Mono.FieldShape, Mono.SurfaceRaised).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
    ) {
        Spinner(16.dp)
        Text(busy, color = Mono.TextMuted, style = Type.Headline)
    }
}
