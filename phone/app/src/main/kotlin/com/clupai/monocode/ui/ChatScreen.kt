package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.coerceAtLeast
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.Block
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.Link
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.ProjectRights
import com.clupai.monocode.model.ReplyKey
import com.clupai.monocode.model.Screen
import com.clupai.monocode.model.sessionDisplayTitle
import com.clupai.monocode.ui.Type.semibold

/** Whether [chat] is on screen, and not only sliding away. */
internal fun PhoneModel.shows(chat: Screen.Chat): Boolean
{
    val now = screen.value as? Screen.Chat
    return now?.sessionId == chat.sessionId && now.projectId == chat.projectId
}

/** The chat's session. While its page slides away the last one stays, although the model has let go of it. */
@Composable
private fun rememberSession(model: PhoneModel, chat: Screen.Chat): HostSession?
{
    fun mine(session: HostSession?) = session?.meta?.id == chat.sessionId && session.projectId == chat.projectId
    var session by remember(chat.sessionId) { mutableStateOf(model.session.value?.takeIf(::mine)) }
    LaunchedEffect(model, chat.sessionId) {
        model.session.collect { next ->
            if (model.shows(chat) && (next == null || mine(next))) {
                session = next
            }
        }
    }
    return session
}

@Composable
fun ChatScreen(ui: PhoneUi, chat: Screen.Chat)
{
    val model = ui.model
    val session = rememberSession(model, chat)
    val link by model.link.collectAsState()
    val projects by model.projects.collectAsState()
    val machines by model.machines.collectAsState()
    val feed by model.feed.collectAsState()
    val pending by model.pendingReplies.collectAsState()
    val haptics = LocalHapticFeedback.current
    val machine = machines.firstOrNull { it.current }
    val field = key(machine?.id, chat.sessionId) {
        rememberSaveable { mutableStateOf(model.draft(chat.sessionId)) }
    }
    val draft = remember(model, chat, field) { ChatDraft(model, chat, field) }

    val hostName = machine?.name.nonBlank() ?: "This machine"
    val project = projects?.firstOrNull { it.id == chat.projectId }
    val away = when {
        link is Link.Offline -> hostName
        project?.machine?.online == false -> project.machine?.name
        else -> null
    }
    val working = session?.status == "running" || session?.meta?.busy == true
    val blocks = remember(session?.blocks) {
        session?.blocks?.filter { !it.internal && it.visible }?.distinctBy { it.id }.orEmpty()
    }
    // Captured per composition: taps act on the run that was on screen.
    val run = session?.runId
    fun canReply(request: Int, question: Boolean) =
        away == null && run != null && ReplyKey(run, request, question) !in pending

    // What came in while the person reads further up must not move the text under their eyes.
    var follow by rememberSaveable(chat.sessionId) { mutableStateOf(true) }

    // The transcript stays at the bottom, so a new request's buttons can land where the last one's were.
    val guard = remember(chat.sessionId) { CardGuard(opening = true) }
    val standing = standingRequests(blocks, run, session?.meta?.pendingQuestion?.requestId, follow)
    SideEffect { guard.seen(standing) }

    Column(
        Modifier.fillMaxSize().background(Mono.Background)
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
    ) {
        PageBar(
            title = sessionDisplayTitle(session?.meta?.title ?: chat.title, session?.meta?.harness.orEmpty()),
            onBack = ui::back,
            subtitle = listOfNotNull(project?.displayName, project?.machine?.name ?: hostName).joinToString(" · "),
            running = working && away == null,
        ) {
            val folder = session?.let { open -> project?.let(open.meta::folder) }
            val place = workPlace(feed.projects, machine?.id, chat.projectId, folder)
            if (place != null) {
                FolderMenu(place.rights, terminal = {
                    if (model.shows(chat)) {
                        ui.openTerminal(place)
                    }
                }) { part -> ui.openFolder(chat, place, part) }
            }
        }
        if (link == Link.Unauthorized) {
            Unpaired(hostName, last = machines.size <= 1, model::unpair)
        }
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val room = (maxHeight - 80.dp).coerceAtLeast(0.dp)
            Column(Modifier.fillMaxSize()) {
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    if (session == null) {
                        Box(Modifier.align(Alignment.Center)) { Spinner(24.dp) }
                    } else {
                        Transcript(blocks, follow, { follow = it }) { block ->
                            TranscriptRow(block, draft, { canReply(it, question = false) }) { request, decision ->
                                if (run != null && model.shows(chat) && guard.settled) {
                                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                    model.approve(run, request, decision)
                                }
                            }
                        }
                    }
                    Box(
                        Modifier.fillMaxWidth().height(14.dp)
                            .background(Brush.verticalGradient(listOf(Mono.Background, Color.Transparent))),
                    )
                    NoticeBubble(model, Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp))
                }
                val prompt = session?.meta?.pendingQuestion
                if (prompt != null) {
                    // A new question gets a new card: fresh buttons, scrolled to the top.
                    key(run, prompt.requestId) {
                        QuestionCard(
                            run = run,
                            prompt = prompt,
                            enabled = canReply(prompt.requestId, question = true),
                            modifier = Modifier.padding(horizontal = 12.dp).heightIn(max = minOf(340.dp, room)),
                            skip = {
                                if (run != null && model.shows(chat) && guard.settled) {
                                    model.skipQuestion(run, prompt.requestId)
                                }
                            },
                            send = { answers, custom ->
                                if (run != null && model.shows(chat) && guard.settled) {
                                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                    model.answer(run, prompt.requestId, answers, custom)
                                }
                            },
                        )
                    }
                }
            }
        }
        Composer(
            model = model,
            chat = chat,
            session = session,
            closed = away?.let { "$it can't be reached. You can read this chat, but not write in it." },
            draft = draft,
            sent = { follow = true },
        )
    }
}

/** What the chat works on. */
@Composable
private fun FolderMenu(rights: ProjectRights, terminal: () -> Unit, open: (FolderPart) -> Unit)
{
    var menu by remember { mutableStateOf(false) }
    val rows = buildList {
        if (rights.files) {
            add(Triple("Changes", R.drawable.ic_changes, { open(FolderPart.Changes) }))
            add(Triple("Files", R.drawable.ic_folder, { open(FolderPart.Files) }))
        }
        if (rights.terminal) {
            add(Triple("Terminal", R.drawable.ic_terminal, terminal))
        }
    }
    Box {
        IconTap(R.drawable.ic_more, "More", "chat-more", { menu = true })
        DropdownMenu(
            menu,
            onDismissRequest = { menu = false },
            Modifier.semantics { testTagsAsResourceId = true },
            shape = Mono.FieldShape,
            containerColor = Mono.SurfaceRaised,
        ) {
            for ((name, icon, go) in rows) {
                DropdownMenuItem(
                    text = { Text(name, style = Type.Subheadline) },
                    onClick = {
                        menu = false
                        go()
                    },
                    leadingIcon = { MonoIcon(icon, 20.dp) },
                )
            }
        }
    }
}

/** A line of a narrow phone with the largest text holds about this much: less does not move a card. */
private const val LINE_CHARS = 20

/**
 * The requests waiting for an answer in a chat, as [CardGuard] sees them. [following] says the page keeps to its
 * end; a page held further up does not move when text arrives, so there a card can be answered while a reply is
 * still being written.
 */
internal fun standingRequests(blocks: List<Block>, run: String?, question: Int?, following: Boolean = true): List<String>
{
    val waits = { block: Block -> block.approval?.let { it.decided == null } == true }
    val first = blocks.indexOfFirst(waits)
    // What arrives under a waiting card pushes its buttons up the page: a new block, or another line of one still
    // being written.
    val below = if (first < 0 || !following) {
        emptyList()
    } else {
        val under = blocks.subList(first + 1, blocks.size)
        listOf("below ${under.size}/${under.sumOf { it.text.length } / LINE_CHARS}")
    }
    return blocks.filter(waits).map { "$run/${it.approval?.requestId}" } + below +
        listOfNotNull(question?.let { "question $run/$it" })
}

@Composable
private fun Unpaired(host: String, last: Boolean, unpair: () -> Unit)
{
    var asking by remember { mutableStateOf(false) }
    if (asking) {
        AskDialog(
            title = "Remove $host?",
            text = "Its chats stay on it. To use it here again you need a new code from it.",
            yes = "Remove",
            no = "Cancel",
            danger = true,
        ) { sure ->
            asking = false
            if (sure) {
                unpair()
            }
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Hint("$host no longer lets this phone in.", Modifier.weight(1f), Mono.Error)
        TextTap(if (last) "Pair again" else "Remove", { asking = true })
    }
}

@Composable
private fun Transcript(
    blocks: List<Block>,
    follow: Boolean,
    onFollow: (Boolean) -> Unit,
    row: @Composable (Block) -> Unit,
)
{
    val list = rememberLazyListState()
    val following by rememberUpdatedState(follow)
    val count by rememberUpdatedState(blocks.size)
    val change by rememberUpdatedState(onFollow)
    val drags = remember(list) {
        object : NestedScrollConnection
        {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset
            {
                if (source == NestedScrollSource.UserInput && available.y > 0f && list.canScrollBackward) {
                    change(false)
                }
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(list) {
        // TalkBack scrolls without a drag.
        snapshotFlow { list.isScrollInProgress && list.lastScrolledBackward && list.canScrollForward }.collect { up ->
            if (up) {
                change(false)
            }
        }
    }
    LaunchedEffect(list) {
        snapshotFlow { !list.isScrollInProgress && !list.canScrollForward }.collect { atEnd ->
            if (atEnd) {
                change(true)
            }
        }
    }
    LaunchedEffect(list) {
        // Also true again when the text grows, and when the keyboard or a question takes room away.
        snapshotFlow { following && !list.isScrollInProgress && list.canScrollForward }.collect { behind ->
            if (behind && count > 0) {
                list.scrollToItem(count - 1, Int.MAX_VALUE)
            }
        }
    }
    LazyColumn(
        Modifier.fillMaxSize().nestedScroll(drags).testTag("transcript"),
        state = list,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        items(blocks, key = { it.id }, contentType = { it.role }) { row(it) }
    }
}

/** A line of text to tap, with room for a finger. */
@Composable
fun TextTap(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = Mono.Link, enabled: Boolean = true)
{
    Box(
        modifier.tap(enabled = enabled, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = color, style = Type.Subheadline.semibold)
    }
}
