package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.Link
import com.clupai.monocode.model.Feed
import com.clupai.monocode.model.FeedMachine
import com.clupai.monocode.model.RecallState
import com.clupai.monocode.ui.Type.semibold

private val tileShape = RoundedCornerShape(17.dp)

/** What a machine does while it is on, else why it does nothing. */
internal fun machineActivity(machine: FeedMachine, feed: Feed): String
{
    if (machine.link != Link.Online || machine.outdated) {
        return machine.status
    }
    return activityText(
        feed.needsYou.count { it.machineId == machine.id },
        feed.working.count { it.machineId == machine.id },
    )
}

@Composable
fun MoreScreen(ui: PhoneUi, bottom: Dp)
{
    val feed by ui.model.feed.collectAsState()
    val recall by ui.model.recall.collectAsState()
    Refreshable(ui.model, Modifier.fillMaxSize()) {
        LazyVerticalGrid(
            GridCells.Adaptive(if (largeText) 150.dp else 78.dp),
            Modifier.fillMaxSize().testTag("more-list"),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = bottom),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item("title", span = { GridItemSpan(maxLineSpan) }) {
                Box(Modifier.offset((-16).dp)) { PageTitle("More") }
            }
            items(feed.machines, key = { it.id }) { machine ->
                Tile(machine.name, machineActivity(machine, feed), ui::openMachines) { MachineTile(machine) }
            }
            item("add") {
                Tile("Add", "A machine", { ui.addingMachine = true }, Modifier.testTag("add-machine")) {
                    Box(Modifier.size(52.dp).background(Mono.Surface, tileShape), contentAlignment = Alignment.Center) {
                        MonoIcon(R.drawable.ic_plus, 25.dp)
                    }
                }
            }
            item("learn", span = { GridItemSpan(maxLineSpan) }) { Learn(recall, ui.model::openRecall) }
        }
    }
}

@Composable
private fun Tile(name: String, detail: String, open: () -> Unit, modifier: Modifier = Modifier, icon: @Composable () -> Unit)
{
    val lines = if (largeText) 2 else 1
    Box(modifier.fillMaxWidth().tap(onClick = open).semantics { contentDescription = "$name, $detail" }) {
        Column(Modifier.fillMaxWidth().clearAndSetSemantics {}, horizontalAlignment = Alignment.CenterHorizontally) {
            icon()
            Text(name, Modifier.padding(top = 8.dp), style = Type.Footnote.semibold, maxLines = lines,
                overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
            Text(detail, color = Mono.TextMuted, style = Type.Caption, maxLines = lines, overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun MachineTile(machine: FeedMachine)
{
    Box {
        Box(Modifier.size(52.dp).background(Mono.Surface, tileShape), contentAlignment = Alignment.Center) {
            MonoIcon(R.drawable.ic_machine, 24.dp)
        }
        Box(
            Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp).size(19.dp).background(Mono.Background, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Dot(machine.color, 13.dp)
        }
    }
}

internal fun dueText(recall: RecallState): String = when (val due = recall.queue?.items?.size) {
    null -> "Cards from your courses"
    0 -> "Nothing due"
    1 -> "1 card due"
    else -> "$due cards due"
}

@Composable
private fun Learn(recall: RecallState, open: () -> Unit)
{
    Column(
        Modifier.fillMaxWidth().padding(top = 8.dp).testTag("recall").tap(onClick = open).panel(Mono.CardShape).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        MonoIcon(R.drawable.ic_learn, 26.dp, Modifier.padding(bottom = 2.dp))
        Text("Learn", Modifier.padding(top = 12.dp), style = Type.Headline)
        Hint(dueText(recall))
    }
}

@Composable
fun MachinesScreen(ui: PhoneUi)
{
    val feed by ui.model.feed.collectAsState()
    val saved by ui.model.machines.collectAsState()
    val busy by ui.model.pairingBusy.collectAsState()
    var removing by remember { mutableStateOf<FeedMachine?>(null) }
    Column(Modifier.fillMaxSize().background(Mono.Background)) {
        PageBar("Machines", ui::back) {
            IconTap(R.drawable.ic_plus, "Connect another machine", "add-machine", { ui.addingMachine = true })
        }
        Refreshable(ui.model, Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 4.dp, bottom = 32.dp)) {
                items(feed.machines, key = { it.id }) { machine ->
                    // Two machines with one name are told apart by where they are.
                    val twin = feed.machines.any { it.id != machine.id && it.name == machine.name }
                    val detail = saved.firstOrNull { twin && it.id == machine.id }?.detail.nonBlank()
                    MachineRow(machine, listOfNotNull(machineActivity(machine, feed), detail).joinToString(" · "), !busy) {
                        removing = machine
                    }
                }
            }
        }
    }
    removing?.let { machine ->
        AskDialog(
            title = "Remove ${machine.name}?",
            text = "Its chats stay on it. To use it here again you need a new code from it.",
            yes = "Remove",
            no = "Cancel",
            danger = true,
        ) { sure ->
            removing = null
            if (sure) {
                ui.remove(machine.id)
            }
        }
    }
}

@Composable
private fun MachineRow(machine: FeedMachine, status: String, enabled: Boolean, remove: () -> Unit)
{
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().testTag("machine-${machine.id}").heightIn(min = 76.dp)
            .padding(start = 20.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        MachineTile(machine)
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(machine.name, style = Type.Headline, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(status, color = Mono.TextMuted, style = Type.Subheadline, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Box {
            IconTap(R.drawable.ic_more, "More for ${machine.name}", "machine-more-${machine.id}", { menu = true },
                tint = Mono.TextMuted, enabled = enabled)
            DropdownMenu(
                menu,
                onDismissRequest = { menu = false },
                Modifier.semantics { testTagsAsResourceId = true },
                shape = Mono.FieldShape,
                containerColor = Mono.SurfaceRaised,
            ) {
                DropdownMenuItem(
                    text = { Text("Remove from this phone", color = Mono.Error, style = Type.Subheadline) },
                    onClick = {
                        menu = false
                        remove()
                    },
                    modifier = Modifier.testTag("machine-remove"),
                )
            }
        }
    }
}
