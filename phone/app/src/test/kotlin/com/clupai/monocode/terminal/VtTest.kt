package com.clupai.monocode.terminal

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val E = "\u001b"

class VtTest
{
    private val replies = mutableListOf<String>()
    private var bells = 0

    private fun vt(cols: Int = 10, rows: Int = 4, scrollback: Int = 100, text: String = ""): Vt =
        Vt(cols, rows, scrollback, { replies += it }, { bells++ }).also { it.write(text) }

    private fun Vt.screen(): List<String> = (0..<rows).map { line(history + it).string() }
    private fun Vt.past(): List<String> = (0..<history).map { line(it).string() }
    private fun Vt.at(): Pair<Int, Int> = cursorCol to cursorRow
    private fun Vt.style(col: Int, row: Int = 0): VtStyle = line(history + row).style[col]

    /** Everything a person could see, and the modes. */
    private fun Vt.all(): List<Any> = (0..<history + rows).flatMap { index ->
        line(index).run { listOf(text.toList(), style.toList(), wrapped) }
    } + listOf(at(), cursorVisible, applicationCursor, bracketedPaste, alternate)

    @Test
    fun `text goes from line to line`()
    {
        val vt = vt(text = "one\r\ntwo\nx\by")
        assertEquals(listOf("one", "two", "   y", ""), vt.screen())
        assertEquals(4 to 2, vt.at())
    }

    @Test
    fun `the last column waits with going on`()
    {
        val vt = vt(5, 3, text = "abcde")
        assertEquals(4 to 0, vt.at())
        assertFalse(vt.line(0).wrapped)
        vt.write("f")
        assertEquals(listOf("abcde", "f", ""), vt.screen())
        assertTrue(vt.line(0).wrapped)
        // A move takes the wait away.
        assertEquals(listOf("abcdX", "", ""), vt(5, 3, text = "abcde\rabcd${E}[CX").screen())
        assertEquals(listOf("abcde", "x", ""), vt(5, 3, text = "abcde\r\nx").screen())
    }

    @Test
    fun `without autowrap the last column is written over`()
    {
        assertEquals(listOf("abcdg", ""), vt(5, 2, text = "$E[?7labcdefg").screen())
        assertEquals(listOf("abcde", "f"), vt(5, 2, text = "$E[?7l$E[?7habcdef").screen())
    }

    @Test
    fun `tabs`()
    {
        assertEquals(8, vt(30, text = "a\t").cursorCol)
        assertEquals(29, vt(30, text = "\t\t\t\t\t").cursorCol)
        assertEquals(16, vt(30, text = "$E[2I").cursorCol)
        assertEquals(8, vt(30, text = "$E[2I$E[Z").cursorCol)
        assertEquals(0, vt(30, text = "a$E[9Z").cursorCol)
        assertEquals(3, vt(30, text = "abc${E}H\r\t").cursorCol)
        assertEquals(29, vt(30, text = "$E[3g\t").cursorCol)
        assertEquals(16, vt(30, text = "\t$E[g\r\t").cursorCol)
    }

    @Test
    fun `the cursor moves and stays inside`()
    {
        assertEquals(4 to 2, vt(text = "$E[3;5H").at())
        assertEquals(4 to 2, vt(text = "$E[3;5f").at())
        assertEquals(0 to 0, vt(text = "$E[3;5H$E[H").at())
        assertEquals(4 to 1, vt(text = "$E[3;5H$E[A").at())
        assertEquals(4 to 0, vt(text = "$E[3;5H$E[99A").at())
        assertEquals(4 to 3, vt(text = "$E[3;5H$E[99B").at())
        assertEquals(6 to 2, vt(text = "$E[3;5H$E[2C").at())
        assertEquals(9 to 2, vt(text = "$E[3;5H$E[99C").at())
        assertEquals(3 to 2, vt(text = "$E[3;5H$E[0D").at())
        assertEquals(0 to 3, vt(text = "$E[3;5H$E[E").at())
        assertEquals(0 to 1, vt(text = "$E[3;5H$E[F").at())
        assertEquals(6 to 2, vt(text = "$E[3;5H$E[7G").at())
        assertEquals(4 to 1, vt(text = "$E[3;5H$E[2d").at())
        assertEquals(9 to 3, vt(text = "$E[99;99H").at())
    }

    @Test
    fun `erases in a line`()
    {
        assertEquals("abc", vt(text = "abcdef$E[1;4H$E[K").screen()[0])
        assertEquals("    ef", vt(text = "abcdef$E[1;4H$E[1K").screen()[0])
        assertEquals("", vt(text = "abcdef$E[2K").screen()[0])
        assertEquals("a  def", vt(text = "abcdef$E[1;2H$E[2X").screen()[0])
        assertEquals("a", vt(text = "abcdef$E[1;2H$E[999X").screen()[0])
    }

    @Test
    fun `erases the screen`()
    {
        val text = "aaa\r\nbbb\r\nccc\r\nddd$E[2;2H"
        assertEquals(listOf("aaa", "b", "", ""), vt(text = "$text$E[J").screen())
        assertEquals(listOf("", "  b", "ccc", "ddd"), vt(text = "$text$E[1J").screen())
        assertEquals(listOf("", "", "", ""), vt(text = "$text$E[2J").screen())
        assertEquals(1 to 1, vt(text = "$text$E[2J").at())
        val vt = vt(rows = 2, text = "a\r\nb\r\nc")
        assertEquals(1, vt.history)
        vt.write("$E[3J")
        assertEquals(0, vt.history)
        assertEquals(listOf("b", "c"), vt.screen())
    }

    @Test
    fun `what is erased takes the colour behind it`()
    {
        val vt = vt(text = "$E[1;31;44m$E[K")
        assertEquals(VtStyle(bg = 4), vt.style(5))
        assertEquals(VtStyle(bg = 4), vt(rows = 1, text = "$E[44m\n").style(0))
    }

    @Test
    fun `signs move over and close up`()
    {
        assertEquals("a  bcd", vt(text = "abcd$E[1;2H$E[2@").screen()[0])
        assertEquals("ad", vt(text = "abcd$E[1;2H$E[2P").screen()[0])
        assertEquals("a", vt(text = "abcd$E[1;2H$E[999P").screen()[0])
        assertEquals("abcdefghi", vt(text = "abcdefghij$E[1;1H$E[@").screen()[0].trim())
        assertEquals("aXYbc", vt(text = "abc$E[1;2H$E[4hXY$E[4l").screen()[0])
        assertEquals("aaaa", vt(text = "a$E[3b").screen()[0])
    }

    @Test
    fun `lines come in and go inside the region`()
    {
        val text = "a\r\nb\r\nc\r\nd"
        assertEquals(listOf("a", "", "b", "c"), vt(text = "$text$E[2;1H$E[L").screen())
        assertEquals(listOf("a", "c", "d", ""), vt(text = "$text$E[2;1H$E[M").screen())
        assertEquals(listOf("a", "", "b", "d"), vt(text = "$text$E[2;3r$E[2;1H$E[L").screen())
        assertEquals(listOf("a", "c", "", "d"), vt(text = "$text$E[2;3r$E[2;1H$E[M").screen())
        // Outside of it nothing happens.
        assertEquals(listOf("a", "b", "c", "d"), vt(text = "$text$E[2;3r$E[4;1H$E[M").screen())
        assertEquals(0, vt(text = "$text$E[H$E[2M").history)
    }

    @Test
    fun `a region scrolls alone`()
    {
        val vt = vt(text = "a\r\nb\r\nc\r\nd$E[2;3r$E[3;1H\nX")
        assertEquals(listOf("a", "c", "X", "d"), vt.screen())
        assertEquals(0, vt.history)
        assertEquals(listOf("a", "", "b", "d"), vt(text = "a\r\nb\r\nc\r\nd$E[2;3r$E[2;1H${E}M").screen())
        assertEquals(listOf("a", "c", "", "d"), vt(text = "a\r\nb\r\nc\r\nd$E[2;3r$E[S").screen())
        assertEquals(listOf("a", "", "b", "d"), vt(text = "a\r\nb\r\nc\r\nd$E[2;3r$E[T").screen())
        // One that makes no sense changes nothing.
        assertEquals(2 to 1, vt(text = "$E[2;3H$E[3;2r").at())
    }

    @Test
    fun `a region that starts at the top fills the history`()
    {
        val vt = vt(text = "a\r\nb\r\nc\r\nd$E[1;3r$E[3;1H\nX")
        assertEquals(listOf("a"), vt.past())
        assertEquals(listOf("b", "c", "X", "d"), vt.screen())
    }

    @Test
    fun `rows count from the region when a program wants that`()
    {
        assertEquals(1 to 2, vt(text = "$E[2;3r$E[?6h$E[2;2H").at())
        assertEquals(0 to 2, vt(text = "$E[2;3r$E[?6h$E[9;1H").at())
        vt(text = "$E[2;3r$E[?6h$E[2;2H$E[6n")
        assertEquals(listOf("$E[2;2R"), replies)
    }

    @Test
    fun `the history has an end`()
    {
        val vt = vt(rows = 2, scrollback = 3, text = (1..9).joinToString("\r\n"))
        assertEquals(listOf("5", "6", "7"), vt.past())
        assertEquals(listOf("8", "9"), vt.screen())
        assertEquals(7, vt.passed)
    }

    @Test
    fun `colours and looks`()
    {
        fun look(codes: String) = vt(text = "$E[${codes}mx").style(0)
        assertEquals(VtStyle(fg = 1, bg = 2, bold = true), look("1;31;42"))
        assertEquals(VtStyle(fg = 9, bg = 10), look("91;102"))
        assertEquals(VtStyle(dim = true, italic = true, underline = true, inverse = true, hidden = true, strike = true),
            look("2;3;4;7;8;9"))
        assertEquals(VtStyle.PLAIN, look("1;2;3;4;7;8;9;31;41;22;23;24;27;28;29;39;49"))
        assertEquals(VtStyle.PLAIN, look("1;31;0"))
        assertEquals(VtStyle.PLAIN, look("1;31m$E["))
        assertEquals(VtStyle(fg = 200, bg = 17), look("38;5;200;48;5;17"))
        val rgb = VtStyle.RGB or 0x010203
        assertEquals(VtStyle(fg = rgb, bg = rgb, bold = true), look("38;2;1;2;3;48;2;1;2;3;1"))
        assertEquals(VtStyle(fg = 200), look("38:5:200"))
        assertEquals(VtStyle(fg = rgb), look("38:2:1:2:3"))
        assertEquals(VtStyle(fg = rgb), look("38:2::1:2:3"))
        assertEquals(VtStyle(underline = true), look("4:3"))
        assertEquals(VtStyle.PLAIN, look("4;4:0"))
        // The colour of an underline isn't drawn, and its numbers mean nothing else.
        assertEquals(VtStyle(italic = true), look("58;5;1;3"))
        assertEquals(VtStyle(italic = true), look("58;2;1;4;7;3"))
        assertEquals(VtStyle.PLAIN, look("38;5;999"))
        assertEquals(VtStyle.PLAIN, look("38;5"))
        assertEquals(VtStyle(bold = true), look("1;12345"))
    }

    @Test
    fun `the other screen leaves the first as it was`()
    {
        val vt = vt(text = "one\r\ntwo$E[?1049h")
        assertTrue(vt.alternate)
        assertEquals(listOf("", "", "", ""), vt.screen())
        vt.write("$E[Hvim\r\n\n\n\n\n\n")
        assertEquals(0, vt.history)
        vt.write("$E[?1049l!")
        assertFalse(vt.alternate)
        assertEquals(listOf("one", "two!", "", ""), vt.screen())
        assertEquals(0, vt.history)
        val old = vt(text = "one$E[?47hx$E[?47l")
        assertEquals(listOf("one", "", "", ""), old.screen())
        assertEquals(4 to 0, old.at())
    }

    @Test
    fun `the cursor comes back to where it was saved`()
    {
        for ((save, back) in listOf("${E}7" to "${E}8", "$E[s" to "$E[u", "$E[?1048h" to "$E[?1048l")) {
            val vt = vt(text = "ab$E[31m$save$E[m$E[4;4H${back}c")
            assertEquals("abc", vt.screen()[0])
            assertEquals(1, vt.style(2).fg)
        }
        assertEquals(0 to 0, vt(text = "abc${E}8").at())
    }

    @Test
    fun `modes go on and off`()
    {
        val vt = vt()
        assertTrue(vt.cursorVisible)
        vt.write("$E[?25l$E[?1;2004h")
        assertFalse(vt.cursorVisible)
        assertTrue(vt.applicationCursor && vt.bracketedPaste)
        vt.write("$E[?25h$E[?1l$E[?2004l")
        assertTrue(vt.cursorVisible)
        assertFalse(vt.applicationCursor || vt.bracketedPaste)
        vt.write("$E[?25l$E[?1h$E[!p")
        assertTrue(vt.cursorVisible)
        assertFalse(vt.applicationCursor)
    }

    @Test
    fun `it answers what programs ask`()
    {
        vt(text = "$E[2;3H$E[6n$E[5n$E[c$E[>c")
        assertEquals(listOf("$E[2;3R", "$E[0n", "$E[?1;2c", "$E[>0;0;0c"), replies)
    }

    @Test
    fun `titles and unknown things leave no trace`()
    {
        for (odd in listOf("$E]0;title\u0007", "$E]8;;http://a.b$E\\", "${E}Pq#0$E\\", "${E}_x\u0007y$E\\", "${E}^x$E\\",
            "${E}Xx$E\\",
            "$E[?9999h", "$E[>4;2m", "$E[=1u", "$E[ q", "$E[1 q", "$E[1\$x", "$E[1?2h", "$E=", "$E>", "$E%G", "${E}#8",
            "$E[12",
            "\u0000", "\u007f", "\u0085", "${E}~")) {
            // One that breaks off ends at the next one.
            assertEquals(odd, "ab", vt(text = "a$odd$E[0mb").screen()[0])
        }
        assertEquals(0, bells)
        vt(text = "\u0007")
        assertEquals(1, bells)
    }

    @Test
    fun `a sequence can be called off`()
    {
        assertEquals("a1b", vt(text = "a$E[3\u00181b").screen()[0])
        assertEquals("ab", vt(text = "a$E]0;t\u001ab").screen()[0])
        // A line end inside of one still counts.
        assertEquals(3 to 1, vt(text = "a$E[2\nC").at())
    }

    @Test
    fun `lines drawn with letters`()
    {
        assertEquals("┌─┐q", vt(text = "$E(0lqk$E(Bq").screen()[0])
        assertEquals("q─q", vt(text = "$E)0q\u000eq\u000fq").screen()[0])
    }

    @Test
    fun `wide signs take two cells`()
    {
        val vt = vt(5, 3, text = "a世b")
        assertEquals(listOf("a", "世", "", "b", " "), vt.line(0).text.toList())
        // One goes to the next line whole.
        assertEquals(listOf("abcd", "世", ""), vt(5, 3, text = "abcd世").screen())
        assertEquals("a x", vt(text = "a世$E[1;3Hx").screen()[0])
        assertEquals("ax", vt(text = "a世$E[1;2Hx").screen()[0])
        assertEquals("a", vt(text = "a世$E[1;3H$E[K").screen()[0])
        assertEquals(4, vt(text = "😀😀").cursorCol)
    }

    @Test
    fun `marks join the sign before them`()
    {
        val vt = vt(text = "e\u0301x")
        assertEquals("e\u0301", vt.line(0).text[0])
        assertEquals(2, vt.cursorCol)
        assertEquals("世\u0301", vt(text = "世\u0301").line(0).text[0])
        assertEquals("e\u0301", vt(3, 2, text = "abe\u0301").line(0).text[2])
        assertEquals("", vt(text = "\u0301").screen()[0].trim())
        assertTrue(vt(text = "e" + "\u0301".repeat(10_000)).line(0).text[0].length < 100)
    }

    @Test
    fun `a break anywhere changes nothing`()
    {
        val text = "a$E[1;31mb$E[2;3Hc$E]0;t\u0007$E]8;;x$E\\d$E(0q$E(B😀e\u0301$E[38;2;1;2;3mf$E[2;3r\n\n\n$E[L$E[M$E[2@$E[P" +
            "$E[2X$E[?1;2004h$E[?25l$E[r$E[1J${E}7$E[?1049hz$E[?1049l${E}Pq$E\\$E[3b$E[1K$E[S$E[T${E}M\t$E[Z世y"
        val whole = vt(text = text).all()
        for (at in 1..<text.length) {
            val parts = vt(text = text.substring(0, at))
            parts.write(text.substring(at))
            assertEquals("broken at $at", whole, parts.all())
        }
        val single = vt()
        text.forEach { single.write(it.toString()) }
        assertEquals(whole, single.all())
    }

    @Test
    fun `fewer rows push the top up and more take it back`()
    {
        val vt = vt(rows = 4, text = "a\r\nb\r\nc\r\nd")
        vt.resize(10, 2)
        assertEquals(listOf("a", "b"), vt.past())
        assertEquals(listOf("c", "d"), vt.screen())
        assertEquals(1 to 1, vt.at())
        vt.resize(10, 5)
        assertEquals(listOf("a", "b", "c", "d", ""), vt.screen())
        assertEquals(1 to 3, vt.at())
        assertEquals(0, vt.history)
        assertEquals(0, vt.passed)
    }

    @Test
    fun `empty rows below the cursor go first`()
    {
        val vt = vt(rows = 4, text = "a\r\nb")
        vt.resize(10, 2)
        assertEquals(0, vt.history)
        assertEquals(listOf("a", "b"), vt.screen())
        // What stands below the cursor goes when nothing else can.
        val top = vt(rows = 3, text = "a\r\nb\r\nc$E[H")
        top.resize(10, 1)
        assertEquals(listOf("a"), top.screen())
        assertEquals(0 to 0, top.at())
    }

    @Test
    fun `other widths cut or fill up`()
    {
        val vt = vt(6, 2, text = "abc世f")
        vt.resize(4, 2)
        assertEquals("abc", vt.screen()[0])
        assertEquals(3 to 0, vt.at())
        vt.resize(12, 2)
        vt.write("$E[1;12Hx")
        assertEquals("abc        x", vt.screen()[0])
        // A wait with going on ends when there is room.
        val full = vt(3, 2, text = "abc")
        full.resize(5, 2)
        full.write("$E[C$E[Cd")
        assertEquals("abc d", full.screen()[0])
    }

    @Test
    fun `both screens get the new size`()
    {
        val vt = vt(text = "a\r\nb\r\nc\r\nd$E[?1049h$E[2;3r")
        vt.resize(6, 2)
        vt.write("$E[2;6Hx$E[?1049l")
        assertEquals(listOf("c", "d"), vt.screen())
        assertEquals(6, vt.line(vt.history).size)
        // The region is the whole screen again.
        vt.write("\r\ne")
        assertEquals(listOf("d", "e"), vt.screen())
    }

    @Test
    fun `a taller screen takes the saved place along`()
    {
        // Three lines went up, the prompt is on the last row, and a full-screen program opens.
        val vt = vt(10, 2, text = "a\r\nb\r\nc\r\nd\r\n$ $E[?1049h")
        vt.resize(10, 5)
        vt.write("$E[?1049l")
        assertEquals(listOf("a", "b", "c", "d", "$"), vt.screen())
        assertEquals(2 to 4, vt.at())
        // And smaller again, with the program open.
        vt.write("$E[?1049h")
        vt.resize(10, 2)
        vt.write("$E[?1049l")
        assertEquals(listOf("d", "$"), vt.screen())
        assertEquals(2 to 1, vt.at())
    }

    @Test
    fun `a wide sign that went to the next line leaves no space in the copy`()
    {
        val vt = vt(5, 3, text = "abcd\u4e16x")
        assertEquals(listOf("abcd", "\u4e16x", ""), vt.screen())
        assertEquals("abcd\u4e16x", vt.text(0, 0, 1, 4))
        // A space that was written stays.
        val spaced = vt(5, 3, text = "abcd \u4e16")
        assertEquals("abcd \u4e16", spaced.text(0, 0, 1, 4))
    }

    @Test
    fun `text for the clipboard joins what was one line`()
    {
        val vt = vt(5, 3, text = "abcdefg\r\nx")
        assertEquals("abcdefg\nx", vt.text(0, 0, 2, 4))
        assertEquals("cdef", vt.text(0, 2, 1, 0))
        assertEquals("bcd", vt.text(0, 1, 0, 3))
    }

    @Test
    fun `a reset forgets everything`()
    {
        for (whole in listOf(true, false)) {
            val vt = vt(rows = 2, text = "a\r\nb\r\nc$E[?1049h$E[31m$E[?1h$E[?25l$E[1")
            if (whole) {
                vt.reset()
            } else {
                vt.write("${E}c")
            }
            assertEquals(vt(rows = 2).all(), vt.all())
            vt.write("x")
            assertEquals(VtStyle.PLAIN, vt.style(0))
        }
    }

    @Test(timeout = 10_000)
    fun `large numbers do no harm`()
    {
        val vt = vt(80, 24)
        for (letter in "ABCDEFGHIJKLMPSTXZ@`abdefghlmnrsu") {
            repeat(20) { vt.write("x$E[99999999999999;99999999999;4294967295$letter") }
        }
        vt.write("$E[" + "1;".repeat(100_000) + "m$E]" + "x".repeat(1_000_000) + "\u0007")
        vt.write("$E[r$E[H$E[2J$E[mok")
        assertEquals("ok", vt.screen()[0])
        assertTrue(vt.history <= 100)
        vt.resize(0, 0)
        vt.resize(100_000, 100_000)
        vt.write("世\r\n")
    }

    @Test(timeout = 5_000)
    fun `a lot of text goes fast`()
    {
        val vt = Vt(50, 30)
        val line = "$E[32mThe quick brown fox$E[0m jumps over the lazy dog, again and again\r\n"
        vt.write(line.repeat(20_000))
        assertEquals(5_000, vt.history)
    }
}
