package com.clupai.monocode.terminal

import android.view.KeyCharacterMap
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShellKeysTest
{
    @Test
    fun `the row sends what programs know`()
    {
        fun sent(control: Boolean, application: Boolean) = ShellKey.entries.map { shellKey(it, control, application) }
        assertEquals(listOf("\u001b", "\t", "", "\u001b[A", "\u001b[B", "\u001b[D", "\u001b[C"), sent(false, false))
        assertEquals(listOf("\u001b", "\t", "", "\u001bOA", "\u001bOB", "\u001bOD", "\u001bOC"), sent(false, true))
        assertEquals(listOf("\u001b", "\t", "", "\u001b[1;5A", "\u001b[1;5B", "\u001b[1;5D", "\u001b[1;5C"),
            sent(true, true))
        assertEquals(listOf(ShellKey.Up, ShellKey.Down, ShellKey.Left, ShellKey.Right),
            ShellKey.entries.filter { it.repeats })
    }

    @Test
    fun `control changes the first sign`()
    {
        assertEquals("\u0003", withControl("c"))
        assertEquals("\u0003", withControl("C"))
        assertEquals("\u0004", withControl("d"))
        assertEquals("\u001a", withControl("z"))
        assertEquals("\u001b", withControl("["))
        assertEquals("\u0000", withControl(" "))
        assertEquals("\u001f", withControl("_"))
        assertEquals("\u0001bc", withControl("abc"))
        assertEquals("é", withControl("é"))
        assertEquals("\r", withControl("\r"))
        assertEquals("", withControl(""))
    }

    @Test
    fun `a keyboard that changes its mind sends the difference`()
    {
        assertEquals("l", retype("", "l"))
        assertEquals("s", retype("l", "ls"))
        assertEquals("", retype("ls", "ls"))
        assertEquals("\u007f", retype("ls", "l"))
        assertEquals("\u007f\u007fgit", retype("ls", "git"))
        assertEquals("\u007f\u007fhe", retype("teh", "the"))
        assertEquals("\r", retype("", "\n"))
        // One sign of two places goes with one key, and never by half.
        assertEquals("\u007f", retype("a😀", "a"))
        assertEquals("\u007f😁", retype("😀", "😁"))
    }

    @Test
    fun `a paste replaces composition with the erases outside the brackets`()
    {
        assertEquals("\u007f\u001b[200~ls\rpwd\u001b[201~", retype("😀", "ls\npwd", bracketed = true))
        assertEquals("\u001b[200~\r\u001b[201~", retype("ls", "ls\n", bracketed = true))
        assertEquals("a\rb", retype("", "a\r\nb", bracketed = false))
        assertEquals("\u007f".repeat(3), retype("a\r\nb\u0003", "", bracketed = true))
        assertEquals("", retype("a\r\nb", "a\nb", bracketed = true))
        assertEquals("\r", retype("", "\n", bracketed = true))
        assertEquals("", retype("\n", "\n", bracketed = true))
    }

    @Test
    fun `a dead accent waits for one hardware key`()
    {
        val keys = DeadKeys { accent, letter ->
            if (accent == '´'.code && letter == 'e'.code) 'é'.code else 0
        }
        val acute = KeyCharacterMap.COMBINING_ACCENT or '´'.code
        assertEquals("", keys.type(acute))
        assertEquals("é", keys.type('e'.code))
        assertEquals("e", keys.type('e'.code))
        assertEquals("", keys.type(acute))
        assertEquals("´x", keys.type('x'.code))
        keys.type(acute)
        keys.clear()
        assertEquals("e", keys.type('e'.code))
    }

    @Test
    fun `pasted text can't end its own frame`()
    {
        assertEquals("a\rb\rc", pasted("a\nb\r\nc", bracketed = false))
        assertEquals("\u001b[200~a\rb\u001b[201~", pasted("a\nb", bracketed = true))
        assertEquals("\u001b[200~a[201~rm\r\u001b[201~", pasted("a\u001b[201~rm\n", bracketed = true))
        // Control+C would make a shell drop the frame and run what follows as typing.
        assertEquals("\u001b[200~safe\rrm -rf x\r\u001b[201~", pasted("safe\u0003\nrm -rf x\n", bracketed = true))
        assertEquals("a\tb\rc", pasted("a\tb\u0000\u0004\u007f\u009b\nc", bracketed = false))
    }

    @Test
    fun `lines from a keyboard's clipboard are a paste`()
    {
        assertEquals(true, isPaste("ls\npwd"))
        assertEquals(true, isPaste("ls\r"))
        assertEquals(false, isPaste("\n"))
        assertEquals(false, isPaste("hello there"))
        assertEquals(false, isPaste(""))
    }

    @Test
    fun `a real keyboard`()
    {
        fun key(code: Int, shift: Boolean = false, control: Boolean = false, application: Boolean = false) =
            boardKey(code, shift, control, application)
        assertEquals("\r", key(KeyEvent.KEYCODE_ENTER))
        assertEquals("\u007f", key(KeyEvent.KEYCODE_DEL))
        assertEquals("\u001b[Z", key(KeyEvent.KEYCODE_TAB, shift = true))
        assertEquals("\u001bOA", key(KeyEvent.KEYCODE_DPAD_UP, application = true))
        assertEquals("\u001b[1;5C", key(KeyEvent.KEYCODE_DPAD_RIGHT, control = true))
        assertEquals("\u001b[H", key(KeyEvent.KEYCODE_MOVE_HOME))
        assertEquals("\u001b[6~", key(KeyEvent.KEYCODE_PAGE_DOWN))
        assertNull(key(KeyEvent.KEYCODE_A))
    }

    @Test
    fun `colours`()
    {
        assertEquals(0xFFF87171.toInt(), shellColor(1))
        assertEquals(0xFF000000.toInt(), shellColor(16))
        assertEquals(0xFFFFFFFF.toInt(), shellColor(231))
        assertEquals(0xFF5F87AF.toInt(), shellColor(67))
        assertEquals(0xFF080808.toInt(), shellColor(232))
        assertEquals(0xFFEEEEEE.toInt(), shellColor(255))
        assertEquals(0xFF010203.toInt(), shellColor(VtStyle.RGB or 0x010203))
        assertEquals(INK to PAPER, VtStyle.PLAIN.colors())
        assertEquals(PAPER to INK, VtStyle(inverse = true).colors())
        assertEquals(shellColor(9) to PAPER, VtStyle(fg = 1, bold = true).colors())
        assertEquals(shellColor(2) to shellColor(2), VtStyle(bg = 2, hidden = true).colors())
    }
}
