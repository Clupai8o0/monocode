package com.clupai.monocode.ui

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The same colours and corners as the iPhone app (phone/ios/MonoCode/Theme.swift). */
object Mono
{
    val Background = Color(0xFF101012)
    val Surface = Color(0xFF1C1C1F)
    val SurfaceRaised = Color(0xFF29292D)
    val Text = Color(0xFFF2F2F4)
    val TextMuted = Text.copy(alpha = 0.66f)
    val TextFaint = Text.copy(alpha = 0.48f)
    val Primary = Text
    val OnPrimary = Background
    val Accent = Color(0xFF5AAEF8)
    val Link = Color(0xFF7DD3FC)
    val NeedsYou = Color(0xFFF8BD3E)
    val Error = Color(0xFFFB7F8F)
    val Success = Color(0xFF3ECF8E)

    /** What floats over a list. */
    val Bar = Color(0xFF2B2B2F).copy(alpha = 0.97f)

    /** The picked one among others on [SurfaceRaised]. */
    val Selected = Color(0xFF47474C)

    val Fill = Text.copy(alpha = 0.08f)
    val FillStrong = Text.copy(alpha = 0.12f)
    val Stroke = Text.copy(alpha = 0.09f)
    val StrokeStrong = Text.copy(alpha = 0.35f)

    val RowShape = RoundedCornerShape(12.dp)
    val FieldShape = RoundedCornerShape(16.dp)
    val GroupShape = RoundedCornerShape(20.dp)
    val ComposerShape = RoundedCornerShape(23.dp)
    val CardShape = RoundedCornerShape(24.dp)
}

/** The iPhone's text styles at their normal size. */
object Type
{
    val LargeTitle = style(33, 40, FontWeight.Bold)
    val Title = style(27, 33, FontWeight.Bold)
    val Title2 = style(22, 28)
    val Title3 = style(20, 26, FontWeight.SemiBold)
    val Headline = style(17, 22, FontWeight.SemiBold)
    val Body = style(17, 24)
    val Subheadline = style(15, 21)
    val Footnote = style(13, 18)
    val Caption = style(12, 16)
    val Caption2 = style(11, 14)

    val TextStyle.semibold: TextStyle get() = copy(fontWeight = FontWeight.SemiBold)
    val TextStyle.medium: TextStyle get() = copy(fontWeight = FontWeight.Medium)
    val TextStyle.mono: TextStyle get() = copy(fontFamily = FontFamily.Monospace)

    private fun style(size: Int, line: Int, weight: FontWeight = FontWeight.Normal) = TextStyle(
        fontSize = size.sp,
        lineHeight = line.sp,
        fontWeight = weight,
        lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
    )
}

private val colors = darkColorScheme(
    primary = Mono.Primary,
    onPrimary = Mono.OnPrimary,
    secondary = Mono.TextMuted,
    background = Mono.Background,
    onBackground = Mono.Text,
    surface = Mono.Background,
    onSurface = Mono.Text,
    onSurfaceVariant = Mono.TextMuted,
    surfaceVariant = Mono.SurfaceRaised,
    surfaceContainerLowest = Mono.Background,
    surfaceContainerLow = Mono.Surface,
    surfaceContainer = Mono.SurfaceRaised,
    surfaceContainerHigh = Mono.SurfaceRaised,
    surfaceContainerHighest = Mono.SurfaceRaised,
    surfaceTint = Color.Transparent,
    error = Mono.Error,
    outline = Mono.StrokeStrong,
)

private val typography = Typography(
    bodyLarge = Type.Body,
    bodyMedium = Type.Subheadline,
    bodySmall = Type.Footnote,
    titleLarge = Type.Title3,
    headlineSmall = Type.Title3,
    labelLarge = Type.Subheadline.copy(fontWeight = FontWeight.SemiBold),
)

@Composable
fun MonoTheme(content: @Composable () -> Unit)
{
    MaterialTheme(colorScheme = colors, typography = typography) {
        // A text with its own style takes the content colour, which is black until a Surface sets it.
        CompositionLocalProvider(
            LocalTextStyle provides Type.Body.copy(color = Mono.Text),
            LocalContentColor provides Mono.Text,
            content = content,
        )
    }
}

/** The person reads with much larger text, so rows need more lines and grids fewer columns. */
val largeText: Boolean
    @Composable @ReadOnlyComposable get() = LocalDensity.current.fontScale >= 1.5f

/** For bars of a fixed height, which can't grow with their text. */
@Composable
fun CappedText(most: Float = 1.15f, content: @Composable () -> Unit)
{
    val density = LocalDensity.current
    CompositionLocalProvider(
        LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(most)),
        content = content,
    )
}
