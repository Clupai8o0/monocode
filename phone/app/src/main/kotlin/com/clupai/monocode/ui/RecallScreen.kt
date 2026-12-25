package com.clupai.monocode.ui

import android.net.Uri
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.CourseOutline
import com.clupai.monocode.core.learn.DeckLink
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.learn.ReviewQueue
import com.clupai.monocode.core.learn.StepOutline
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.ui.Type.medium
import com.clupai.monocode.ui.Type.mono
import com.clupai.monocode.ui.Type.semibold
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** "12 due · 3 new" */
internal fun recallCount(total: Int, fresh: Int): String =
    if (fresh == 0) "$total due" else "${total - fresh} due · $fresh new"

/** A "watch" card shows its answer one line at a time. */
internal fun answerLines(kind: String, answer: String): List<String> =
    if (kind == "watch") answer.trimEnd('\r', '\n').lines() else listOf(answer)

@Composable
fun RecallScreen(ui: PhoneUi)
{
    val model = ui.model
    val state by model.recall.collectAsState()
    val busy by model.pairingBusy.collectAsState()
    val haptics = LocalHapticFeedback.current
    val openLink = linkOpener(model)
    Column(Modifier.fillMaxSize().background(Mono.Background).navigationBarsPadding()) {
        PageBar(
            "Learn",
            ui::back,
            subtitle = state.queue?.items?.let { items -> recallCount(items.size, items.count { it.isNew }) }.orEmpty(),
        ) {
            TextTap("Courses", ui::openCourses, Modifier.testTag("recall-courses"), Mono.Text)
        }
        if (state.offline) {
            val noun = if (state.pending == 1) "answer" else "answers"
            Hint(
                "Offline. ${state.pending} $noun will sync later.",
                Modifier.fillMaxWidth().testTag("recall-offline").background(Mono.NeedsYou.copy(alpha = 0.08f))
                    .padding(horizontal = 20.dp, vertical = 8.dp),
                Mono.NeedsYou,
                Type.Caption,
            )
        }
        RecallRefresh(model, state.refreshing, Modifier.weight(1f).testTag("recall-content")) {
            Crossfade(state.queue?.items?.firstOrNull(), animationSpec = tween(150), label = "card") { item ->
                if (item == null) {
                    RecallEmpty(state.queue, state.refreshing)
                } else {
                    RecallCard(item, openLink, enabled = !busy) { result ->
                        if (!model.pairingBusy.value && model.recall.value.queue?.items?.firstOrNull() == item) {
                            haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                            model.answerRecall(item, result)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RecallRefresh(model: PhoneModel, refreshing: Boolean, modifier: Modifier, content: @Composable () -> Unit)
{
    val pull = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = model::refresh,
        modifier = modifier.fillMaxSize(),
        state = pull,
        indicator = {
            PullToRefreshDefaults.Indicator(pull, refreshing, Modifier.align(Alignment.TopCenter),
                containerColor = Mono.SurfaceRaised, color = Mono.Text)
        },
    ) {
        content()
    }
}

/** Opens a course link in the browser, or says why not. */
@Composable
private fun linkOpener(model: PhoneModel): (String) -> Unit
{
    val handler = LocalUriHandler.current
    return { url ->
        try {
            handler.openUri(Uri.parse(url).normalizeScheme().toString())
        } catch (_: Exception) {
            model.showNotice("No app can open this link.")
        }
    }
}

@Composable
private fun RecallEmpty(queue: ReviewQueue?, refreshing: Boolean)
{
    BoxWithConstraints(Modifier.fillMaxSize()) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        ) {
            if (queue != null) {
                val format = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
                val next = queue.nextDue?.let { format.format(Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault())) }
                Text("All done for today", style = Type.Title2.semibold, textAlign = TextAlign.Center)
                Text(next?.let { "Next card due $it" } ?: "No more reviews scheduled", color = Mono.TextMuted,
                    style = Type.Subheadline, textAlign = TextAlign.Center)
            } else if (!refreshing) {
                Text("No courses on this phone yet", style = Type.Title2.semibold, textAlign = TextAlign.Center)
                Text("Sync a course from your laptop, then pull to refresh.", color = Mono.TextMuted, style = Type.Subheadline,
                    textAlign = TextAlign.Center)
            }
        }
    }
}

private fun kindName(kind: String): String = when (kind) {
    "pattern" -> "Which pattern?"
    "plan" -> "Plan it"
    "trace" -> "Trace it"
    "cost" -> "How fast?"
    "watch" -> "Watch it"
    else -> kind
}

@Composable
private fun RecallCard(item: ReviewItem, openLink: (String) -> Unit, enabled: Boolean, mark: (CardResult) -> Unit)
{
    val card = item.card
    var shown by rememberSaveable { mutableIntStateOf(0) }
    val lines = remember(card) { answerLines(card.kind, card.answer) }
    val latest = remember { BringIntoViewRequester() }
    LaunchedEffect(shown) {
        if (shown > 0) {
            latest.bringIntoView()
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 24.dp)
                .testTag("recall-card"),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    kindName(card.kind),
                    Modifier.background(Mono.Fill, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 6.dp),
                    color = Mono.TextMuted,
                    style = Type.Caption.medium,
                )
                Text(item.stepTitle, color = Mono.TextMuted, style = Type.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            item.exerciseTitle?.let {
                Hint("From your laptop · $it", Modifier.padding(top = 12.dp).testTag("recall-exercise"), Mono.NeedsYou,
                    Type.Caption)
            }
            Text(card.prompt, Modifier.padding(top = 20.dp).testTag("recall-prompt"), style = Type.LargeTitle.semibold)
            card.example.nonBlank()?.let {
                Text(
                    it,
                    Modifier.padding(top = 16.dp).fillMaxWidth().background(Mono.Surface, Mono.RowShape).padding(16.dp),
                    style = Type.Subheadline.mono,
                )
            }
            if (shown > 0) {
                Text("Answer", Modifier.padding(top = 32.dp, bottom = 8.dp), color = Mono.TextMuted, style = Type.Subheadline.medium)
                Text(lines.take(shown).joinToString("\n"),
                    Modifier.testTag("recall-answer").bringIntoViewRequester(latest), style = Type.Title2)
            }
            if (shown >= lines.size) {
                card.why.nonBlank()?.let {
                    Hint(it, Modifier.padding(top = 12.dp).testTag("recall-why"), style = Type.Subheadline)
                }
                if (item.links.isNotEmpty()) {
                    Text("Links for this step", Modifier.padding(top = 20.dp).testTag("recall-links"), color = Mono.TextMuted,
                        style = Type.Caption.medium)
                    for (link in item.links) {
                        LinkRow(link, openLink)
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(vertical = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            val half = Modifier.weight(1f)
            if (shown < lines.size) {
                RecallButton(if (shown == 0) "Show answer" else "Next", half.testTag(if (shown == 0) "recall-show" else "recall-next")) {
                    shown++
                }
            } else {
                RecallButton("Missed", half.testTag("recall-missed"), main = false, enabled = enabled) { mark(CardResult.Missed) }
                RecallButton("Had it", half.testTag("recall-had"), enabled = enabled) { mark(CardResult.Had) }
            }
        }
    }
}

@Composable
private fun RecallButton(
    title: String,
    modifier: Modifier,
    main: Boolean = true,
    enabled: Boolean = true,
    onClick: () -> Unit,
)
{
    val filled = main && enabled
    Box(
        modifier.tap(enabled = enabled, onClick = onClick)
            .background(if (filled) Mono.Primary else Mono.FillStrong, RoundedCornerShape(14.dp))
            .heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        val color = when {
            !enabled -> Mono.TextMuted
            main -> Mono.OnPrimary
            else -> Mono.Text
        }
        Text(title, color = color, style = Type.Subheadline.semibold, textAlign = TextAlign.Center)
    }
}

@Composable
private fun LinkRow(link: DeckLink, openLink: (String) -> Unit, modifier: Modifier = Modifier)
{
    val title = remember(link) { link.title }
    Row(
        modifier.fillMaxWidth().testTag("recall-link").tap(label = "Open in the browser") { openLink(link.url) }
            .heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(title, Modifier.weight(1f, fill = false), color = Mono.Link, style = Type.Subheadline, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
        Text("↗", Modifier.clearAndSetSemantics {}, color = Mono.Link, style = Type.Subheadline)
    }
}

@Composable
fun CoursesScreen(ui: PhoneUi)
{
    val state by ui.model.recall.collectAsState()
    val openLink = linkOpener(ui.model)
    Column(Modifier.fillMaxSize().background(Mono.Background).navigationBarsPadding()) {
        PageBar("Courses", ui::back)
        RecallRefresh(ui.model, state.refreshing, Modifier.weight(1f)) {
            if (state.courses.isEmpty()) {
                RecallEmpty(null, state.refreshing)
            } else {
                CourseList(state.courses, openLink)
            }
        }
    }
}

@Composable
private fun CourseList(courses: List<CourseOutline>, openLink: (String) -> Unit)
{
    var expanded by rememberSaveable(
        courses.map { it.slug },
        // Not a listSaver: it keeps nothing for an empty list, so a course closed on purpose would open again.
        stateSaver = Saver<Set<String>, ArrayList<String>>(save = { ArrayList(it) }, restore = { it.toSet() }),
    ) { mutableStateOf(setOfNotNull(courses.singleOrNull()?.slug)) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp)) {
        for (course in courses) {
            val open = course.slug in expanded
            item {
                Column(
                    Modifier.fillMaxWidth().testTag("recall-course-${course.slug}")
                        .tap(label = if (open) "Close" else "Open") {
                            expanded = if (open) expanded - course.slug else expanded + course.slug
                        }
                        .semantics { stateDescription = if (open) "Open" else "Closed" }
                        .padding(vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(course.title, style = Type.Title2.semibold)
                    Hint("${course.done} of ${course.total} steps done", style = Type.Caption)
                }
            }
            if (!open) {
                continue
            }
            items(course.links) { LinkRow(it, openLink) }
            for (unit in course.units) {
                item {
                    Text(unit.title, Modifier.padding(top = 20.dp, bottom = 4.dp), color = Mono.TextMuted,
                        style = Type.Caption.medium)
                }
                items(unit.steps) { CourseStep(course.slug, it, openLink) }
            }
        }
    }
}

@Composable
private fun CourseStep(slug: String, step: StepOutline, openLink: (String) -> Unit)
{
    val (symbol: String, color: Color, spoken: String) = when {
        step.done -> Triple("✓", Mono.TextMuted, "Done")
        step.current -> Triple("→", Mono.Accent, "Current step")
        else -> Triple("○", Mono.Text, "Not started")
    }
    Column(Modifier.fillMaxWidth().testTag("recall-step-$slug-${step.id}")) {
        Row(Modifier.padding(vertical = 8.dp).semantics(mergeDescendants = true) { stateDescription = spoken }) {
            Text(symbol, Modifier.width(24.dp).clearAndSetSemantics {}, color = color)
            Text(step.title, color = color)
        }
        for (link in step.links) {
            LinkRow(link, openLink, Modifier.padding(start = 24.dp))
        }
    }
}
