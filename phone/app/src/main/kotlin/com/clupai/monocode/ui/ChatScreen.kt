package com.clupai.monocode.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.core.Block
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.QuestionPrompt
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.Screen
import com.clupai.monocode.model.parseMarkdown

@Composable
fun ChatScreen(model: PhoneModel, screen: Screen.Chat)
{
    val session by model.session.collectAsState()
    val link by model.link.collectAsState()
    val unsent by model.unsent.collectAsState()
    var draftText by rememberSaveable(screen.sessionId) { mutableStateOf(model.draft(screen.sessionId)) }

    val isWorking = session?.status == "running" || session?.meta?.busy == true
    val title = session?.meta?.title?.takeIf { it.isNotBlank() }
        ?: screen.title.ifBlank { "Session" }
    val visibleBlocks = remember(session?.blocks) {
        session?.blocks?.filterNot { it.internal }.orEmpty()
    }
    val pendingQuestion = session?.meta?.pendingQuestion
    // Captured per composition: taps act on the run that was on screen.
    val shownRunId = session?.runId

    // A message the host didn't take comes back ahead of whatever is in the composer now; taking it and saving the
    // merged draft happen together on the main thread, so nothing typed in between is lost.
    val refused = unsent[screen.sessionId]
    LaunchedEffect(screen.sessionId, refused) {
        val text = refused?.let { model.takeUnsent(screen.sessionId) } ?: return@LaunchedEffect
        draftText = if (draftText.isBlank()) text else "$text\n\n$draftText"
        model.saveDraft(screen.sessionId, draftText)
    }

    val listState = rememberLazyListState()
    var stickToBottom by remember(screen.sessionId) { mutableStateOf(true) }

    val nestedScrollConnection = remember(screen.sessionId, listState) {
        object : NestedScrollConnection
        {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset
            {
                if (source == NestedScrollSource.UserInput && available.y > 0f && listState.canScrollBackward) {
                    stickToBottom = false
                }
                return Offset.Zero
            }
        }
    }

    LaunchedEffect(listState, screen.sessionId) {
        snapshotFlow { !listState.isScrollInProgress && !listState.canScrollForward }.collect { atBottom ->
            if (atBottom) {
                stickToBottom = true
            }
        }
    }

    val lastBlock = visibleBlocks.lastOrNull()
    LaunchedEffect(
        visibleBlocks.size,
        lastBlock?.id,
        lastBlock?.text?.length,
        lastBlock?.streaming,
        lastBlock?.tool?.detail?.length,
        pendingQuestion?.requestId,
    ) {
        if (stickToBottom && visibleBlocks.isNotEmpty()) {
            listState.scrollToItem(visibleBlocks.lastIndex, Int.MAX_VALUE)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Mono.Background)
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
    ) {
        ChatTopBar(
            title = title,
            isWorking = isWorking,
            onBack = { model.back() },
        )

        LinkBanner(
            link = link,
            onUnpair = { model.unpair() },
        )
        OfflineMachineBanner(model, screen.projectId)

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            if (session == null) {
                CircularProgressIndicator(
                    modifier = Modifier
                        .size(24.dp)
                        .align(Alignment.Center),
                    strokeWidth = 2.dp,
                    color = Mono.Accent,
                )
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .fillMaxSize()
                        .nestedScroll(nestedScrollConnection),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(
                        items = visibleBlocks,
                        key = { it.id },
                        contentType = { it.role },
                    ) { block ->
                        TranscriptBlock(
                            block = block,
                            onApprove = { requestId, decision ->
                                shownRunId?.let { model.approve(it, requestId, decision) }
                            },
                        )
                    }
                }
            }
        }

        if (pendingQuestion != null) {
            PendingQuestionCard(
                runId = shownRunId,
                prompt = pendingQuestion,
                onSkip = { shownRunId?.let { model.skipQuestion(it, pendingQuestion.requestId) } },
                onSend = { answers, custom ->
                    shownRunId?.let { model.answer(it, pendingQuestion.requestId, answers, custom) }
                },
            )
        }

        ChatComposer(
            text = draftText,
            onTextChange = {
                draftText = it
                model.saveDraft(screen.sessionId, it)
            },
            isWorking = isWorking,
            onSend = {
                val toSend = draftText.trim()
                if (toSend.isNotEmpty()) {
                    draftText = ""
                    model.saveDraft(screen.sessionId, "")
                    model.send(toSend)
                    stickToBottom = true
                }
            },
            onStop = { shownRunId?.let { model.stop(it) } },
        )
    }
}

@Composable
private fun ChatTopBar(
    title: String,
    isWorking: Boolean,
    onBack: () -> Unit,
)
{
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
                .clickable(role = Role.Button, onClick = onBack),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = "←",
                color = Mono.Text,
                fontSize = 20.sp,
            )
        }

        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = Mono.Text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(start = 4.dp, end = 8.dp),
        )

        if (isWorking) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                PulsingDot(color = Mono.Running, size = 7.dp)
                Text(
                    text = "Working",
                    style = MaterialTheme.typography.labelMedium,
                    color = Mono.TextMuted,
                )
            }
        }
    }
}

@Composable
private fun LinkBanner(link: Link, onUnpair: () -> Unit)
{
    when (link) {
        is Link.Offline -> {
            Text(
                text = "Offline · retrying",
                style = MaterialTheme.typography.labelSmall,
                color = Mono.NeedsYou,
                modifier = Modifier
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }

        Link.Unauthorized -> {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 8.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "This phone was unpaired.",
                    style = MaterialTheme.typography.bodySmall,
                    color = Mono.Error,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = onUnpair,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(
                        text = "Pair again",
                        color = Mono.Accent,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }

        Link.Connecting, Link.Online -> Unit
    }
}

@Composable
private fun TranscriptBlock(
    block: Block,
    onApprove: (Int, Decision) -> Unit,
)
{
    when (block.role) {
        "user" -> UserBlock(block = block)
        "assistant" -> AssistantBlock(block = block)
        "reasoning" -> ReasoningBlock(block = block)
        "tool", "approval" -> ToolOrApprovalBlock(block = block, onApprove = onApprove)
        "system" -> SystemBlock(block = block)
        else -> MutedTextBlock(text = block.text)
    }
}

@Composable
private fun UserBlock(block: Block)
{
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.End,
    ) {
        Box(
            modifier = Modifier.fillMaxWidth(0.85f),
            contentAlignment = Alignment.CenterEnd,
        ) {
            Column(horizontalAlignment = Alignment.End) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(18.dp))
                        .background(Mono.SurfaceRaised)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                ) {
                    Text(
                        text = block.text,
                        color = Mono.Text,
                        fontSize = 15.sp,
                        lineHeight = 22.sp,
                    )
                }
                if (block.draft) {
                    Text(
                        text = "Draft",
                        style = MaterialTheme.typography.labelSmall,
                        color = Mono.TextFaint,
                        modifier = Modifier.padding(top = 3.dp, end = 6.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun AssistantBlock(block: Block)
{
    val parsed = remember(block.text) { parseMarkdown(block.text) }
    MarkdownText(
        blocks = parsed,
        streaming = block.streaming,
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun ReasoningBlock(block: Block)
{
    var expanded by rememberSaveable(block.id) { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable { expanded = !expanded }
            .padding(vertical = 8.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "Thinking",
            style = MaterialTheme.typography.bodySmall,
            color = Mono.TextMuted,
        )
        if (expanded && block.text.isNotBlank()) {
            Text(
                text = block.text,
                style = MaterialTheme.typography.bodySmall,
                color = Mono.TextMuted,
                lineHeight = 19.sp,
                modifier = Modifier.padding(top = 6.dp),
            )
        }
    }
}

@Composable
private fun ToolOrApprovalBlock(
    block: Block,
    onApprove: (Int, Decision) -> Unit,
)
{
    val approval = block.approval
    if (approval != null && approval.decided == null) {
        ApprovalCard(
            title = block.tool?.title?.takeIf { it.isNotBlank() } ?: block.text,
            detail = block.tool?.detail,
            onDeny = { onApprove(approval.requestId, Decision.Deny) },
            onAllow = { onApprove(approval.requestId, Decision.Allow) },
        )
        return
    }

    var expanded by rememberSaveable(block.id) { mutableStateOf(false) }
    val detail = block.tool?.detail?.takeIf { it.isNotBlank() }
    val dotColor = when (block.tool?.status) {
        "completed" -> Mono.Success
        "failed" -> Mono.Error
        "pending", "in_progress" -> Mono.Accent
        else -> when (approval?.decided) {
            "allow" -> Mono.Success
            "deny", "cancelled" -> Mono.Error
            else -> Mono.Accent
        }
    }
    val labelText = block.tool?.title?.takeIf { it.isNotBlank() } ?: block.text
    val decidedSuffix = when (approval?.decided) {
        "allow" -> " · allowed"
        "deny" -> " · denied"
        "cancelled" -> " · cancelled"
        else -> null
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(
                    if (detail != null) {
                        Modifier
                            .heightIn(min = 48.dp)
                            .clickable { expanded = !expanded }
                    } else {
                        Modifier.padding(vertical = 4.dp)
                    },
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Canvas(modifier = Modifier.size(7.dp)) {
                drawCircle(color = dotColor)
            }
            Text(
                text = buildAnnotatedString {
                    withStyle(
                        SpanStyle(
                            color = Mono.TextMuted,
                            fontFamily = FontFamily.Monospace,
                        ),
                    ) {
                        append(labelText)
                    }
                    if (decidedSuffix != null) {
                        withStyle(SpanStyle(color = Mono.TextFaint)) {
                            append(decidedSuffix)
                        }
                    }
                },
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }

        if (expanded && detail != null) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(Mono.Surface)
                    .horizontalScroll(rememberScrollState())
                    .padding(10.dp),
            ) {
                Text(
                    text = detail,
                    color = Mono.TextMuted,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    lineHeight = 18.sp,
                    maxLines = 30,
                    overflow = TextOverflow.Ellipsis,
                    softWrap = false,
                )
            }
        }
    }
}

@Composable
private fun ApprovalCard(
    title: String,
    detail: String?,
    onDeny: () -> Unit,
    onAllow: () -> Unit,
)
{
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Mono.Surface)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = "Allow this?",
            style = MaterialTheme.typography.labelMedium,
            color = Mono.NeedsYou,
            fontWeight = FontWeight.Medium,
        )

        Text(
            text = title,
            color = Mono.Text,
            fontFamily = FontFamily.Monospace,
            fontSize = 13.sp,
            lineHeight = 19.sp,
        )

        if (!detail.isNullOrBlank()) {
            Text(
                text = detail,
                color = Mono.TextMuted,
                fontFamily = FontFamily.Monospace,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                maxLines = 8,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            OutlinedButton(
                onClick = onDeny,
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, Mono.TextFaint),
                colors = ButtonDefaults.outlinedButtonColors(
                    contentColor = Mono.Text,
                ),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp),
            ) {
                Text(
                    text = "Deny",
                    style = MaterialTheme.typography.labelLarge,
                )
            }

            Button(
                onClick = onAllow,
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = Mono.Accent,
                    contentColor = Mono.Background,
                ),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp),
            ) {
                Text(
                    text = "Allow",
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontWeight = FontWeight.SemiBold,
                    ),
                )
            }
        }
    }
}

@Composable
private fun SystemBlock(block: Block)
{
    val isError = block.notice == "error"
    Text(
        text = block.text,
        style = MaterialTheme.typography.bodySmall,
        color = if (isError) Mono.Error else Mono.TextMuted,
        textAlign = TextAlign.Center,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 2.dp),
    )
}

@Composable
private fun MutedTextBlock(text: String)
{
    if (text.isBlank()) {
        return
    }
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = Mono.TextMuted,
        lineHeight = 20.sp,
        modifier = Modifier.fillMaxWidth(),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PendingQuestionCard(
    runId: String?,
    prompt: QuestionPrompt,
    onSkip: () -> Unit,
    onSend: (Map<String, List<String>>, Map<String, String>) -> Unit,
)
{
    // Request ids restart per run, so picks are keyed by both: run B's question never inherits run A's answers.
    val selectedOptions = remember(runId, prompt.requestId) { mutableStateMapOf<String, List<String>>() }
    val customTexts = remember(runId, prompt.requestId) { mutableStateMapOf<String, String>() }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(Mono.Surface)
            .heightIn(max = 340.dp)
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (!prompt.title.isNullOrBlank()) {
            Text(
                text = prompt.title.orEmpty(),
                style = MaterialTheme.typography.titleSmall,
                color = Mono.Text,
            )
        }

        for (question in prompt.questions) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (!question.header.isNullOrBlank()) {
                    Text(
                        text = question.header.orEmpty(),
                        style = MaterialTheme.typography.labelMedium,
                        color = Mono.TextMuted,
                    )
                }

                Text(
                    text = question.prompt,
                    color = Mono.Text,
                    fontSize = 15.sp,
                    lineHeight = 22.sp,
                )

                val chosen = selectedOptions[question.id].orEmpty()
                if (question.options.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        for (option in question.options) {
                            val isSelected = option.id in chosen
                            FilterChip(
                                selected = isSelected,
                                onClick = {
                                    if (question.multiSelect) {
                                        val next = if (isSelected) {
                                            chosen - option.id
                                        } else {
                                            chosen + option.id
                                        }
                                        selectedOptions[question.id] = next
                                    } else {
                                        selectedOptions[question.id] = listOf(option.id)
                                    }
                                },
                                label = {
                                    Text(
                                        text = option.label,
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
                            )
                        }
                    }
                }

                if (question.allowCustom) {
                    val typed = customTexts[question.id].orEmpty()
                    OutlinedTextField(
                        value = typed,
                        onValueChange = { customTexts[question.id] = it },
                        placeholder = { Text("Other") },
                        singleLine = true,
                        textStyle = TextStyle(
                            color = Mono.Text,
                            fontSize = 14.sp,
                            lineHeight = 20.sp,
                        ),
                        shape = RoundedCornerShape(10.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = Mono.Text,
                            unfocusedTextColor = Mono.Text,
                            focusedContainerColor = Mono.SurfaceRaised,
                            unfocusedContainerColor = Mono.SurfaceRaised,
                            focusedBorderColor = Mono.Accent,
                            unfocusedBorderColor = Color.Transparent,
                            cursorColor = Mono.Accent,
                            focusedPlaceholderColor = Mono.TextFaint,
                            unfocusedPlaceholderColor = Mono.TextFaint,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = onSkip,
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(
                    text = "Skip",
                    color = Mono.TextMuted,
                    style = MaterialTheme.typography.labelLarge,
                )
            }

            Spacer(modifier = Modifier.size(8.dp))

            Button(
                onClick = {
                    val answers = selectedOptions
                        .filterValues { it.isNotEmpty() }
                        .toMap()
                    val custom = customTexts
                        .mapValues { it.value.trim() }
                        .filterValues { it.isNotEmpty() }
                    onSend(answers, custom)
                },
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = Mono.Accent,
                    contentColor = Mono.Background,
                ),
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(
                    text = "Send",
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontWeight = FontWeight.SemiBold,
                    ),
                )
            }
        }
    }
}

@Composable
private fun ChatComposer(
    text: String,
    onTextChange: (String) -> Unit,
    isWorking: Boolean,
    onSend: () -> Unit,
    onStop: () -> Unit,
)
{
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Mono.Background)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(22.dp))
                .background(Mono.Surface)
                .heightIn(min = 48.dp)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (text.isEmpty()) {
                Text(
                    text = "Message",
                    color = Mono.TextFaint,
                    fontSize = 15.sp,
                    lineHeight = 22.sp,
                )
            }
            BasicTextField(
                value = text,
                onValueChange = onTextChange,
                textStyle = TextStyle(
                    color = Mono.Text,
                    fontSize = 15.sp,
                    lineHeight = 22.sp,
                ),
                cursorBrush = SolidColor(Mono.Accent),
                maxLines = 6,
                modifier = Modifier.fillMaxWidth().testTag("composer"),
            )
        }

        if (text.isNotBlank()) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(Mono.Accent)
                    .clickable(role = Role.Button, onClick = onSend),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "↑",
                    color = Mono.Background,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        if (isWorking) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(Mono.SurfaceRaised)
                    .clickable(role = Role.Button, onClick = onStop),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "■",
                    color = Mono.Text,
                    fontSize = 14.sp,
                )
            }
        }
    }
}
