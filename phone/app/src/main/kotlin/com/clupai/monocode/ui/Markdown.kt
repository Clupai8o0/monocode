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

sealed interface MdSpan
{
    data class Plain(val text: String) : MdSpan
    data class Bold(val text: String) : MdSpan
    data class Italic(val text: String) : MdSpan
    data class Code(val text: String) : MdSpan
    data class Link(val label: String, val url: String) : MdSpan
}

sealed interface MdBlock
{
    data class Paragraph(val spans: List<MdSpan>) : MdBlock
    data class Heading(val level: Int, val spans: List<MdSpan>) : MdBlock
    data class Code(val lang: String?, val text: String) : MdBlock
    data class Bullet(val depth: Int, val spans: List<MdSpan>) : MdBlock
    data class Numbered(val n: Int, val spans: List<MdSpan>) : MdBlock
    data class Quote(val spans: List<MdSpan>) : MdBlock
}

private val FENCE_OPEN = Regex("""^ {0,3}(`{3,}|~{3,})(.*)$""")
private val HEADING_LINE = Regex("""^ {0,3}(#{1,6})(?:\s+(.*))?$""")
private val TRAILING_HASHES = Regex("""\s+#+\s*$""")
private val QUOTE_LINE = Regex("""^ {0,3}>\s?(.*)$""")
private val BULLET_LINE = Regex("""^( *)[-*+] +(.*)$""")
private val NUMBERED_LINE = Regex("""^ *(\d+)\. +(.*)$""")

fun parseMarkdown(text: String): List<MdBlock>
{
    if (text.isEmpty()) {
        return emptyList()
    }
    val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
    val blocks = mutableListOf<MdBlock>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) {
            i++
            continue
        }

        val fence = matchFenceOpen(line)
        if (fence != null) {
            val (fenceChar, fenceLen, lang) = fence
            i++
            val codeLines = mutableListOf<String>()
            while (i < lines.size && !isFenceClose(lines[i], fenceChar, fenceLen)) {
                codeLines.add(lines[i])
                i++
            }
            if (i < lines.size) {
                i++
            }
            blocks.add(MdBlock.Code(lang = lang, text = codeLines.joinToString("\n")))
            continue
        }

        val heading = HEADING_LINE.matchEntire(line)
        if (heading != null) {
            val level = heading.groupValues[1].length
            val raw = heading.groupValues[2].replace(TRAILING_HASHES, "").trim()
            blocks.add(MdBlock.Heading(level = level, spans = parseInline(raw)))
            i++
            continue
        }

        val quote = QUOTE_LINE.matchEntire(line)
        if (quote != null) {
            val quoteLines = mutableListOf(quote.groupValues[1])
            i++
            while (i < lines.size) {
                val nextQuote = QUOTE_LINE.matchEntire(lines[i]) ?: break
                quoteLines.add(nextQuote.groupValues[1])
                i++
            }
            blocks.add(MdBlock.Quote(spans = parseInline(quoteLines.joinToString("\n"))))
            continue
        }

        val bullet = BULLET_LINE.matchEntire(line)
        if (bullet != null) {
            val depth = bullet.groupValues[1].length / 2
            blocks.add(MdBlock.Bullet(depth = depth, spans = parseInline(bullet.groupValues[2])))
            i++
            continue
        }

        val numbered = NUMBERED_LINE.matchEntire(line)
        if (numbered != null) {
            val n = numbered.groupValues[1].toIntOrNull() ?: 1
            blocks.add(MdBlock.Numbered(n = n, spans = parseInline(numbered.groupValues[2])))
            i++
            continue
        }

        val paraLines = mutableListOf(line)
        i++
        while (i < lines.size) {
            val next = lines[i]
            if (next.isBlank() || isBlockStart(next)) {
                break
            }
            paraLines.add(next)
            i++
        }
        blocks.add(MdBlock.Paragraph(spans = parseInline(paraLines.joinToString("\n"))))
    }
    return blocks
}

private data class FenceOpen(val char: Char, val length: Int, val lang: String?)

private fun matchFenceOpen(line: String): FenceOpen?
{
    val match = FENCE_OPEN.matchEntire(line) ?: return null
    val marker = match.groupValues[1]
    val info = match.groupValues[2]
    if (marker[0] == '`' && info.contains('`')) {
        return null
    }
    val lang = info.trim().takeIf { it.isNotEmpty() }
    return FenceOpen(char = marker[0], length = marker.length, lang = lang)
}

private fun isFenceClose(line: String, fenceChar: Char, fenceLen: Int): Boolean
{
    var idx = 0
    while (idx < line.length && idx < 3 && line[idx] == ' ') {
        idx++
    }
    var count = 0
    while (idx < line.length && line[idx] == fenceChar) {
        count++
        idx++
    }
    if (count < fenceLen) {
        return false
    }
    while (idx < line.length) {
        if (!line[idx].isWhitespace()) {
            return false
        }
        idx++
    }
    return true
}

private fun isBlockStart(line: String): Boolean
{
    return matchFenceOpen(line) != null ||
        HEADING_LINE.matches(line) ||
        QUOTE_LINE.matches(line) ||
        BULLET_LINE.matches(line) ||
        NUMBERED_LINE.matches(line)
}

internal fun parseInline(text: String): List<MdSpan>
{
    if (text.isEmpty()) {
        return emptyList()
    }
    val spans = mutableListOf<MdSpan>()
    val plain = StringBuilder()

    fun flushPlain()
    {
        if (plain.isNotEmpty()) {
            spans.add(MdSpan.Plain(plain.toString()))
            plain.clear()
        }
    }

    var i = 0
    while (i < text.length) {
        val c = text[i]

        if (c == '`') {
            val end = text.indexOf('`', i + 1)
            if (end > i + 1) {
                flushPlain()
                spans.add(MdSpan.Code(text.substring(i + 1, end)))
                i = end + 1
                continue
            }
        }

        if (c == '[') {
            val link = matchLink(text, i)
            if (link != null) {
                flushPlain()
                spans.add(MdSpan.Link(label = link.label, url = link.url))
                i = link.endIndex
                continue
            }
        }

        if (c == '*' && i + 1 < text.length && text[i + 1] == '*') {
            val end = findClosingBold(text, i + 2)
            if (end != -1) {
                flushPlain()
                spans.add(MdSpan.Bold(text.substring(i + 2, end)))
                i = end + 2
                continue
            }
        }

        if (c == '*' || c == '_') {
            val end = findClosingItalic(text, i, c)
            if (end != -1) {
                flushPlain()
                spans.add(MdSpan.Italic(text.substring(i + 1, end)))
                i = end + 1
                continue
            }
        }

        plain.append(c)
        i++
    }
    flushPlain()
    return spans
}

private data class LinkMatch(val label: String, val url: String, val endIndex: Int)

private fun matchLink(text: String, start: Int): LinkMatch?
{
    var closeBracket = -1
    for (idx in (start + 1) until text.length) {
        val ch = text[idx]
        if (ch == '\n' || ch == '[') {
            return null
        }
        if (ch == ']') {
            closeBracket = idx
            break
        }
    }
    if (closeBracket <= start + 1) {
        return null
    }
    if (closeBracket + 1 >= text.length || text[closeBracket + 1] != '(') {
        return null
    }
    var depth = 0
    var closeParen = -1
    for (idx in (closeBracket + 2) until text.length) {
        val ch = text[idx]
        if (ch == '\n') {
            return null
        }
        if (ch == '(') {
            depth++
        } else if (ch == ')') {
            if (depth == 0) {
                closeParen = idx
                break
            }
            depth--
        }
    }
    if (closeParen <= closeBracket + 2) {
        return null
    }
    val label = text.substring(start + 1, closeBracket)
    val url = text.substring(closeBracket + 2, closeParen).trim()
    if (url.isEmpty()) {
        return null
    }
    return LinkMatch(label = label, url = url, endIndex = closeParen + 1)
}

private fun findClosingBold(text: String, contentStart: Int): Int
{
    if (contentStart >= text.length || text[contentStart].isWhitespace()) {
        return -1
    }
    var idx = contentStart + 1
    while (idx + 1 < text.length) {
        if (text[idx] == '*' && text[idx + 1] == '*' && !text[idx - 1].isWhitespace()) {
            return idx
        }
        idx++
    }
    return -1
}

private fun findClosingItalic(text: String, start: Int, marker: Char): Int
{
    if (start + 1 >= text.length) {
        return -1
    }
    if (text[start + 1] == marker || text[start + 1].isWhitespace()) {
        return -1
    }
    if (marker == '_' && start > 0 && text[start - 1].isLetterOrDigit()) {
        return -1
    }
    var idx = start + 2
    while (idx < text.length) {
        if (text[idx] == marker) {
            val doubled = idx + 1 < text.length && text[idx + 1] == marker
            val precededBySpace = text[idx - 1].isWhitespace()
            val intraWordUnderscore = marker == '_' && idx + 1 < text.length && text[idx + 1].isLetterOrDigit()
            if (!doubled && !precededBySpace && !intraWordUnderscore) {
                return idx
            }
            if (doubled) {
                idx += 2
                continue
            }
        }
        idx++
    }
    return -1
}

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
