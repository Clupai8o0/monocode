package com.clupai.monocode.ui

import com.clupai.monocode.core.HostModel
import com.clupai.monocode.core.ModelCatalog
import com.clupai.monocode.core.ModelSetting
import com.clupai.monocode.core.NewSessionPick
import com.clupai.monocode.core.RUNTIME_MODES
import com.clupai.monocode.core.ProjectMachine
import com.clupai.monocode.core.ProjectLook
import com.clupai.monocode.core.SettingChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentTest
{
    private val names = listOf("", "a", "monocode", "Monocode", "café", "🚀", "x".repeat(10_000))

    @Test
    fun aProjectUsesItsIconWhenReadyAndKeepsEachKnownPartOfItsSprite()
    {
        val hash = "d".repeat(64)
        val look = ProjectLook("#1234ab", "8000000000000001", hash)
        val sprite = Mascot.picture("/monocode", look, emptySet())
        assertEquals(0xff1234abL, sprite.color)
        assertEquals(0x8000000000000001uL, sprite.bits)
        assertNull(sprite.icon)
        assertEquals(hash, Mascot.picture("/monocode", look, setOf(hash)).icon)
        val guess = Mascot.picture("/monocode", null, emptySet())
        assertEquals(0xff459bf7L, guess.color)
        assertEquals(0x247edbff7e5aa500uL, guess.bits)
        assertEquals(guess.bits, Mascot.picture("/monocode", look.copy(sprite = null), emptySet()).bits)
        assertEquals(guess.color, Mascot.picture("/monocode", look.copy(color = null), emptySet()).color)
    }

    @Test
    fun aSharedIconIsDecodedOnceEvenIfOtherIconsArrive()
    {
        var count = 0
        val icons = ProjectImages { bytes ->
            count++
            bytes.firstOrNull()
        }
        val bytes = mapOf("a" to byteArrayOf(7), "b" to byteArrayOf())
        assertEquals(mapOf("a" to 7.toByte()), icons.update(bytes))
        icons.update(bytes + ("c" to byteArrayOf(8)))
        assertEquals(3, count)
        assertTrue(icons.update(emptyMap()).isEmpty())
    }

    @Test
    fun mascotSeedIsTheFolderName()
    {
        assertEquals("monocode", Mascot.seed("/Users/me/monocode"))
        assertEquals("monocode", Mascot.seed("  /Users/me/monocode//  "))
        assertEquals("plain", Mascot.seed("plain"))
        assertEquals("/", Mascot.seed("/"))
        assertEquals("", Mascot.seed("   "))
    }

    @Test
    fun mascotPicksStayInRange()
    {
        for (name in names + (0..500).map { "project-$it" }) {
            assertTrue(Mascot.colorIndex(name) in 1 until MascotTable.colors.size)
            assertTrue(Mascot.spriteIndex(name) in MascotTable.sprites.indices)
        }
    }

    @Test
    fun mascotPicksAreFixedByTheName()
    {
        // The Mac picks from the same hashes, so these must not move.
        assertEquals(1, Mascot.colorIndex(""))
        assertEquals(0, Mascot.spriteIndex(""))
        assertEquals(98 % 8 + 1, Mascot.colorIndex("b"))
        assertEquals((97 * 31 + 98) % 8 + 1, Mascot.colorIndex("ab"))
        assertEquals((97 * 131 + 98) % 10, Mascot.spriteIndex("ab"))
    }

    @Test
    fun agentNameFallsBackToTheId()
    {
        assertEquals("Claude", agentName("claude"))
        assertEquals("OpenCode", agentName("opencode"))
        assertEquals("new-one", agentName("new-one"))
        assertEquals("", agentName(""))
    }

    @Test
    fun effortNameCapitalises()
    {
        assertEquals("High", effortName("high"))
        assertEquals("Extra high", effortName("xhigh"))
        assertEquals("Extra high", effortName("XHigh"))
        assertEquals("", effortName(""))
    }

    private fun title(settings: Map<String, String>, model: String = "claude:opus"): String
    {
        val effort = ModelSetting("effort", options = listOf(SettingChoice("high", "High (slow)")))
        val opus = HostModel("claude:opus", "claude", "Opus", settings = listOf(effort))
        return modelTitle(NewSessionPick("claude", model, settings), ModelCatalog(mapOf("claude" to listOf(opus))))
    }

    @Test
    fun modelTitleAddsTheEffort()
    {
        assertEquals("Opus · High (slow)", title(mapOf("effort" to "high")))
        assertEquals("Opus · Extra high", title(mapOf("effort" to "xhigh")))
        assertEquals("Opus", title(emptyMap()))
        assertEquals("Claude", title(emptyMap(), model = "claude:gone"))
    }

    @Test
    fun anotherMachineKeepsTheProjectByName()
    {
        val from = feedProject("a", "app", "1")
        val other = feedProject("b", "site", "2")
        val same = feedProject("b", "app", "3")
        assertEquals(same, projectOn(same.place, from, listOf(from, other, same)))
        assertEquals(other, projectOn(other.place, from, listOf(from, other)))
        assertNull(projectOn(Place("c", null, "c"), from, listOf(from, other)))
    }

    @Test
    fun machinesBehindOneHubStayApart()
    {
        // Two machines passed on by one hub, with the same name.
        fun behind(id: String, project: String) = feedProject("hub", "app", project).let {
            it.copy(machine = "Mac", project = it.project.copy(machine = ProjectMachine(id, "Mac")))
        }
        val mac = behind("mac", "1")
        val old = behind("mac-old", "2")
        val all = listOf(mac, old)
        assertEquals(listOf(Place("hub", "mac", "Mac"), Place("hub", "mac-old", "Mac")), places(all))
        assertEquals(listOf(mac), projectsAt(mac.place, all))
        assertEquals(old, projectOn(old.place, mac, all))
        // A new name while the page is open is still the same machine.
        val renamed = mac.copy(machine = "Studio")
        assertEquals(listOf(renamed), projectsAt(mac.place, listOf(renamed, old)))
        assertEquals(mac.place, renamed.place)
    }

    @Test
    fun theModelChipOnlyNamesTheModel()
    {
        val opus = HostModel("claude:opus", "claude", "Opus")
        val catalog = ModelCatalog(mapOf("claude" to listOf(opus)))
        val pick = NewSessionPick("claude", "claude:opus", emptyMap())
        assertEquals("Opus", modelTitle(pick.copy(runtimeMode = "full-access"), catalog))
    }

    @Test
    fun thePermissionChipSaysWhatTheChatDoesByItself()
    {
        assertEquals(listOf("Asks first", "Edits files", "Auto", "Full access"), RUNTIME_MODES.map(::permissionTitle))
        assertEquals(listOf("Nothing", "Edit files", "Auto", "Everything"), RUNTIME_MODES.map(::modeName))
        assertEquals("later-mode", permissionTitle("later-mode"))
    }
}
