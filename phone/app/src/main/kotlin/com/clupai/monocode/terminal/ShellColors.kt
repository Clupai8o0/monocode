package com.clupai.monocode.terminal

internal const val INK = 0xFFE8EEF2.toInt()
internal const val PAPER = 0xFF0A0A0B.toInt()

/** The same sixteen as the terminal on the desktop. */
private val SIXTEEN = intArrayOf(
    0x1D2428, 0xF87171, 0x4ADE80, 0xFBBF24, 0x60A5FA, 0xC084FC, 0x22D3EE, 0xE8EEF2,
    0x64748B, 0xFCA5A5, 0x86EFAC, 0xFDE68A, 0x93C5FD, 0xD8B4FE, 0x67E8F9, 0xF8FAFC,
)
private val STEPS = intArrayOf(0, 95, 135, 175, 215, 255)

/** The colour a [VtStyle] means, opaque. */
internal fun shellColor(color: Int): Int
{
    val opaque = 0xFF shl 24
    return opaque or when {
        color >= VtStyle.RGB -> color and 0xFFFFFF
        color < 16 -> SIXTEEN[color]
        color < 232 -> {
            val at = color - 16
            (STEPS[at / 36] shl 16) or (STEPS[at / 6 % 6] shl 8) or STEPS[at % 6]
        }
        else -> (8 + (color - 232) * 10) * 0x010101
    }
}

/** The colours of the letters and of what is behind them. */
internal fun VtStyle.colors(): Pair<Int, Int>
{
    val bright = if (bold && fg != null && fg < 8) fg + 8 else fg
    val ink = bright?.let(::shellColor) ?: INK
    val paper = bg?.let(::shellColor) ?: PAPER
    val letters = if (inverse) paper else ink
    val behind = if (inverse) ink else paper
    return when {
        hidden -> behind
        dim -> mix(letters, behind)
        else -> letters
    } to behind
}

/** Halfway between two colours. */
private fun mix(a: Int, b: Int): Int = (0xFF shl 24) or ((a and 0xFEFEFE) + (b and 0xFEFEFE) ushr 1)
