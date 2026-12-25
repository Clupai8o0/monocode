package com.clupai.monocode.ui

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.Link
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.Screen
import com.clupai.monocode.ui.Type.semibold
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A tap that answers by shrinking a little, as everywhere in the app. */
@Composable
fun Modifier.tap(
    enabled: Boolean = true,
    role: Role? = Role.Button,
    label: String? = null,
    onClick: () -> Unit,
): Modifier
{
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) 0.97f else 1f, tween(120), label = "press")
    return graphicsLayer {
        scaleX = scale
        scaleY = scale
    }.clickable(source, indication = null, enabled = enabled, onClickLabel = label, role = role, onClick = onClick)
}

/** A tap on a row as wide as the page: the whole row lights up under the finger. */
@Composable
fun Modifier.rowTap(enabled: Boolean = true, onClick: () -> Unit): Modifier
{
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    return background(if (pressed) Mono.Fill else Color.Transparent)
        .clickable(source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
}

@Composable
fun MonoIcon(@DrawableRes id: Int, size: Dp, modifier: Modifier = Modifier, tint: Color = Mono.Text)
{
    Icon(painterResource(id), contentDescription = null, modifier = modifier.size(size), tint = tint)
}

@Composable
fun Dot(color: Color, size: Dp = 9.dp, modifier: Modifier = Modifier)
{
    Box(modifier.size(size).background(color, CircleShape))
}

@Composable
fun RunningDot(size: Dp = 8.dp)
{
    val pulse = rememberInfiniteTransition(label = "running")
    val alpha = pulse.animateFloat(0.35f, 1f, infiniteRepeatable(tween(850), RepeatMode.Reverse), label = "alpha")
    Canvas(Modifier.size(size)) { drawCircle(Mono.Accent, alpha = alpha.value) }
}

/** A small turning ring. */
@Composable
fun Spinner(size: Dp = 13.dp, color: Color = Mono.Accent)
{
    val turning = rememberInfiniteTransition(label = "spinner")
    val turn = turning.animateFloat(0f, 360f, infiniteRepeatable(tween(1_000, easing = LinearEasing)), label = "turn")
    Canvas(Modifier.size(size)) {
        val line = this.size.width / 6
        val inset = Offset(line / 2, line / 2)
        val ring = Size(this.size.width - line, this.size.height - line)
        drawArc(Mono.FillStrong, 0f, 360f, false, inset, ring, style = Stroke(line))
        drawArc(color, turn.value - 90f, 108f, false, inset, ring, style = Stroke(line, cap = StrokeCap.Round))
    }
}

@Composable
fun PrimaryButton(
    title: String,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
)
{
    Box(
        modifier
            .fillMaxWidth()
            .tap(enabled = enabled && !busy, onClick = onClick)
            .clip(Mono.FieldShape)
            .background(if (enabled && !busy) Mono.Primary else Mono.FillStrong)
            .heightIn(min = 50.dp)
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .semantics { contentDescription = title },
        contentAlignment = Alignment.Center,
    ) {
        if (busy) {
            Spinner(18.dp, Mono.TextMuted)
        } else {
            Text(
                title,
                Modifier.clearAndSetSemantics {},
                color = if (enabled) Mono.OnPrimary else Mono.TextMuted,
                style = Type.Subheadline.semibold,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** One choice in a card. The main one is the one that lets the agent go on. */
@Composable
fun CardButton(
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    detail: String? = null,
    main: Boolean = false,
    enabled: Boolean = true,
)
{
    Column(
        modifier
            .tap(enabled = enabled, onClick = onClick)
            .clip(Mono.FieldShape)
            .background(if (main) Mono.Primary else Mono.SurfaceRaised)
            .heightIn(min = 48.dp)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
    ) {
        Text(title, color = if (main) Mono.OnPrimary else Mono.Text, style = Type.Headline, textAlign = TextAlign.Center)
        if (detail != null) {
            Text(detail, color = if (main) Mono.OnPrimary else Mono.TextMuted, style = Type.Footnote,
                textAlign = TextAlign.Center)
        }
    }
}

/** Buttons side by side while every one fits on one line, else one below another. */
@Composable
fun ChoiceLayout(modifier: Modifier = Modifier, spacing: Dp = 8.dp, content: @Composable () -> Unit)
{
    Layout(content, modifier) { choices, constraints ->
        val gap = spacing.roundToPx()
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else 320.dp.roundToPx()
        val widths = choiceWidths(choices.map { it.maxIntrinsicWidth(Constraints.Infinity) }, width, gap)
        if (widths != null) {
            val height = choices.zip(widths) { choice, own -> choice.minIntrinsicHeight(own) }.maxOrNull() ?: 0
            val placed = choices.zip(widths) { choice, own ->
                choice.measure(Constraints(own, own, height, Constraints.Infinity))
            }
            layout(width, placed.maxOfOrNull { it.height } ?: 0) {
                var x = 0
                for (choice in placed) {
                    choice.placeRelative(x, 0)
                    x += choice.width + gap
                }
            }
        } else {
            val placed = choices.map { it.measure(Constraints.fixedWidth(width)) }
            layout(width, placed.sumOf { it.height } + gap * (placed.size - 1).coerceAtLeast(0)) {
                var y = 0
                for (choice in placed) {
                    choice.placeRelative(0, y)
                    y += choice.height + gap
                }
            }
        }
    }
}

/** Equal widths when those hold every choice, else its own width and a share of what is left. Null: they don't fit. */
internal fun choiceWidths(ideal: List<Int>, width: Int, gap: Int): List<Int>?
{
    if (ideal.isEmpty()) {
        return ideal
    }
    val room = width - gap * (ideal.size - 1)
    val share = room / ideal.size
    if (ideal.all { it <= share }) {
        return ideal.map { share }
    }
    val spare = room - ideal.sum()
    return if (spare < 0) null else ideal.map { it + spare / ideal.size }
}

/** The first of [content] that has room on one line, else the last. */
@Composable
fun FirstThatFits(modifier: Modifier = Modifier, content: @Composable () -> Unit)
{
    Layout(content, modifier) { options, constraints ->
        val fits = options.firstOrNull { it.maxIntrinsicWidth(Constraints.Infinity) <= constraints.maxWidth }
        val placed = (fits ?: options.last()).measure(constraints.copy(minWidth = 0, minHeight = 0))
        layout(placed.width, placed.height) { placed.placeRelative(0, 0) }
    }
}

@Composable
fun RoundIcon(@DrawableRes id: Int, main: Boolean = false, size: Dp = 46.dp, modifier: Modifier = Modifier)
{
    Box(
        modifier.size(size).background(if (main) Mono.Primary else Mono.SurfaceRaised, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        MonoIcon(id, size * 0.48f, tint = if (main) Mono.OnPrimary else Mono.Text)
    }
}

/** An icon alone, with room for a finger around it. */
@Composable
fun IconTap(
    @DrawableRes id: Int,
    name: String,
    tag: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = 24.dp,
    tint: Color = Mono.Text,
    enabled: Boolean = true,
)
{
    Box(
        modifier.size(48.dp).testTag(tag).tap(enabled = enabled, onClick = onClick).semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) {
        MonoIcon(id, size, tint = tint)
    }
}

@Composable
fun CloseButton(onClick: () -> Unit, enabled: Boolean = true)
{
    Box(
        Modifier.size(48.dp).testTag("close").tap(enabled = enabled, onClick = onClick)
            .semantics { contentDescription = "Close" },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(36.dp).background(Mono.SurfaceRaised, CircleShape), contentAlignment = Alignment.Center) {
            MonoIcon(R.drawable.ic_close, 18.dp)
        }
    }
}

@Composable
fun PageTitle(text: String, trailing: @Composable RowScope.() -> Unit = {})
{
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 20.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text, Modifier.weight(1f).semantics { heading() }, style = Type.LargeTitle)
        trailing()
    }
}

@Composable
fun SectionTitle(text: String)
{
    Text(
        text,
        Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 8.dp).semantics { heading() },
        color = Mono.TextMuted,
        style = Type.Subheadline.semibold,
    )
}

/** The bar of a page: back, its name, and what the page itself puts on the right. */
@Composable
fun PageBar(
    title: String,
    onBack: () -> Unit,
    subtitle: String = "",
    running: Boolean = false,
    trailing: @Composable RowScope.() -> Unit = {},
)
{
    val counts = LocalBackCounts.current
    Row(
        Modifier.fillMaxWidth().background(Mono.Background).statusBarsPadding().heightIn(min = 56.dp)
            .padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        IconTap(R.drawable.ic_back, "Back", "back", {
            if (counts()) {
                onBack()
            }
        }, size = 26.dp)
        if (title.isEmpty()) {
            Spacer(Modifier.weight(1f))
        } else {
            Column(
                Modifier.weight(1f).semantics(mergeDescendants = true) {
                    heading()
                    if (running) {
                        stateDescription = "Working"
                    }
                },
            ) {
                Text(title, style = Type.Headline, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (subtitle.isNotEmpty()) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (running) {
                            RunningDot(7.dp)
                        }
                        Text(subtitle, color = Mono.TextMuted, style = Type.Footnote, maxLines = 1,
                            overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        trailing()
    }
}

/** What a list says when there is nothing in it. */
@Composable
fun Nothing(title: String, detail: String, modifier: Modifier = Modifier)
{
    Column(
        modifier.fillMaxWidth().padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(title, style = Type.Title3, textAlign = TextAlign.Center)
        Text(detail, color = Mono.TextMuted, style = Type.Subheadline, textAlign = TextAlign.Center)
    }
}

/** In place of a list: why it isn't there, or that there is nothing in it. */
@Composable
fun PageNote(text: String, again: (() -> Unit)? = null)
{
    Column(
        Modifier.fillMaxWidth().padding(start = 40.dp, end = 40.dp, top = 48.dp, bottom = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(text, color = Mono.TextMuted, style = Type.Subheadline, textAlign = TextAlign.Center)
        if (again != null) {
            TextTap("Try again", again)
        }
    }
}

/** In place of a list that is on its way. */
@Composable
fun PageSpinner()
{
    Box(
        Modifier.fillMaxWidth().padding(top = 60.dp).semantics { contentDescription = "Loading" },
        contentAlignment = Alignment.Center,
    ) {
        Spinner(22.dp, Mono.TextMuted)
    }
}

/** Small text in the caption style that wraps, for reasons and hints. */
@Composable
fun Hint(text: String, modifier: Modifier = Modifier, color: Color = Mono.TextMuted, style: TextStyle = Type.Footnote)
{
    Text(text, modifier, color = color, style = style)
}

@Composable
fun Hint(text: AnnotatedString, modifier: Modifier = Modifier, color: Color = Mono.TextMuted, style: TextStyle = Type.Footnote)
{
    Text(text, modifier, color = color, style = style)
}

/** A field's or card's background with its corners, clipped so nothing inside pokes out. */
fun Modifier.panel(shape: Shape, color: Color = Mono.Surface): Modifier = clip(shape).background(color)

/** Pull down to read everything again, and then [then] what only this page shows. The ring stays while a machine is still being reached, at most five seconds. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Refreshable(model: PhoneModel, modifier: Modifier = Modifier, then: () -> Unit = {}, content: @Composable () -> Unit)
{
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val pull = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            scope.launch {
                refreshing = true
                try {
                    val began = TimeSource.Monotonic.markNow()
                    model.refresh()
                    do {
                        delay(100.milliseconds)
                    } while (connecting(model) && began.elapsedNow() < 5.seconds)
                    then()
                } finally {
                    refreshing = false
                }
            }
        },
        modifier = modifier,
        state = pull,
        indicator = {
            PullToRefreshDefaults.Indicator(pull, refreshing, Modifier.align(Alignment.TopCenter),
                containerColor = Mono.SurfaceRaised, color = Mono.Text)
        },
    ) {
        content()
    }
}

private fun connecting(model: PhoneModel): Boolean = when (model.screen.value) {
    Screen.Chats, Screen.Projects, is Screen.Sessions -> model.feed.value.machines.any { it.link == Link.Connecting }
    else -> model.link.value == Link.Connecting
}

fun String?.nonBlank(): String? = this?.takeIf { it.isNotBlank() }

/** A yes or no question over everything. Tapping beside it means no. */
@Composable
fun AskDialog(title: String, text: String, yes: String, no: String, danger: Boolean = false, answer: (Boolean) -> Unit)
{
    AlertDialog(
        onDismissRequest = { answer(false) },
        title = { Text(title) },
        text = { Text(text, color = Mono.TextMuted) },
        confirmButton = {
            TextButton({ answer(true) }) { Text(yes, color = if (danger) Mono.Error else Mono.Text) }
        },
        dismissButton = {
            TextButton({ answer(false) }) { Text(no, color = Mono.TextMuted) }
        },
        containerColor = Mono.SurfaceRaised,
        shape = Mono.CardShape,
    )
}
