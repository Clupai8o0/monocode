package com.clupai.monocode.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.HostFile
import com.clupai.monocode.model.FileView
import com.clupai.monocode.model.FilesModel
import com.clupai.monocode.model.FilesState
import com.clupai.monocode.ui.Type.mono
import com.clupai.monocode.ui.Type.semibold

internal fun goneText(machine: String): String = "$machine is no longer on this phone."

/** One folder's files. */
internal fun LazyListScope.filesRows(model: FilesModel?, state: FilesState?, machine: String)
{
    if (model == null || state == null) {
        item("files-note") { PageNote(goneText(machine)) }
        return
    }
    if (state.folder.isNotEmpty()) {
        item("folder-up") { FolderUp(state.folder, "Back from ${state.folder}", "folder-up", model::up) }
    }
    val problem = state.problem
    val entries = state.entries
    when {
        problem != null -> item("files-note") { PageNote(problem, model::load) }
        entries == null -> item("files-loading") { PageSpinner() }
        entries.isEmpty() -> item("files-note") { PageNote("This folder is empty.") }
        else -> items(entries.distinctBy { it.path }, key = { "file/${it.path}" }, contentType = { "file" }) { entry ->
            FileEntryRow(entry) { model.open(entry) }
        }
    }
}

/** Out of the folder [path] names. A long one loses its beginning, so the folder itself stays in sight. */
@Composable
internal fun FolderUp(path: String, spoken: String, tag: String, up: () -> Unit)
{
    Row(
        Modifier.fillMaxWidth().testTag(tag).tap(onClick = up).semantics { contentDescription = spoken }
            .heightIn(min = 48.dp).padding(horizontal = 20.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.width(26.dp), contentAlignment = Alignment.Center) {
            MonoIcon(R.drawable.ic_back, 20.dp, tint = Mono.TextMuted)
        }
        Text(path, Modifier.weight(1f).clearAndSetSemantics {}, color = Mono.TextMuted, style = Type.Subheadline.semibold,
            maxLines = 1, overflow = TextOverflow.StartEllipsis)
    }
}

/** A folder or a file by its name. [quiet] ones are there, but seldom looked for. */
@Composable
internal fun EntryRow(name: String, isFolder: Boolean, tag: String, quiet: Boolean = false, enabled: Boolean = true, open: () -> Unit)
{
    Row(
        Modifier.fillMaxWidth().testTag(tag).tap(enabled = enabled, onClick = open)
            .semantics { contentDescription = "$name, ${if (isFolder) "Folder" else "File"}" }
            .alpha(if (quiet) 0.5f else 1f).heightIn(min = 48.dp).padding(horizontal = 20.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.width(26.dp), contentAlignment = Alignment.Center) {
            if (isFolder) {
                MonoIcon(R.drawable.ic_folder, 21.dp, tint = Mono.Accent)
            } else {
                MonoIcon(R.drawable.ic_file, 21.dp, tint = Mono.TextFaint)
            }
        }
        Text(name, Modifier.weight(1f).clearAndSetSemantics {}, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (isFolder) {
            MonoIcon(R.drawable.ic_forward, 18.dp, tint = Mono.TextFaint)
        }
    }
}

@Composable
private fun FileEntryRow(entry: HostFile, open: () -> Unit)
{
    EntryRow(entry.name, entry.isDir, "file-${entry.path}", quiet = entry.ignored, open = open)
}

/** The text of one file. The model closes it, so the last one stays on screen while the page slides away. */
@Composable
internal fun FileSheet(file: FileView?, close: () -> Unit)
{
    var last by remember { mutableStateOf(file) }
    if (file != null && file != last) {
        last = file
    }
    val shown = last ?: return
    Column(Modifier.fillMaxSize().testTag("file-sheet").statusBarsPadding()) {
        Row(
            Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 6.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(
                Modifier.weight(1f).semantics(mergeDescendants = true) { heading() },
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Text(shown.name, style = Type.Headline, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val folder = shown.path.substringBeforeLast('/', "")
                if (folder.isNotEmpty()) {
                    Text(folder, color = Mono.TextMuted, style = Type.Footnote, maxLines = 1,
                        overflow = TextOverflow.StartEllipsis)
                }
            }
            CloseButton(close)
        }
        key(shown.path) { FileText(shown) }
    }
}

@Composable
private fun FileText(file: FileView)
{
    val lines = file.lines
    val problem = file.problem
    val bars = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 8.dp, bottom = 8.dp + bars)) {
        when {
            lines != null -> items(lines.size) { place ->
                val line = lines[place]
                CodeLine("${place + 1}", line, Mono.Text, line.ifEmpty { "Empty line" })
            }
            problem != null -> item { PageNote(problem) }
            else -> item { PageSpinner() }
        }
    }
}

/** One line of code with its number. A long one goes on below itself. */
@Composable
internal fun CodeLine(number: String, text: String, color: Color, spoken: String, modifier: Modifier = Modifier)
{
    CappedText(1.5f) {
        Row(
            modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = spoken }
                .padding(start = 12.dp, end = 16.dp, top = 3.dp, bottom = 3.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(number, Modifier.widthIn(min = 34.dp), color = Mono.TextFaint, style = Type.Footnote.mono,
                textAlign = TextAlign.End, maxLines = 1)
            Text(text, Modifier.weight(1f), color = color, style = Type.Footnote.mono)
        }
    }
}
