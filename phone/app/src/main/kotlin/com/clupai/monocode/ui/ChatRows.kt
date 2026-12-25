package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.sessionDisplayTitle
import com.clupai.monocode.model.FeedChat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.delay

val HostProject.displayName: String get() = name.nonBlank() ?: cwd

val FeedChat.title: String get() = sessionDisplayTitle(row.title, row.harness)

/** "monocode · Mac" */
val FeedChat.place: String get() = listOfNotNull(project?.displayName, machine.nonBlank()).joinToString(" · ")

/** The time, changing once a minute: what ages in the lists are counted from. */
@Composable
fun rememberMinute(): Long
{
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000 - System.currentTimeMillis() % 60_000)
            now = System.currentTimeMillis()
        }
    }
    return now
}

internal fun chatAge(updatedAt: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String?
{
    if (updatedAt <= 0) {
        return null
    }
    val minutes = (now - updatedAt).coerceAtLeast(0) / 60_000
    return when {
        minutes < 1 -> "now"
        minutes < 60 -> "${minutes}m"
        minutes < 1_440 -> "${minutes / 60}h"
        else -> {
            val pattern = if (minutes < 8_640) "EEE" else "d MMM"
            DateTimeFormatter.ofPattern(pattern).format(Instant.ofEpochMilli(updatedAt).atZone(zone))
        }
    }
}

@Immutable
sealed interface ChatMark
{
    data object NeedsYou : ChatMark
    data object Working : ChatMark
    data class Agent(val harness: String) : ChatMark
}

/** What a row says under the chat's title. */
internal fun rowLine(chat: FeedChat, showsProject: Boolean): String
{
    val row = chat.row
    return when {
        row.needsInput -> row.request?.let { it.question?.prompt.nonBlank() ?: it.title.nonBlank() } ?: "Needs you"
        row.line.isNotBlank() -> row.line
        row.draft -> "Draft"
        row.status == "interrupted" -> "Stopped"
        showsProject -> chat.place
        else -> agentName(row.harness)
    }
}

@Composable
fun FeedChatRow(chat: FeedChat, now: Long, showsProject: Boolean, open: () -> Unit)
{
    val row = chat.row
    ChatLine(
        title = chat.title,
        line = rowLine(chat, showsProject),
        mark = when {
            row.needsInput -> ChatMark.NeedsYou
            row.running -> ChatMark.Working
            else -> ChatMark.Agent(row.harness)
        },
        // A chat that works was always changed just now.
        age = if (row.running && !row.needsInput) null else chatAge(row.updatedAt, now),
        finished = chat.finished,
        cwd = if (showsProject) chat.project?.cwd.orEmpty() else null,
        tag = "chat-row-${row.id}",
        open = open,
    )
}

@Composable
fun OlderChatRow(summary: SessionSummary, modelName: () -> String, now: Long, open: () -> Unit)
{
    ChatLine(
        title = sessionDisplayTitle(summary.title, summary.harness),
        line = when {
            summary.needsInput -> "Needs you"
            summary.draft -> "Draft"
            summary.status == "interrupted" -> "Stopped"
            else -> modelName()
        },
        mark = when {
            summary.needsInput -> ChatMark.NeedsYou
            summary.status == "running" -> ChatMark.Working
            else -> ChatMark.Agent(summary.harness)
        },
        age = chatAge(summary.updatedAt, now),
        finished = false,
        cwd = null,
        tag = "chat-row-${summary.id}",
        open = open,
    )
}

/** Takes plain values only, so a row whose chat didn't change isn't drawn again when the list is. */
@Composable
private fun ChatLine(
    title: String,
    line: String,
    mark: ChatMark,
    age: String?,
    finished: Boolean,
    /** The project's folder, where the row has to say which project it is. */
    cwd: String?,
    tag: String,
    open: () -> Unit,
)
{
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val lines = if (largeText) 2 else 1
    val state = when (mark) {
        ChatMark.NeedsYou -> "Needs you"
        ChatMark.Working -> "Working"
        is ChatMark.Agent -> null
    }
    val spoken = listOfNotNull(title, state, line.takeIf { it != state }, age, "New".takeIf { finished }).joinToString(", ")
    Box(
        Modifier.fillMaxWidth().testTag(tag)
            .background(if (pressed) Mono.Fill else Color.Transparent)
            .clickable(source, indication = null, role = Role.Button, onClick = open)
            .semantics { contentDescription = spoken }
            .heightIn(min = 68.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Row(
            Modifier.clearAndSetSemantics {},
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(if (cwd == null) 12.dp else 14.dp),
        ) {
            if (cwd != null) {
                Box {
                    ProjectMascot(cwd, 48.dp)
                    Box(
                        Modifier.align(Alignment.BottomEnd).offset(9.dp, 9.dp).size(28.dp)
                            .background(Mono.Background, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(Modifier.size(23.dp).background(Mono.SurfaceRaised, CircleShape), Alignment.Center) {
                            MarkIcon(mark, 13.dp)
                        }
                    }
                }
            } else {
                Box(Modifier.width(32.dp), contentAlignment = Alignment.Center) { MarkIcon(mark, 18.dp) }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(title, Modifier.weight(1f), style = Type.Headline, maxLines = lines, overflow = TextOverflow.Ellipsis)
                    if (age != null) {
                        Text(age, color = Mono.TextFaint, style = Type.Footnote, maxLines = 1)
                    }
                    if (finished) {
                        Dot(Mono.Accent)
                    }
                }
                Text(line, color = if (mark == ChatMark.NeedsYou) Mono.NeedsYou else Mono.TextMuted,
                    style = Type.Subheadline, maxLines = lines, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun MarkIcon(mark: ChatMark, size: Dp)
{
    when (mark) {
        ChatMark.NeedsYou -> MonoIcon(R.drawable.ic_needs_you, size + 3.dp, tint = Mono.NeedsYou)
        ChatMark.Working -> Spinner(13.dp)
        is ChatMark.Agent -> HarnessIcon(mark.harness, size)
    }
}
