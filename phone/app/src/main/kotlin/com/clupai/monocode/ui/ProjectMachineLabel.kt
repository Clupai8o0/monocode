package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.ProjectMachine
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val machineTime = DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)

internal fun ProjectMachine.offlineMessage(zone: ZoneId = ZoneId.systemDefault()): String?
{
    if (online) {
        return null
    }
    if (lastSeenAt <= 0) {
        return "$name offline"
    }
    val time = machineTime.format(Instant.ofEpochMilli(lastSeenAt).atZone(zone))
    return "$name offline since $time"
}

internal fun HostProject.machineLabel(hostName: String): String =
    machine?.offlineMessage() ?: machine?.name ?: hostName

@Composable
internal fun OfflineMachineBanner(model: PhoneModel, projectId: String)
{
    val projects by model.projects.collectAsState()
    val message = projects?.firstOrNull { it.id == projectId }?.machine?.offlineMessage() ?: return
    Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = Mono.TextMuted,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .semantics { liveRegion = LiveRegionMode.Polite }
            .fillMaxWidth()
            .background(Mono.Surface)
            .padding(horizontal = 16.dp, vertical = 6.dp),
    )
}
