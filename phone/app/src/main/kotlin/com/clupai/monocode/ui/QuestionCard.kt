package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.dp
import com.clupai.monocode.R
import com.clupai.monocode.core.Question
import com.clupai.monocode.core.QuestionOption
import com.clupai.monocode.core.QuestionPrompt
import com.clupai.monocode.ui.Type.medium
import com.clupai.monocode.ui.Type.semibold

/** What is picked and typed for each question, by question id. */
internal data class QuestionAnswers(
    val picks: Map<String, List<String>> = emptyMap(),
    val typed: Map<String, String> = emptyMap(),
)
{
    val custom: Map<String, String> get() = typed.mapValues { it.value.trim() }.filterValues { it.isNotEmpty() }

    fun pick(option: String, question: Question): QuestionAnswers
    {
        val now = picks[question.id].orEmpty()
        val next = when {
            !question.multiSelect -> listOf(option)
            option in now -> now - option
            else -> now + option
        }
        return copy(picks = if (next.isEmpty()) picks - question.id else picks + (question.id to next))
    }

    fun type(text: String, question: Question): QuestionAnswers = copy(typed = typed + (question.id to text))

    /** Every question has a pick or some text, so there is something to send. */
    fun complete(questions: List<Question>): Boolean =
        questions.all { !picks[it.id].isNullOrEmpty() || it.id in custom }

    companion object
    {
        val Saver = listSaver<QuestionAnswers, Any>(
            save = { listOf(HashMap(it.picks.mapValues { (_, ids) -> ArrayList(ids) }), HashMap(it.typed)) },
            restore = {
                @Suppress("UNCHECKED_CAST")
                QuestionAnswers(it[0] as Map<String, List<String>>, it[1] as Map<String, String>)
            },
        )
    }
}

internal fun questionTitle(prompt: QuestionPrompt): String? =
    prompt.title.nonBlank() ?: prompt.questions.firstOrNull()?.header.nonBlank()

/** Skip and Send stay in view; only the questions between them scroll. */
@Composable
internal fun QuestionCard(
    run: String?,
    prompt: QuestionPrompt,
    enabled: Boolean,
    skip: () -> Unit,
    send: (Map<String, List<String>>, Map<String, String>) -> Unit,
    modifier: Modifier = Modifier,
)
{
    // Request ids restart per run, so picks are keyed by both: run B's question never inherits run A's answers.
    var answers by rememberSaveable(run, prompt.requestId, stateSaver = QuestionAnswers.Saver) {
        mutableStateOf(QuestionAnswers())
    }
    val title = questionTitle(prompt)
    val dim = Modifier.alpha(if (enabled) 1f else 0.45f)
    Column(
        modifier.fillMaxWidth().testTag("question-card").panel(Mono.CardShape).border(1.dp, Mono.Stroke, Mono.CardShape),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title.orEmpty(), Modifier.weight(1f), color = Mono.TextMuted, style = Type.Caption)
            TextTap("Skip", skip, dim.testTag("question-skip"), Mono.TextMuted, enabled)
        }
        Column(
            Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            for (question in prompt.questions) {
                Column(
                    Modifier.selectableGroup(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    question.header.nonBlank()?.takeIf { it != title }?.let { Hint(it, style = Type.Caption) }
                    Text(question.prompt, style = Type.Subheadline.medium)
                    if (question.multiSelect) {
                        Hint("Select all that apply", style = Type.Caption)
                    }
                    for (option in question.options) {
                        OptionRow(option, question.multiSelect, option.id in answers.picks[question.id].orEmpty()) {
                            answers = answers.pick(option.id, question)
                        }
                    }
                    if (question.allowCustom) {
                        OtherField(answers.typed[question.id].orEmpty()) { answers = answers.type(it, question) }
                    }
                }
            }
        }
        val ready = enabled && answers.complete(prompt.questions)
        Row(
            Modifier.alpha(if (ready) 1f else 0.45f).fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.End,
        ) {
            Box(
                Modifier.testTag("question-send").tap(enabled = ready) { send(answers.picks, answers.custom) }
                    .background(Mono.Primary, Mono.RowShape).heightIn(min = 48.dp).padding(horizontal = 20.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("Send", color = Mono.OnPrimary, style = Type.Subheadline.semibold)
            }
        }
    }
}

@Composable
private fun OptionRow(option: QuestionOption, multiple: Boolean, on: Boolean, pick: () -> Unit)
{
    val haptics = LocalHapticFeedback.current
    val mark = RoundedCornerShape(if (multiple) 5.dp else 9.dp)
    Row(
        Modifier.fillMaxWidth()
            .tap(role = if (multiple) Role.Checkbox else Role.RadioButton) {
                pick()
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
            }
            .semantics {
                if (multiple) {
                    toggleableState = ToggleableState(on)
                } else {
                    selected = on
                }
            }
            .panel(Mono.RowShape, if (on) Mono.FillStrong else Mono.Surface)
            .border(1.dp, if (on) Mono.StrokeStrong else Mono.Stroke, Mono.RowShape)
            .padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.padding(top = 1.dp).size(18.dp).background(if (on) Mono.Primary else Color.Transparent, mark)
                .border(1.5.dp, if (on) Mono.Primary else Mono.StrokeStrong, mark),
            contentAlignment = Alignment.Center,
        ) {
            if (on) {
                MonoIcon(R.drawable.ic_check, 13.dp, tint = Mono.OnPrimary)
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(option.label, style = Type.Subheadline.medium)
            option.description.nonBlank()?.let { Hint(it, style = Type.Caption) }
        }
    }
}

@Composable
private fun OtherField(text: String, change: (String) -> Unit)
{
    BasicTextField(
        text,
        change,
        Modifier.fillMaxWidth().testTag("question-other").semantics { contentDescription = "Other" },
        textStyle = Type.Subheadline.copy(color = Mono.Text),
        cursorBrush = SolidColor(Mono.Accent),
        singleLine = true,
    ) { field ->
        Box(
            Modifier.panel(Mono.RowShape, Mono.Fill).border(1.dp, Mono.Stroke, Mono.RowShape).heightIn(min = 48.dp)
                .padding(horizontal = 12.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (text.isEmpty()) {
                Text("Other", color = Mono.TextFaint, style = Type.Subheadline)
            }
            field()
        }
    }
}
