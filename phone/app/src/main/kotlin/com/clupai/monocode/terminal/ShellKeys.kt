package com.clupai.monocode.terminal

import android.view.KeyCharacterMap
import android.view.KeyEvent

/** The keys a phone's keyboard lacks. */
enum class ShellKey(val title: String, val text: String? = null)
{
    Escape("Escape", "esc"),
    Tab("Tab", "tab"),
    Control("Control", "ctrl"),
    Up("Up"),
    Down("Down"),
    Left("Left"),
    Right("Right");

    /** It goes on while a finger holds it. */
    val repeats: Boolean get() = text == null
}

/** What a program gets for [key]. The arrows change when it asks for that ([application]), and with Control. */
fun shellKey(key: ShellKey, control: Boolean, application: Boolean): String = when (key) {
    ShellKey.Escape -> "\u001b"
    ShellKey.Tab -> "\t"
    ShellKey.Control -> ""
    ShellKey.Up -> arrow('A', control, application)
    ShellKey.Down -> arrow('B', control, application)
    ShellKey.Right -> arrow('C', control, application)
    ShellKey.Left -> arrow('D', control, application)
}

private fun arrow(letter: Char, control: Boolean, application: Boolean): String = when {
    control -> "\u001b[1;5$letter"
    application -> "\u001bO$letter"
    else -> "\u001b[$letter"
}

/** What a program gets for a key of a real keyboard that types no sign. Null for any other. */
fun boardKey(code: Int, shift: Boolean, control: Boolean, application: Boolean): String? = when (code) {
    KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "\r"
    KeyEvent.KEYCODE_DEL -> "\u007f"
    KeyEvent.KEYCODE_FORWARD_DEL -> "\u001b[3~"
    KeyEvent.KEYCODE_ESCAPE -> shellKey(ShellKey.Escape, control, application)
    KeyEvent.KEYCODE_TAB -> if (shift) "\u001b[Z" else shellKey(ShellKey.Tab, control, application)
    KeyEvent.KEYCODE_DPAD_UP -> shellKey(ShellKey.Up, control, application)
    KeyEvent.KEYCODE_DPAD_DOWN -> shellKey(ShellKey.Down, control, application)
    KeyEvent.KEYCODE_DPAD_LEFT -> shellKey(ShellKey.Left, control, application)
    KeyEvent.KEYCODE_DPAD_RIGHT -> shellKey(ShellKey.Right, control, application)
    KeyEvent.KEYCODE_MOVE_HOME -> arrow('H', control, application)
    KeyEvent.KEYCODE_MOVE_END -> arrow('F', control, application)
    KeyEvent.KEYCODE_PAGE_UP -> "\u001b[5~"
    KeyEvent.KEYCODE_PAGE_DOWN -> "\u001b[6~"
    else -> null
}

internal class DeadKeys(private val combine: (Int, Int) -> Int = KeyCharacterMap::getDeadChar)
{
    private var accent = 0

    fun clear()
    {
        accent = 0
    }

    fun type(sign: Int): String
    {
        val before = accent
        val code = sign and KeyCharacterMap.COMBINING_ACCENT_MASK
        val dead = sign and KeyCharacterMap.COMBINING_ACCENT != 0
        accent = if (dead) code else 0
        if (before == 0) {
            return if (dead) "" else String(Character.toChars(code))
        }
        val combined = combine(before, code)
        if (combined != 0) {
            clear()
            return String(Character.toChars(combined))
        }
        return String(Character.toChars(before)) + if (dead) "" else String(Character.toChars(code))
    }
}

/** [text] typed with Control held for its first sign: "c" is 0x03, which stops a program. */
fun withControl(text: String): String
{
    val first = text.firstOrNull() ?: return text
    val code = when (first) {
        in 'a'..'z' -> first - 'a' + 1
        in '@'..'_' -> first - '@'
        ' ', '2' -> 0
        in '3'..'7' -> first - '3' + 27
        '/' -> 31
        '?', '8' -> 127
        else -> return text
    }
    return code.toChar() + text.substring(1)
}

/** What has to be typed to turn [before], which a keyboard may still change, into [after]. */
fun retype(before: String, after: String, bracketed: Boolean = false): String
{
    // Compare what reached the shell. A clipboard can include CRLF or controls that were stripped.
    val old = if (isPaste(before)) pasted(before, false) else before.replace('\n', '\r')
    val paste = isPaste(after)
    val next = if (paste) pasted(after, false) else after.replace('\n', '\r')
    var same = old.commonPrefixWith(next).length
    if (same > 0 && old[same - 1].isHighSurrogate()) {
        same--
    }
    val gone = old.codePointCount(same, old.length)
    val added = next.substring(same)
    val text = if (paste && bracketed && added.isNotEmpty()) bracket(added) else added
    return "\u007f".repeat(gone) + text
}

/**
 * [text] from the clipboard. A program that asks for it is told where it starts and ends, so it doesn't run line by
 * line.
 */
fun pasted(text: String, bracketed: Boolean): String
{
    // Text has no keys in it. Escape could end the frame, and Control+C makes a shell drop the frame and take the
    // rest as typing.
    val lines = text.replace("\r\n", "\r").replace('\n', '\r').filterNot {
        it != '\t' && it != '\r' && (it < ' ' || it in '\u007f'..'\u009f')
    }
    return if (bracketed) bracket(lines) else lines
}

private fun bracket(text: String) = "\u001b[200~$text\u001b[201~"

/** Whether [text] from a keyboard is something it pasted, not something typed: more than one sign, over lines. */
fun isPaste(text: String): Boolean = text.length > 1 && text.any { it == '\n' || it == '\r' }
