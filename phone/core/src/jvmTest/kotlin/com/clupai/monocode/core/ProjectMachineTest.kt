package com.clupai.monocode.core

import org.junit.Assert.*
import org.junit.Test

class ProjectMachineTest
{
    @Test fun projectsDecodeWithAndWithoutMachineDetails()
    {
        val projects = HostJson.decodeFromString<List<HostProject>>(
            """[
                {"id":"legacy","cwd":"/p","name":"Project"},
                {"id":"hub","cwd":"/q","name":"Local","machine":{"id":"v","name":"vivobook"}},
                {"id":"node:m:p","cwd":"/p","name":"Project",
                 "machine":{"id":"m","name":"Mac","online":false,"lastSeenAt":1797508000000}}
            ]""",
        )
        assertNull(projects[0].machine)
        assertEquals(ProjectMachine("v", "vivobook", online = true, lastSeenAt = 0), projects[1].machine)
        assertEquals(ProjectMachine("m", "Mac", online = false, lastSeenAt = 1797508000000L), projects[2].machine)
    }
}
