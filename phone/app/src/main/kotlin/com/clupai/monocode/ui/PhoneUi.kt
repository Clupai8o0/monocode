package com.clupai.monocode.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import com.clupai.monocode.core.ChatFolder
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.FeedChat
import com.clupai.monocode.model.FeedProject
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.ProjectRights
import com.clupai.monocode.model.Screen

enum class HomeTab
{
    Chats,
    Projects,
    More,
}

/** The parts of a project's page. A chat's folder has all but the first. */
enum class FolderPart
{
    Chats,
    Changes,
    Files,
}

/** A folder to look into, and what this phone may do in it. */
data class WorkPlace(
    val machineId: String,
    val machine: String,
    val projectId: String,
    val name: String,
    /** A chat's own copy. Null is the project's folder. */
    val cwd: String?,
    val rights: ProjectRights,
)

/** Where the chat works. Null until that is known, when the folder is gone, and when the phone may do nothing in it. */
internal fun workPlace(projects: List<FeedProject>, machineId: String?, projectId: String, folder: ChatFolder?): WorkPlace?
{
    val project = projects.firstOrNull { it.machineId == machineId && it.project.id == projectId }
    if (folder == null || project == null || !project.rights.files && !project.rights.terminal) {
        return null
    }
    return WorkPlace(project.machineId, project.machine, projectId, project.project.displayName, folder.cwd, project.rights)
}

/** The folder page over the chat [sessionId]. It goes when that chat goes. */
data class OpenFolder(val sessionId: String, val place: WorkPlace, val part: FolderPart)

/** The terminal page over the page with the key [over]. It goes when that page goes. */
data class ShellPlace(val over: String, val place: WorkPlace)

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
    data class Folder(val open: OpenFolder) : Page(3, "folder/${open.sessionId}")
    data class Terminal(val open: ShellPlace) : Page(4, "terminal/${open.over}")
}

internal fun pageFor(
    screen: Screen,
    machinesOpen: Boolean,
    coursesOpen: Boolean,
    folder: OpenFolder? = null,
    terminal: ShellPlace? = null,
): Page
{
    val page = pageUnder(screen, machinesOpen, coursesOpen, folder)
    return if (terminal?.over == page.key) Page.Terminal(terminal) else page
}

private fun pageUnder(
    screen: Screen,
    machinesOpen: Boolean,
    coursesOpen: Boolean,
    folder: OpenFolder?,
): Page = when (screen) {
    Screen.Pair -> Page.Pair
    Screen.Chats, Screen.Projects -> if (machinesOpen) Page.Machines else Page.Home
    Screen.Recall -> if (coursesOpen) Page.Courses else Page.Recall
    is Screen.Sessions -> Page.Project(screen.project)
    is Screen.Chat -> if (folder?.sessionId == screen.sessionId) Page.Folder(folder) else Page.Chat(screen)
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
    addingProject: Boolean = false,
    folder: OpenFolder? = null,
    terminal: ShellPlace? = null,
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
    /** The page that puts a project on a machine is up. */
    var addingProject by mutableStateOf(addingProject)
        private set
    /** The changes and files a chat works on, open over that chat. */
    var folder by mutableStateOf(folder)
        private set
    /** A terminal, open over a project, a chat or a chat's folder. */
    var terminal by mutableStateOf(terminal)
        private set

    internal val page: Page get() = pageFor(model.screen.value, machinesOpen, coursesOpen, folder, terminal)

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

    fun addProject()
    {
        if (model.screen.value == Screen.Projects) {
            addingProject = true
        }
    }

    fun closeNewProject()
    {
        addingProject = false
    }

    /** The project is on its machine: its page takes the place of the one that asked for it. */
    fun added(project: FeedProject)
    {
        if (addingProject) {
            addingProject = false
            open(project)
        }
    }

    fun openFolder(chat: Screen.Chat, place: WorkPlace, part: FolderPart)
    {
        val now = model.screen.value as? Screen.Chat
        if (now?.sessionId == chat.sessionId && folder == null) {
            folder = OpenFolder(chat.sessionId, place, part)
        }
    }

    fun openTerminal(place: WorkPlace)
    {
        val under = page
        // A second tap while the page slides in must not open another.
        if (under is Page.Project || under is Page.Chat || under is Page.Folder) {
            terminal = ShellPlace(under.key, place)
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
        if ((screen as? Screen.Chat)?.sessionId != folder?.sessionId) {
            folder = null
        }
        if (pageFor(screen, machinesOpen, coursesOpen, folder, terminal) !is Page.Terminal) {
            terminal = null
        }
        when (screen) {
            Screen.Pair -> {
                tab = HomeTab.Chats
                machinesOpen = false
                coursesOpen = false
                addingMachine = false
                addingProject = false
                project = null
            }
            Screen.Chats, Screen.Projects -> {
                coursesOpen = false
                if (screen == Screen.Chats) {
                    // The page lies over Projects. An app that was closed for memory comes back on Chats without it.
                    addingProject = false
                }
                if (tab != HomeTab.More) {
                    tab = if (screen == Screen.Chats) HomeTab.Chats else HomeTab.Projects
                }
            }
            Screen.Recall -> Unit
            is Screen.Sessions, is Screen.Chat -> {
                // A chat can open from a link or a new chat while one of these is up.
                machinesOpen = false
                coursesOpen = false
                addingProject = false
            }
        }
    }

    /** False at the first screen, where back belongs to the system. */
    val canGoBack: Boolean get() = addingMachine || addingProject || model.newSession.value != null || !atHome && !atPair ||
        machinesOpen || atHome && tab != HomeTab.Chats

    fun back()
    {
        when {
            addingMachine -> {
                if (!model.pairingBusy.value) {
                    addingMachine = false
                }
            }
            addingProject -> addingProject = false
            model.newSession.value != null -> model.closeNewSession()
            terminal != null -> terminal = null
            folder != null -> folder = null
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

private fun WorkPlace.saved(): List<Any?> =
    listOf(machineId, machine, projectId, name, cwd, rights.files, rights.edit, rights.terminal)

private fun placeFrom(saved: List<Any?>): WorkPlace = WorkPlace(
    saved[0] as String,
    saved[1] as String,
    saved[2] as String,
    saved[3] as String,
    saved[4] as String?,
    ProjectRights(saved[5] as Boolean, saved[6] as Boolean, saved[7] as Boolean),
)

internal fun OpenFolder?.saved(): List<Any?> = this?.run { listOf(sessionId, part.name) + place.saved() }.orEmpty()

internal fun folderFrom(saved: List<Any?>): OpenFolder? =
    if (saved.isEmpty()) null
    else OpenFolder(saved[0] as String, placeFrom(saved.drop(2)), FolderPart.valueOf(saved[1] as String))

internal fun ShellPlace?.saved(): List<Any?> = this?.run { listOf(over) + place.saved() }.orEmpty()

internal fun terminalFrom(saved: List<Any?>): ShellPlace? =
    if (saved.isEmpty()) null else ShellPlace(saved[0] as String, placeFrom(saved.drop(1)))

@Composable
fun rememberPhoneUi(model: PhoneModel): PhoneUi = rememberSaveable(
    model,
    saver = listSaver<PhoneUi, Any?>(
        save = {
            listOf(it.tab.name, it.machinesOpen, it.coursesOpen, it.addingMachine, it.addingProject, it.folder.saved(),
                it.terminal.saved())
        },
        restore = {
            PhoneUi(model, HomeTab.valueOf(it[0] as String), it[1] as Boolean, it[2] as Boolean, it[3] as Boolean,
                // An app that was closed for memory comes back on Chats, where this page doesn't belong.
                it[4] as Boolean && model.screen.value == Screen.Projects, folderFrom(it[5] as List<Any?>),
                terminalFrom(it[6] as List<Any?>))
        },
    ),
) { PhoneUi(model) }
