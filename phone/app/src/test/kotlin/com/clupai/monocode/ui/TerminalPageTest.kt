package com.clupai.monocode.ui

import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.model.ProjectRights
import com.clupai.monocode.model.Screen
import com.clupai.monocode.model.TerminalState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TerminalPageTest
{
    private val place = WorkPlace("m1", "Mac", "p1", "monocode", null, ProjectRights(files = true, terminal = true))

    @Test
    fun `it opens over a project and goes with it`()
    {
        val model = FakePhoneModel(Screen.Projects)
        val ui = PhoneUi(model)
        ui.openTerminal(place)
        assertNull("no project is open", ui.terminal)
        ui.open(model.feed.value.projects.first())
        val project = ui.page
        ui.openTerminal(place)
        assertTrue(ui.page is Page.Terminal && ui.page.depth > project.depth)
        // A second tap while it slides in does nothing.
        ui.openTerminal(place.copy(name = "other"))
        assertEquals(place, ui.terminal?.place)
        ui.shown(model.screen.value)
        assertNotNull(ui.terminal)
        assertTrue(ui.canGoBack)
        ui.back()
        assertEquals(project, ui.page)
        ui.openTerminal(place)
        ui.shown(Screen.Chats)
        assertNull(ui.terminal)
    }

    @Test
    fun `back goes from the terminal to the folder to the chat`()
    {
        val model = FakePhoneModel(Screen.Chats)
        val ui = PhoneUi(model)
        model.openSession(SessionSummary("sess-1", model.feed.value.projects.first().project.id, "One"))
        val chat = model.screen.value as Screen.Chat
        ui.openTerminal(place)
        assertEquals("chat/sess-1", ui.terminal?.over)
        ui.back()
        assertEquals(Page.Chat(chat), ui.page)
        ui.openFolder(chat, place, FolderPart.Files)
        ui.openTerminal(place)
        assertEquals("folder/sess-1", ui.terminal?.over)
        ui.back()
        assertTrue(ui.page is Page.Folder)
        ui.back()
        assertEquals(Page.Chat(chat), ui.page)
        // Another chat from a notification.
        ui.openTerminal(place)
        ui.shown(chat.copy(sessionId = "another"))
        assertNull(ui.terminal)
    }

    @Test
    fun `it comes back after the system closed the app`()
    {
        for (open in listOf(ShellPlace("project/p1", place), ShellPlace("chat/s1", place.copy(cwd = "/copy")))) {
            assertEquals(open, terminalFrom((open as ShellPlace?).saved()))
        }
        assertNull(terminalFrom((null as ShellPlace?).saved()))
    }

    @Test
    fun `one line says why nothing happens`()
    {
        assertNull(terminalLine(TerminalState("t1"), "Mac"))
        assertEquals("Mac can't be reached. It goes on there.",
            terminalLine(TerminalState("t1", offline = true), "Mac"))
        assertEquals("This terminal has ended.", terminalLine(TerminalState("t1", ended = true), "Mac"))
        assertEquals("No shell", terminalLine(TerminalState(problem = "No shell", offline = true), "Mac"))
    }
}
