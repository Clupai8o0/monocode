package com.clupai.monocode.terminal

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.os.SystemClock
import android.text.InputType
import android.util.TypedValue
import android.view.ActionMode
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.OverScroller
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.view.WindowInsetsCompat
import com.clupai.monocode.model.TerminalModel
import com.clupai.monocode.model.TerminalScreen
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

/** Draws one terminal and sends what is typed in it. */
@SuppressLint("ViewConstructor")
class ShellView(context: Context, val model: TerminalModel) : View(context), TerminalScreen
{
    /** A cell, by its line counted from the first one there ever was. */
    private data class Spot(val line: Long, val col: Int) : Comparable<Spot>
    {
        override fun compareTo(other: Spot): Int = compareValuesBy(this, other, Spot::line, Spot::col)
    }

    /** Control counts for the next key. */
    var control by mutableStateOf(false)
        private set

    /** What is drawn now was put out before this screen came. */
    private var replaying = false
    /** When the phone last ticked for a bell. A program can ring thousands of times in one go. */
    private var rang = 0L
    private val vt = Vt(80, 24, reply = { if (!replaying) model.type(it) }, bell = {
        val now = SystemClock.uptimeMillis()
        if (!replaying && now - rang >= BELL_GAP_MS) {
            rang = now
            performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
        }
    })

    private val density = resources.displayMetrics.density
    private val side = 10 * density
    private val head = 6 * density
    private val letters = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    private val fill = Paint()
    private val frame = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = density
        color = INK
    }
    private var cell = 1f
    private var row = 1f
    private var base = 0f

    /** How far the person has scrolled back, in pixels. */
    private var back = 0f
    private val scroller = OverScroller(context)
    private var flung = 0

    private var picked: ClosedRange<Spot>? = null
    private var pickedFrom: ClosedRange<Spot>? = null
    private var picking = false
    private var popup: ActionMode? = null

    /** What the keyboard may still change. It is sent already. */
    private var composing = ""
    private val keyboard = context.getSystemService(InputMethodManager::class.java)
    private var wantsKeyboard = true
    private val access = context.getSystemService(AccessibilityManager::class.java)
    private var telling = false
    private val tellAccess = Runnable {
        telling = false
        sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)
    }

    init
    {
        isFocusable = true
        isFocusableInTouchMode = true
        isClickable = true
        isLongClickable = true
        defaultFocusHighlightEnabled = false
        measureLetters()
        model.show(this)
    }

    private fun measureLetters()
    {
        val size = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 12f, resources.displayMetrics)
        letters.typeface = Typeface.MONOSPACE
        letters.textSize = size.coerceAtMost(24 * density)
        cell = letters.measureText("M")
        val metrics = letters.fontMetrics
        row = ceil(metrics.descent - metrics.ascent)
        base = -metrics.ascent
    }

    override fun onConfigurationChanged(config: android.content.res.Configuration)
    {
        super.onConfigurationChanged(config)
        measureLetters()
        fit()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int)
    {
        super.onSizeChanged(w, h, oldw, oldh)
        fit()
    }

    private fun fit()
    {
        val cols = ((width - 2 * side) / cell).toInt()
        val rows = ((height - head) / row).toInt()
        if (cols < 2 || rows < 2) {
            return
        }
        vt.resize(cols, rows)
        scrollBack(back)
        model.resize(cols, rows)
        invalidate()
    }

    fun close()
    {
        popup?.finish()
        removeCallbacks(tellAccess)
        hideKeyboard()
        model.close()
    }

    // MARK: From the machine

    override fun write(text: String, old: Boolean)
    {
        val passed = vt.passed
        val alternate = vt.alternate
        replaying = old
        vt.write(text)
        replaying = false
        if (vt.alternate != alternate) {
            unpick()
        }
        // What the person reads further up stays where it is.
        scrollBack(if (back > 0) back + (vt.passed - passed) * row else 0f)
        changed()
    }

    override fun clear()
    {
        vt.reset()
        back = 0f
        scroller.forceFinished(true)
        unpick()
        changed()
    }

    private fun changed()
    {
        invalidate()
        if (access.isEnabled && !telling) {
            telling = true
            postDelayed(tellAccess, TELL_MS)
        }
    }

    // MARK: Drawing

    override fun onDraw(canvas: Canvas)
    {
        canvas.drawColor(PAPER)
        val first = topLine()
        val shift = back - floor(back / row) * row
        // The line at the top edge can be half in.
        val from = if (shift > 0) first - 1 else first
        canvas.save()
        canvas.clipRect(0f, head, width.toFloat(), height.toFloat())
        val last = minOf(from + ceil((height - head) / row).toInt(), vt.history + vt.rows - 1)
        for (index in maxOf(from, 0)..last) {
            drawLine(canvas, index, head + (index - first) * row + shift)
        }
        drawCursor(canvas, first, shift)
        canvas.restore()
    }

    /** The first line that is whole on screen. */
    private fun topLine(): Int = vt.history - floor(back / row).toInt()

    private fun drawLine(canvas: Canvas, index: Int, y: Float)
    {
        val line = vt.line(index)
        var col = 0
        while (col < line.size) {
            val style = line.style[col]
            var end = col + 1
            while (end < line.size && line.style[end] == style) {
                end++
            }
            val (ink, paper) = style.colors()
            if (paper != PAPER) {
                fill.color = paper
                canvas.drawRect(x(col), y, x(end), y + row, fill)
            }
            dress(style, ink)
            drawRun(canvas, line, col, end, y + base)
            col = end
        }
        val range = picked ?: return
        val number = number(index)
        val from = if (range.start.line == number) range.start.col else 0
        val to = if (range.endInclusive.line == number) range.endInclusive.col + 1 else line.size
        if (number in range.start.line..range.endInclusive.line && from < to) {
            fill.color = PICKED
            canvas.drawRect(x(from), y, x(to), y + row, fill)
        }
    }

    private fun x(col: Int): Float = (side + col * cell).roundToInt().toFloat()

    private fun dress(style: VtStyle, ink: Int)
    {
        letters.color = ink
        letters.typeface = when {
            style.bold && style.italic -> BOLD_ITALIC
            style.bold -> BOLD
            style.italic -> ITALIC
            else -> Typeface.MONOSPACE
        }
        letters.isUnderlineText = style.underline
        letters.isStrikeThruText = style.strike
    }

    /** Plain letters go together. Any other sign may come from a font with other widths, so it gets its own place. */
    private fun drawRun(canvas: Canvas, line: VtLine, from: Int, to: Int, y: Float)
    {
        val lined = letters.isUnderlineText || letters.isStrikeThruText
        var col = from
        while (col < to) {
            var end = col
            while (end < to && line.text[end].let { it.length == 1 && it[0] in ' '..'~' }) {
                end++
            }
            if (end > col) {
                val text = (col..<end).joinToString("") { line.text[it] }
                if (lined || text.isNotBlank()) {
                    canvas.drawText(text, side + col * cell, y, letters)
                }
                col = end
            } else {
                if (line.text[col].isNotEmpty()) {
                    canvas.drawText(line.text[col], side + col * cell, y, letters)
                }
                col++
            }
        }
    }

    private fun drawCursor(canvas: Canvas, first: Int, shift: Float)
    {
        if (!vt.cursorVisible) {
            return
        }
        val line = vt.line(vt.history + vt.cursorRow)
        val col = vt.cursorCol
        val wide = col + 1 < line.size && line.text[col + 1].isEmpty()
        val y = head + (vt.history + vt.cursorRow - first) * row + shift
        val end = x(col + if (wide) 2 else 1)
        if (!isFocused) {
            val half = density / 2
            canvas.drawRect(x(col) + half, y + half, end - half, y + row - half, frame)
            return
        }
        fill.color = INK
        canvas.drawRect(x(col), y, end, y + row, fill)
        if (!line.style[col].hidden) {
            dress(line.style[col], PAPER)
            canvas.drawText(line.text[col], side + col * cell, y + base, letters)
        }
    }

    // MARK: Scrolling and picking text

    private fun scrollBack(to: Float)
    {
        back = to.coerceIn(0f, vt.history * row)
    }

    private fun number(index: Int): Long = vt.passed - vt.history + index

    private fun index(number: Long): Int = (number - vt.passed + vt.history).toInt()

    private fun spot(event: MotionEvent): Spot
    {
        val index = topLine() + floor((event.y - head - (back - floor(back / row) * row)) / row).toInt()
        val col = ((event.x - side) / cell).toInt().coerceIn(0, vt.cols - 1)
        return Spot(number(index.coerceIn(0, vt.history + vt.rows - 1)), col)
    }

    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent): Boolean
        {
            scroller.forceFinished(true)
            return true
        }

        override fun onSingleTapUp(event: MotionEvent): Boolean
        {
            performClick()
            return true
        }

        override fun onScroll(from: MotionEvent?, to: MotionEvent, dx: Float, dy: Float): Boolean
        {
            scrollBack(back - dy)
            invalidate()
            return true
        }

        override fun onFling(from: MotionEvent?, to: MotionEvent, vx: Float, vy: Float): Boolean
        {
            flung = 0
            scroller.fling(0, 0, 0, vy.toInt(), 0, 0, -FAR, FAR)
            postInvalidateOnAnimation()
            return true
        }

        override fun onLongPress(event: MotionEvent)
        {
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            pick(spot(event))
        }
    })

    override fun computeScroll()
    {
        if (scroller.computeScrollOffset()) {
            // What arrives meanwhile moves the text too, so only the way since the last time counts.
            val before = back
            scrollBack(back + scroller.currY - flung)
            if (back == before && scroller.currY != flung) {
                scroller.forceFinished(true)
            }
            flung = scroller.currY
            postInvalidateOnAnimation()
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean
    {
        gestures.onTouchEvent(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> parent?.requestDisallowInterceptTouchEvent(true)
            MotionEvent.ACTION_MOVE -> if (picking) {
                val word = pickedFrom
                val now = spot(event)
                if (word != null) {
                    picked = minOf(word.start, now)..maxOf(word.endInclusive, now)
                    invalidate()
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (picking) {
                picking = false
                offer(event)
            }
        }
        return true
    }

    override fun performClick(): Boolean
    {
        super.performClick()
        if (popup != null) {
            popup?.finish()
        } else {
            showKeyboard()
        }
        return true
    }

    /** The word under the finger. On an empty spot there is only something to paste. */
    private fun pick(at: Spot)
    {
        popup?.finish()
        val line = vt.line(index(at.line).coerceIn(0, vt.history + vt.rows - 1))
        fun word(col: Int) = line.text[col].isEmpty() || line.text[col].isNotBlank()
        picking = true
        pickedFrom = null
        if (at.col < line.size && word(at.col)) {
            var from = at.col
            var to = at.col
            while (from > 0 && word(from - 1)) {
                from--
            }
            while (to < line.size - 1 && word(to + 1)) {
                to++
            }
            pickedFrom = Spot(at.line, from)..Spot(at.line, to)
        }
        picked = pickedFrom
        invalidate()
    }

    private fun unpick()
    {
        picked = null
        pickedFrom = null
        picking = false
        popup?.finish()
        invalidate()
    }

    private fun pickedText(): String
    {
        val range = picked ?: return ""
        return vt.text(index(range.start.line), range.start.col, index(range.endInclusive.line), range.endInclusive.col)
    }

    /** Copy and paste, next to the finger. */
    private fun offer(event: MotionEvent)
    {
        val x = event.x.toInt()
        val y = event.y.toInt()
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val copies = picked != null
        val pastes = clipboard.primaryClipDescription?.hasMimeType("text/*") == true
        if (!copies && !pastes) {
            return
        }
        popup = startActionMode(object : ActionMode.Callback2() {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean
            {
                if (copies) {
                    menu.add(0, android.R.id.copy, 0, android.R.string.copy)
                }
                if (pastes) {
                    menu.add(0, android.R.id.paste, 1, android.R.string.paste)
                }
                return true
            }

            override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean = false

            override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean
            {
                if (item.itemId == android.R.id.copy) {
                    clipboard.setPrimaryClip(ClipData.newPlainText("Terminal", pickedText()))
                } else {
                    val text = clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)
                    if (!text.isNullOrEmpty()) {
                        settle()
                        send(pasted(text.toString(), vt.bracketedPaste))
                    }
                }
                mode.finish()
                return true
            }

            override fun onDestroyActionMode(mode: ActionMode)
            {
                popup = null
                unpick()
            }

            override fun onGetContentRect(mode: ActionMode, view: View, rect: Rect)
            {
                rect.set(x, (y - row.toInt()).coerceAtLeast(0), x + 1, y + row.toInt())
            }
        }, ActionMode.TYPE_FLOATING)
    }

    // MARK: To the machine

    private fun send(text: String)
    {
        if (text.isEmpty()) {
            return
        }
        if (back > 0) {
            back = 0f
            scroller.forceFinished(true)
            invalidate()
        }
        model.type(text)
    }

    fun press(key: ShellKey)
    {
        settle()
        if (key == ShellKey.Control) {
            control = !control
        } else {
            send(shellKey(key, control, vt.applicationCursor))
            // Control is for one key, also for a key it changes nothing about.
            control = false
        }
    }

    /** The keyboard starts over: what it was still writing stays as it is. */
    private fun settle()
    {
        if (composing.isNotEmpty()) {
            composing = ""
            keyboard.restartInput(this)
        }
    }

    /** The keyboard now has [after] where it had [composing]. */
    private fun typed(after: String)
    {
        val text = retype(composing, after)
        composing = after
        if (control && text.isNotEmpty()) {
            control = false
            send(withControl(text))
            settle()
        } else {
            send(text)
        }
    }

    override fun onCheckIsTextEditor(): Boolean = true

    override fun onCreateInputConnection(info: EditorInfo): InputConnection
    {
        // A keyboard that corrects words or remembers them has no place in a terminal.
        info.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        info.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI or
            EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or EditorInfo.IME_ACTION_NONE
        composing = ""
        return object : BaseInputConnection(this, false) {
            override fun commitText(text: CharSequence, cursor: Int): Boolean
            {
                val said = text.toString()
                if (composing.isEmpty() && isPaste(said)) {
                    // From the keyboard's own clipboard: one paste, not a line run after each line break.
                    send(pasted(said, vt.bracketedPaste))
                } else {
                    typed(said)
                }
                composing = ""
                return true
            }

            override fun setComposingText(text: CharSequence, cursor: Int): Boolean
            {
                typed(text.toString())
                return true
            }

            override fun finishComposingText(): Boolean
            {
                composing = ""
                return true
            }

            override fun deleteSurroundingText(before: Int, after: Int): Boolean
            {
                composing = ""
                send("\u007f".repeat(before.coerceIn(0, MOST_DELETED)))
                return true
            }

            override fun deleteSurroundingTextInCodePoints(before: Int, after: Int): Boolean =
                deleteSurroundingText(before, after)

            override fun performEditorAction(action: Int): Boolean
            {
                composing = ""
                send("\r")
                return true
            }
        }
    }

    override fun onKeyDown(code: Int, event: KeyEvent): Boolean
    {
        if (event.isSystem) {
            return super.onKeyDown(code, event)
        }
        val held = control || event.isCtrlPressed
        val key = boardKey(code, event.isShiftPressed, held, vt.applicationCursor)
        val sign = event.getUnicodeChar(event.metaState and KeyEvent.META_CTRL_MASK.inv())
        val text = when {
            key != null -> key
            // An accent that waits for its letter comes with a mark of its own.
            sign <= 0 -> return super.onKeyDown(code, event)
            else -> String(Character.toChars(sign)).let { if (held) withControl(it) else it }
        }
        settle()
        control = false
        send(text)
        return true
    }

    fun showKeyboard()
    {
        requestFocus()
        wantsKeyboard = !keyboard.showSoftInput(this, 0)
    }

    fun hideKeyboard()
    {
        wantsKeyboard = false
        keyboard.hideSoftInputFromWindow(windowToken, 0)
    }

    override fun onAttachedToWindow()
    {
        super.onAttachedToWindow()
        post {
            if (wantsKeyboard && isAttachedToWindow) {
                showKeyboard()
            }
        }
    }

    override fun onWindowFocusChanged(focused: Boolean)
    {
        super.onWindowFocusChanged(focused)
        if (!focused) {
            // A menu over the page puts the keyboard away. It comes back when that closes.
            wantsKeyboard = wantsKeyboard || rootWindowInsets?.let {
                WindowInsetsCompat.toWindowInsetsCompat(it, this).isVisible(WindowInsetsCompat.Type.ime())
            } == true
        } else if (wantsKeyboard) {
            post {
                if (wantsKeyboard && isAttachedToWindow) {
                    showKeyboard()
                }
            }
        }
    }

    override fun onFocusChanged(gained: Boolean, direction: Int, previous: Rect?)
    {
        super.onFocusChanged(gained, direction, previous)
        invalidate()
    }

    // MARK: For who listens instead of reading

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo)
    {
        super.onInitializeAccessibilityNodeInfo(info)
        val first = topLine().coerceAtLeast(0)
        val lines = (first..<first + vt.rows).map { vt.line(it).string() }
        info.text = lines.joinToString("\n").trim().ifEmpty { "Terminal" }
        info.extras.putCharSequence("AccessibilityNodeInfo.roleDescription", "Terminal")
    }

    companion object
    {
        private const val PICKED = 0x665AAEF8
        private const val FAR = 1_000_000
        private const val TELL_MS = 200L
        private const val MOST_DELETED = 1_000
        private const val BELL_GAP_MS = 150L
        private val BOLD = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        private val ITALIC = Typeface.create(Typeface.MONOSPACE, Typeface.ITALIC)
        private val BOLD_ITALIC = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD_ITALIC)
    }
}
