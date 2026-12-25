package com.clupai.monocode.ui

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.clupai.monocode.R
import com.clupai.monocode.model.TerminalModel
import com.clupai.monocode.model.TerminalState
import com.clupai.monocode.terminal.PAPER
import com.clupai.monocode.terminal.ShellKey
import com.clupai.monocode.terminal.ShellView
import com.clupai.monocode.ui.Type.semibold
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal val KEY_ROW = 54.dp
private val KeysPaper = Color(0xFF1C1C1F)
private val KeyOff = Color(0xFF3A3A3E)
private val KeyOn = Color(0xFFF2F2F4)
private val KeyOnText = Color(0xFF101012)

@Composable
internal fun TerminalButton(open: () -> Unit)
{
    IconTap(R.drawable.ic_terminal, "Terminal", "open-terminal", open)
}

/** What the page says under the terminal. */
internal fun terminalLine(now: TerminalState, machine: String): String? = when {
    now.problem != null -> now.problem
    now.offline -> "$machine can't be reached. It goes on there."
    now.ended -> "This terminal has ended."
    else -> null
}

/** A terminal in a project's folder or in the one a chat works in. */
@Composable
internal fun TerminalPage(ui: PhoneUi, place: WorkPlace)
{
    val context = LocalContext.current
    // Both go together: a model draws on one screen.
    val shell = remember(ui.model, place) {
        ui.model.terminal(place.machineId, place.projectId, place.cwd)?.let { ShellView(context, it) }
    }
    DisposableEffect(shell) {
        onDispose { shell?.close() }
    }
    val now = shell?.run { model.state.collectAsState().value }
    var ending by remember { mutableStateOf(false) }
    val leave = {
        shell?.hideKeyboard()
        ui.back()
    }
    val paper = if (shell == null) Mono.Background else Color(PAPER)
    Column(Modifier.fillMaxSize().background(paper).testTag("terminal-page")) {
        PageBar("Terminal", leave, "${place.name} · ${place.machine}") {
            if (shell != null && now != null) {
                if (now.id != null) {
                    TerminalMenu(now, shell.model::pick) { ending = true }
                }
                IconTap(R.drawable.ic_plus, "New terminal", "terminal-new", shell.model::another,
                    tint = if (now.id == null) Mono.TextMuted else Mono.Text, enabled = now.id != null)
            }
        }
        if (shell == null || now == null) {
            PageNote("${place.machine} is no longer on this phone.")
        } else {
            AndroidView({ shell }, Modifier.weight(1f).fillMaxWidth().clipToBounds().testTag("terminal"))
            terminalLine(now, place.machine)?.let { TerminalLine(it, now, shell.model) }
            KeyRow(shell)
        }
    }
    if (ending && shell != null) {
        AskDialog(
            title = "End this terminal?",
            text = "What runs in it stops. Going back leaves it running.",
            yes = "End it",
            no = "Cancel",
            danger = true,
        ) { yes ->
            ending = false
            if (yes) {
                shell.model.end()
                leave()
            }
        }
    }
}

@Composable
private fun TerminalLine(line: String, now: TerminalState, model: TerminalModel)
{
    Row(
        Modifier.fillMaxWidth().background(Mono.Surface).heightIn(min = 48.dp).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(line, Modifier.weight(1f).padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
            color = if (now.problem == null) Mono.TextMuted else Mono.Error, style = Type.Subheadline)
        if (now.ended || now.problem != null) {
            Box(
                Modifier.testTag("terminal-again").tap(onClick = model::another).heightIn(min = 48.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(if (now.ended) "New terminal" else "Try again", color = Mono.Link,
                    style = Type.Subheadline.semibold)
            }
        }
    }
}

/** The terminals this phone has in the folder, and the end of the one on screen. */
@Composable
private fun TerminalMenu(now: TerminalState, pick: (String) -> Unit, end: () -> Unit)
{
    var menu by remember { mutableStateOf(false) }
    // One that ended alone in its folder leaves nothing to choose.
    if (now.ended && now.all.size < 2) {
        return
    }
    Box {
        IconTap(R.drawable.ic_more, "More", "terminal-more", { menu = true })
        DropdownMenu(
            menu,
            onDismissRequest = { menu = false },
            Modifier.semantics { testTagsAsResourceId = true },
            shape = Mono.FieldShape,
            containerColor = Mono.SurfaceRaised,
        ) {
            if (now.all.size > 1) {
                now.all.forEachIndexed { place, id ->
                    DropdownMenuItem(
                        text = { Text("Terminal ${place + 1}", style = Type.Subheadline) },
                        onClick = {
                            menu = false
                            pick(id)
                        },
                        modifier = Modifier.semantics { selected = id == now.id },
                        trailingIcon = if (id == now.id) {
                            { MonoIcon(R.drawable.ic_check, 20.dp) }
                        } else {
                            null
                        },
                    )
                }
            }
            if (!now.ended) {
                DropdownMenuItem(
                    text = { Text("End this terminal", color = Mono.Error, style = Type.Subheadline) },
                    onClick = {
                        menu = false
                        end()
                    },
                    leadingIcon = { MonoIcon(R.drawable.ic_close, 20.dp, tint = Mono.Error) },
                )
            }
        }
    }
}

/** The keys a phone's keyboard lacks, right above it. */
@Composable
private fun KeyRow(shell: ShellView)
{
    Row(
        Modifier.fillMaxWidth().background(KeysPaper)
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
            .height(KEY_ROW).padding(horizontal = 8.dp, vertical = 5.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for (key in ShellKey.entries) {
            KeyCap(key, on = key == ShellKey.Control && shell.control, Modifier.weight(1f)) {
                shell.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                shell.press(key)
            }
        }
    }
}

@Composable
private fun KeyCap(key: ShellKey, on: Boolean, modifier: Modifier, press: () -> Unit)
{
    Box(
        modifier.fillMaxSize().background(if (on) KeyOn else KeyOff, RoundedCornerShape(8.dp))
            .testTag("key-${key.title.lowercase()}")
            .semantics {
                contentDescription = key.title
                role = Role.Button
                if (key == ShellKey.Control) {
                    selected = on
                }
                onClick {
                    press()
                    true
                }
            }
            .pointerInput(key) {
                coroutineScope {
                    awaitEachGesture {
                        awaitFirstDown()
                        press()
                        val held = launch {
                            delay(400)
                            while (key.repeats) {
                                press()
                                delay(70)
                            }
                        }
                        waitForUpOrCancellation()
                        held.cancel()
                    }
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        val color = if (on) KeyOnText else Color.White
        val text = key.text
        if (text != null) {
            // The row has no room for larger letters.
            CappedText { Text(text, color = color, fontSize = 16.sp, maxLines = 1) }
        } else {
            MonoIcon(
                when (key) {
                    ShellKey.Up -> R.drawable.ic_key_up
                    ShellKey.Down -> R.drawable.ic_key_down
                    ShellKey.Left -> R.drawable.ic_key_left
                    else -> R.drawable.ic_key_right
                },
                20.dp,
                tint = color,
            )
        }
    }
}
