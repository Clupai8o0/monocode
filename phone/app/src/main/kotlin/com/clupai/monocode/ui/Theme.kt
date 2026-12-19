package com.clupai.monocode.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/** Matches the desktop's dark theme: neutral greys (hue 240, 0% saturation) and its sky-blue link colour. */
object Mono
{
    val Background = Color(0xFF171717)
    val Surface = Color(0xFF1F1F1F)
    val SurfaceRaised = Color(0xFF262626)
    val Text = Color(0xFFEBEBEB)
    val TextMuted = Color(0xFF9A9A9A)
    val TextFaint = Color(0xFF6B6B6B)
    val Accent = Color(0xFF7DD3FC)
    val AccentStrong = Color(0xFF38BDF8)
    val Running = Color(0xFF7DD3FC)
    val NeedsYou = Color(0xFFF5B942)
    val Error = Color(0xFFF87171)
    val Success = Color(0xFF6EE7B7)
}

@Composable
fun MonoTheme(content: @Composable () -> Unit)
{
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Mono.Accent,
            onPrimary = Color(0xFF0B2530),
            background = Mono.Background,
            onBackground = Mono.Text,
            surface = Mono.Background,
            onSurface = Mono.Text,
            surfaceVariant = Mono.Surface,
            onSurfaceVariant = Mono.TextMuted,
            surfaceContainer = Mono.Surface,
            surfaceContainerHigh = Mono.SurfaceRaised,
            error = Mono.Error,
            outline = Mono.TextFaint,
        ),
        content = content,
    )
}
