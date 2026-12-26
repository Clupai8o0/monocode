package com.clupai.monocode.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.clupai.monocode.model.NewSessionState
import com.clupai.monocode.model.PairingConfirmation
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.Screen
import kotlinx.coroutines.delay

/** Shown when the phone's keystore doesn't answer. Nothing is lost. */
@Composable
fun Locked(onRetry: () -> Unit)
{
    MonoTheme {
        Column(
            Modifier.fillMaxSize().background(Mono.Background).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        ) {
            Text("Can't open your saved machines right now", style = Type.Title3, textAlign = TextAlign.Center)
            TextTap("Try again", onRetry)
        }
    }
}

private const val SLIDE = 280

/** A deeper page comes in from the side and leaves the same way. Pages at one depth fade. */
private fun change(from: Page, to: Page): ContentTransform
{
    val slide = tween<androidx.compose.ui.unit.IntOffset>(SLIDE, easing = FastOutSlowInEasing)
    return when {
        to.depth > from.depth -> (slideInHorizontally(slide) { it } togetherWith slideOutHorizontally(slide) { -it / 4 })
            .apply { targetContentZIndex = to.depth.toFloat() }
        to.depth < from.depth -> (slideInHorizontally(slide) { -it / 4 } togetherWith slideOutHorizontally(slide) { it })
            .apply { targetContentZIndex = to.depth.toFloat() }
        else -> fadeIn(tween(150)) togetherWith fadeOut(tween(150))
    }
}

@Composable
fun AppRoot(model: PhoneModel, onExit: () -> Unit)
{
    val images by projectImages(model)
    CompositionLocalProvider(LocalProjectImages provides images) {
        AppContent(model, onExit)
    }
}

@Composable
private fun AppContent(model: PhoneModel, onExit: () -> Unit)
{
    MonoTheme {
        val ui = rememberPhoneUi(model)
        val screen by model.screen.collectAsState()
        val newSession by model.newSession.collectAsState()
        val notice by model.notice.collectAsState()
        val pages = rememberSaveableStateHolder()
        val visited = remember { mutableStateSetOf<Page>() }
        val page = pageFor(screen, ui.machinesOpen, ui.coursesOpen, ui.folder, ui.terminal)
        val sheet = newSession.takeIf { screen !is Screen.Chat && screen != Screen.Pair }
        val covered = sheet != null || ui.addingMachine || ui.addingProject

        LaunchedEffect(screen) { ui.shown(screen) }
        LaunchedEffect(page) {
            // A page that was left starts afresh next time; the ones underneath keep their place.
            for (old in visited.filter { it.depth >= page.depth && it.key != page.key }) {
                pages.removeState(old.key)
                visited -= old
            }
            visited += page
        }
        LaunchedEffect(notice) {
            val message = notice ?: return@LaunchedEffect
            delay(4_000)
            if (model.notice.value == message) {
                model.dismissNotice()
            }
        }
        // Last in the list wins, so the first screen leaves back to the system.
        BackHandler(enabled = ui.canGoBack, onBack = ui::back)

        Box(
            Modifier.fillMaxSize().background(Mono.Background).semantics { testTagsAsResourceId = true }
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal)),
        ) {
            AnimatedContent(
                page,
                if (covered) Modifier.clearAndSetSemantics {} else Modifier,
                transitionSpec = { change(initialState, targetState) },
                contentKey = { it.key },
                label = "page",
            ) { shown ->
                val slide = transition
                val counts = {
                    backCounts(
                        shown.key,
                        ui.page.key,
                        slide.currentState == EnterExitState.Visible && slide.targetState == EnterExitState.Visible,
                    )
                }
                CompositionLocalProvider(LocalBackCounts provides counts) {
                    pages.SaveableStateProvider(shown.key) {
                        when (shown) {
                            Page.Pair -> PairScreen(model)
                            Page.Home -> HomeScreen(ui)
                            Page.Machines -> MachinesScreen(ui)
                            Page.Recall -> RecallScreen(ui)
                            Page.Courses -> CoursesScreen(ui)
                            is Page.Project -> ProjectScreen(ui, ui.opened(shown.project))
                            is Page.Chat -> ChatScreen(ui, shown.chat)
                            is Page.Folder -> FolderScreen(ui, shown.open.place, shown.open.part)
                            is Page.Terminal -> TerminalPage(ui, shown.open.place)
                        }
                    }
                }
            }
            Over(ui.addingMachine, Mono.Background) { PairScreen(model) { ui.addingMachine = false } }
            Over(ui.addingProject, Mono.Surface) { NewProjectSheet(ui) }
            Over(sheet != null, Mono.Surface) {
                // Keep the last complete page on screen while it leaves.
                var last by remember { mutableStateOf(NewSessionState()) }
                if (sheet != null && sheet != last) {
                    last = sheet
                }
                NewChatSheet(model, sheet ?: last)
            }
            if (covered || page !is Page.Chat) {
                NoticeBubble(
                    model,
                    Modifier.align(Alignment.BottomCenter)
                        .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                        .padding(
                            bottom = when {
                                covered || lowNotice(page) -> 12.dp
                                page is Page.Terminal -> KEY_ROW + 12.dp
                                else -> 88.dp
                            },
                        ),
                )
            }
        }
        Questions(model)
    }
}

/** Whether a notice may stand at the bottom edge: nothing floats there on these pages. */
private fun lowNotice(page: Page): Boolean = page == Page.Pair || page == Page.Recall || page == Page.Courses || page is Page.Folder

/** A page that lies over everything, comes up from below and keeps touches from what is behind it. */
@Composable
internal fun BoxScope.Over(visible: Boolean, color: Color, content: @Composable () -> Unit)
{
    AnimatedVisibility(
        visible,
        Modifier.matchParentSize(),
        enter = slideInVertically(tween(SLIDE)) { it },
        exit = slideOutVertically(tween(SLIDE)) { it },
    ) {
        Surface(Modifier.fillMaxSize(), color = color, contentColor = Mono.Text, content = content)
    }
}

@Composable
internal fun NoticeBubble(model: PhoneModel, modifier: Modifier = Modifier)
{
    val notice by model.notice.collectAsState()
    var last by remember { mutableStateOf("") }
    notice?.let {
        if (it != last) {
            last = it
        }
    }
    AnimatedVisibility(
        notice != null,
        modifier.semantics { liveRegion = LiveRegionMode.Polite },
        enter = fadeIn(tween(200)) + slideInVertically(tween(200)) { it / 4 },
        exit = fadeOut(tween(200)) + slideOutVertically(tween(200)) { it / 4 },
    ) {
        Text(
            last,
            Modifier.padding(horizontal = 16.dp).testTag("notice").background(Mono.SurfaceRaised, Mono.RowShape)
                .border(1.dp, Mono.Stroke, Mono.RowShape).padding(horizontal = 14.dp, vertical = 12.dp),
            style = Type.Subheadline,
        )
    }
}

internal fun connectText(prompt: PairingConfirmation): String
{
    val through = if (prompt.name == null) {
        "This link connects your phone to ${prompt.address}."
    } else {
        "This phone will use its projects and chats, through ${prompt.address}."
    }
    return "$through Only continue if you made this code or link yourself."
}

/** What must be answered before anything else goes on. */
@Composable
private fun Questions(model: PhoneModel)
{
    val discard by model.discardRecall.collectAsState()
    val confirmation by model.pairingConfirmation.collectAsState()
    val respond = discard
    val prompt = confirmation
    if (respond != null) {
        AskDialog(
            title = "Discard unsynced answers?",
            text = "Removing this machine will delete Recall answers saved only on this phone.",
            yes = "Discard answers",
            no = "Keep it",
            danger = true,
            answer = respond,
        )
    } else if (prompt != null) {
        // A second link replaces the question, even for the same address.
        key(prompt) {
            AskDialog(
                title = "Connect to ${prompt.name ?: "this machine"}?",
                text = connectText(prompt),
                yes = "Connect",
                no = "Cancel",
                answer = prompt.respond,
            )
        }
    }
}
