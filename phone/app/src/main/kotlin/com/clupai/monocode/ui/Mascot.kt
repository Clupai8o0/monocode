package com.clupai.monocode.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import kotlin.math.floor

/** Every project keeps the sprite and colour it has on the Mac: both come from its folder's name. */
internal object Mascot
{
    fun seed(cwd: String): String = cwd.trim().let { path -> path.split('/').lastOrNull { it.isNotEmpty() } ?: path }

    fun colorIndex(seed: String): Int = (hash(seed, 31u) % (MascotTable.colors.size - 1).toUInt()).toInt() + 1

    fun spriteIndex(seed: String): Int = (hash(seed, 131u) % MascotTable.sprites.size.toUInt()).toInt()

    private fun hash(seed: String, factor: UInt): UInt = seed.fold(0u) { hash, unit -> hash * factor + unit.code.toUInt() }
}

@Composable
fun ProjectMascot(cwd: String, size: Dp, modifier: Modifier = Modifier)
{
    val seed = remember(cwd) { Mascot.seed(cwd) }
    val tint = Color(MascotTable.colors[Mascot.colorIndex(seed)])
    val bits = MascotTable.sprites[Mascot.spriteIndex(seed)]
    val shape = RoundedCornerShape(size * 0.29f)
    Canvas(modifier.size(size).background(Mono.Surface, shape).background(tint.copy(alpha = 0.17f), shape)) {
        // Whole pixels per square, or thin seams show between them.
        val cell = floor(this.size.width * 0.55f / 8).coerceAtLeast(1f)
        val start = floor((this.size.width - cell * 8) / 2)
        for (index in 0 until 64) {
            if ((bits shr (63 - index)) and 1uL == 1uL) {
                drawRect(tint, Offset(start + index % 8 * cell, start + index / 8 * cell), Size(cell, cell))
            }
        }
    }
}
