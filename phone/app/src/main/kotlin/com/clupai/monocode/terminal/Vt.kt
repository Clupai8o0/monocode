package com.clupai.monocode.terminal

/** How a cell looks. A colour is null for the default one, 0 to 255 for the palette, or [RGB] and its 24 bits. */
data class VtStyle(
    val fg: Int? = null,
    val bg: Int? = null,
    val bold: Boolean = false,
    val dim: Boolean = false,
    val italic: Boolean = false,
    val underline: Boolean = false,
    val inverse: Boolean = false,
    val hidden: Boolean = false,
    val strike: Boolean = false,
)
{
    companion object
    {
        const val RGB = 1 shl 24
        val PLAIN = VtStyle()
    }
}

/** One line. A sign two cells wide has "" in its second one, an empty cell has " ". */
class VtLine internal constructor(cols: Int, style: VtStyle)
{
    var text: Array<String> = Array(cols) { " " }
        private set
    var style: Array<VtStyle> = Array(cols) { style }
        private set
    /** It goes on in the next line. */
    var wrapped: Boolean = false
        internal set(value)
        {
            field = value
            if (!value) {
                filler = false
            }
        }
    /** Its last cell stayed empty because a wide sign had no room there: no part of the text. */
    internal var filler: Boolean = false

    val size: Int get() = text.size

    fun string(): String = text.joinToString("").trimEnd()

    internal val blank: Boolean
        get() = text.all { it == " " } && style.all { it.bg == null && !it.inverse && !it.underline }

    internal fun erase(from: Int, to: Int, style: VtStyle)
    {
        split(from)
        split(to)
        text.fill(" ", from, to)
        this.style.fill(style, from, to)
    }

    /** No sign may lie across the border before cell [at]: one that does is gone. */
    internal fun split(at: Int)
    {
        if (at in 1..<size && text[at].isEmpty()) {
            text[at - 1] = " "
            text[at] = " "
        }
    }

    internal fun move(from: Int, to: Int, count: Int)
    {
        text.copyInto(text, to, from, from + count)
        style.copyInto(style, to, from, from + count)
    }

    internal fun fit(cols: Int)
    {
        if (cols == size) {
            return
        }
        split(cols)
        val had = text
        val looked = style
        text = Array(cols) { had.getOrElse(it) { " " } }
        style = Array(cols) { looked.getOrElse(it) { VtStyle.PLAIN } }
        wrapped = false
    }
}

/**
 * The screen of a terminal, as xterm draws it: takes what programs put out and keeps what stands where. What it answers
 * on its own goes to [reply]. Not thread safe.
 */
class Vt(
    cols: Int,
    rows: Int,
    private val scrollback: Int = 5_000,
    private val reply: (String) -> Unit = {},
    private val bell: () -> Unit = {},
)
{
    private class Saved(
        val col: Int = 0,
        /** Moves with its line when the screen gets another height. */
        var row: Int = 0,
        val pending: Boolean = false,
        val pen: VtStyle = VtStyle.PLAIN,
        val drawing: List<Boolean> = List(4) { false },
        val shift: Int = 0,
        val origin: Boolean = false,
    )

    private class Grid(cols: Int, rows: Int)
    {
        val lines = ArrayList<VtLine>(rows).apply { repeat(rows) { add(VtLine(cols, VtStyle.PLAIN)) } }
        var col = 0
        var row = 0
        /** The last column is written, and the next sign goes to the next line. */
        var pending = false
        var saved = Saved()
    }

    private enum class At
    {
        Text,
        Escape,
        /** After ESC and a sign that says what the next one means. */
        Charset,
        EscapeRest,
        Control,
        /** A sequence that makes no sense, up to its end. */
        ControlRest,
        Osc,
        OtherString,
        StringEscape,
    }

    var cols = cols.coerceIn(2, MOST)
        private set
    var rows = rows.coerceIn(1, MOST)
        private set
    var cursorVisible = true
        private set
    var applicationCursor = false
        private set
    var bracketedPaste = false
        private set

    private val old = ArrayDeque<VtLine>()
    private var main = Grid(this.cols, this.rows)
    private var other: Grid? = null
    private var grid = main
    private var top = 0
    private var bottom = this.rows - 1
    private var tabs = BooleanArray(this.cols) { it % 8 == 0 }

    private var pen = VtStyle.PLAIN
    /** What an erased cell looks like. */
    private var empty = VtStyle.PLAIN
    private var insert = false
    private var origin = false
    private var autowrap = true
    /** Which of the four sets has the line drawing signs, and which one is in use. */
    private val drawing = BooleanArray(4)
    private var shift = 0
    private var last = " "
    private var lastWidth = 1

    private var at = At.Text
    private var naming = 0
    private val params = IntArray(PARAMS)
    /** Whether a parameter came after a colon, and so belongs to the one before it. */
    private val sub = BooleanArray(PARAMS)
    private var count = 0
    private var mark = ' '
    private var between = ' '
    private var high = ' '

    val alternate: Boolean get() = grid !== main
    val cursorCol: Int get() = grid.col
    val cursorRow: Int get() = grid.row
    /** How many lines are above the grid. */
    val history: Int get() = if (alternate) 0 else old.size

    /** Counts the lines that ever went up into the history, so one can be found again after more came. */
    var passed = 0L
        private set

    /** From the oldest in the history to the last row of the grid. */
    fun line(index: Int): VtLine = if (index < history) old[index] else grid.lines[index - history]

    /** What stands from one cell up to and with another, as it goes on the clipboard. */
    fun text(fromLine: Int, fromCol: Int, toLine: Int, toCol: Int): String
    {
        val text = StringBuilder()
        for (index in fromLine.coerceAtLeast(0)..toLine.coerceAtMost(history + rows - 1)) {
            val line = line(index)
            val first = if (index == fromLine) fromCol.coerceAtLeast(0) else 0
            val full = if (line.filler) line.size - 1 else line.size
            val end = if (index == toLine) minOf(toCol + 1, full) else full
            val part = (first..<end).joinToString("") { line.text[it] }
            text.append(if (line.wrapped) part else part.trimEnd())
            if (index != toLine && !line.wrapped) {
                text.append('\n')
            }
        }
        return text.toString()
    }

    fun reset()
    {
        old.clear()
        main = Grid(cols, rows)
        other = null
        grid = main
        tabs = BooleanArray(cols) { it % 8 == 0 }
        at = At.Text
        high = ' '
        last = " "
        lastWidth = 1
        softReset()
    }

    private fun softReset()
    {
        top = 0
        bottom = rows - 1
        look(VtStyle.PLAIN)
        insert = false
        origin = false
        autowrap = true
        cursorVisible = true
        applicationCursor = false
        bracketedPaste = false
        drawing.fill(false)
        shift = 0
        grid.saved = Saved()
    }

    fun resize(cols: Int, rows: Int)
    {
        val wide = cols.coerceIn(2, MOST)
        val high = rows.coerceIn(1, MOST)
        if (wide == this.cols && high == this.rows) {
            return
        }
        fit(main, wide, high, old)
        other?.let { fit(it, wide, high, null) }
        val had = tabs
        tabs = BooleanArray(wide) { had.getOrElse(it) { at -> at % 8 == 0 } }
        this.cols = wide
        this.rows = high
        top = 0
        bottom = high - 1
    }

    private fun fit(grid: Grid, cols: Int, rows: Int, history: ArrayDeque<VtLine>?)
    {
        val lines = grid.lines
        while (lines.size > rows && lines.size - 1 > grid.row && lines.last().blank) {
            lines.removeAt(lines.lastIndex)
        }
        while (lines.size > rows) {
            // The cursor's line stays, also when what stands below it has to go for that.
            if (grid.row == 0) {
                lines.removeAt(lines.lastIndex)
                continue
            }
            val first = lines.removeAt(0)
            history?.let { keep(it, first) }
            grid.row--
            grid.saved.row--
        }
        while (lines.size < rows) {
            val back = history?.removeLastOrNull()
            if (back == null) {
                lines.add(VtLine(cols, VtStyle.PLAIN))
            } else {
                passed--
                lines.add(0, back)
                grid.row++
                grid.saved.row++
            }
        }
        lines.forEach { it.fit(cols) }
        grid.row = grid.row.coerceIn(0, rows - 1)
        grid.saved.row = grid.saved.row.coerceIn(0, rows - 1)
        if (grid.col >= cols || cols > this.cols) {
            grid.pending = false
        }
        grid.col = grid.col.coerceIn(0, cols - 1)
    }

    private fun keep(history: ArrayDeque<VtLine>, line: VtLine)
    {
        history.addLast(line)
        passed++
        while (history.size > scrollback) {
            history.removeFirst()
        }
    }

    // MARK: What comes in

    fun write(text: String)
    {
        for (c in text) {
            if (at == At.Text && c in ' '..'~' && high == ' ') {
                put(if (drawing[shift] && c >= '_') LINES[c - '_'] else ASCII[c.code], 1)
            } else {
                take(c)
            }
        }
    }

    private fun take(c: Char)
    {
        val first = high
        high = ' '
        when {
            at == At.Osc && c == '\u0007' -> at = At.Text
            at == At.Osc || at == At.OtherString -> when (c) {
                '\u001b' -> at = At.StringEscape
                '\u0018', '\u001a' -> at = At.Text
            }
            at == At.StringEscape && c == '\\' -> at = At.Text
            c == '\u001b' -> at = At.Escape
            c == '\u0018' || c == '\u001a' -> at = At.Text
            c < ' ' -> control(c)
            c == '\u007f' -> Unit
            at == At.Text -> when {
                c in '\u0080'..'\u009f' -> Unit
                c.isHighSurrogate() -> high = c
                c.isLowSurrogate() -> if (first != ' ') {
                    sign(Character.toCodePoint(first, c), String(charArrayOf(first, c)))
                }
                else -> sign(c.code, c.toString())
            }
            at == At.Charset -> {
                drawing[naming] = c == '0'
                at = At.Text
            }
            at == At.EscapeRest -> if (c >= '0') {
                at = At.Text
            }
            at == At.Control -> sequence(c)
            at == At.ControlRest -> if (c in '@'..'~') {
                at = At.Text
            }
            // An end of a string that was none starts a sequence of its own.
            else -> escape(c)
        }
    }

    private fun control(c: Char)
    {
        when (c) {
            '\u0007' -> bell()
            '\b' -> move(grid.col - 1, grid.row)
            '\t' -> tab(1)
            '\n', '\u000b', '\u000c' -> lineFeed()
            '\r' -> move(0, grid.row)
            '\u000e' -> shift = 1
            '\u000f' -> shift = 0
        }
    }

    private fun escape(c: Char)
    {
        at = At.Text
        when (c) {
            '[' -> {
                at = At.Control
                params.fill(0)
                sub.fill(false)
                count = 0
                mark = ' '
                between = ' '
            }
            ']' -> at = At.Osc
            'P', 'X', '^', '_' -> at = At.OtherString
            in "()*+" -> {
                naming = "()*+".indexOf(c)
                at = At.Charset
            }
            in ' '..'/' -> at = At.EscapeRest
            '7' -> save()
            '8' -> restore()
            'D' -> lineFeed()
            'E' -> {
                move(0, grid.row)
                lineFeed()
            }
            'H' -> tabs[grid.col] = true
            'M' -> reverseLineFeed()
            'c' -> reset()
        }
    }

    private fun sequence(c: Char)
    {
        when (c) {
            in '0'..'9' -> {
                count = maxOf(count, 1)
                params[count - 1] = (params[count - 1] * 10 + (c - '0')).coerceAtMost(LARGEST)
            }
            ';', ':' -> {
                count = maxOf(count, 1)
                if (count == PARAMS) {
                    at = At.ControlRest
                } else {
                    sub[count] = c == ':'
                    count++
                }
            }
            in '<'..'?' -> if (count == 0 && mark == ' ') {
                mark = c
            } else {
                at = At.ControlRest
            }
            in ' '..'/' -> between = c
            in '@'..'~' -> {
                at = At.Text
                when {
                    between == '!' && c == 'p' -> softReset()
                    between != ' ' -> Unit
                    mark == ' ' -> run(c)
                    mark == '?' && (c == 'h' || c == 'l') -> repeat(count) { privateMode(params[it], c == 'h') }
                    mark == '?' && c == 'J' -> erase(params[0])
                    mark == '?' && c == 'K' -> eraseLine(params[0])
                    mark == '>' && c == 'c' -> reply("\u001b[>0;0;0c")
                }
            }
            else -> at = At.ControlRest
        }
    }

    private fun run(c: Char)
    {
        val n = maxOf(params[0], 1)
        val col = grid.col
        val row = grid.row
        when (c) {
            'A' -> up(n, col)
            'B', 'e' -> down(n, col)
            'C', 'a' -> move(col + n, row)
            'D' -> move(col - n, row)
            'E' -> down(n, 0)
            'F' -> up(n, 0)
            'G', '`' -> move(n - 1, row)
            'd' -> place(col, n - 1)
            'H', 'f' -> place(maxOf(params[1], 1) - 1, n - 1)
            'I' -> tab(n)
            'Z' -> tab(-n)
            'g' -> when (params[0]) {
                0 -> tabs[col] = false
                3 -> tabs.fill(false)
            }
            'J' -> erase(params[0])
            'K' -> eraseLine(params[0])
            'X' -> here().erase(col, minOf(col + n, cols), empty)
            'L' -> shiftLines(n, down = true)
            'M' -> shiftLines(n, down = false)
            '@' -> insertCells(n)
            'P' -> deleteCells(n)
            'S' -> scrollUp(top, n)
            'T' -> if (count <= 1) {
                scrollDown(top, n)
            }
            'b' -> repeat(minOf(n, cols * rows)) { put(last, lastWidth) }
            'h', 'l' -> repeat(count) {
                if (params[it] == 4) {
                    insert = c == 'h'
                }
            }
            'm' -> paint()
            'n' -> when (params[0]) {
                5 -> reply("\u001b[0n")
                6 -> reply("\u001b[${row - (if (origin) top else 0) + 1};${col + 1}R")
            }
            'c' -> if (params[0] == 0) {
                reply("\u001b[?1;2c")
            }
            'r' -> {
                val from = n - 1
                val to = (if (params[1] == 0) rows else minOf(params[1], rows)) - 1
                if (from < to) {
                    top = from
                    bottom = to
                    place(0, 0)
                }
            }
            's' -> save()
            'u' -> restore()
        }
        if (c in "JKXLM@P") {
            grid.pending = false
        }
    }

    private fun privateMode(mode: Int, on: Boolean)
    {
        when (mode) {
            1 -> applicationCursor = on
            6 -> {
                origin = on
                place(0, 0)
            }
            7 -> autowrap = on
            25 -> cursorVisible = on
            47, 1047 -> alternate(on, own = false)
            1048 -> if (on) {
                save()
            } else {
                restore()
            }
            1049 -> alternate(on, own = true)
            2004 -> bracketedPaste = on
        }
    }

    /** With [own] each of the two screens has its own cursor. */
    private fun alternate(on: Boolean, own: Boolean)
    {
        if (on == alternate) {
            return
        }
        val from = grid
        if (on) {
            if (own) {
                save()
            }
            grid = Grid(cols, rows).also { other = it }
        } else {
            grid = main
            other = null
        }
        if (on || !own) {
            grid.col = from.col
            grid.row = from.row
            grid.pending = from.pending
        } else {
            restore()
        }
    }

    // MARK: Text

    private fun sign(code: Int, text: String)
    {
        when (val width = signWidth(code)) {
            0 -> join(text)
            else -> put(text, width)
        }
    }

    private fun put(text: String, width: Int)
    {
        val grid = grid
        if (grid.pending && autowrap) {
            wrap()
        }
        if (grid.col + width > cols) {
            if (autowrap) {
                val short = here()
                short.erase(grid.col, cols, empty)
                wrap()
                short.filler = true
            } else {
                grid.col = cols - width
            }
        }
        val line = here()
        if (insert) {
            insertCells(width)
        }
        val col = grid.col
        line.split(col)
        line.split(col + width)
        line.text[col] = text
        line.style[col] = pen
        if (width == 2) {
            line.text[col + 1] = ""
            line.style[col + 1] = pen
        }
        grid.pending = col + width >= cols
        grid.col = minOf(col + width, cols - 1)
        last = text
        lastWidth = width
    }

    /** What belongs to the sign before it. */
    private fun join(text: String)
    {
        val line = here()
        var col = if (grid.pending) grid.col else grid.col - 1
        if (col > 0 && line.text[col].isEmpty()) {
            col--
        }
        if (col >= 0 && line.text[col].length < LONGEST) {
            line.text[col] += text
        }
    }

    private fun wrap()
    {
        here().wrapped = true
        grid.col = 0
        lineFeed()
    }

    private fun here(): VtLine = grid.lines[grid.row]

    // MARK: The cursor

    private fun move(col: Int, row: Int)
    {
        grid.col = col.coerceIn(0, cols - 1)
        grid.row = row.coerceIn(0, rows - 1)
        grid.pending = false
    }

    /** Counts from the top of the region when a program asked for that. */
    private fun place(col: Int, row: Int)
    {
        move(col, if (origin) (top + row).coerceAtMost(bottom) else row)
    }

    private fun up(n: Int, col: Int)
    {
        move(col, maxOf(grid.row - n, if (grid.row >= top) top else 0))
    }

    private fun down(n: Int, col: Int)
    {
        move(col, minOf(grid.row + n, if (grid.row <= bottom) bottom else rows - 1))
    }

    private fun tab(n: Int)
    {
        var col = grid.col
        repeat(minOf(kotlin.math.abs(n), cols)) {
            do {
                col += if (n > 0) 1 else -1
            } while (col in 1..<cols - 1 && !tabs[col])
        }
        move(col, grid.row)
    }

    private fun save()
    {
        grid.saved = Saved(grid.col, grid.row, grid.pending, pen, drawing.toList(), shift, origin)
    }

    private fun restore()
    {
        val saved = grid.saved
        look(saved.pen)
        saved.drawing.forEachIndexed { set, on -> drawing[set] = on }
        shift = saved.shift
        origin = saved.origin
        move(saved.col, saved.row)
        grid.pending = saved.pending && grid.col == cols - 1
    }

    // MARK: Lines

    private fun lineFeed()
    {
        if (grid.row == bottom) {
            scrollUp(top, 1)
        } else if (grid.row < rows - 1) {
            grid.row++
        }
        grid.pending = false
    }

    private fun reverseLineFeed()
    {
        if (grid.row == top) {
            scrollDown(top, 1)
        } else if (grid.row > 0) {
            grid.row--
        }
        grid.pending = false
    }

    private fun scrollUp(from: Int, n: Int, keep: Boolean = true)
    {
        repeat(minOf(n, bottom - from + 1)) {
            val line = grid.lines.removeAt(from)
            if (keep && from == 0 && !alternate) {
                keep(old, line)
            }
            grid.lines.add(bottom, VtLine(cols, empty))
        }
    }

    private fun scrollDown(from: Int, n: Int)
    {
        repeat(minOf(n, bottom - from + 1)) {
            grid.lines.removeAt(bottom)
            grid.lines.add(from, VtLine(cols, empty))
        }
    }

    private fun shiftLines(n: Int, down: Boolean)
    {
        if (grid.row !in top..bottom) {
            return
        }
        if (down) {
            scrollDown(grid.row, n)
        } else {
            scrollUp(grid.row, n, keep = false)
        }
        grid.col = 0
    }

    private fun insertCells(n: Int)
    {
        val line = here()
        val col = grid.col
        val count = minOf(n, cols - col)
        line.split(col)
        line.split(cols - count)
        line.move(col, col + count, cols - col - count)
        line.text.fill(" ", col, col + count)
        line.style.fill(empty, col, col + count)
    }

    private fun deleteCells(n: Int)
    {
        val line = here()
        val col = grid.col
        val count = minOf(n, cols - col)
        line.split(col)
        line.split(col + count)
        line.move(col + count, col, cols - col - count)
        line.text.fill(" ", cols - count, cols)
        line.style.fill(empty, cols - count, cols)
        line.wrapped = false
    }

    private fun erase(what: Int)
    {
        when (what) {
            0 -> {
                eraseLine(0)
                blank(grid.row + 1, rows)
            }
            1 -> {
                blank(0, grid.row)
                eraseLine(1)
            }
            2 -> blank(0, rows)
            3 -> if (!alternate) {
                old.clear()
            }
        }
    }

    private fun blank(from: Int, to: Int)
    {
        for (row in from..<to) {
            grid.lines[row] = VtLine(cols, empty)
        }
    }

    private fun eraseLine(what: Int)
    {
        val line = here()
        when (what) {
            0 -> line.erase(grid.col, cols, empty)
            1 -> line.erase(0, grid.col + 1, empty)
            2 -> line.erase(0, cols, empty)
        }
        if (what != 1) {
            line.wrapped = false
        }
    }

    // MARK: Colours

    private fun look(style: VtStyle)
    {
        pen = style
        empty = if (style.bg == null) VtStyle.PLAIN else VtStyle(bg = style.bg)
    }

    private fun paint()
    {
        var style = pen
        var i = 0
        do {
            val code = params[i]
            var next = i + 1
            while (next < count && sub[next]) {
                next++
            }
            when (code) {
                0 -> style = VtStyle.PLAIN
                1 -> style = style.copy(bold = true)
                2 -> style = style.copy(dim = true)
                3 -> style = style.copy(italic = true)
                4 -> style = style.copy(underline = next == i + 1 || params[i + 1] != 0)
                7 -> style = style.copy(inverse = true)
                8 -> style = style.copy(hidden = true)
                9 -> style = style.copy(strike = true)
                21 -> style = style.copy(underline = true)
                22 -> style = style.copy(bold = false, dim = false)
                23 -> style = style.copy(italic = false)
                24 -> style = style.copy(underline = false)
                27 -> style = style.copy(inverse = false)
                28 -> style = style.copy(hidden = false)
                29 -> style = style.copy(strike = false)
                in 30..37 -> style = style.copy(fg = code - 30)
                39 -> style = style.copy(fg = null)
                in 40..47 -> style = style.copy(bg = code - 40)
                49 -> style = style.copy(bg = null)
                in 90..97 -> style = style.copy(fg = code - 90 + 8)
                in 100..107 -> style = style.copy(bg = code - 100 + 8)
                38, 48, 58 -> {
                    val own = next > i + 1
                    val color = color(i, next, own)
                    if (!own) {
                        next = i + when (params.getOrElse(i + 1) { 0 }) {
                            5 -> 3
                            2 -> 5
                            else -> 2
                        }
                    }
                    if (color != null) {
                        style = when (code) {
                            38 -> style.copy(fg = color)
                            48 -> style.copy(bg = color)
                            else -> style
                        }
                    }
                }
            }
            i = next
        } while (i < count)
        look(style)
    }

    /** The colour after 38 or 48 at [at]: "38;5;1", "38;2;1;2;3" or with colons, then up to [end]. */
    private fun color(at: Int, end: Int, colons: Boolean): Int?
    {
        fun part(i: Int): Int? = params.getOrNull(at + i)?.takeIf { it <= 255 && at + i < (if (colons) end else count) }
        // With colons a name for the colour space can stand before the three.
        val from = if (colons && end - at > 5) 3 else 2
        return when (part(1)) {
            5 -> part(2)
            2 -> {
                val r = part(from) ?: return null
                val g = part(from + 1) ?: return null
                val b = part(from + 2) ?: return null
                VtStyle.RGB or (r shl 16) or (g shl 8) or b
            }
            else -> null
        }
    }

    private companion object
    {
        const val PARAMS = 32
        const val LARGEST = 65_535
        const val MOST = 1_000
        /** Marks on one sign. A program could pile them up without end. */
        const val LONGEST = 24
        val ASCII = Array(128) { it.toChar().toString() }
        /** What "_" to "~" are in the set for drawing lines. */
        val LINES = " ◆▒␉␌␍␊°±␤␋┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·".map { it.toString() }
    }
}

/** How many cells a sign takes: none when it belongs to the one before it. */
internal fun signWidth(code: Int): Int
{
    if (code < 0x300) {
        return if (code == 0xAD) 0 else 1
    }
    return when (Character.getType(code).toByte()) {
        Character.NON_SPACING_MARK, Character.ENCLOSING_MARK, Character.FORMAT -> 0
        // The middle and end of a Korean syllable written in parts.
        else -> if (code in 0x1160..0x11FF) 0 else if (wide(code)) 2 else 1
    }
}

private fun wide(code: Int): Boolean
{
    var low = 0
    var high = WIDE.size / 2 - 1
    while (low <= high) {
        val middle = (low + high) / 2
        when {
            code < WIDE[middle * 2] -> high = middle - 1
            code > WIDE[middle * 2 + 1] -> low = middle + 1
            else -> return true
        }
    }
    return false
}

/** First and last of each stretch that Unicode calls wide, in order. */
private val WIDE = intArrayOf(
    0x1100, 0x115F, 0x231A, 0x231B, 0x2329, 0x232A, 0x23E9, 0x23EC, 0x23F0, 0x23F0, 0x23F3, 0x23F3, 0x25FD, 0x25FE,
    0x2614, 0x2615, 0x2648, 0x2653, 0x267F, 0x267F, 0x2693, 0x2693, 0x26A1, 0x26A1, 0x26AA, 0x26AB, 0x26BD, 0x26BE,
    0x26C4, 0x26C5, 0x26CE, 0x26CE, 0x26D4, 0x26D4, 0x26EA, 0x26EA, 0x26F2, 0x26F3, 0x26F5, 0x26F5, 0x26FA, 0x26FA,
    0x26FD, 0x26FD, 0x2705, 0x2705, 0x270A, 0x270B, 0x2728, 0x2728, 0x274C, 0x274C, 0x274E, 0x274E, 0x2753, 0x2755,
    0x2757, 0x2757, 0x2795, 0x2797, 0x27B0, 0x27B0, 0x27BF, 0x27BF, 0x2B1B, 0x2B1C, 0x2B50, 0x2B50, 0x2B55, 0x2B55,
    0x2E80, 0x303E, 0x3041, 0x4DBF, 0x4E00, 0xA4CF, 0xA960, 0xA97F, 0xAC00, 0xD7A3, 0xF900, 0xFAFF, 0xFE30, 0xFE6F,
    0xFF01, 0xFF60, 0xFFE0, 0xFFE6, 0x1F004, 0x1F004, 0x1F0CF, 0x1F0CF, 0x1F18E, 0x1F18E, 0x1F191, 0x1F19A,
    0x1F200, 0x1F320, 0x1F32D, 0x1F335, 0x1F337, 0x1F37C, 0x1F37E, 0x1F393, 0x1F3A0, 0x1F3CA, 0x1F3CF, 0x1F3D3,
    0x1F3E0, 0x1F3F0, 0x1F3F4, 0x1F3F4, 0x1F3F8, 0x1F43E, 0x1F440, 0x1F440, 0x1F442, 0x1F4FC, 0x1F4FF, 0x1F53D,
    0x1F54B, 0x1F54E, 0x1F550, 0x1F567, 0x1F57A, 0x1F57A, 0x1F595, 0x1F596, 0x1F5A4, 0x1F5A4, 0x1F5FB, 0x1F64F,
    0x1F680, 0x1F6C5, 0x1F6CC, 0x1F6CC, 0x1F6D0, 0x1F6D2, 0x1F6D5, 0x1F6D7, 0x1F6DC, 0x1F6DF, 0x1F6EB, 0x1F6EC,
    0x1F6F4, 0x1F6FC, 0x1F7E0, 0x1F7EB, 0x1F7F0, 0x1F7F0, 0x1F90C, 0x1F93A, 0x1F93C, 0x1F945, 0x1F947, 0x1F9FF,
    0x1FA70, 0x1FAFF, 0x20000, 0x2FFFD, 0x30000, 0x3FFFD,
)
