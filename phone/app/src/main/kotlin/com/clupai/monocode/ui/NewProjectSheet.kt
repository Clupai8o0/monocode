package com.clupai.monocode.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.MachineFolder
import com.clupai.monocode.core.ProjectCopy
import com.clupai.monocode.core.ProjectSources
import com.clupai.monocode.core.SourceRepo
import com.clupai.monocode.model.FeedMachine
import com.clupai.monocode.model.NewProjectModel
import com.clupai.monocode.model.NewProjectState
import com.clupai.monocode.ui.Type.semibold
import kotlinx.coroutines.delay

/** The machine a new project goes to: the picked one, else the first that can be reached. */
internal fun projectMachine(machines: List<FeedMachine>, picked: String?): FeedMachine? =
    machines.firstOrNull { it.id == picked } ?: machines.firstOrNull { it.link == Link.Online } ?: machines.firstOrNull()

/** "/Users/sam/projects" is "~/projects" to the person. */
internal fun String.fromHome(): String = replace(Regex("^/(Users|home)/[^/]+"), "~")

/** A link, or the "owner/name" of a repository on GitHub. */
internal fun fitsLink(text: String): Boolean
{
    if (text.any { it.isWhitespace() }) {
        return false
    }
    if (text.startsWith("https://") || text.startsWith("ssh://") || text.startsWith("git@")) {
        return text.length > 10
    }
    val parts = text.split('/')
    return parts.size == 2 && parts.all { it.isNotEmpty() }
}

internal fun foundRepos(search: String, repos: List<SourceRepo>): List<SourceRepo> =
    if (search.isEmpty()) {
        repos
    } else {
        repos.filter { it.name.contains(search, ignoreCase = true) || it.description?.contains(search, ignoreCase = true) == true }
    }

/** Whether what was typed is something to copy that isn't already in the list as it stands. */
internal fun offersCopy(search: String, found: List<SourceRepo>): Boolean =
    fitsLink(search) && found.none { it.name.equals(search, ignoreCase = true) }

/** Why the person's repositories aren't listed. Null when they are. */
internal fun githubText(github: String, machine: String): String? = when (github) {
    "ready" -> null
    "signedOut" -> "$machine isn't signed in to GitHub, so your repositories can't be listed. A link still works. " +
        "To sign in, run gh auth login in a terminal there."
    "missing" -> "$machine doesn't have GitHub's gh tool, so your repositories can't be listed. A link still works."
    else -> "Your repositories can't be listed right now. A link still works."
}

internal fun copyText(copy: ProjectCopy): String = when {
    !copy.running -> copy.error ?: "It couldn't be copied."
    copy.percent != null -> "Copying, ${copy.percent}%"
    else -> "Copying"
}

/** Puts a project on one of the machines this phone may fully control. */
@Composable
internal fun NewProjectSheet(ui: PhoneUi)
{
    val feed by ui.model.feed.collectAsState()
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    // Kept here, so a pasted link stays when another machine is picked.
    var wanted by rememberSaveable { mutableStateOf("") }
    val machines = feed.machines.filter { it.full }
    val machine = projectMachine(machines, picked)
    // The machine it stands on now is the one that stays, also when another one comes back.
    LaunchedEffect(machine?.id) { picked = machine?.id }
    Column(
        Modifier.fillMaxSize().testTag("new-project-sheet")
            .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.ime)),
    ) {
        Box(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 4.dp),
            contentAlignment = Alignment.Center,
        ) {
            CappedText(1.5f) { Text("New project", Modifier.semantics { heading() }, style = Type.Headline) }
            Row(Modifier.fillMaxWidth()) { CloseButton(ui::closeNewProject) }
        }
        if (machine == null) {
            PageNote("This phone may not add projects. Turn on full control for it in MonoCode on your computer.")
        } else {
            key(machine.id) { NewProjectPage(ui, machine, machines, wanted, { wanted = it }) { picked = it } }
        }
    }
}

@Composable
private fun NewProjectPage(
    ui: PhoneUi,
    machine: FeedMachine,
    machines: List<FeedMachine>,
    wanted: String,
    want: (String) -> Unit,
    pick: (String) -> Unit,
)
{
    val model = remember { ui.model.newProject(machine.id) }
    if (model == null) {
        PageNote(goneText(machine.name))
        return
    }
    DisposableEffect(model) {
        onDispose { model.close() }
    }
    LaunchedEffect(model) { model.load() }
    val now by model.state.collectAsState()
    LaunchedEffect(now.made) { now.made?.let(ui::added) }
    var naming by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    val sources = now.sources

    val folder = now.folder
    if (folder != null) {
        BackHandler { model.leave(folder) }
        // Each folder starts at its top.
        key(folder.path) { FolderBrowser(model, folder, now, machine.name) }
    } else {
        val drags = LocalFocusManager.current.let { focus -> remember(focus) { KeyboardAway(focus) } }
        LazyColumn(Modifier.fillMaxSize().nestedScroll(drags), contentPadding = PaddingValues(bottom = 24.dp)) {
            if (machines.size > 1) {
                item("machine") {
                    Box(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
                        MenuChip(
                            machine.name,
                            "Machine: ${machine.name}",
                            "new-project-machine",
                            machines,
                            { it.name },
                            { it.id == machine.id },
                            { pick(it.id) },
                            !now.busy,
                        ) { MonoIcon(R.drawable.ic_machine, 18.dp) }
                    }
                }
            }
            item("search") { SearchField(wanted, want) }
            item("asked") { Asked(now, machine.name) }
            items(now.copies.distinctBy { it.id }, key = { "copy/${it.id}" }) { copy -> CopyRow(copy) { model.stop(copy.id) } }
            val problem = now.problem
            when {
                sources != null -> choices(sources, wanted.trim(), now, machine.name, model) {
                    // After an error the person corrects it, and doesn't write it again.
                    if (now.error == null) {
                        name = ""
                    }
                    naming = true
                }
                problem != null -> item("note") { PageNote(problem, model::load) }
                else -> item("loading") { PageSpinner() }
            }
        }
    }
    // Not before the machine has said where projects go: there would be nowhere to make it.
    if (naming && sources != null) {
        NameDialog(name, { name = it }, "Makes a new folder in ${sources.folder.fromHome()} on ${machine.name}.") { sure ->
            naming = false
            if (sure && name.isNotBlank()) {
                model.create(name)
            }
        }
    }
}

private fun NewProjectModel.leave(folder: MachineFolder)
{
    val parent = folder.parent
    if (parent == null) {
        closeFolder()
    } else {
        browse(parent)
    }
}

// MARK: Where it comes from

private fun LazyListScope.choices(
    sources: ProjectSources,
    search: String,
    now: NewProjectState,
    machine: String,
    model: NewProjectModel,
    name: () -> Unit,
)
{
    val found = foundRepos(search, sources.repos).distinctBy { it.name }
    if (search.isEmpty()) {
        item("open-folder") {
            Choice("Open a folder on $machine", R.drawable.ic_folder, "open-folder", !now.busy) { model.browse(null) }
        }
        item("new-empty") { Choice("New empty project", R.drawable.ic_plus, "new-empty", !now.busy, name) }
    } else if (offersCopy(search, found)) {
        item("copy-link") { Choice("Copy $search", R.drawable.ic_copy, "copy-link", !now.busy) { model.copy(search) } }
    }
    val away = githubText(sources.github, machine)
    if (away != null) {
        item("github") { SmallNote(away) }
    } else if (found.isNotEmpty()) {
        item("github") {
            SectionTitle("Your GitHub")
            SmallNote("Tap one to copy it into ${sources.folder.fromHome()} on $machine.")
        }
    } else if (search.isNotEmpty() && !fitsLink(search)) {
        item("github") { SmallNote("None of your repositories is called that. A link or owner/name works for any other one.") }
    }
    items(found, key = { "repo/${it.name}" }, contentType = { "repo" }) { repo ->
        RepoRow(repo, !now.busy) { model.copy(repo.name) }
    }
}

@Composable
private fun SmallNote(text: String)
{
    Hint(text, Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
}

@Composable
private fun SearchField(wanted: String, want: (String) -> Unit)
{
    val focus = LocalFocusManager.current
    BasicTextField(
        value = wanted,
        onValueChange = want,
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp).testTag("new-project-search")
            .semantics { contentDescription = "Search GitHub, or paste a link" },
        textStyle = Type.Body.copy(color = Mono.Text),
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false,
            keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions { focus.clearFocus() },
        singleLine = true,
        cursorBrush = SolidColor(Mono.Accent),
    ) { field ->
        Row(
            Modifier.panel(Mono.FieldShape, Mono.SurfaceRaised).heightIn(min = 50.dp).padding(start = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            MonoIcon(R.drawable.ic_search, 20.dp, tint = Mono.TextFaint)
            Box(Modifier.weight(1f)) {
                if (wanted.isEmpty()) {
                    Text("Search GitHub, or paste a link", Modifier.clearAndSetSemantics {}, color = Mono.TextMuted,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                field()
            }
            if (wanted.isEmpty()) {
                Box(Modifier.width(4.dp))
            } else {
                IconTap(R.drawable.ic_close, "Clear", "new-project-clear", { want("") }, size = 18.dp, tint = Mono.TextMuted)
            }
        }
    }
}

/** How what was asked of the machine goes. */
@Composable
private fun Asked(now: NewProjectState, machine: String)
{
    val error = now.error
    if (error != null) {
        Hint(
            error,
            Modifier.testTag("new-project-error").semantics { liveRegion = LiveRegionMode.Polite }
                .padding(horizontal = 20.dp, vertical = 8.dp),
            Mono.Error,
            Type.Subheadline,
        )
    } else if (now.busy) {
        SlowAnswer(machine)
    }
}

/** Says that the machine takes its time, once it does. */
@Composable
private fun SlowAnswer(machine: String)
{
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(1_000)
        slow = true
    }
    if (slow) {
        Row(
            Modifier.semantics(mergeDescendants = true) {}.padding(horizontal = 20.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Spinner(16.dp)
            Hint("Waiting for $machine", style = Type.Subheadline)
        }
    }
}

@Composable
private fun Choice(title: String, icon: Int, tag: String, enabled: Boolean, pick: () -> Unit)
{
    Row(
        Modifier.fillMaxWidth().testTag(tag).rowTap(enabled, pick).heightIn(min = 68.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        RoundIcon(icon, size = 40.dp)
        Text(title, Modifier.weight(1f), style = Type.Headline, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun RepoRow(repo: SourceRepo, enabled: Boolean, copy: () -> Unit)
{
    Column(
        Modifier.fillMaxWidth().testTag("repo-${repo.name}").rowTap(enabled, copy).heightIn(min = 68.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(repo.name, Modifier.weight(1f, fill = false), style = Type.Headline, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (repo.private) {
                MonoIcon(R.drawable.ic_lock, 15.dp, Modifier.semantics { contentDescription = "Private" }, Mono.TextFaint)
            }
        }
        repo.description.nonBlank()?.let {
            Text(it, color = Mono.TextMuted, style = Type.Footnote, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun CopyRow(copy: ProjectCopy, stop: () -> Unit)
{
    Row(
        Modifier.fillMaxWidth().testTag("copy-${copy.name}").heightIn(min = 64.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.width(40.dp), contentAlignment = Alignment.Center) {
            if (copy.running) {
                Spinner(20.dp)
            } else {
                MonoIcon(R.drawable.ic_alert, 22.dp, tint = Mono.Error)
            }
        }
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(copy.name, style = Type.Headline, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Hint(copyText(copy), color = if (copy.running) Mono.TextMuted else Mono.Error)
        }
        if (copy.running) {
            Box(
                Modifier.heightIn(min = 48.dp).tap(onClick = stop).semantics { contentDescription = "Stop copying ${copy.name}" },
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.background(Mono.SurfaceRaised, CircleShape).heightIn(min = 40.dp).padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("Stop", Modifier.clearAndSetSemantics {}, style = Type.Subheadline.semibold)
                }
            }
        }
    }
}

@Composable
private fun NameDialog(name: String, change: (String) -> Unit, text: String, answer: (Boolean) -> Unit)
{
    val focus = remember { FocusRequester() }
    AlertDialog(
        onDismissRequest = { answer(false) },
        modifier = Modifier.semantics { testTagsAsResourceId = true },
        title = { Text("New empty project") },
        text = {
            // In here, because the field is in the dialog's own window.
            LaunchedEffect(Unit) { focus.requestFocus() }
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(text, color = Mono.TextMuted)
                BasicTextField(
                    value = name,
                    onValueChange = change,
                    modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("new-project-name")
                        .semantics { contentDescription = "Name" },
                    textStyle = Type.Body.copy(color = Mono.Text),
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false,
                        imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions {
                        if (name.isNotBlank()) {
                            answer(true)
                        }
                    },
                    singleLine = true,
                    cursorBrush = SolidColor(Mono.Accent),
                ) { field ->
                    Box(
                        Modifier.panel(Mono.FieldShape, Mono.Fill).heightIn(min = 50.dp).padding(horizontal = 14.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (name.isEmpty()) {
                            Text("Name", Modifier.clearAndSetSemantics {}, color = Mono.TextFaint, style = Type.Body)
                        }
                        field()
                    }
                }
            }
        },
        confirmButton = {
            TextButton({ answer(true) }, enabled = name.isNotBlank()) {
                Text("Create", color = if (name.isNotBlank()) Mono.Text else Mono.TextFaint)
            }
        },
        dismissButton = {
            TextButton({ answer(false) }) { Text("Cancel", color = Mono.TextMuted) }
        },
        containerColor = Mono.SurfaceRaised,
        shape = Mono.CardShape,
    )
}

// MARK: A folder that is there already

@Composable
private fun FolderBrowser(model: NewProjectModel, folder: MachineFolder, now: NewProjectState, machine: String)
{
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(bottom = 16.dp)) {
            item("up") { FolderUp(folder.path.fromHome(), "Back from ${folder.path}", "browse-up") { model.leave(folder) } }
            item("asked") { Asked(now, machine) }
            if (folder.entries.isEmpty()) {
                item("note") { PageNote("There are no folders in here.") }
            }
            items(folder.entries.distinctBy { it.path }, key = { "folder/${it.path}" }) { entry ->
                EntryRow(entry.name, true, "browse-${entry.name}") { model.browse(entry.path) }
            }
        }
        ChoiceLayout(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), 10.dp) {
            CardButton("Cancel", model::closeFolder, enabled = !now.busy)
            CardButton("Open this folder", { model.open(folder.path) }, Modifier.testTag("open-this-folder"), main = true,
                enabled = !now.busy)
        }
    }
}
