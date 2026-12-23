package com.clupai.monocode.model

import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.ProjectMachine
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

class ProjectMachineLabelTest
{
    @Test fun legacyProjectsUseThePairedHostAndOnlineMachinesHaveNoBanner()
    {
        val local = HostProject("p", "/p", "Project")
        val mac = ProjectMachine("m", "Mac")
        assertEquals("vivobook", local.machineLabel("vivobook"))
        assertEquals("Mac", local.copy(machine = mac).machineLabel("vivobook"))
        assertNull(mac.offlineMessage())
    }

    @Test fun offlineLabelUsesTheLocalClockAndDoesNotInventAnUnknownTime()
    {
        val seen = Instant.parse("2026-12-17T22:05:59Z").toEpochMilli()
        val mac = ProjectMachine("m", "Mac", online = false, lastSeenAt = seen)
        assertEquals("Mac offline since 09:05", mac.offlineMessage(ZoneOffset.ofHours(11)))
        assertEquals("Mac offline", mac.copy(lastSeenAt = 0).offlineMessage())
    }

    @Test fun openingAnOfflineSampleKeepsTheMachineThroughChatNavigation()
    {
        val model = FakePhoneModel()
        val project = model.projects.value!!.single { it.machine?.online == false }
        assertEquals(project.machine!!.offlineMessage(), project.machineLabel("vivobook"))
        model.openProject(project)
        model.openSession(model.sessions.value!!.first())
        assertEquals(project.id, (model.screen.value as Screen.Chat).projectId)
        assertEquals(project.id, model.session.value!!.projectId)
        assertTrue(model.back())
        assertEquals(Screen.Sessions(project), model.screen.value)
        val next = model.sessions.value!![1]
        model.openSession(next)
        assertEquals(next.id, model.session.value!!.meta.id)
        assertEquals(next.title, model.session.value!!.meta.title)
    }
}
