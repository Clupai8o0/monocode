package com.clupai.monocode.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.CourseOutline
import com.clupai.monocode.core.learn.DeckLink
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.learn.StepOutline
import com.clupai.monocode.model.PhoneModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecallScreen(model: PhoneModel)
{
    val state by model.recall.collectAsState()
    val pairingBusy by model.pairingBusy.collectAsState()
    val queue = state.queue
    val item = queue?.items?.firstOrNull()
    var coursesOpen by rememberSaveable { mutableStateOf(false) }
    var shown by key(item) { rememberSaveable { mutableIntStateOf(0) } }
    val uriHandler = LocalUriHandler.current
    val openLink: (String) -> Unit = { url ->
        try {
            uriHandler.openUri(Uri.parse(url).normalizeScheme().toString())
        } catch (_: Exception) {
            model.showNotice("No app can open this link.")
        }
    }

    BackHandler(enabled = coursesOpen) { coursesOpen = false }

    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 4.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(
                onClick = {
                    if (coursesOpen) {
                        coursesOpen = false
                    } else {
                        model.back()
                    }
                },
                modifier = Modifier.semantics { contentDescription = "Back" },
            ) {
                Text("←", color = Mono.Text, fontSize = 20.sp)
            }
            Text(if (coursesOpen) "Courses" else "Recall", Modifier.weight(1f).padding(start = 4.dp),
                style = MaterialTheme.typography.titleMedium, color = Mono.Text)
            if (!coursesOpen) {
                TextButton(onClick = { coursesOpen = true }, modifier = Modifier.testTag("recall-courses")) {
                    Text("Courses")
                }
            }
            if (!coursesOpen && queue != null) {
                val fresh = queue.items.count { it.isNew }
                val due = queue.items.size - fresh
                Text(
                    if (fresh == 0) "$due due" else "$due due · $fresh new",
                    modifier = Modifier.testTag("recall-count"),
                    color = Mono.TextMuted,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
        if (coursesOpen) {
            Courses(state.courses, openLink)
            return@Column
        }
        if (state.offline) {
            val noun = if (state.pending == 1) "answer" else "answers"
            Text(
                "Offline. ${state.pending} $noun will sync later.",
                modifier = Modifier.fillMaxWidth().testTag("recall-offline")
                    .background(Mono.NeedsYou.copy(alpha = 0.08f)).padding(horizontal = 20.dp, vertical = 8.dp),
                color = Mono.NeedsYou,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        PullToRefreshBox(
            isRefreshing = state.refreshing,
            onRefresh = model::refresh,
            modifier = Modifier.fillMaxSize().testTag("recall-content"),
        ) {
            if (item != null) {
                key(item) {
                    RecallCard(item, shown, onShow = { shown++ }, openLink = openLink, enabled = !pairingBusy) { result ->
                        model.answerRecall(item, result)
                    }
                }
            } else {
                Column(
                    modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    if (queue == null) {
                        if (!state.refreshing) {
                            Text("No courses on this phone yet", style = MaterialTheme.typography.titleLarge, color = Mono.Text)
                            Text("Sync a course from your laptop, then pull to refresh.",
                                Modifier.padding(top = 8.dp), color = Mono.TextMuted)
                        }
                    } else {
                        Text("All done for today", style = MaterialTheme.typography.headlineSmall, color = Mono.Text)
                        val next = queue.nextDue?.let {
                            val format = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
                            format.format(Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault()))
                        }
                        Text(
                            next?.let { "Next card due $it" } ?: "No more reviews scheduled",
                            modifier = Modifier.padding(top = 8.dp),
                            color = Mono.TextMuted,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LinkRow(link: DeckLink, openLink: (String) -> Unit, modifier: Modifier = Modifier)
{
    val title = remember(link) { link.title }
    Row(
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("recall-link")
            .clickable(role = Role.Button) { openLink(link.url) }
            .semantics { contentDescription = "Open $title" },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(title, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyMedium, color = Mono.Accent)
        Text("↗", Modifier.clearAndSetSemantics {}, color = Mono.Accent)
    }
}

@Composable
private fun Courses(courses: List<CourseOutline>, openLink: (String) -> Unit)
{
    if (courses.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text("No courses on this phone yet", style = MaterialTheme.typography.titleLarge, color = Mono.Text)
        }
        return
    }
    var expanded by remember(courses.map { it.slug }) {
        mutableStateOf(setOfNotNull(courses.singleOrNull()?.slug))
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp)) {
        for (course in courses) {
            val open = course.slug in expanded
            item {
                Column(
                    Modifier.fillMaxWidth().testTag("recall-course-${course.slug}")
                        .clickable(onClickLabel = if (open) "Close" else "Open", role = Role.Button) {
                            expanded = if (open) expanded - course.slug else expanded + course.slug
                        }
                        .padding(vertical = 12.dp),
                ) {
                    Text(course.title, style = MaterialTheme.typography.titleLarge, color = Mono.Text)
                    Text("${course.done} of ${course.total} steps done", Modifier.padding(top = 4.dp),
                        style = MaterialTheme.typography.bodySmall, color = Mono.TextMuted)
                }
            }
            if (!open) {
                continue
            }
            items(course.links) { link -> LinkRow(link, openLink) }
            for (unit in course.units) {
                item {
                    Text(unit.title, Modifier.padding(top = 20.dp, bottom = 4.dp),
                        style = MaterialTheme.typography.labelMedium, color = Mono.TextMuted)
                }
                items(unit.steps) { step -> CourseStep(course.slug, step, openLink) }
            }
        }
    }
}

@Composable
private fun CourseStep(slug: String, step: StepOutline, openLink: (String) -> Unit)
{
    val (symbol, color) = when {
        step.done -> "✓" to Mono.TextMuted
        step.current -> "→" to Mono.Accent
        else -> "○" to Mono.Text
    }
    val spoken = when {
        step.done -> "Done"
        step.current -> "Current step"
        else -> "Not started"
    }
    Column(Modifier.fillMaxWidth().testTag("recall-step-$slug-${step.id}")) {
        Row(Modifier.padding(vertical = 8.dp).semantics(mergeDescendants = true) { stateDescription = spoken }) {
            Text(symbol, Modifier.width(24.dp).clearAndSetSemantics {}, style = MaterialTheme.typography.bodyLarge,
                color = color)
            Text(step.title, style = MaterialTheme.typography.bodyLarge, color = color)
        }
        for (link in step.links) {
            LinkRow(link, openLink, Modifier.padding(start = 24.dp))
        }
    }
}

@Composable
private fun RecallCard(
    item: ReviewItem,
    shown: Int,
    onShow: () -> Unit,
    openLink: (String) -> Unit,
    enabled: Boolean,
    answer: (CardResult) -> Unit,
)
{
    val card = item.card
    val kind = when (card.kind) {
        "pattern" -> "Which pattern?"
        "plan" -> "Plan it"
        "trace" -> "Trace it"
        "cost" -> "How fast?"
        "watch" -> "Watch it"
        else -> card.kind
    }
    val lines = remember(card) {
        if (card.kind == "watch") card.answer.trimEnd('\r', '\n').lines() else listOf(card.answer)
    }
    val complete = shown >= lines.size
    val latest = remember { BringIntoViewRequester() }
    LaunchedEffect(shown) {
        if (shown > 0) {
            latest.bringIntoView()
        }
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
        Column(
            modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(vertical = 24.dp).testTag("recall-card"),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    kind,
                    modifier = Modifier.background(Mono.Accent.copy(alpha = 0.10f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    style = MaterialTheme.typography.labelMedium,
                    color = Mono.Accent,
                )
                Text(item.stepTitle, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall, color = Mono.TextMuted)
            }
            item.exerciseTitle?.let {
                Text("From your laptop · $it", Modifier.padding(top = 12.dp).testTag("recall-exercise"),
                    style = MaterialTheme.typography.bodySmall, color = Mono.NeedsYou)
            }
            Text(card.prompt, Modifier.padding(top = 20.dp).testTag("recall-prompt"),
                style = MaterialTheme.typography.headlineSmall, color = Mono.Text)
            card.example?.takeIf { it.isNotBlank() }?.let {
                Text(
                    it,
                    modifier = Modifier.padding(top = 16.dp).fillMaxWidth()
                        .background(Mono.Surface, RoundedCornerShape(12.dp)).padding(16.dp),
                    fontFamily = FontFamily.Monospace,
                    fontSize = 15.sp,
                    lineHeight = 22.sp,
                    color = Mono.Text,
                )
            }
            if (shown > 0) {
                Text("Answer", Modifier.padding(top = 32.dp, bottom = 8.dp),
                    style = MaterialTheme.typography.labelLarge, color = Mono.Accent)
                Text(
                    lines.take(shown).joinToString("\n"),
                    modifier = Modifier.testTag("recall-answer").bringIntoViewRequester(latest),
                    style = MaterialTheme.typography.titleLarge,
                    color = Mono.Text,
                )
                if (complete) {
                    card.why?.takeIf { it.isNotBlank() }?.let {
                        Text(it, Modifier.padding(top = 12.dp).testTag("recall-why"), color = Mono.TextMuted)
                    }
                    if (item.links.isNotEmpty()) {
                        Text("Links for this step", Modifier.padding(top = 20.dp).testTag("recall-links"),
                            style = MaterialTheme.typography.labelMedium, color = Mono.TextMuted)
                        for (link in item.links) {
                            LinkRow(link, openLink)
                        }
                    }
                }
            }
        }

        Row(Modifier.fillMaxWidth().padding(vertical = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            val button = Modifier.weight(1f).heightIn(min = 56.dp)
            val shape = RoundedCornerShape(14.dp)
            if (!complete) {
                Button(
                    onClick = onShow,
                    modifier = button.testTag(if (shown == 0) "recall-show" else "recall-next"),
                    shape = shape,
                ) {
                    Text(if (shown == 0) "Show answer" else "Next")
                }
            } else {
                FilledTonalButton(
                    onClick = { answer(CardResult.Missed) },
                    enabled = enabled,
                    modifier = button.testTag("recall-missed"),
                    shape = shape,
                    colors = ButtonDefaults.filledTonalButtonColors(containerColor = Mono.SurfaceRaised, contentColor = Mono.Text),
                ) {
                    Text("Missed")
                }
                Button(
                    onClick = { answer(CardResult.Had) },
                    enabled = enabled,
                    modifier = button.testTag("recall-had"),
                    shape = shape,
                ) {
                    Text("Had it")
                }
            }
        }
    }
}
