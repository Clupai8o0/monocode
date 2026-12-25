package com.clupai.monocode.ui

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.clupai.monocode.core.ChatRequest
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.Question
import com.clupai.monocode.model.Feed
import com.clupai.monocode.model.FeedChat
import com.clupai.monocode.model.FeedMachine
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.ui.Type.mono

/**
 * A card can turn into another request, or slide under the finger, in the moment before a tap. Answers given that soon
 * after a change were meant for what was there before, so they don't count.
 */
internal class CardGuard(
    /** On a page that slides in under a finger, what it opens with has only just arrived too. */
    private val opening: Boolean = false,
    private val clock: () -> Long = SystemClock::elapsedRealtime,
)
{
    private var last: List<String>? = null
    private var since: Long? = null

    val settled: Boolean get() = since?.let { clock() - it > SETTLE_MS } ?: true

    /** Told what stands on the page after each drawing of it. The first look is no change, unless the page is [opening]. */
    fun seen(standing: List<String>)
    {
        val first = last == null
        if (if (first) opening && standing.isNotEmpty() else last != standing) {
            since = clock()
        }
        last = standing
    }

    private companion object
    {
        const val SETTLE_MS = 500L
    }
}

internal val FeedChat.requestKey: String get() = row.request?.let { "${it.runId}/${it.requestId}" }.orEmpty()

/** Everything about its card that can move the buttons on it, or on the ones below. */
internal val FeedChat.standing: String get() = "$id $requestKey ${row.request?.count ?: 0} $offline"

@Composable
fun ChatsScreen(ui: PhoneUi, bottom: Dp)
{
    val model = ui.model
    val feed by model.feed.collectAsState()
    val now = rememberMinute()
    // Coming back from a chat slides this page in too.
    val cards = remember { CardGuard(opening = true) }
    val standing = machineNotes(feed.machines) + feed.needsYou.map { it.standing }
    SideEffect { cards.seen(standing) }
    Refreshable(model, Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("chats-list"),
            state = rememberLazyListState(),
            contentPadding = PaddingValues(bottom = bottom),
        ) {
            item("title") {
                PageTitle("Chats") { MachineDots(feed.machines, ui::openMachines) }
            }
            items(machineNotes(feed.machines), key = { "note/$it" }) { note -> NoteCard(note, ui::openMachines) }
            if (feed.needsYou.isNotEmpty()) {
                item("Needs you") { SectionTitle("Needs you") }
                items(feed.needsYou, key = { "Needs you/${it.id}" }, contentType = { "card" }) { chat ->
                    NeedCard(chat, model, { cards.settled }, Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
                        ui.openChat(chat)
                    }
                }
            }
            chats("Working", feed.working, now, ui)
            chats("Earlier", feed.earlier, now, ui)
            if (feed.needsYou.isEmpty() && feed.working.isEmpty() && feed.earlier.isEmpty()) {
                item("nothing") { NoChats(feed) }
            }
        }
    }
}

/** With one key for a chat in two sections, a chat that went from one to the other could keep its old place. */
private fun LazyListScope.chats(section: String, chats: List<FeedChat>, now: Long, ui: PhoneUi)
{
    if (chats.isEmpty()) {
        return
    }
    item(section) { SectionTitle(section) }
    items(chats, key = { "$section/${it.id}" }, contentType = { "chat" }) { chat ->
        FeedChatRow(chat, now, showsProject = true) { ui.openChat(chat) }
    }
}

@Composable
private fun NoChats(feed: Feed)
{
    if (feed.machines.any { !it.loaded && !it.outdated && (it.link == Link.Connecting || it.link == Link.Online) }) {
        Box(Modifier.fillMaxWidth().padding(top = 80.dp), contentAlignment = Alignment.Center) {
            Spinner(22.dp, Mono.TextMuted)
        }
    } else if (feed.machines.any { it.loaded }) {
        Nothing("No chats yet", "Start one with the pencil button.", Modifier.padding(top = 96.dp).testTag("chats-empty"))
    }
}

internal fun machineNotes(machines: List<FeedMachine>): List<String> = buildList {
    for (machine in machines.filter { it.outdated }) {
        add("MonoCode on ${machine.name} needs an update before its chats show here.")
    }
    for (machine in machines.filter { it.link == Link.Unauthorized }) {
        add("${machine.name} no longer lets this phone in. Connect it again with a new code.")
    }
    if (machines.isNotEmpty() && machines.all { it.link is Link.Offline }) {
        add(
            if (machines.size == 1) {
                "${machines[0].name} can't be reached. This is what it showed last."
            } else {
                "None of your machines can be reached. This is what they showed last."
            },
        )
    }
}.distinct()

@Composable
private fun NoteCard(text: String, open: () -> Unit)
{
    Box(
        Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp).fillMaxWidth()
            .tap(label = "Show your machines", onClick = open)
            .panel(RoundedCornerShape(18.dp))
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Text(text, color = Mono.TextMuted, style = Type.Subheadline)
    }
}

val FeedMachine.color: Color get() = when (link) {
    Link.Online -> if (outdated) Mono.NeedsYou else Mono.Success
    Link.Connecting, is Link.Offline -> Mono.TextFaint
    Link.Unauthorized -> Mono.Error
}

val FeedMachine.status: String get() = when (link) {
    Link.Online -> if (outdated) "Needs an update" else "On"
    Link.Connecting -> "Connecting"
    is Link.Offline -> "Off"
    Link.Unauthorized -> "Not connected"
}

@Composable
private fun MachineDots(machines: List<FeedMachine>, open: () -> Unit)
{
    Box(
        Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).testTag("machines").tap(onClick = open)
            .semantics { contentDescription = "Machines. " + machines.joinToString { "${it.name}: ${it.status}" } },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.background(Mono.Surface, CircleShape).heightIn(min = 36.dp).padding(horizontal = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            for (machine in machines) {
                Dot(machine.color)
            }
        }
    }
}

/** The question whose options fit on the card: one answer to one question. */
internal fun cardQuestion(request: ChatRequest?): Question? =
    if (request == null || request.cut || request.count != 1) null else request.question?.takeIf { !it.multiSelect }

internal fun moreText(request: ChatRequest): String? = when {
    request.kind != "approval" -> if (request.count > 1) "${request.count} questions" else null
    request.cut -> "There is more to it than fits here. Open the chat to see all of it."
    request.count > 1 -> "${request.count - 1} more after this"
    else -> null
}

/** One chat that waits, with its answer right there. */
@Composable
fun NeedCard(chat: FeedChat, model: PhoneModel, settled: () -> Boolean, modifier: Modifier = Modifier, open: () -> Unit)
{
    Column(
        modifier.fillMaxWidth().testTag("need-card-${chat.row.id}").panel(Mono.CardShape).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.fillMaxWidth().testTag("need-open-${chat.row.id}").tap(label = "Open the chat", onClick = open)
                .semantics { contentDescription = "${chat.title}, ${chat.place}" },
        ) {
            Row(
                Modifier.clearAndSetSemantics {},
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                ProjectMascot(chat.project?.cwd.orEmpty(), 40.dp)
                Column(Modifier.weight(1f)) {
                    Text(chat.title, style = Type.Headline, maxLines = if (largeText) 4 else 2, overflow = TextOverflow.Ellipsis)
                    Text(chat.place, color = Mono.TextMuted, style = Type.Footnote, maxLines = if (largeText) 3 else 1,
                        overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Asked(chat.row.request)
        if (chat.offline) {
            Hint("${chat.machine} can't be reached, so this can't be answered now.")
        } else {
            // New buttons for a new request: a finger already down on the old ones lets go of them.
            key(chat.requestKey) { Choices(chat, model, settled, open) }
        }
    }
}

@Composable
private fun Asked(request: ChatRequest?)
{
    if (request == null) {
        Text("It waits for your answer.", Modifier.padding(horizontal = 2.dp))
        return
    }
    if (request.kind == "approval") {
        Text(
            request.title,
            Modifier.fillMaxWidth().panel(Mono.RowShape, Mono.Background).padding(horizontal = 13.dp, vertical = 11.dp),
            style = Type.Footnote.mono,
        )
        request.detail.nonBlank()?.let { Hint(it, style = Type.Caption.mono) }
    } else {
        Text(request.question?.prompt.nonBlank() ?: request.title.nonBlank() ?: "It has a question for you.",
            Modifier.padding(horizontal = 2.dp))
    }
    moreText(request)?.let { Hint(it) }
}

@Composable
private fun Choices(chat: FeedChat, model: PhoneModel, settled: () -> Boolean, open: () -> Unit)
{
    val haptics = LocalHapticFeedback.current
    val request = chat.row.request
    val question = cardQuestion(request)
    val ready = !chat.answering
    val approve = { decision: Decision ->
        if (settled()) {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            model.approve(chat, decision)
        }
    }
    ChoiceLayout(Modifier.fillMaxWidth().alpha(if (ready) 1f else 0.45f)) {
        if (request?.kind == "approval") {
            CardButton("Deny", { approve(Decision.Deny) }, Modifier.testTag("need-deny"), enabled = ready)
            if (request.cut) {
                CardButton("Open", open, main = true, enabled = ready)
            } else {
                CardButton("Allow", { approve(Decision.Allow) }, Modifier.testTag("need-allow"), main = true, enabled = ready)
            }
        } else if (question != null) {
            for (option in question.options) {
                CardButton(option.label, {
                    if (settled()) {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        model.answer(chat, mapOf(question.id to listOf(option.id)), emptyMap())
                    }
                }, detail = option.description.nonBlank(), enabled = ready)
            }
            CardButton("Reply", open, enabled = ready)
        } else {
            CardButton("Open", open, main = true, enabled = ready)
        }
    }
}
