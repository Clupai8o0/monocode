package com.clupai.monocode.ui

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.Block
import com.clupai.monocode.core.Decision
import com.clupai.monocode.model.parseMarkdown
import com.clupai.monocode.ui.Type.medium
import com.clupai.monocode.ui.Type.mono

internal enum class ToolState(val spoken: String)
{
    Completed("completed"),
    Failed("failed"),
    Running("running"),
}

internal fun toolState(status: String?, decided: String?): ToolState = when (status) {
    "completed" -> ToolState.Completed
    "failed" -> ToolState.Failed
    "pending", "in_progress" -> ToolState.Running
    else -> when (decided) {
        "allow" -> ToolState.Completed
        "deny", "cancelled" -> ToolState.Failed
        else -> ToolState.Running
    }
}

internal fun decisionText(decided: String?): String = when (decided) {
    "allow" -> " · allowed"
    "deny" -> " · denied"
    "cancelled" -> " · cancelled"
    else -> ""
}

/** What an approval says under its title. Claude's detail for a command is the command again, as "Bash: npm test". */
internal fun approvalDetail(title: String, detail: String?): String? =
    detail.nonBlank()?.takeIf { it != title && it != "Bash: $title" }

private val known = setOf("user", "assistant", "reasoning", "tool", "approval", "system")

/** An empty row would still leave a gap. */
internal val Block.visible: Boolean get() = role in known || text.isNotBlank()

private val Block.toolTitle: String get() = tool?.title.nonBlank() ?: text

@DrawableRes
private fun toolIcon(kind: String?): Int = when (kind?.lowercase()) {
    "execute", "bash", "shell", "command", "terminal" -> R.drawable.ic_terminal
    "read", "edit", "write", "delete", "move", "patch", "file" -> R.drawable.ic_file
    "search", "grep", "glob" -> R.drawable.ic_search
    "fetch", "web", "browser" -> R.drawable.ic_web
    "think", "thinking" -> R.drawable.ic_brain
    else -> R.drawable.ic_tool
}

@Composable
internal fun TranscriptRow(block: Block, draft: ChatDraft, canReply: (Int) -> Boolean, decide: (Int, Decision) -> Unit)
{
    val approval = block.approval
    when (block.role) {
        "user" -> UserRow(block)
        "assistant" -> {
            val parsed = remember(block.text) { parseMarkdown(block.text) }
            MarkdownText(parsed, streaming = block.streaming, blockId = block.id, picks = draft.picks, onPick = draft::pick)
        }
        "reasoning" -> FoldRow(
            block.id,
            label = {
                MonoIcon(R.drawable.ic_brain, 17.dp, tint = Mono.TextMuted)
                Text("Thinking", color = Mono.TextMuted, style = Type.Subheadline)
            },
            detail = block.text.nonBlank()?.let { text ->
                { Text(text, color = Mono.TextMuted, style = Type.Footnote) }
            },
        )
        "tool", "approval" -> {
            if (approval != null && approval.decided == null) {
                ApprovalCard(block.toolTitle, approvalDetail(block.toolTitle, block.tool?.detail),
                    canReply(approval.requestId)) { decide(approval.requestId, it) }
            } else {
                ToolRow(block)
            }
        }
        "system" -> Text(
            block.text,
            Modifier.fillMaxWidth(),
            color = if (block.notice == "error") Mono.Error else Mono.TextMuted,
            style = Type.Footnote,
            textAlign = TextAlign.Center,
        )
        else -> Hint(block.text)
    }
}

@Composable
private fun UserRow(block: Block)
{
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        Box(Modifier.fillMaxWidth(0.85f), contentAlignment = Alignment.CenterEnd) {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    block.text,
                    Modifier.background(Mono.SurfaceRaised, bubble).padding(horizontal = 16.dp, vertical = 11.dp),
                )
                if (block.draft) {
                    Text("Draft", Modifier.padding(end = 6.dp), color = Mono.TextFaint, style = Type.Caption2)
                }
            }
        }
    }
}

private val bubble = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp, bottomEnd = 7.dp, bottomStart = 22.dp)

@Composable
private fun ToolRow(block: Block)
{
    val state = toolState(block.tool?.status, block.approval?.decided)
    val suffix = decisionText(block.approval?.decided)
    val detail = block.tool?.detail.nonBlank()
    FoldRow(
        block.id,
        spoken = "${block.toolTitle}$suffix, ${state.spoken}",
        label = {
            MonoIcon(toolIcon(block.tool?.kind), 17.dp, tint = Mono.TextMuted)
            Text(block.toolTitle, Modifier.weight(1f, fill = false), color = Mono.TextMuted, style = Type.Subheadline,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (state != ToolState.Completed) {
                Dot(if (state == ToolState.Failed) Mono.Error else Mono.Accent, 7.dp)
            }
            if (suffix.isNotEmpty()) {
                Text(suffix, color = Mono.TextFaint, style = Type.Caption, maxLines = 1)
            }
        },
        detail = detail?.let { text ->
            {
                Box(
                    Modifier.fillMaxWidth().panel(Mono.RowShape, Mono.Fill).horizontalScroll(rememberScrollState())
                        .padding(10.dp),
                ) {
                    Text(text, color = Mono.TextMuted, style = Type.Caption.mono, maxLines = 30, softWrap = false)
                }
            }
        },
    )
}

/** One line that opens to show more, or just the line when there is no more. */
@Composable
private fun FoldRow(
    id: String,
    spoken: String? = null,
    label: @Composable RowScope.() -> Unit,
    detail: (@Composable () -> Unit)?,
)
{
    var open by rememberSaveable(id) { mutableStateOf(false) }
    val turn by animateFloatAsState(if (open) 90f else 0f, tween(150), label = "fold")
    Column(Modifier.fillMaxWidth()) {
        val row = if (detail == null) {
            Modifier.padding(vertical = 4.dp).semantics(mergeDescendants = true) {}
        } else {
            Modifier.tap(label = if (open) "Close" else "Open") { open = !open }.heightIn(min = 44.dp)
                .semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
        }
        Row(
            Modifier.fillMaxWidth().then(row),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                Modifier.weight(1f).then(
                    if (spoken == null) Modifier else Modifier.clearAndSetSemantics { contentDescription = spoken },
                ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                content = label,
            )
            if (detail != null) {
                MonoIcon(R.drawable.ic_forward, 15.dp, Modifier.rotate(turn), Mono.TextFaint)
            }
        }
        if (detail != null) {
            AnimatedVisibility(
                open,
                enter = fadeIn(tween(150)) + expandVertically(tween(150)),
                exit = fadeOut(tween(100)) + shrinkVertically(tween(150)),
            ) {
                Box(Modifier.padding(top = 6.dp)) { detail() }
            }
        }
    }
}

@Composable
private fun ApprovalCard(title: String, detail: String?, enabled: Boolean, decide: (Decision) -> Unit)
{
    Column(
        Modifier.fillMaxWidth().testTag("approval-card").panel(Mono.CardShape).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            MonoIcon(R.drawable.ic_alert, 15.dp, tint = Mono.NeedsYou)
            Text("Allow this?", color = Mono.NeedsYou, style = Type.Caption.medium)
        }
        Text(title, Modifier.fillMaxWidth().panel(Mono.RowShape, Mono.Background).padding(10.dp), style = Type.Footnote.mono)
        if (detail != null) {
            // All of it: what is cut off here would be allowed unread.
            Text(detail, color = Mono.TextMuted, style = Type.Caption.mono)
        }
        ChoiceLayout(Modifier.alpha(if (enabled) 1f else 0.45f)) {
            CardButton("Deny", { decide(Decision.Deny) }, enabled = enabled)
            CardButton("Allow", { decide(Decision.Allow) }, main = true, enabled = enabled)
        }
    }
}
