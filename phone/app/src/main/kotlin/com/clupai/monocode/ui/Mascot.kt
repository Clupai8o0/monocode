package com.clupai.monocode.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.ProjectLook
import com.clupai.monocode.model.PhoneModel
import kotlin.math.floor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The folder name supplies any part an older Mac didn't send. */
@OptIn(ExperimentalUnsignedTypes::class)
internal object Mascot
{
    data class Picture(val icon: String?, val bits: ULong, val color: Long)

    fun picture(cwd: String, look: ProjectLook?, images: Set<String>): Picture
    {
        val seed = seed(cwd)
        return Picture(
            look?.icon?.takeIf { it in images },
            look?.sprite?.toULongOrNull(16) ?: MascotTable.sprites[spriteIndex(seed)],
            look?.color?.drop(1)?.toLongOrNull(16)?.let { 0xff000000L or it } ?: MascotTable.colors[colorIndex(seed)],
        )
    }

    fun seed(cwd: String): String = cwd.trim().let { path -> path.split('/').lastOrNull { it.isNotEmpty() } ?: path }

    fun colorIndex(seed: String): Int = (hash(seed, 31u) % (MascotTable.colors.size - 1).toUInt()).toInt() + 1

    fun spriteIndex(seed: String): Int = (hash(seed, 131u) % MascotTable.sprites.size.toUInt()).toInt()

    private fun hash(seed: String, factor: UInt): UInt = seed.fold(0u) { hash, unit -> hash * factor + unit.code.toUInt() }
}

/** Cache failed decodes too, until the hash disappears from the phone. */
internal class ProjectImages<T : Any>(private val decode: (ByteArray) -> T?)
{
    private val decoded = mutableMapOf<String, T?>()

    fun update(icons: Map<String, ByteArray>): Map<String, T>
    {
        decoded.keys.retainAll(icons.keys)
        return buildMap {
            for ((hash, bytes) in icons) {
                if (hash !in decoded) {
                    decoded[hash] = decode(bytes)
                }
                decoded[hash]?.let { put(hash, it) }
            }
        }
    }
}

internal val LocalProjectImages = compositionLocalOf<Map<String, ImageBitmap>> { emptyMap() }

@Composable
internal fun projectImages(model: PhoneModel) = produceState(emptyMap<String, ImageBitmap>(), model) {
    val images = ProjectImages { bytes -> BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }
    model.icons.collect { icons ->
        value = withContext(Dispatchers.Default) { images.update(icons) }
    }
}

@Composable
fun ProjectMascot(project: HostProject?, size: Dp, modifier: Modifier = Modifier)
{
    val images = LocalProjectImages.current
    val picture = remember(project?.cwd, project?.look, images) {
        Mascot.picture(project?.cwd.orEmpty(), project?.look, images.keys)
    }
    val shape = RoundedCornerShape(size * 0.29f)
    val surface = modifier.size(size).background(Mono.Surface, shape)
    val icon = picture.icon?.let(images::get)
    if (icon != null) {
        Image(icon, contentDescription = null, modifier = surface.clip(shape), contentScale = ContentScale.Fit)
        return
    }
    val tint = Color(picture.color)
    val bits = picture.bits
    Canvas(surface.background(tint.copy(alpha = 0.17f), shape)) {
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
