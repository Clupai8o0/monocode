package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.coerceAtMost
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.HostModel
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.ModelSetting
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.NewSessionPicker
import com.clupai.monocode.core.RUNTIME_MODES
import com.clupai.monocode.core.RUNTIME_MODE_LABELS
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.ui.Type.semibold
import kotlinx.coroutines.launch

/** Which model a new chat runs on, how hard it thinks, and what it may do by itself. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ModelSheet(
    model: PhoneModel,
    catalog: ModelCatalog,
    harnesses: List<String>,
    pick: NewSessionPick,
    close: () -> Unit,
)
{
    val sheet = rememberModalBottomSheetState()
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current

    fun select(next: NewSessionPick)
    {
        val before = model.newSession.value?.pick
        model.pickNewSession(next)
        if (before != model.newSession.value?.pick) {
            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        }
    }

    ModalBottomSheet(onDismissRequest = close, sheetState = sheet, containerColor = Mono.Surface, contentColor = Mono.Text) {
        Column(Modifier.testTag("model-sheet").semantics { testTagsAsResourceId = true }) {
            Row(
                Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Model", Modifier.weight(1f).semantics { heading() }, style = Type.Title2.copy(fontWeight = FontWeight.Bold))
                CloseButton({ scope.launch { sheet.hide() }.invokeOnCompletion { close() } })
            }
            Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                if (harnesses.size > 1) {
                    Agents(harnesses, pick.harness) { select(NewSessionPicker.withHarness(pick, it, catalog)) }
                }
                val models = catalog.models[pick.harness].orEmpty()
                if (models.isNotEmpty()) {
                    Column(
                        Modifier.padding(horizontal = 16.dp).panel(Mono.GroupShape, Mono.SurfaceRaised).padding(4.dp)
                            .selectableGroup(),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        for (entry in models) {
                            ModelRow(entry, pick.harness, entry.id == pick.model) {
                                select(NewSessionPicker.withModel(pick, entry.id, catalog))
                            }
                        }
                    }
                }
                val effort = NewSessionPicker.model(pick, catalog)?.let(NewSessionPicker::effortSetting)
                if (effort != null && effort.options.isNotEmpty()) {
                    SectionTitle("Effort")
                    Efforts(effort, pick.modelSettings[effort.id]) {
                        select(NewSessionPicker.withSetting(pick, effort.id, it, catalog))
                    }
                }
                SectionTitle("May do without asking")
                Permissions(pick.runtimeMode) { select(NewSessionPicker.withRuntimeMode(pick, it)) }
                AgentErrors(catalog, harnesses, Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp))
            }
        }
    }
}

@Composable
private fun Agents(harnesses: List<String>, picked: String, pick: (String) -> Unit)
{
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 8.dp)
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for (harness in harnesses) {
            val on = harness == picked
            Box(
                Modifier.testTag("harness-$harness").tap(role = Role.RadioButton) { pick(harness) }
                    .semantics { selected = on }.heightIn(min = 48.dp),
                contentAlignment = Alignment.Center,
            ) {
                Row(
                    Modifier.background(if (on) Mono.Selected else Mono.SurfaceRaised, CircleShape).heightIn(min = 36.dp)
                        .padding(horizontal = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    HarnessIcon(harness, 16.dp)
                    Text(agentName(harness), color = if (on) Mono.Text else Mono.TextMuted, style = Type.Subheadline.semibold,
                        maxLines = 1)
                }
            }
        }
    }
}

@Composable
private fun ModelRow(entry: HostModel, harness: String, on: Boolean, pick: () -> Unit)
{
    Row(
        Modifier.fillMaxWidth().testTag("model-${entry.id}").tap(role = Role.RadioButton, onClick = pick)
            .semantics { selected = on }.background(if (on) Mono.Selected else Color.Transparent, Mono.FieldShape)
            .heightIn(min = 54.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        HarnessIcon(harness, 20.dp)
        Column(Modifier.weight(1f)) {
            Text(entry.name, style = Type.Headline)
            entry.provider?.name.nonBlank()?.let { Hint(it) }
        }
        if (on) {
            MonoIcon(R.drawable.ic_check, 20.dp)
        }
    }
}

@Composable
private fun Efforts(setting: ModelSetting, value: String?, pick: (String) -> Unit)
{
    val picked = setting.options.indexOfFirst { it.value == value }
    val scrolls = largeText || setting.options.size > 6
    val row = if (scrolls) Modifier.horizontalScroll(rememberScrollState()) else Modifier
    Row(
        Modifier.fillMaxWidth().then(row).padding(horizontal = 16.dp).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        setting.options.forEachIndexed { index, option ->
            val on = index == picked
            Column(
                (if (scrolls) Modifier.widthIn(min = if (largeText) 110.dp else 72.dp) else Modifier.weight(1f))
                    .testTag("effort-${option.value}").tap(role = Role.RadioButton) { pick(option.value) }
                    .semantics {
                        selected = on
                        contentDescription = option.label
                    }
                    .background(if (on) Mono.Selected else Mono.SurfaceRaised, RoundedCornerShape(18.dp))
                    .heightIn(min = 78.dp).padding(horizontal = 4.dp, vertical = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.height(38.dp), contentAlignment = Alignment.BottomCenter) {
                    Box(
                        Modifier.width(10.dp).height((14 + index * 6).dp.coerceAtMost(38.dp))
                            .background(if (index <= picked) Mono.Success else Mono.FillStrong, RoundedCornerShape(5.dp)),
                    )
                }
                Text(option.label, color = if (on) Mono.Text else Mono.TextMuted, style = Type.Caption.semibold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

private val modes = mapOf(
    "supervised" to "Nothing",
    "auto-accept-edits" to "Edit files",
    "auto" to "Auto",
    "full-access" to "Everything",
)

internal fun modeName(mode: String): String = modes[mode] ?: RUNTIME_MODE_LABELS[mode] ?: mode

@Composable
private fun Permissions(picked: String, pick: (String) -> Unit)
{
    ChoiceLayout(
        Modifier.padding(horizontal = 16.dp).panel(Mono.GroupShape, Mono.SurfaceRaised).padding(4.dp).selectableGroup(),
        2.dp,
    ) {
        for (mode in RUNTIME_MODES) {
            val on = mode == picked
            Box(
                Modifier.testTag("mode-$mode").tap(role = Role.RadioButton) { pick(mode) }.semantics { selected = on }
                    .background(if (on) Mono.Selected else Color.Transparent, Mono.FieldShape).heightIn(min = 48.dp)
                    .padding(horizontal = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    modeName(mode),
                    color = when {
                        !on -> Mono.TextMuted
                        mode == "full-access" -> Mono.NeedsYou
                        else -> Mono.Text
                    },
                    style = Type.Subheadline.semibold,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                )
            }
        }
    }
}

/** Why an agent isn't in the list. */
@Composable
internal fun AgentErrors(catalog: ModelCatalog, offered: List<String>, modifier: Modifier = Modifier)
{
    val missing = catalog.errors.filterKeys { it !in offered }.toSortedMap()
    if (missing.isEmpty()) {
        return
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for ((harness, error) in missing) {
            Text("${agentName(harness)}: $error", color = Mono.TextMuted, style = Type.Footnote, maxLines = 3,
                overflow = TextOverflow.Ellipsis)
        }
    }
}
