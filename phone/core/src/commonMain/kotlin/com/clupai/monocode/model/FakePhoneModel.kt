package com.clupai.monocode.model

import com.clupai.monocode.core.Approval
import com.clupai.monocode.core.Block
import com.clupai.monocode.core.Decision
import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.HostSession
import com.clupai.monocode.core.HostModel
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.ModelProvider
import com.clupai.monocode.core.ModelSetting
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.ProjectMachine
import com.clupai.monocode.core.SettingChoice
import com.clupai.monocode.core.Question
import com.clupai.monocode.core.QuestionOption
import com.clupai.monocode.core.QuestionPrompt
import com.clupai.monocode.core.SessionMeta
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.core.ToolInfo
import com.clupai.monocode.core.WorkFolder
import com.clupai.monocode.core.learn.Card
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.CourseOutline
import com.clupai.monocode.core.learn.DeckLink
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.learn.ReviewQueue
import com.clupai.monocode.core.learn.StepOutline
import com.clupai.monocode.core.learn.UnitOutline
import kotlin.time.Clock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class FakePhoneModel(
    initialScreen: Screen = Screen.Projects,
    initialLink: Link = Link.Online,
) : PhoneModel
{
    private val now = Clock.System.now().toEpochMilliseconds()

    private val sampleProjects = listOf(
        HostProject(
            id = "proj-monocode",
            cwd = "/home/sam/projects/monocode",
            name = "monocode",
            look = monocodeLook,
        ),
        HostProject(
            id = "node:mac:proj-curio",
            cwd = "/Users/clupa/Documents/projects/curio",
            name = "curio",
            look = curioLook,
            machine = ProjectMachine("mac", "Mac", lastSeenAt = now),
        ),
        HostProject(
            id = "node:mac-old:proj-tempo",
            cwd = "/Users/clupa/Documents/projects/tempo",
            name = "tempo",
            look = tempoLook,
            machine = ProjectMachine("mac-old", "Mac", online = false, lastSeenAt = now - 15 * 60_000L),
        ),
    )

    private val sampleSessions = listOf(
        SessionSummary(
            id = "sess-1",
            projectId = "proj-monocode",
            title = "Build native Android phone screens",
            harness = "claude",
            model = "opus-5.5",
            status = "running",
            revision = 18,
            updatedAt = now - 25_000L,
            pinned = true,
            needsInput = true,
            branch = "phone-ui",
        ),
        SessionSummary(
            id = "sess-2",
            projectId = "proj-monocode",
            title = "Implement session delta sync loop",
            harness = "codex",
            model = "gpt-6.1-sol",
            status = "running",
            revision = 9,
            updatedAt = now - 5 * 60_000L,
            branch = "phone-core",
        ),
        SessionSummary(
            id = "sess-3",
            projectId = "proj-monocode",
            title = "Audit RPC watch reconnect backoff",
            harness = "agy",
            model = "gemini-4-neon",
            status = "interrupted",
            revision = 14,
            updatedAt = now - 3 * 3_600_000L,
            branch = "main",
        ),
        SessionSummary(
            id = "sess-4",
            projectId = "proj-monocode",
            title = "Tidy dark theme contrast tokens",
            harness = "claude",
            model = "sonnet-5.5",
            status = "idle",
            revision = 4,
            updatedAt = now - 2 * 86_400_000L,
            branch = "theme-polish",
        ),
    )

    private val sampleSession = HostSession(
        meta = SessionMeta(
            id = "sess-1",
            title = "Build native Android phone screens",
            harness = "claude",
            model = "opus-5.5",
            busy = true,
            pendingQuestion = QuestionPrompt(
                requestId = 42,
                title = "Quick check before finishing",
                questions = listOf(
                    Question(
                        id = "q-target",
                        header = "Target",
                        prompt = "Which screens should open first after pairing?",
                        multiSelect = false,
                        allowCustom = true,
                        options = listOf(
                            QuestionOption(id = "projects", label = "Projects list"),
                            QuestionOption(id = "last", label = "Last open chat"),
                        ),
                    ),
                    Question(
                        id = "q-extras",
                        header = "Details",
                        prompt = "Which metadata chips do you want on session rows?",
                        multiSelect = true,
                        allowCustom = false,
                        options = listOf(
                            QuestionOption(id = "harness", label = "Harness"),
                            QuestionOption(id = "branch", label = "Git branch"),
                            QuestionOption(id = "time", label = "Relative time"),
                        ),
                    ),
                ),
            ),
        ),
        blocks = listOf(
            Block(
                id = "b-internal",
                role = "system",
                text = "Hidden bootstrap prompt",
                internal = true,
            ),
            Block(
                id = "b-user-1",
                role = "user",
                text = "Set up the phone app screens using MonoTheme and check the build.",
            ),
            Block(
                id = "b-reason-1",
                role = "reasoning",
                text = "Reviewing PhoneModel.kt and Theme.kt so every screen reads only StateFlows and uses Mono.* colours.",
            ),
            Block(
                id = "b-tool-1",
                role = "tool",
                tool = ToolInfo(
                    callId = "tc-1",
                    title = "read phone/app/src/main/kotlin/com/clupai/monocode/ui/Theme.kt",
                    status = "completed",
                    detail = "object Mono {\n    val Background = Color(0xFF171717)\n    val Accent = Color(0xFF7DD3FC)\n}",
                ),
            ),
            Block(
                id = "b-tool-decided",
                role = "tool",
                tool = ToolInfo(
                    callId = "tc-2",
                    title = "./gradlew :app:testDebugUnitTest",
                    status = "completed",
                    detail = "> Task :app:testDebugUnitTest\nBUILD SUCCESSFUL in 4s",
                ),
                approval = Approval(requestId = 10, decided = "allow"),
            ),
            Block(
                id = "b-assistant-1",
                role = "assistant",
                text = """
                    ## Screens wired up

                    I implemented the **Compose screens** with *dark surfaces*, inline `MonoTheme` tokens, and [protocol docs](https://monocode.dev/docs).

                    - Pair screen validates the 43-char token
                    - Projects and sessions keep 64dp+ touch targets
                      - Pinned sessions stay marked clearly

                    1. Parses markdown blocks cleanly
                    2. Keeps transcripts pinned to the bottom

                    > Separate sections with space and type rather than lines.

                    ```kotlin
                    fun greet(host: String): String
                    {
                        return "Connected to " + host
                    }
                    ```
                """.trimIndent(),
            ),
            Block(
                id = "b-tool-pending",
                role = "tool",
                tool = ToolInfo(
                    callId = "tc-3",
                    title = "adb install -r phone/app/build/outputs/apk/debug/app-debug.apk",
                    status = "pending",
                    detail = "Installs com.clupai.monocode debug APK onto Pixel 9 over USB.",
                ),
                approval = Approval(requestId = 11, decided = null),
            ),
            Block(
                id = "b-plan-1",
                role = "plan",
                text = "Plan: run unit tests, assemble debug APK, then verify previews.",
            ),
            Block(
                id = "b-sys-1",
                role = "system",
                text = "Reconnected to vivobook",
            ),
            Block(
                id = "b-sys-err",
                role = "system",
                text = "Host watch timed out once before recovering.",
                notice = "error",
            ),
            Block(
                id = "b-user-draft",
                role = "user",
                text = "Also check how long tool output wraps on narrow phones.",
                draft = true,
            ),
            Block(
                id = "b-assistant-stream",
                role = "assistant",
                text = "Checking narrow layout behavior for horizontal code blocks",
                streaming = true,
            ),
        ),
        projectId = "proj-monocode",
        revision = 18,
        runId = "run-9",
        status = "running",
        updatedAt = now - 10_000L,
    )

    private val _screen = MutableStateFlow(initialScreen)
    private val _pairing = MutableStateFlow<Pairing?>(
        Pairing(
            baseUrl = "https://vivobook.tailnet.ts.net",
            token = "a".repeat(43),
            name = "Phone",
        ),
    )
    private val _host = MutableStateFlow<HostDescriptor?>(
        HostDescriptor(
            protocolVersion = 1,
            environmentId = "env-vivo",
            name = "vivobook",
        ),
    )
    private val _link = MutableStateFlow(initialLink)
    private val _projects = MutableStateFlow<List<HostProject>?>(sampleProjects)
    private val _sessions = MutableStateFlow<List<SessionSummary>?>(sampleSessions)
    private val _session = MutableStateFlow<HostSession?>(sampleSession)
    private val _notice = MutableStateFlow<String?>(null)
    private val _pairingBusy = MutableStateFlow(false)
    private val _newSession = MutableStateFlow<NewSessionState?>(null)

    private val effortOptions = listOf(
        SettingChoice("low", "Low"),
        SettingChoice("medium", "Medium"),
        SettingChoice("high", "High"),
        SettingChoice("xhigh", "Extra high"),
        SettingChoice("max", "Max"),
    )

    private val reasoningEffortOptions = listOf(
        SettingChoice("low", "Low"),
        SettingChoice("medium", "Medium"),
        SettingChoice("high", "High"),
    )

    private val sampleCatalog = ModelCatalog(
        models = mapOf(
            "claude" to listOf(
                HostModel(
                    id = "claude:opus-5.5",
                    harness = "claude",
                    name = "Opus 5.5",
                    settings = listOf(
                        ModelSetting(
                            id = "effort",
                            label = "Effort",
                            kind = "select",
                            value = "high",
                            options = effortOptions,
                        ),
                    ),
                ),
                HostModel(
                    id = "claude:sonnet-5.5",
                    harness = "claude",
                    name = "Sonnet 5.5",
                    settings = listOf(
                        ModelSetting(
                            id = "effort",
                            label = "Effort",
                            kind = "select",
                            value = "high",
                            options = effortOptions,
                        ),
                    ),
                ),
            ),
            "codex" to listOf(
                HostModel(
                    id = "codex:gpt-6.1-sol",
                    harness = "codex",
                    name = "GPT 6.1 Sol",
                    settings = listOf(
                        ModelSetting(
                            id = "reasoningEffort",
                            label = "Reasoning",
                            kind = "select",
                            value = "medium",
                            options = reasoningEffortOptions,
                        ),
                    ),
                ),
            ),
            "opencode" to listOf(
                HostModel(
                    id = "opencode:glm-5",
                    harness = "opencode",
                    name = "GLM 5",
                    provider = ModelProvider(id = "zai", name = "Z.ai"),
                ),
                HostModel(
                    id = "opencode:minimax-2.5",
                    harness = "opencode",
                    name = "MiniMax 2.5",
                    provider = ModelProvider(id = "minimax", name = "MiniMax"),
                ),
            ),
        ),
    )

    override val screen: StateFlow<Screen> = _screen.asStateFlow()
    override val pairing: StateFlow<Pairing?> = _pairing.asStateFlow()
    override val host: StateFlow<HostDescriptor?> = _host.asStateFlow()
    override val link: StateFlow<Link> = _link.asStateFlow()
    override val projects: StateFlow<List<HostProject>?> = _projects.asStateFlow()
    override val icons = MutableStateFlow(mapOf(checkNotNull(monocodeLook.icon) to demoIcon)).asStateFlow()
    override val sessions: StateFlow<List<SessionSummary>?> = _sessions.asStateFlow()
    override val session: StateFlow<HostSession?> = _session.asStateFlow()
    override val notice: StateFlow<String?> = _notice.asStateFlow()
    override val pairingBusy: StateFlow<Boolean> = _pairingBusy.asStateFlow()

    override val discardRecall = MutableStateFlow<((Boolean) -> Unit)?>(null)
    override val pairingConfirmation = MutableStateFlow<PairingConfirmation?>(null)
    private val windowLinks = listOf(
        DeckLink("https://example.com/sliding-window", "Sliding window guide"),
        DeckLink("https://www.example.org/arrays"),
    )
    override val recall = MutableStateFlow(RecallState(
        queue = ReviewQueue(listOf(
            ReviewItem(
                "arrays",
                Card("window", "pattern", "Find the largest sum of three adjacent numbers.",
                    "Sliding window", "[2, 3, 5, 1]  →  10", "Add the next number and subtract the one leaving the window."),
                "Fixed-size windows", true, links = windowLinks,
            ),
            ReviewItem(
                "arrays",
                Card("sum", "watch", "How does the running sum change?", "Read 3\nAdd 5 to reach 8", "[3, 5]"),
                "Running totals", false, "Sum a list",
            ),
        )),
        courses = listOf(CourseOutline(
            slug = "arrays",
            title = "Working with arrays",
            links = emptyList(),
            units = listOf(UnitOutline("sums", "Array sums", listOf(
                StepOutline("totals", "Running totals", done = true, current = false, links = emptyList()),
                StepOutline("window", "Fixed-size windows", done = false, current = true, links = windowLinks),
                StepOutline("prefix", "Prefix sums", done = false, current = false, links = emptyList()),
            ))),
            done = 1,
            total = 3,
        )),
        offline = initialLink is Link.Offline,
    ))

    override fun openRecall()
    {
        _screen.value = Screen.Recall
    }

    override fun answerRecall(item: ReviewItem, result: CardResult)
    {
        val state = recall.value
        val queue = state.queue ?: return
        if (queue.items.firstOrNull() == item) {
            val due = now + if (result == CardResult.Had) 3 * 86_400_000L else 86_400_000L
            recall.value = state.copy(
                queue = ReviewQueue(queue.items.drop(1), minOf(queue.nextDue ?: due, due)),
                pending = if (state.offline) state.pending + 1 else 0,
            )
        }
    }

    override fun pair(baseUrl: String, token: String, name: String)
    {
        _pairing.value = Pairing(baseUrl = baseUrl, token = token, name = name)
        _screen.value = Screen.Projects
    }

    override fun unpair()
    {
        picks.clear()
        drafts.clear()
        _pairing.value = null
        _screen.value = Screen.Pair
    }

    override val machines = MutableStateFlow(listOf(
        PhoneMachine("vivo", "vivobook", "vivobook.tailnet.ts.net", current = true),
        PhoneMachine("mac", "MacBook Pro", "relay.example", current = false),
    ))

    override fun openMachine(id: String)
    {
        machines.value = machines.value.map { it.copy(current = it.id == id) }
        _host.value = _host.value?.copy(name = machines.value.first { it.current }.name)
        _screen.value = Screen.Projects
    }

    private var bigChat: SessionSummary? = null

    fun enableBigChat()
    {
        val summary = sampleSessions.first().copy(
            id = "bigchat", title = "2,000 blocks", pinned = false, needsInput = false,
        )
        bigChat = summary
        _sessions.value = listOf(summary) + sampleSessions
    }

    private fun bigSession(summary: SessionSummary): HostSession
    {
        val blocks = List(2_000) { i ->
            val id = "demo-$i"
            when {
                i == 1_999 -> Block(id, "assistant", "Reviewing changes", streaming = true)
                i == 1_980 -> {
                    val code = (1..300).joinToString("\n") { "let value$it = transform(input: sample$it, index: $it)" }
                    Block(id, "assistant", "```swift\n$code\n```")
                }
                i % 5 == 0 -> Block(id, "user", "Check the changes in file $i and run its tests.")
                i % 5 == 1 -> Block(id, "reasoning", "Looking for the test target and build settings.")
                i % 5 == 2 -> Block(id, "tool", tool = ToolInfo(
                    callId = id, title = "swift test --filter Case$i", status = "completed", detail = "Tests passed",
                ))
                i % 5 == 3 -> Block(id, "assistant", "## File $i\n\n**Verified** the changes.\n- Build passed\n- Tests passed")
                else -> Block(id, "system", "Run completed")
            }
        }
        return sampleSession.copy(
            meta = sampleSession.meta.copy(id = summary.id, title = summary.title, pendingQuestion = null),
            blocks = blocks, runId = "demo-run", revision = summary.revision,
        )
    }

    private val replyWords by lazy {
        ("in the chat view. I’ll start with the first screen of messages, then scroll back through the history " +
            "while the reply is still arriving. The heading should stay in place as the text wraps onto more " +
            "lines. When I return to the bottom, the last line should stay just above the keyboard. " +
            "Next I’ll run the same check with a longer block of Swift code, adding each result as it comes in.").split(' ')
    }

    fun advanceBigChat()
    {
        val summary = bigChat ?: return
        val current = _session.value ?: return
        if (current.meta.id != summary.id || current.status != "running" || _screen.value !is Screen.Chat) {
            return
        }
        val revision = current.revision + 1
        val blocks = current.blocks.toMutableList()
        val i = blocks.indexOfLast { it.streaming }
        if (i >= 0) {
            val step = ((revision - summary.revision) % (replyWords.size + 301)).toInt()
            val line = step - replyWords.size
            val previous = blocks[i].text
            val text = when {
                step == 0 -> "Reviewing changes"
                line <= 0 -> "$previous ${replyWords[step - 1]}"
                else -> {
                    val prefix = if (line == 1) "$previous\n\n```swift" else previous
                    val suffix = if (line == 300) "\n```" else ""
                    "$prefix\nlet value$line = transform(input: sample$line, index: $line)$suffix"
                }
            }
            blocks[i] = blocks[i].copy(text = text)
            _session.value = current.copy(blocks = blocks, revision = revision)
        }
    }

    override fun openProject(project: HostProject)
    {
        if (_sessions.value?.firstOrNull()?.projectId != project.id) {
            val prefix = project.machine?.let { "node:${it.id}:" }.orEmpty()
            _sessions.value = listOfNotNull(bigChat?.takeIf { it.projectId == project.id }) +
                sampleSessions.map { it.copy(id = prefix + it.id, projectId = project.id) }
        }
        _screen.value = Screen.Sessions(project)
    }

    override fun openSession(summary: SessionSummary)
    {
        if (_session.value?.meta?.id != summary.id || _session.value?.projectId != summary.projectId) {
            _session.value = if (summary.id == bigChat?.id) {
                bigSession(summary)
            } else {
                val session = sampleSession.copy(
                    projectId = summary.projectId,
                    meta = sampleSession.meta.copy(id = summary.id, title = summary.title, cwd = folder(summary.projectId)),
                )
                if (summary.id == "sess-3") {
                    session.copy(
                        meta = session.meta.copy(pendingQuestion = null, busy = false),
                        blocks = session.blocks + Block("b-decisions", "assistant", """
                            - **Decisions for you:**
                              - Ship the phone cards now?
                                - [ ] Ship now (recommended): goes out today
                                - [ ] Wait: after the [review](https://example.com/review)
                              - Which view opens first?
                                - [ ] Chats (recommended): see who needs you
                                - [ ] Projects: start with a folder
                        """.trimIndent()),
                        runId = null,
                        status = "idle",
                    )
                } else {
                    session
                }
            }
        }
        if (_screen.value !is Screen.Chat) {
            under = _screen.value
        }
        _screen.value = Screen.Chat(
            projectId = summary.projectId,
            sessionId = summary.id,
            title = summary.title,
        )
    }

    private fun folder(projectId: String): String = _projects.value?.find { it.id == projectId }?.cwd.orEmpty()

    private var under: Screen? = null

    override val feed = MutableStateFlow(demoFeed(now))

    override fun openTab(tab: Screen)
    {
        _screen.value = tab
    }

    override fun openChat(chat: FeedChat)
    {
        reach(chat.machineId, chat.machine, chat.offline)
        openSession(SessionSummary(chat.row.id, chat.row.projectId, chat.row.title, chat.row.harness, chat.row.model))
    }

    override fun openProject(project: FeedProject)
    {
        reach(project.machineId, project.machine, project.offline)
        openProject(project.project)
    }

    private fun reach(id: String, machine: String, offline: Boolean)
    {
        machines.value = NAMES.map { (key, name) -> PhoneMachine(key, name, "", current = key == id) }
        _projects.value = feed.value.projects.filter { it.machineId == id }.map { it.project }
        _host.value = _host.value?.copy(name = machine)
        _link.value = if (offline) Link.Offline("Can't reach $machine") else Link.Online
    }

    override fun approve(chat: FeedChat, decision: Decision) = answered(chat)

    override fun answer(chat: FeedChat, answers: Map<String, List<String>>, custom: Map<String, String>) = answered(chat)

    private fun answered(chat: FeedChat)
    {
        val now = feed.value
        feed.value = now.copy(
            needsYou = now.needsYou.filter { it.id != chat.id },
            working = listOf(chat.copy(row = chat.row.copy(needsInput = false, request = null, line = "Going on")))
                + now.working,
        )
    }

    override fun back(): Boolean
    {
        return when (val current = _screen.value) {
            is Screen.Chat -> {
                _screen.value = under
                    ?: Screen.Sessions(sampleProjects.firstOrNull { it.id == current.projectId } ?: sampleProjects.first())
                true
            }

            is Screen.Sessions, Screen.Recall -> {
                _screen.value = Screen.Projects
                true
            }

            Screen.Projects, Screen.Chats, Screen.Pair -> false
        }
    }

    override fun refresh()
    {
        if (_screen.value == Screen.Recall) {
            recall.value = recall.value.copy(offline = false, pending = 0)
            return
        }
        _notice.value = "Refreshed"
    }

    override val newSession: StateFlow<NewSessionState?> = _newSession.asStateFlow()

    override fun openNewSession()
    {
        if (_screen.value is Screen.Sessions) {
            openSheet(null)
        }
    }

    override fun openNewChat(project: FeedProject?)
    {
        openSheet(project ?: feed.value.projects.first())
    }

    private fun openSheet(project: FeedProject?)
    {
        val firstClaudeId = sampleCatalog.models["claude"]!!.first().id
        _newSession.value = NewSessionState(
            draftKey = "new-chat",
            project = project,
            catalog = sampleCatalog,
            harnesses = listOf("claude", "codex", "opencode"),
            pick = NewSessionPick(
                harness = "claude",
                model = firstClaudeId,
                modelSettings = mapOf("effort" to "high"),
            ),
            loading = false,
        )
    }

    override fun pickNewSession(pick: NewSessionPick)
    {
        _newSession.value = _newSession.value?.copy(pick = pick)
    }

    override fun closeNewSession()
    {
        _newSession.value = null
    }

    override fun startNewSession(firstMessage: String)
    {
        val state = _newSession.value ?: return
        val project = state.project?.project ?: (_screen.value as? Screen.Sessions)?.project ?: return
        val pick = state.pick ?: return
        if (state.starting) {
            return
        }
        _newSession.value = state.copy(starting = true, error = null)
        val newId = "sess-${Clock.System.now().toEpochMilliseconds()}"
        val title = firstMessage.lineSequence().firstOrNull()?.trim()?.take(80)?.takeIf { it.isNotEmpty() }
            ?: "New session"
        val summary = SessionSummary(
            id = newId,
            projectId = project.id,
            title = title,
            harness = pick.harness,
            model = pick.model,
            status = "idle",
            revision = 0,
            updatedAt = Clock.System.now().toEpochMilliseconds(),
        )
        val currentList = _sessions.value.orEmpty()
        _sessions.value = listOf(summary) + currentList
        drafts.remove(state.draftKey)
        _newSession.value = null
        under = _screen.value
        _screen.value = Screen.Chat(
            projectId = summary.projectId,
            sessionId = summary.id,
            title = summary.title,
        )
        _session.value = HostSession(
            meta = SessionMeta(
                id = newId,
                title = title,
                harness = pick.harness,
                model = pick.model,
                cwd = folder(summary.projectId),
            ),
            blocks = if (firstMessage.isNotBlank()) {
                listOf(
                    Block(
                        id = "b-user-1",
                        role = "user",
                        text = firstMessage,
                    ),
                )
            } else {
                emptyList()
            },
            projectId = project.id,
            revision = 0,
            runId = null,
            status = "idle",
            updatedAt = Clock.System.now().toEpochMilliseconds(),
        )
    }

    override val unsent: StateFlow<Map<String, Unsent>> = MutableStateFlow(emptyMap())
    override val pendingReplies: StateFlow<Set<ReplyKey>> = MutableStateFlow(emptySet())

    override fun takeUnsent(sessionId: String): String? = null

    private val picks = mutableMapOf<String, DraftPicks>()
    private val drafts = mutableMapOf<String, String>()

    override fun picks(sessionId: String): DraftPicks = picks.getOrPut(sessionId, ::DraftPicks)

    override fun draft(sessionId: String): String = drafts[sessionId].orEmpty()

    override fun saveDraft(sessionId: String, text: String)
    {
        drafts[sessionId] = text
    }

    override fun send(text: String)
    {
        val current = _session.value ?: return
        val nextBlock = Block(
            id = "b-user-${current.blocks.size + 1}",
            role = "user",
            text = text,
        )
        _session.value = current.copy(blocks = current.blocks + nextBlock)
    }

    override fun stop(runId: String)
    {
        val current = _session.value ?: return
        _session.value = current.copy(
            status = "interrupted",
            meta = current.meta.copy(busy = false),
        )
    }

    override fun approve(runId: String, requestId: Int, decision: Decision)
    {
        val current = _session.value ?: return
        val decided = if (decision == Decision.Allow) "allow" else "deny"
        val updated = current.blocks.map { block ->
            if (block.approval?.requestId == requestId) {
                block.copy(approval = block.approval.copy(decided = decided))
            } else {
                block
            }
        }
        _session.value = current.copy(blocks = updated)
    }

    override fun answer(runId: String, requestId: Int, answers: Map<String, List<String>>, custom: Map<String, String>)
    {
        val current = _session.value ?: return
        if (current.meta.pendingQuestion?.requestId == requestId) {
            _session.value = current.copy(meta = current.meta.copy(pendingQuestion = null))
            _notice.value = "Answer sent"
        }
    }

    override fun skipQuestion(runId: String, requestId: Int)
    {
        val current = _session.value ?: return
        if (current.meta.pendingQuestion?.requestId == requestId) {
            _session.value = current.copy(meta = current.meta.copy(pendingQuestion = null))
        }
    }

    override fun showNotice(message: String)
    {
        _notice.value = message
    }

    override fun dismissNotice()
    {
        _notice.value = null
    }

    private val demoScope by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) }
    private val demoMachine by lazy { demoMachine() }
    private val awake = MutableStateFlow(true)
    private val demoChanges = object : ChangesKeeper
    {
        override var message = ""

        override fun over(model: ChangesModel) = Unit

        override fun failed(said: String) = showNotice(said)
    }

    override fun changes(machineId: String, projectId: String, cwd: String?): ChangesModel? =
        ChangesModel(demoMachine, demoScope, WorkFolder(projectId, cwd), demoChanges)

    override fun files(machineId: String, projectId: String, cwd: String?): FilesModel? =
        FilesModel(demoMachine, demoScope, WorkFolder(projectId, cwd))

    override fun terminal(machineId: String, projectId: String, cwd: String?): TerminalModel? =
        TerminalModel(demoMachine, demoScope, WorkFolder(projectId, cwd), awake, ::showNotice)

    override fun newProject(machineId: String): NewProjectModel? =
        NewProjectModel(demoMachine, demoScope, awake) { project ->
            FeedProject(machineId, NAMES[machineId].orEmpty(), project, offline = false, needsYou = 0, working = 0,
                rights = ProjectRights(files = true, edit = true, terminal = true))
        }

    override fun modelDisplayName(projectId: String, harness: String, modelId: String?): String
    {
        val catalog = _newSession.value?.catalog ?: sampleCatalog
        return modelDisplayName(catalog, harness, modelId)
    }
}
