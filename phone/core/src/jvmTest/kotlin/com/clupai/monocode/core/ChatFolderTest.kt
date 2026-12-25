package com.clupai.monocode.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ChatFolderTest
{
    private val project = HostProject("p", "/code/app", "app")

    @Test fun aChatWorksInTheProjectOrInItsOwnCopy()
    {
        assertEquals(ChatFolder(null), SessionMeta("s", cwd = "/code/app").folder(project))
        assertEquals(ChatFolder("/copies/one"), SessionMeta("s", cwd = "/copies/one").folder(project))
        assertEquals(ChatFolder("/copies/one"),
            SessionMeta("s", cwd = "/code/app", worktreeCwd = "/copies/one").folder(project))
    }

    @Test fun aFolderThatIsGoneOrNotKnownIsNotTheProjects()
    {
        assertNull(SessionMeta("s", cwd = "/code/app", worktreeCwd = "/copies/one", worktreeRemoved = true).folder(project))
        assertNull(SessionMeta("s").folder(project))
    }
}
