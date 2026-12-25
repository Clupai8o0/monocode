package com.clupai.monocode.ui

import com.clupai.monocode.core.Link
import com.clupai.monocode.core.ProjectCopy
import com.clupai.monocode.core.SourceRepo
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.model.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NewProjectTest
{
    @Test
    fun `a link or owner and name can be copied`()
    {
        for (text in listOf("https://github.com/a/b", "git@github.com:a/b.git", "ssh://git@host/a/b", "owner/name")) {
            assertTrue(text, fitsLink(text))
        }
        for (text in listOf("", "monocode", "a/b/c", "/name", "owner/", "two words/name", "https://")) {
            assertFalse(text, fitsLink(text))
        }
    }

    @Test
    fun `searching looks at names and descriptions, and offers no copy of what is listed`()
    {
        val repos = listOf(SourceRepo("sam/weather", "Rain and sun"), SourceRepo("sam/recall"))
        assertEquals(repos, foundRepos("", repos))
        assertEquals(listOf(repos[0]), foundRepos("RAIN", repos))
        assertEquals(listOf(repos[1]), foundRepos("recall", repos))
        assertFalse(offersCopy("Sam/Weather", foundRepos("Sam/Weather", repos)))
        assertTrue(offersCopy("sam/weath", foundRepos("sam/weath", repos)))
        assertFalse(offersCopy("weather", foundRepos("weather", repos)))
    }

    @Test
    fun `a new project goes to the picked machine, else to one that answers`()
    {
        val off = machine("Studio", Link.Offline("gone"))
        val on = machine("Laptop")
        assertEquals(on, projectMachine(listOf(off, on), null))
        assertEquals(off, projectMachine(listOf(off, on), off.id))
        assertEquals(on, projectMachine(listOf(off, on), "gone"))
        assertEquals(off, projectMachine(listOf(off), null))
        assertNull(projectMachine(emptyList(), null))
    }

    @Test
    fun `paths start at home`()
    {
        assertEquals("~/projects", "/Users/sam/projects".fromHome())
        assertEquals("~", "/home/sam".fromHome())
        assertEquals("/srv/home/sam", "/srv/home/sam".fromHome())
    }

    @Test
    fun `it says why repositories are missing and how a copy goes`()
    {
        assertNull(githubText("ready", "Mac"))
        assertTrue(githubText("signedOut", "Mac")!!.startsWith("Mac isn't signed in to GitHub"))
        assertTrue(githubText("missing", "Mac")!!.startsWith("Mac doesn't have"))
        assertEquals("Your repositories can't be listed right now. A link still works.", githubText("failed", "Mac"))
        val copy = ProjectCopy("1", "weather", "/w", "running")
        assertEquals("Copying", copyText(copy))
        assertEquals("Copying, 40%", copyText(copy.copy(percent = 40)))
        assertEquals("It couldn't be copied.", copyText(copy.copy(state = "failed")))
        assertEquals("No room", copyText(copy.copy(state = "failed", error = "No room")))
    }

    @Test
    fun `the page opens from the projects only, and its project follows it`()
    {
        val model = FakePhoneModel(Screen.Chats)
        val ui = PhoneUi(model)
        ui.addProject()
        assertFalse(ui.addingProject)
        ui.select(HomeTab.Projects)
        ui.addProject()
        assertTrue(ui.addingProject)
        ui.back()
        assertFalse(ui.addingProject)
        assertEquals(Screen.Projects, model.screen.value)
        ui.addProject()
        val made = model.feed.value.projects.last()
        ui.added(made)
        assertFalse(ui.addingProject)
        assertEquals(made.project.id, (model.screen.value as Screen.Sessions).project.id)
        assertEquals("Add one with the plus button.", noProjectsText(mayAdd = true))
        assertEquals("Add one in MonoCode on your computer.", noProjectsText(mayAdd = false))
    }

    @Test
    fun `an app that comes back on the chats comes back without the new project page`()
    {
        val ui = PhoneUi(FakePhoneModel(Screen.Chats), addingProject = true)
        ui.shown(Screen.Chats)
        assertFalse(ui.addingProject)
        val there = PhoneUi(FakePhoneModel(Screen.Projects), addingProject = true)
        there.shown(Screen.Projects)
        assertTrue(there.addingProject)
    }
}
