package com.clupai.monocode.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.model.FeedChat
import com.clupai.monocode.ui.Type.semibold

@Composable
fun HomeScreen(ui: PhoneUi)
{
    val tabs = rememberSaveableStateHolder()
    val feed = ui.model.feed.collectAsState()
    // The feed changes every second while agents work; this only when another chat is the first one waiting.
    val waiting by remember(ui) {
        derivedStateOf { if (ui.tab == HomeTab.Chats) null else feed.value.needsYou.firstOrNull() }
    }
    val inset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val bottom = inset + if (waiting == null) 88.dp else 154.dp
    Box(Modifier.fillMaxSize().background(Mono.Background).statusBarsPadding()) {
        tabs.SaveableStateProvider(ui.tab) {
            when (ui.tab) {
                HomeTab.Chats -> ChatsScreen(ui, bottom)
                HomeTab.Projects -> ProjectsScreen(ui, bottom)
                HomeTab.More -> MoreScreen(ui, bottom)
            }
        }
        HomeBar(ui, waiting, Modifier.align(Alignment.BottomCenter))
    }
}

@Composable
private fun HomeBar(ui: PhoneUi, waiting: FeedChat?, modifier: Modifier)
{
    Column(
        modifier.fillMaxWidth()
            .background(Brush.verticalGradient(0f to Color.Transparent, 0.5f to Mono.Background.copy(alpha = 0.94f)))
            .navigationBarsPadding()
            .padding(start = 14.dp, end = 14.dp, top = 24.dp, bottom = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        CappedText {
            if (waiting != null) {
                NeedsYouBar(waiting) { ui.model.openChat(waiting) }
            }
            Row(Modifier.widthIn(max = 520.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(
                    Modifier.weight(1f).height(64.dp).background(Mono.Bar, CircleShape).padding(5.dp).selectableGroup(),
                ) {
                    Tab(HomeTab.Chats, R.drawable.ic_chats, ui, Modifier.weight(1f))
                    Tab(HomeTab.Projects, R.drawable.ic_folder, ui, Modifier.weight(1f))
                    Tab(HomeTab.More, R.drawable.ic_more_grid, ui, Modifier.weight(1f))
                }
                NewChatButton { ui.model.openNewChat(null) }
            }
        }
    }
}

@Composable
private fun Tab(tab: HomeTab, @DrawableRes icon: Int, ui: PhoneUi, modifier: Modifier)
{
    val on = ui.tab == tab
    val color = if (on) Mono.Text else Mono.TextMuted
    Column(
        modifier.fillMaxHeight().testTag("tab-${tab.name.lowercase()}")
            .tap(role = Role.Tab) { ui.select(tab) }
            .semantics { selected = on }
            .background(if (on) Mono.FillStrong else Color.Transparent, CircleShape),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
    ) {
        MonoIcon(icon, 23.dp, tint = color)
        Text(tab.name, color = color, style = Type.Caption2.semibold, maxLines = 1)
    }
}

@Composable
fun NewChatButton(modifier: Modifier = Modifier, open: () -> Unit)
{
    Box(
        modifier.size(64.dp).testTag("new-chat").tap(onClick = open).background(Mono.Primary, CircleShape)
            .semantics { contentDescription = "New chat" },
        contentAlignment = Alignment.Center,
    ) {
        MonoIcon(R.drawable.ic_pencil, 26.dp, tint = Mono.OnPrimary)
    }
}

@Composable
private fun NeedsYouBar(chat: FeedChat, open: () -> Unit)
{
    Box(
        Modifier.widthIn(max = 520.dp).fillMaxWidth().height(56.dp).testTag("needs-you-bar").tap(onClick = open)
            .background(Mono.Bar, CircleShape).semantics { contentDescription = "${chat.title}, needs you" }
            .padding(start = 12.dp, end = 18.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Row(
            Modifier.clearAndSetSemantics {},
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ProjectMascot(chat.project?.cwd.orEmpty(), 32.dp)
            Column(Modifier.weight(1f)) {
                Text(chat.title, style = Type.Subheadline.semibold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("Needs you", color = Mono.NeedsYou, style = Type.Footnote, maxLines = 1)
            }
            MonoIcon(R.drawable.ic_forward, 18.dp)
        }
    }
}
