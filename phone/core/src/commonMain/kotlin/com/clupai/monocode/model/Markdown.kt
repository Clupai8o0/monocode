package com.clupai.monocode.model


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
    data class Task(val depth: Int, val spans: List<MdSpan>, val checked: Boolean, val pick: String) : MdBlock
    data class Quote(val spans: List<MdSpan>) : MdBlock
}

private val FENCE_OPEN = Regex("""^ {0,3}(`{3,}|~{3,})(.*)$""")
private val HEADING_LINE = Regex("""^ {0,3}(#{1,6})(?:\s+(.*))?$""")
private val TRAILING_HASHES = Regex("""\s+#+\s*$""")
private val QUOTE_LINE = Regex("""^ {0,3}>\s?(.*)$""")
private val LIST_LINE = Regex("""^( *)(?:[-*+]|(\d+)\.) +(.*)$""")
private val TASK = Regex("""^\[([ xX])\]\s+(\S.*)$""")
private val SPACE = Regex("""\s+""")
private val RECOMMENDED = Regex("""\s+\(recommended\)""", RegexOption.IGNORE_CASE)
private val DECISIONS = Regex("""^decisions? for you\b\s*(?:\(([^)]*)\))?\s*[:.]?\s*""", RegexOption.IGNORE_CASE)

private fun pickText(label: String, question: String): String
{
    val choice = label.replaceFirst(RECOMMENDED, "").trim().ifEmpty { label }
    val asked = question.replace(DECISIONS) {
        val about = it.groupValues[1]
        if (about.isEmpty()) "" else "$about: "
    }.trimEnd { it.isWhitespace() || it == ':' || it == '.' }
    return when {
        asked.isEmpty() -> choice
        asked.endsWith('?') -> "$asked $choice"
        else -> "$asked: $choice"
    }
}

// Resolve labels after parsing. A parent can continue even after a nested list.
private class ListItem(val indent: Int, val index: Int, val parent: ListItem?, text: String)
{
    val source = StringBuilder(text)
    val spans by lazy { parseInline(source.toString()) }
    val label by lazy {
        spans.joinToString("") {
            when (it) {
                is MdSpan.Plain -> it.text
                is MdSpan.Bold -> it.text
                is MdSpan.Italic -> it.text
                is MdSpan.Code -> it.text
                is MdSpan.Link -> it.label
            }
        }.replace(SPACE, " ").trim()
    }
}

fun parseMarkdown(text: String): List<MdBlock>
{
    if (text.isEmpty()) {
        return emptyList()
    }
    val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
    val blocks = mutableListOf<MdBlock>()
    val parents = ArrayDeque<ListItem>()
    val tasks = mutableListOf<ListItem>()
    // Whether plain text on the next line still belongs to the item above it.
    var open = false
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) {
            i++
            continue
        }

        val item = LIST_LINE.matchEntire(line)
        val fence = matchFenceOpen(line, parents.isNotEmpty())
        val heading = HEADING_LINE.matchEntire(line)
        val quote = QUOTE_LINE.matchEntire(line)
        if (item != null || fence != null || heading != null || quote != null || !open || lines[i - 1].isBlank()) {
            val indent = line.indexOfFirst { !it.isWhitespace() }
            while (parents.isNotEmpty() && parents.last().indent >= indent) {
                parents.removeLast()
            }
        }
        open = item != null
        if (item != null) {
            val (spaces, number, raw) = item.destructured
            val task = TASK.matchEntire(raw)
            val entry = ListItem(spaces.length, blocks.size, parents.lastOrNull(), task?.groupValues?.get(2) ?: raw)
            parents.addLast(entry)
            val depth = spaces.length / 2
            if (task != null) {
                tasks.add(entry)
                blocks.add(MdBlock.Task(depth, emptyList(), task.groupValues[1] != " ", ""))
            } else if (number.isEmpty()) {
                blocks.add(MdBlock.Bullet(depth, parseInline(raw)))
            } else {
                blocks.add(MdBlock.Numbered(number.toIntOrNull() ?: 1, parseInline(raw)))
            }
            i++
            continue
        }

        if (fence != null) {
            val (fenceChar, fenceLen, lang, indent) = fence
            i++
            val codeLines = mutableListOf<String>()
            while (i < lines.size && !isFenceClose(lines[i], fenceChar, fenceLen, indent)) {
                codeLines.add(lines[i].unindent(indent))
                i++
            }
            if (i < lines.size) {
                i++
            }
            blocks.add(MdBlock.Code(lang = lang, text = codeLines.joinToString("\n")))
            continue
        }

        if (heading != null) {
            val level = heading.groupValues[1].length
            val raw = heading.groupValues[2].replace(TRAILING_HASHES, "").trim()
            blocks.add(MdBlock.Heading(level = level, spans = parseInline(raw)))
            i++
            continue
        }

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

        val paraLines = mutableListOf(line)
        i++
        while (i < lines.size) {
            val next = lines[i]
            if (next.isBlank() || isBlockStart(next, parents.isNotEmpty())) {
                break
            }
            paraLines.add(next)
            i++
        }
        val parent = parents.lastOrNull()
        if (parent != null) {
            open = true
            val task = blocks[parent.index] is MdBlock.Task
            // Text below code or a nested list keeps its place instead of joining the choice above.
            if (!task || parent.index == blocks.lastIndex) {
                for (part in paraLines) {
                    parent.source.append(' ').append(part.trim())
                }
                if (task) {
                    continue
                }
            }
        }
        blocks.add(MdBlock.Paragraph(spans = parseInline(paraLines.joinToString("\n"))))
    }
    for (item in tasks) {
        val task = blocks[item.index] as MdBlock.Task
        blocks[item.index] = task.copy(spans = item.spans, pick = pickText(item.label, item.parent?.label.orEmpty()))
    }
    return blocks
}

/** [indent] is how far a fence deep in a list stands in, and 0 for one that stands where any fence can. */
private data class FenceOpen(val char: Char, val length: Int, val lang: String?, val indent: Int)

private fun String.unindent(most: Int): String = drop(takeWhile { it == ' ' }.length.coerceAtMost(most))

private fun matchFenceOpen(line: String, inList: Boolean): FenceOpen?
{
    val spaces = line.takeWhile { it == ' ' }.length
    val indent = if (inList && spaces > 3) spaces else 0
    val match = FENCE_OPEN.matchEntire(line.drop(indent)) ?: return null
    val marker = match.groupValues[1]
    val info = match.groupValues[2]
    if (marker[0] == '`' && info.contains('`')) {
        return null
    }
    val lang = info.trim().takeIf { it.isNotEmpty() }
    return FenceOpen(char = marker[0], length = marker.length, lang = lang, indent = indent)
}

private fun isFenceClose(line: String, fenceChar: Char, fenceLen: Int, indent: Int): Boolean
{
    var idx = 0
    while (idx < line.length && idx < indent + 3 && line[idx] == ' ') {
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

private fun isBlockStart(line: String, inList: Boolean): Boolean
{
    return matchFenceOpen(line, inList) != null ||
        HEADING_LINE.matches(line) ||
        QUOTE_LINE.matches(line) ||
        LIST_LINE.matches(line)
}

fun parseInline(text: String): List<MdSpan>
{
    if (text.isEmpty()) {
        return emptyList()
    }
    val spans = mutableListOf<MdSpan>()
    val plain = StringBuilder()
    var links: LinkMatcher? = null
    // A successful scan consumes the whole match. After a valid opener scans to
    // the end, no later opener of that kind can find a closer in that suffix.
    var boldLeft = true
    var starsLeft = true
    var underscoresLeft = true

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
            if (links == null) {
                links = LinkMatcher(text)
            }
            val link = links.matchLink(i)
            if (link != null) {
                flushPlain()
                spans.add(MdSpan.Link(label = link.label, url = link.url))
                i = link.endIndex
                continue
            }
        }

        if (boldLeft && c == '*' && i + 2 < text.length && text[i + 1] == '*' && !text[i + 2].isWhitespace()) {
            val end = findClosingBold(text, i + 2)
            if (end != -1) {
                flushPlain()
                spans.add(MdSpan.Bold(text.substring(i + 2, end)))
                i = end + 2
                continue
            }
            boldLeft = false
        }

        if (((c == '*' && starsLeft) || (c == '_' && underscoresLeft)) && opensItalic(text, i, c)) {
            val end = findClosingItalic(text, i, c)
            if (end != -1) {
                flushPlain()
                spans.add(MdSpan.Italic(text.substring(i + 1, end)))
                i = end + 1
                continue
            }
            if (c == '*') {
                starsLeft = false
            } else {
                underscoresLeft = false
            }
        }

        plain.append(c)
        i++
    }
    flushPlain()
    return spans
}

internal data class LinkMatch(val label: String, val url: String, val endIndex: Int)

internal class LinkMatcher(private val text: String)
{
    private val closing = IntArray(text.length)

    init {
        val opens = ArrayDeque<Int>()
        for (i in text.indices) {
            when (text[i]) {
                '\n' -> opens.clear()
                '(' -> opens.addLast(i)
                ')' -> if (opens.isNotEmpty()) {
                    closing[opens.removeLast()] = i
                }
            }
        }
    }

    fun matchLink(start: Int): LinkMatch?
    {
        // Label scans never overlap because another '[' stops the scan.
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
        val closeParen = closing[closeBracket + 1]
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
}

private fun findClosingBold(text: String, contentStart: Int): Int
{
    var idx = contentStart + 1
    while (idx + 1 < text.length) {
        if (text[idx] == '*' && text[idx + 1] == '*' && !text[idx - 1].isWhitespace()) {
            return idx
        }
        idx++
    }
    return -1
}

private fun opensItalic(text: String, start: Int, marker: Char): Boolean
{
    return start + 1 < text.length && text[start + 1] != marker && !text[start + 1].isWhitespace() &&
        !(marker == '_' && start > 0 && text[start - 1].isLetterOrDigit())
}

private fun findClosingItalic(text: String, start: Int, marker: Char): Int
{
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
