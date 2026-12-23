package com.clupai.monocode.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.TextButton
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.core.HARNESS_LABELS
import com.clupai.monocode.core.HostModel
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.NewSessionPicker
import com.clupai.monocode.core.RUNTIME_MODE_LABELS
import com.clupai.monocode.core.RUNTIME_MODES
import com.clupai.monocode.core.SettingChoice
import com.clupai.monocode.model.NewSessionState
import com.clupai.monocode.model.PhoneModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewSessionSheet(model: PhoneModel, state: NewSessionState)
{
    val starting by rememberUpdatedState(state.starting)
    // No swipe-away while a start runs; the model ignores close then too.
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !starting },
    )
    // Kept in the model, so text typed survives the sheet closing.
    var firstMessage by remember(state.draftKey) { mutableStateOf(model.draft(state.draftKey)) }

    ModalBottomSheet(
        onDismissRequest = { model.closeNewSession() },
        sheetState = sheetState,
        containerColor = Mono.Surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                // The sheet is its own window, so AppRoot's setting doesn't reach it; Maestro needs the ids.
                .semantics { testTagsAsResourceId = true }
                .testTag("new-session-sheet")
                // Stops the sheet at the keyboard. The pickers scroll on their own, so a host with many models
                // can't push the message and Start under the keyboard.
                .imePadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            val catalog = state.catalog
            val pick = state.pick
            val showPickers = catalog != null && !(state.harnesses.isEmpty() && !state.loading)

            Column(
                modifier = Modifier
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Text(
                    text = "New session",
                    style = MaterialTheme.typography.titleLarge.copy(
                        color = Mono.Text,
                        fontWeight = FontWeight.SemiBold,
                    ),
                )

                when {
                    catalog == null && state.loading -> {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 32.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(22.dp),
                                strokeWidth = 2.dp,
                                color = Mono.Accent,
                            )
                            Text(
                                text = "Loading models…",
                                color = Mono.TextMuted,
                                fontSize = 15.sp,
                                modifier = Modifier.padding(start = 12.dp),
                            )
                        }
                    }

                    catalog == null && state.loadError != null -> Unit

                    state.harnesses.isEmpty() && !state.loading -> {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = "This host has no harness with models.",
                                color = Mono.TextMuted,
                                fontSize = 15.sp,
                                lineHeight = 22.sp,
                            )
                            // Why each harness came back empty, e.g. its CLI isn't installed or signed in.
                            for ((harness, why) in catalog?.errors.orEmpty()) {
                                Text(
                                    text = "${HARNESS_LABELS[harness] ?: harness}: $why",
                                    color = Mono.TextFaint,
                                    fontSize = 13.sp,
                                    lineHeight = 18.sp,
                                    maxLines = 3,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }

                    catalog != null && pick != null -> {
                        NewSessionPickers(
                            model = model,
                            catalog = catalog,
                            harnesses = state.harnesses,
                            pick = pick,
                        )
                        // A harness that failed to list its models (not installed, signed out) says why instead of
                        // just being missing.
                        val missing = catalog.errors.filterKeys { it !in state.harnesses }
                        if (missing.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                for ((harness, why) in missing) {
                                    Text(
                                        text = "${HARNESS_LABELS[harness] ?: harness}: $why",
                                        color = Mono.TextFaint,
                                        fontSize = 13.sp,
                                        lineHeight = 18.sp,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }

                if (catalog != null && state.loading) {
                    Text(
                        text = "Refreshing…",
                        style = MaterialTheme.typography.labelSmall,
                        color = Mono.TextFaint,
                    )
                }
            }

            // Its own scroll: when the keyboard leaves little room (landscape), the message stays in view while
            // typing and Start is a scroll away instead of clipped.
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                if (showPickers || catalog != null) {
                    val fieldColors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Mono.Text,
                        unfocusedTextColor = Mono.Text,
                        focusedContainerColor = Mono.SurfaceRaised,
                        unfocusedContainerColor = Mono.SurfaceRaised,
                        focusedBorderColor = Mono.Accent,
                        unfocusedBorderColor = Color.Transparent,
                        cursorColor = Mono.Accent,
                        focusedLabelColor = Mono.TextMuted,
                        unfocusedLabelColor = Mono.TextMuted,
                        focusedPlaceholderColor = Mono.TextFaint,
                        unfocusedPlaceholderColor = Mono.TextFaint,
                    )
                    OutlinedTextField(
                        value = firstMessage,
                        onValueChange = {
                            firstMessage = it
                            model.saveDraft(state.draftKey, it)
                        },
                        // The start call already holds the text; edits now would be dropped.
                        readOnly = state.starting,
                        label = { Text("First message (optional)") },
                        textStyle = TextStyle(
                            fontSize = 15.sp,
                            lineHeight = 22.sp,
                            color = Mono.Text,
                        ),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                        minLines = 1,
                        maxLines = 5,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("new-session-message"),
                    )
                }

                state.loadError?.let { message ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = message,
                            color = Mono.Error,
                            fontSize = 14.sp,
                            lineHeight = 20.sp,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(
                            onClick = { model.openNewSession() },
                            modifier = Modifier.testTag("new-session-retry"),
                        ) {
                            Text("Try again", color = Mono.Accent)
                        }
                    }
                }

                state.error?.let { message ->
                    Text(
                        text = message,
                        color = Mono.Error,
                        fontSize = 14.sp,
                        lineHeight = 20.sp,
                    )
                }

                val canStart = pick != null && !state.starting
                Button(
                    onClick = {
                        // Back may already be closing the sheet; a start now would have nowhere to show its result.
                        if (sheetState.targetValue != SheetValue.Hidden) {
                            model.startNewSession(firstMessage)
                        }
                    },
                    enabled = canStart,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Mono.Accent,
                        contentColor = Mono.Background,
                        disabledContainerColor = Mono.SurfaceRaised,
                        disabledContentColor = Mono.TextFaint,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 50.dp)
                        .testTag("new-session-start"),
                ) {
                    if (state.starting) {
                        CircularProgressIndicator(
                            modifier = Modifier
                                .size(18.dp)
                                .semantics { contentDescription = "Starting session" },
                            strokeWidth = 2.dp,
                            color = Mono.Background,
                        )
                    } else {
                        Text(
                            text = "Start",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun NewSessionPickers(
    model: PhoneModel,
    catalog: ModelCatalog,
    harnesses: List<String>,
    pick: NewSessionPick,
)
{
    val hostModel = NewSessionPicker.model(pick, catalog)

    Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionLabel("Harness")
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (harnessId in harnesses) {
                    val label = HARNESS_LABELS[harnessId] ?: harnessId
                    val selected = pick.harness == harnessId
                    FilterChip(
                        selected = selected,
                        onClick = {
                            model.pickNewSession(
                                NewSessionPicker.withHarness(pick, harnessId, catalog),
                            )
                        },
                        label = {
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelLarge,
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            containerColor = Mono.SurfaceRaised,
                            labelColor = Mono.Text,
                            selectedContainerColor = Mono.Accent,
                            selectedLabelColor = Mono.Background,
                        ),
                        border = null,
                        modifier = Modifier.testTag("harness-$harnessId"),
                    )
                }
            }
        }

        val models = catalog.models[pick.harness].orEmpty()
        if (models.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionLabel("Model")
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    for (entry in models) {
                        ModelRow(
                            hostModel = entry,
                            selected = pick.model == entry.id,
                            onClick = {
                                model.pickNewSession(
                                    NewSessionPicker.withModel(pick, entry.id, catalog),
                                )
                            },
                        )
                    }
                }
            }
        }

        hostModel?.let { currentModel ->
            val effort = NewSessionPicker.effortSetting(currentModel)
            if (effort != null && effort.options.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionLabel(effort.label.ifBlank { "Reasoning" })
                    SegmentedChoices(
                        options = effort.options,
                        selected = pick.modelSettings[effort.id],
                        testTagPrefix = "effort",
                        onSelect = { value ->
                            model.pickNewSession(
                                NewSessionPicker.withSetting(pick, effort.id, value, catalog),
                            )
                        },
                    )
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionLabel("Permission")
            SegmentedChoices(
                options = RUNTIME_MODES.map { mode ->
                    SettingChoice(value = mode, label = RUNTIME_MODE_LABELS[mode] ?: mode)
                },
                selected = pick.runtimeMode,
                testTagPrefix = "mode",
                selectedLabelColor = { value, selected ->
                    if (selected && value == "full-access") {
                        Mono.Error
                    } else if (selected) {
                        Mono.Background
                    } else {
                        Mono.Text
                    }
                },
                onSelect = { mode ->
                    model.pickNewSession(NewSessionPicker.withRuntimeMode(pick, mode))
                },
            )
        }
    }
}

@Composable
private fun SegmentedChoices(
    options: List<SettingChoice>,
    selected: String?,
    testTagPrefix: String,
    onSelect: (String) -> Unit,
    selectedLabelColor: (value: String, selected: Boolean) -> Color = { _, isSelected ->
        if (isSelected) {
            Mono.Background
        } else {
            Mono.Text
        }
    },
)
{
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (option in options) {
            val isSelected = option.value == selected
            val labelColor = selectedLabelColor(option.value, isSelected)
            FilterChip(
                selected = isSelected,
                onClick = { onSelect(option.value) },
                label = {
                    Text(
                        text = option.label,
                        style = MaterialTheme.typography.labelLarge,
                        color = labelColor,
                    )
                },
                colors = FilterChipDefaults.filterChipColors(
                    containerColor = Mono.SurfaceRaised,
                    labelColor = Mono.Text,
                    selectedContainerColor = if (isSelected && option.value == "full-access") {
                        Mono.Error.copy(alpha = 0.2f)
                    } else if (isSelected) {
                        Mono.Accent
                    } else {
                        Mono.SurfaceRaised
                    },
                    selectedLabelColor = labelColor,
                ),
                border = null,
                modifier = Modifier.testTag("$testTagPrefix-${option.value}"),
            )
        }
    }
}

@Composable
private fun ModelRow(
    hostModel: HostModel,
    selected: Boolean,
    onClick: () -> Unit,
)
{
    val nameColor = if (selected) {
        Mono.Accent
    } else {
        Mono.Text
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(vertical = 6.dp)
            .testTag("model-${hostModel.id}"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = hostModel.name,
                color = nameColor,
                fontSize = 15.sp,
                lineHeight = 22.sp,
                fontWeight = if (selected) {
                    FontWeight.Medium
                } else {
                    FontWeight.Normal
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            hostModel.provider?.name?.takeIf { it.isNotBlank() }?.let { providerName ->
                Text(
                    text = providerName,
                    style = MaterialTheme.typography.bodySmall,
                    color = Mono.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun SectionLabel(text: String)
{
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall,
        color = Mono.TextFaint,
    )
}
