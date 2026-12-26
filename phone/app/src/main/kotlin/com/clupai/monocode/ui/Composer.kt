package com.clupai.monocode.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.SessionMeta
import com.clupai.monocode.model.sessionEffort
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.Screen
import com.clupai.monocode.ui.Type.medium

/** A message that came back goes ahead of what is typed now, so neither is lost. */
internal fun restored(refused: String, draft: String): String = if (draft.isBlank()) refused else "$refused\n\n$draft"

/** Only the composer reads [text] during composition. Transcript taps read it when they happen. */
internal class ChatDraft(private val model: PhoneModel, private val chat: Screen.Chat, field: MutableState<String>)
{
    val picks = model.picks(chat.sessionId)
    var text by field
        private set
    val current: Boolean get() = model.shows(chat) && model.picks(chat.sessionId) === picks

    fun change(value: String)
    {
        if (current) {
            picks.update(value)
            save(value)
        }
    }

    fun pick(key: String, choice: String, ticked: Boolean)
    {
        if (current) {
            save(picks.pick(key, choice, ticked, text))
        }
    }

    private fun save(value: String)
    {
        text = value
        model.saveDraft(chat.sessionId, value)
    }
}

/** [closed] says why nothing can be sent now. It takes the field's place unless something typed waits there. */
@Composable
internal fun Composer(
    model: PhoneModel,
    chat: Screen.Chat,
    session: HostSession?,
    closed: String?,
    draft: ChatDraft,
    sent: () -> Unit,
)
{
    val unsent by model.unsent.collectAsState()
    val haptics = LocalHapticFeedback.current
    val text = draft.text
    var focused by remember { mutableStateOf(false) }
    val working = session?.status == "running" || session?.meta?.busy == true
    val run = session?.runId
    val ready = text.isNotBlank()

    // Taking it and saving the merged draft happen together on the main thread, so nothing typed in between is lost.
    val refused = unsent[chat.sessionId]
    LaunchedEffect(draft, refused) {
        if (refused != null && draft.current) {
            val back = model.takeUnsent(chat.sessionId) ?: return@LaunchedEffect
            draft.change(restored(back, draft.text))
        }
    }

    // Being offline for a moment must not take the keyboard away.
    if (closed != null && !ready && !focused) {
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 6.dp)
                .testTag("composer-closed").semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
                .background(Mono.Surface, Mono.GroupShape).padding(horizontal = 16.dp, vertical = 15.dp),
            horizontalArrangement = Arrangement.spacedBy(11.dp),
        ) {
            Dot(Mono.TextFaint, modifier = Modifier.padding(top = 6.dp))
            Hint(closed, style = Type.Subheadline)
        }
        return
    }
    Column(
        Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 6.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (closed != null) {
            Hint(closed, Modifier.padding(horizontal = 20.dp).semantics { liveRegion = LiveRegionMode.Polite }, Mono.NeedsYou)
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            BasicTextField(
                value = text,
                onValueChange = draft::change,
                modifier = Modifier.weight(1f).testTag("composer").onFocusChanged { focused = it.isFocused }
                    .semantics { contentDescription = "Message" },
                textStyle = Type.Body.copy(color = Mono.Text),
                cursorBrush = SolidColor(Mono.Accent),
                maxLines = 6,
            ) { field ->
                Box(
                    Modifier.background(Mono.Surface, Mono.ComposerShape).heightIn(min = 46.dp)
                        .padding(horizontal = 16.dp, vertical = 11.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (text.isEmpty()) {
                        Row(
                            Modifier.fillMaxWidth().clearAndSetSemantics {},
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Text("Message", color = Mono.TextFaint, maxLines = 1)
                            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                                session?.meta?.let {
                                    RunsOn(it, model.modelDisplayName(chat.projectId, it.harness, it.model))
                                }
                            }
                        }
                    }
                    field()
                }
            }
            Action(working, "Stop", "stop", R.drawable.ic_stop) {
                if (run != null && draft.current) {
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    model.stop(run)
                }
            }
            Action(ready || !working, "Send", "send", R.drawable.ic_send, main = true, enabled = ready) {
                val message = draft.text.trim()
                if (message.isNotEmpty() && draft.current) {
                    draft.change("")
                    model.send(message)
                    sent()
                    haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                }
            }
        }
    }
}

@Composable
private fun Action(
    visible: Boolean,
    name: String,
    tag: String,
    icon: Int,
    main: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
)
{
    AnimatedVisibility(
        visible,
        enter = fadeIn(tween(150)) + scaleIn(tween(150), 0.9f),
        exit = fadeOut(tween(100)) + scaleOut(tween(100), 0.9f),
    ) {
        Box(
            Modifier.padding(start = 8.dp).testTag(tag).tap(enabled = enabled && visible, onClick = onClick)
                .semantics { contentDescription = name }.alpha(if (enabled) 1f else 0.5f),
        ) {
            RoundIcon(icon, main = main && enabled)
        }
    }
}

/** What the chat runs on. Leaves the effort out when there is no room, then the name. */
@Composable
private fun RunsOn(meta: SessionMeta, name: String)
{
    if (name.isBlank()) {
        return
    }
    FirstThatFits {
        sessionEffort(meta.modelSettings)?.let { RunsOnLabel(meta.harness, "$name · ${effortName(it)}") }
        RunsOnLabel(meta.harness, name)
        HarnessIcon(meta.harness, 16.dp)
    }
}

@Composable
private fun RunsOnLabel(harness: String, text: String)
{
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        HarnessIcon(harness, 14.dp)
        Text(text, color = Mono.TextMuted, style = Type.Footnote.medium, maxLines = 1, softWrap = false)
    }
}
