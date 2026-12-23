package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.model.MdBlock
import com.clupai.monocode.model.MdSpan

@Composable
fun MarkdownText(
    blocks: List<MdBlock>,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
)
{
    val uriHandler = LocalUriHandler.current
    val bodyStyle = TextStyle(
        color = Mono.Text,
        fontSize = 15.sp,
        lineHeight = 22.sp,
    )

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
                    val fontSize = when (block.level) {
                        1 -> 20.sp
                        2 -> 18.sp
                        3 -> 16.sp
                        else -> 15.sp
                    }
                    val lineHeight = when (block.level) {
                        1 -> 26.sp
                        2 -> 24.sp
                        3 -> 22.sp
                        else -> 22.sp
                    }
                    Text(
                        text = buildSpanText(block.spans, uriHandler, showInlineCursor),
                        style = TextStyle(
                            color = Mono.Text,
                            fontSize = fontSize,
                            lineHeight = lineHeight,
                            fontWeight = FontWeight.SemiBold,
                        ),
                        modifier = Modifier.padding(top = if (index == 0) 0.dp else 4.dp),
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
private fun CodeBlockView(lang: String?, code: String)
{
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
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
                            fontSize = 13.5.sp,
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
                                color = Mono.Accent,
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
