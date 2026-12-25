package com.clupai.monocode.ui

import com.clupai.monocode.core.ChatFolder
import com.clupai.monocode.core.GitFile
import com.clupai.monocode.core.GitIndex
import com.clupai.monocode.core.SessionSummary
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.model.PatchLine
import com.clupai.monocode.model.PatchMark
import com.clupai.monocode.model.PatchView
import com.clupai.monocode.model.ProjectRights
import com.clupai.monocode.model.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FolderPageTest
{
    private val looks = feedProject("m1", "monocode", "p1").copy(rights = ProjectRights(files = true, edit = true))
    private val place = WorkPlace("m1", "m1", "p1", "monocode", "/copy", looks.rights)

    @Test
    fun `a chat leads to its folder only when the phone may look into it`()
    {
        assertEquals(place, workPlace(listOf(looks), "m1", "p1", ChatFolder("/copy")))
        // Null is the project's own folder, and still a folder.
        assertEquals(place.copy(cwd = null), workPlace(listOf(looks), "m1", "p1", ChatFolder(null)))
        assertNull(workPlace(listOf(looks), "m1", "p1", null))
        assertNull(workPlace(listOf(looks), "m2", "p1", ChatFolder(null)))
        assertNull(workPlace(listOf(looks), "m1", "p2", ChatFolder(null)))
        // A terminal alone has no page here yet.
        val terminal = looks.copy(rights = ProjectRights(terminal = true))
        assertNull(workPlace(listOf(terminal), "m1", "p1", ChatFolder(null)))
        assertNull(workPlace(listOf(looks.copy(rights = ProjectRights())), "m1", "p1", ChatFolder(null)))
    }

    @Test
    fun `the folder page shows only over its own chat`()
    {
        val chat = Screen.Chat("p1", "s1", "Title")
        val open = OpenFolder("s1", place, FolderPart.Files)
        assertEquals(Page.Folder(open), pageFor(chat, false, false, open))
        val other = Screen.Chat("p1", "s2", "Other")
        assertEquals(Page.Chat(other), pageFor(other, false, false, open))
        assertEquals(Page.Home, pageFor(Screen.Chats, false, false, open))
        assertTrue(Page.Folder(open).depth > Page.Chat(chat).depth)
    }

    @Test
    fun `back leaves the folder before the chat, and the folder goes with its chat`()
    {
        val model = FakePhoneModel(Screen.Chats)
        val ui = PhoneUi(model)
        val project = model.feed.value.projects.first()
        model.openSession(SessionSummary("sess-1", project.project.id, "One"))
        val chat = model.screen.value as Screen.Chat
        ui.openFolder(chat, place, FolderPart.Changes)
        // A second tap while it slides in does nothing.
        ui.openFolder(chat, place, FolderPart.Files)
        assertEquals(FolderPart.Changes, ui.folder?.part)
        assertTrue(ui.canGoBack)
        ui.shown(chat)
        assertNotNull(ui.folder)
        ui.back()
        assertNull(ui.folder)
        assertEquals(chat, model.screen.value)
        ui.openFolder(chat, place, FolderPart.Files)
        ui.shown(chat.copy(sessionId = "another"))
        assertNull(ui.folder)
    }

    @Test
    fun `the folder page comes back after the system closed the app`()
    {
        for (open in listOf(OpenFolder("s1", place, FolderPart.Files), OpenFolder("s1", place.copy(cwd = null), FolderPart.Changes))) {
            assertEquals(open, folderFrom((open as OpenFolder?).saved()))
        }
        assertNull(folderFrom((null as OpenFolder?).saved()))
    }

    @Test
    fun `files and their lines make one flat list`()
    {
        val same = PatchLine(PatchMark.SAME, 1, "a")
        val added = PatchLine(PatchMark.ADDED, 2, "b")
        val files = listOf(GitFile("a/One.kt", "modified", 1, 0), GitFile("Two.kt", "added", 3, 0), GitFile("pic.png", "modified", 0, 0))
        val rows = changeRows(files, mapOf(
            "a/One.kt" to PatchView(listOf(same, added)),
            "pic.png" to PatchView(emptyList(), "A picture"),
        ))
        assertEquals(
            listOf(
                ChangeRow.File(files[0], open = true),
                ChangeRow.Line("a/One.kt", 0, same, first = true, last = false),
                ChangeRow.Line("a/One.kt", 1, added, first = false, last = true),
                ChangeRow.File(files[1], open = false),
                ChangeRow.File(files[2], open = true),
                ChangeRow.Note("pic.png", "A picture"),
            ),
            rows,
        )
        assertEquals(rows.size, rows.map { it.key }.distinct().size)
        // The list can't hold one path twice.
        assertEquals(1, changeRows(listOf(files[1], files[1]), emptyMap()).size)
    }

    @Test
    fun `a file says what happened to it and where it is`()
    {
        assertEquals("New · core/ui", changeDetail(GitFile("core/ui/A.kt", "untracked", 1, 0)))
        assertEquals("New", changeDetail(GitFile("A.kt", "added", 1, 0)))
        assertEquals("Deleted · core", changeDetail(GitFile("core/A.kt", "deleted", 0, 4)))
        assertEquals("core", changeDetail(GitFile("core/A.kt", "modified", 1, 1)))
        assertEquals("", changeDetail(GitFile("A.kt", "modified", 1, 1)))
    }

    @Test
    fun `lines are read out with what happened to them`()
    {
        assertEquals("Added, line 4: x", spokenLine(PatchLine(PatchMark.ADDED, 4, "x")))
        assertEquals("Removed, line 4: x", spokenLine(PatchLine(PatchMark.REMOVED, 4, "x")))
        assertEquals("Line 4: x", spokenLine(PatchLine(PatchMark.SAME, 4, "x")))
        assertEquals("Lines left out", spokenLine(PatchLine(PatchMark.GAP, 0, "")))
    }

    @Test
    fun `the next step says what it takes along`()
    {
        assertEquals("Commit 1 file", commitTitle(1))
        assertEquals("Commit 3 files", commitTitle(3))
        val index = GitIndex(branch = "cards", defaultBranch = "origin/main")
        assertEquals("cards", pushDetail(index))
        assertEquals("1 commit on cards", pushDetail(index.copy(ahead = 1, aheadOfDefault = 5)))
        assertEquals("5 commits on cards", pushDetail(index.copy(aheadOfDefault = 5)))
        assertNull(pushDetail(GitIndex()))
        assertEquals("cards into main", pullRequestDetail(index))
        assertEquals("cards into the main branch", pullRequestDetail(index.copy(defaultBranch = null)))
        assertNull(pullRequestDetail(GitIndex()))
        assertEquals("Nothing left to commit.", noChangesText(isRepository = true))
        assertFalse(noChangesText(isRepository = false) == noChangesText(isRepository = true))
    }
}
