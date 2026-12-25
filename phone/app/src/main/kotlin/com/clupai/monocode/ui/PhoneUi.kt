package com.clupai.monocode.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.FeedChat
import com.clupai.monocode.model.FeedProject
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.Screen

enum class HomeTab
{
    Chats,
    Projects,
    More,
}

/** One page of the app. [depth] says which way it slides in; [key] keeps its scroll position while it is covered. */
internal sealed class Page(val depth: Int, val key: String)
{
    data object Pair : Page(0, "pair")
    data object Home : Page(0, "home")
    data object Machines : Page(1, "machines")
    data object Recall : Page(1, "recall")
    data object Courses : Page(2, "courses")
    data class Project(val project: HostProject) : Page(1, "project/${project.id}")
    data class Chat(val chat: Screen.Chat) : Page(2, "chat/${chat.sessionId}")
}

internal fun pageFor(screen: Screen, machinesOpen: Boolean, coursesOpen: Boolean): Page = when (screen) {
    Screen.Pair -> Page.Pair
    Screen.Chats, Screen.Projects -> if (machinesOpen) Page.Machines else Page.Home
    Screen.Recall -> if (coursesOpen) Page.Courses else Page.Recall
    is Screen.Sessions -> Page.Project(screen.project)
    is Screen.Chat -> Page.Chat(screen)
}

/** A chat opens only when none is up, so a second row tapped while the first slides in does nothing. */
internal fun mayOpenChat(screen: Screen): Boolean = screen !is Screen.Chat

/** A page's Back counts once that page has slid into place, and only while it is still the current one. */
internal fun backCounts(pressedOn: String, current: String, slideDone: Boolean): Boolean =
    slideDone && pressedOn == current

/** Asked at the moment Back is tapped on a page. */
internal val LocalBackCounts = compositionLocalOf<() -> Boolean> { { true } }

/** Where the person is, beyond what [PhoneModel] knows: its screens have no More tab, machines page or courses page. */
@Stable
class PhoneUi(
    val model: PhoneModel,
    tab: HomeTab = if (model.screen.value == Screen.Projects) HomeTab.Projects else HomeTab.Chats,
    machinesOpen: Boolean = false,
    coursesOpen: Boolean = false,
    addingMachine: Boolean = false,
)
{
    var tab by mutableStateOf(tab)
        private set
    var machinesOpen by mutableStateOf(machinesOpen)
        private set
    var coursesOpen by mutableStateOf(coursesOpen)
        private set
    /** The page that connects one more machine is up. */
    var addingMachine by mutableStateOf(addingMachine)

    private var project: FeedProject? = null

    fun select(tab: HomeTab)
    {
        this.tab = tab
        when (tab) {
            HomeTab.Chats -> model.openTab(Screen.Chats)
            HomeTab.Projects -> model.openTab(Screen.Projects)
            HomeTab.More -> Unit
        }
    }

    fun openMachines()
    {
        if (atHome) {
            machinesOpen = true
        }
    }

    fun openCourses()
    {
        if (model.screen.value == Screen.Recall) {
            coursesOpen = true
        }
    }

    fun open(project: FeedProject)
    {
        // A second tap while the page slides in must not open another.
        if (model.screen.value == Screen.Projects) {
            this.project = project
            model.openProject(project)
        }
    }

    fun openChat(chat: FeedChat)
    {
        if (mayOpenChat(model.screen.value)) {
            model.openChat(chat)
        }
    }

    fun openSession(summary: SessionSummary)
    {
        if (mayOpenChat(model.screen.value)) {
            model.openSession(summary)
        }
    }

    /** The feed's version of the project page that is open. */
    fun opened(project: HostProject): FeedProject
    {
        val machine = model.machines.value.firstOrNull { it.current }
        return this.project?.takeIf { it.project.id == project.id }
            ?: model.feed.value.projects.firstOrNull { it.project.id == project.id && it.machineId == machine?.id }
            ?: FeedProject(machine?.id.orEmpty(), machine?.name.orEmpty(), project, offline = false, needsYou = 0, working = 0)
    }

    fun shown(screen: Screen)
    {
        when (screen) {
            Screen.Pair -> {
                tab = HomeTab.Chats
                machinesOpen = false
                coursesOpen = false
                addingMachine = false
                project = null
            }
            Screen.Chats, Screen.Projects -> {
                coursesOpen = false
                if (tab != HomeTab.More) {
                    tab = if (screen == Screen.Chats) HomeTab.Chats else HomeTab.Projects
                }
            }
            Screen.Recall -> Unit
            is Screen.Sessions, is Screen.Chat -> {
                // A chat can open from a link or a new chat while one of these is up.
                machinesOpen = false
                coursesOpen = false
            }
        }
    }

    /** False at the first screen, where back belongs to the system. */
    val canGoBack: Boolean get() = addingMachine || model.newSession.value != null || !atHome && !atPair ||
        machinesOpen || atHome && tab != HomeTab.Chats

    fun back()
    {
        when {
            addingMachine -> {
                if (!model.pairingBusy.value) {
                    addingMachine = false
                }
            }
            model.newSession.value != null -> model.closeNewSession()
            coursesOpen && model.screen.value == Screen.Recall -> coursesOpen = false
            machinesOpen && atHome -> machinesOpen = false
            atHome -> select(HomeTab.Chats)
            else -> model.back()
        }
    }

    fun remove(machine: String)
    {
        model.openMachine(machine)
        // unpair() forgets whichever machine is on screen, so be sure it is this one.
        if (model.machines.value.firstOrNull { it.current }?.id == machine) {
            model.unpair()
        }
    }

    private val atHome: Boolean get() = model.screen.value == Screen.Chats || model.screen.value == Screen.Projects
    private val atPair: Boolean get() = model.screen.value == Screen.Pair
}

@Composable
fun rememberPhoneUi(model: PhoneModel): PhoneUi = rememberSaveable(
    model,
    saver = listSaver(
        save = { listOf(it.tab.name, it.machinesOpen, it.coursesOpen, it.addingMachine) },
        restore = {
            PhoneUi(model, HomeTab.valueOf(it[0] as String), it[1] as Boolean, it[2] as Boolean, it[3] as Boolean)
        },
    ),
) { PhoneUi(model) }
