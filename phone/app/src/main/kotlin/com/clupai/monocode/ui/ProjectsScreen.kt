package com.clupai.monocode.ui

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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.machineLabel

@Composable
fun ProjectsScreen(model: PhoneModel)
{
    val host by model.host.collectAsState()
    val link by model.link.collectAsState()
    val projects by model.projects.collectAsState()
    val machines by model.machines.collectAsState()
    var menuExpanded by remember { mutableStateOf(false) }

    val hostTitle = host?.name?.takeIf { it.isNotBlank() } ?: "MonoCode"
    val linkDotColor = when (link) {
        Link.Online -> Mono.Accent
        Link.Connecting -> Mono.TextFaint
        is Link.Offline -> Mono.NeedsYou
        Link.Unauthorized -> Mono.Error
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
                .padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Canvas(modifier = Modifier.size(8.dp)) {
                    drawCircle(color = linkDotColor)
                }
                Text(
                    text = hostTitle,
                    style = MaterialTheme.typography.titleMedium,
                    color = Mono.Text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Box(
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("recall")
                    .clickable(role = Role.Button) { model.openRecall() }
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("Recall", color = Mono.Accent, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }

            Box {
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clickable(role = Role.Button) { menuExpanded = true },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "⋯",
                        color = Mono.TextMuted,
                        fontSize = 20.sp,
                    )
                }

                DropdownMenu(
                    expanded = menuExpanded,
                    onDismissRequest = { menuExpanded = false },
                    containerColor = Mono.SurfaceRaised,
                ) {
                    for (machine in machines.filter { !it.current }) {
                        DropdownMenuItem(
                            text = { Text(text = "Open ${machine.name}", color = Mono.Text) },
                            onClick = {
                                menuExpanded = false
                                model.openMachine(machine.id)
                            },
                        )
                    }
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = "Remove this machine",
                                color = Mono.Text,
                            )
                        },
                        onClick = {
                            menuExpanded = false
                            model.unpair()
                        },
                    )
                }
            }
        }

        val currentProjects = projects
        when {
            currentProjects == null -> {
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

            currentProjects.isEmpty() -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding()
                        .padding(horizontal = 24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "No projects on this host yet.",
                        color = Mono.TextMuted,
                        fontSize = 15.sp,
                        lineHeight = 22.sp,
                    )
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
                    items(items = currentProjects, key = { it.id }) { project ->
                        ProjectRow(
                            project = project,
                            hostName = hostTitle,
                            onClick = { model.openProject(project) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ProjectRow(project: HostProject, hostName: String, onClick: () -> Unit)
{
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 66.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = project.name.ifBlank { project.cwd },
            style = MaterialTheme.typography.titleMedium,
            color = Mono.Text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Row(
            modifier = Modifier.padding(top = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = project.machineLabel(hostName),
                style = MaterialTheme.typography.labelMedium,
                color = if (project.machine?.online == false) Mono.TextMuted else Mono.Accent,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = project.cwd,
                style = MaterialTheme.typography.bodySmall,
                color = Mono.TextFaint,
                maxLines = 1,
                overflow = TextOverflow.StartEllipsis,
                modifier = Modifier.weight(1f),
            )
        }
    }
}
