package com.clupai.monocode.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.PhoneModel
import kotlinx.coroutines.delay

@Composable
fun SessionsScreen(model: PhoneModel, project: HostProject)
{
    val sessions by model.sessions.collectAsState()
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }

    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Mono.Background),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Mono.Background)
                .statusBarsPadding()
                .heightIn(min = 56.dp)
                .padding(start = 4.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clickable(role = Role.Button) { model.back() },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "←",
                    color = Mono.Text,
                    fontSize = 20.sp,
                )
            }

            Text(
                text = project.name.ifBlank { project.cwd },
                style = MaterialTheme.typography.titleMedium,
                color = Mono.Text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 4.dp),
            )

            Box(
                modifier = Modifier
                    .size(48.dp)
                    .testTag("new-session")
                    .clickable(role = Role.Button) { model.openNewSession() },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "New",
                    color = Mono.Accent,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        OfflineMachineBanner(model, project.id)

        val currentSessions = sessions
        when {
            currentSessions == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding(),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(24.dp),
                        strokeWidth = 2.dp,
                        color = Mono.Accent,
                    )
                }
            }

            currentSessions.isEmpty() -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding()
                        .padding(horizontal = 24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = "No sessions yet.",
                            color = Mono.TextMuted,
                            fontSize = 15.sp,
                            lineHeight = 22.sp,
                        )
                        Text(
                            text = "Start one",
                            color = Mono.Accent,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier
                                .clickable(role = Role.Button) { model.openNewSession() }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }

            else -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding(),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                    contentPadding = PaddingValues(vertical = 4.dp),
                ) {
                    items(items = currentSessions, key = { it.id }) { summary ->
                        SessionRow(
                            summary = summary,
                            nowMs = nowMs,
                            onClick = { model.openSession(summary) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SessionRow(
    summary: SessionSummary,
    nowMs: Long,
    onClick: () -> Unit,
)
{
    val metaLine = remember(summary.harness, summary.model, summary.branch, summary.updatedAt, nowMs) {
        listOfNotNull(
            summary.harness.takeIf { it.isNotBlank() },
            summary.model?.takeIf { it.isNotBlank() },
            summary.branch?.takeIf { it.isNotBlank() },
            formatRelativeTime(summary.updatedAt, nowMs),
        ).joinToString(" · ")
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 68.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = summary.title.ifBlank { "Untitled session" },
                    color = Mono.Text,
                    fontSize = 15.sp,
                    lineHeight = 22.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (summary.pinned) {
                    Text(
                        text = "pinned",
                        style = MaterialTheme.typography.labelSmall,
                        color = Mono.TextFaint,
                    )
                }
            }

            if (metaLine.isNotEmpty()) {
                Text(
                    text = metaLine,
                    style = MaterialTheme.typography.bodySmall,
                    color = Mono.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        SessionStatusIndicator(summary = summary)
    }
}

@Composable
private fun SessionStatusIndicator(summary: SessionSummary)
{
    when {
        summary.needsInput -> {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(Mono.NeedsYou.copy(alpha = 0.16f))
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    text = "Needs you",
                    style = MaterialTheme.typography.labelSmall,
                    color = Mono.NeedsYou,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        summary.status == "running" -> {
            PulsingDot(color = Mono.Running, size = 8.dp)
        }

        summary.status == "interrupted" -> {
            Text(
                text = "Stopped",
                style = MaterialTheme.typography.labelSmall,
                color = Mono.TextMuted,
            )
        }
    }
}

@Composable
internal fun PulsingDot(color: Color = Mono.Running, size: Dp = 8.dp)
{
    val transition = rememberInfiniteTransition(label = "pulse")
    val alpha by transition.animateFloat(
        initialValue = 0.35f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 850),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "pulseAlpha",
    )
    Canvas(modifier = Modifier.size(size)) {
        drawCircle(color = color.copy(alpha = alpha))
    }
}

internal fun formatRelativeTime(epochMs: Long, nowMs: Long = System.currentTimeMillis()): String?
{
    if (epochMs <= 0L) {
        return null
    }
    val diff = (nowMs - epochMs).coerceAtLeast(0L)
    return when {
        diff < 60_000L -> "now"
        diff < 3_600_000L -> "${diff / 60_000L}m"
        diff < 86_400_000L -> "${diff / 3_600_000L}h"
        else -> "${diff / 86_400_000L}d"
    }
}
