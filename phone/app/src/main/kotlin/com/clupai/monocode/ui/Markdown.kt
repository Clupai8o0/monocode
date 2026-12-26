package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.R
import com.clupai.monocode.model.DraftPicks
import com.clupai.monocode.model.MdBlock
import com.clupai.monocode.model.MdSpan
import com.clupai.monocode.model.pickKey

@Composable
fun MarkdownText(
    blocks: List<MdBlock>,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
    blockId: String = "",
    picks: DraftPicks? = null,
    onPick: ((String, String, Boolean) -> Unit)? = null,
)
{
    val uriHandler = LocalUriHandler.current
    val bodyStyle = Type.Body.copy(color = Mono.Text)

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        blocks.forEachIndexed { index, block ->
            val showInlineCursor = streaming && index == blocks.lastIndex && block !is MdBlock.Code
            when (block) {
                is MdBlock.Paragraph -> {
                    Text(
                        text = buildSpanText(block.spans, uriHandler, showInlineCursor),
                        style = bodyStyle,
                    )
                }

                is MdBlock.Heading -> {
                    val style = when (block.level) {
                        1 -> Type.Title2
                        2 -> Type.Title3
                        else -> Type.Headline
                    }
                    Text(
                        text = buildSpanText(block.spans, uriHandler, showInlineCursor),
                        style = style.copy(color = Mono.Text, fontWeight = FontWeight.SemiBold),
                        modifier = Modifier.padding(top = if (index == 0) 0.dp else 4.dp).semantics { heading() },
                    )
                }

                is MdBlock.Code -> {
                    CodeBlockView(lang = block.lang, code = block.text)
                }

                is MdBlock.Bullet -> {
                    val indent = (block.depth * 14).dp
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = indent),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "•",
                            style = bodyStyle.copy(color = Mono.TextMuted),
                        )
                        Text(
                            text = buildSpanText(block.spans, uriHandler, showInlineCursor),
                            style = bodyStyle,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                is MdBlock.Task -> TaskRow(
                    block, pickKey(blockId, index, block.pick), picks, showInlineCursor,
                    if (streaming) null else onPick,
                )

                is MdBlock.Numbered -> {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "${block.n}.",
                            style = bodyStyle.copy(color = Mono.TextMuted),
                        )
                        Text(
                            text = buildSpanText(block.spans, uriHandler, showInlineCursor),
                            style = bodyStyle,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                is MdBlock.Quote -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .drawBehind {
                                val strokeWidth = 2.dp.toPx()
                                drawLine(
                                    color = Mono.TextFaint,
                                    start = Offset(strokeWidth / 2f, 2.dp.toPx()),
                                    end = Offset(strokeWidth / 2f, size.height - 2.dp.toPx()),
                                    strokeWidth = strokeWidth,
                                )
                            }
                            .padding(start = 12.dp),
                    ) {
                        Text(
                            text = buildSpanText(block.spans, uriHandler, showInlineCursor, Mono.TextMuted),
                            style = bodyStyle.copy(color = Mono.TextMuted),
                        )
                    }
                }
            }
        }

        if (streaming && (blocks.isEmpty() || blocks.last() is MdBlock.Code)) {
            Text(
                text = "▍",
                style = bodyStyle.copy(color = Mono.TextFaint),
            )
        }
    }
}

@Composable
private fun TaskRow(
    task: MdBlock.Task,
    key: String,
    picks: DraftPicks?,
    cursor: Boolean,
    onPick: ((String, String, Boolean) -> Unit)?,
)
{
    val haptics = LocalHapticFeedback.current
    val on = picks?.ticked?.collectAsState()?.value?.get(key) ?: task.checked
    val shape = RoundedCornerShape(5.dp)
    Row(
        Modifier.fillMaxWidth().testTag("task-box")
            .tap(enabled = onPick != null, role = Role.Checkbox) {
                if (onPick != null) {
                    // Read now: a second quick tap can come before the first one is drawn.
                    onPick(key, task.pick, !(picks?.ticked?.value?.get(key) ?: task.checked))
                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                }
            }
            .semantics(mergeDescendants = true) { toggleableState = ToggleableState(on) }
            .heightIn(min = 48.dp).padding(start = (task.depth * 14).dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(20.dp).background(if (on) Mono.Accent else Color.Transparent, shape)
                .border(1.5.dp, if (on) Mono.Accent else Mono.TextMuted, shape),
            contentAlignment = Alignment.Center,
        ) {
            if (on) {
                MonoIcon(R.drawable.ic_check, 14.dp, tint = Mono.OnPrimary)
            }
        }
        Text(
            text = buildSpanText(task.spans, LocalUriHandler.current, cursor),
            style = Type.Body.copy(color = Mono.Text),
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun CodeBlockView(lang: String?, code: String)
{
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(Mono.RowShape)
            .background(Mono.Surface)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (!lang.isNullOrBlank()) {
            Text(
                text = lang,
                color = Mono.TextFaint,
                fontSize = 11.sp,
                lineHeight = 14.sp,
                fontFamily = FontFamily.Monospace,
            )
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            Text(
                text = code,
                color = Mono.Text,
                fontSize = 13.sp,
                lineHeight = 19.sp,
                fontFamily = FontFamily.Monospace,
                softWrap = false,
            )
        }
    }
}

private fun buildSpanText(
    spans: List<MdSpan>,
    uriHandler: UriHandler,
    appendCursor: Boolean,
    baseColor: Color = Mono.Text,
): AnnotatedString
{
    return buildAnnotatedString {
        for (span in spans) {
            when (span) {
                is MdSpan.Plain -> {
                    withStyle(SpanStyle(color = baseColor)) {
                        append(span.text)
                    }
                }

                is MdSpan.Bold -> {
                    withStyle(SpanStyle(color = baseColor, fontWeight = FontWeight.SemiBold)) {
                        append(span.text)
                    }
                }

                is MdSpan.Italic -> {
                    withStyle(SpanStyle(color = baseColor, fontStyle = FontStyle.Italic)) {
                        append(span.text)
                    }
                }

                is MdSpan.Code -> {
                    withStyle(
                        SpanStyle(
                            color = Mono.Text,
                            background = Mono.SurfaceRaised,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 15.sp,
                        ),
                    ) {
                        append(" ${span.text} ")
                    }
                }

                is MdSpan.Link -> {
                    val annotation = LinkAnnotation.Url(
                        url = span.url,
                        styles = TextLinkStyles(
                            style = SpanStyle(
                                color = Mono.Link,
                                textDecoration = TextDecoration.Underline,
                            ),
                        ),
                        linkInteractionListener = {
                            runCatching { uriHandler.openUri(span.url) }
                        },
                    )
                    withLink(annotation) {
                        append(span.label)
                    }
                }
            }
        }
        if (appendCursor) {
            withStyle(SpanStyle(color = Mono.TextFaint)) {
                append(" ▍")
            }
        }
    }
}
