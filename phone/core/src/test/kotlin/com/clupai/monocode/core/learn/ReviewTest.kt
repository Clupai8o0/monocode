package com.clupai.monocode.core.learn

import com.clupai.monocode.core.HostJson
import com.clupai.monocode.core.parseObject
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.system.measureNanoTime
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Test

class ReviewTest
{
    private val zone = ZoneId.of("Australia/Melbourne")
    private val now = ZonedDateTime.of(2026, 10, 4, 0, 15, 0, 0, zone).toInstant().toEpochMilli()
    private val day = 86_400_000L
    private val pack = DeckPack("p", "Pack", listOf(
        DeckUnit("u", "Unit", listOf(step("a", "1", "2"))),
        DeckUnit("v", "More", listOf(step("b", "3"), step("c", "4"))),
    ))
    private val deck = LearnDeck(1, now, 8, listOf(pack, pack.copy(slug = "q")))

    private fun step(id: String, vararg cards: String) = DeckStep(
        id, id, cards.map { Card(it, "cost", "Time?", "O(n)") }, Exercise("Try $id"),
    )

    private fun answer(id: String, at: Long, result: String = "had", card: String = "1") =
        parseObject("""{"id":"$id","at":$at,"type":"card","pack":"p","card":"$card","result":"$result"}""")

    private fun stepEvent(id: String, type: String, step: String, at: Long = now) =
        parseObject("""{"id":"$id","at":$at,"type":"$type","pack":"p","step":"$step","result":"failed"}""")

    @Test fun decodesOriginalLinkedAndExtendedDecks()
    {
        fun decode(course: String = "", step: String = "") = HostJson.decodeFromString<LearnDeck>(
            """{"schema":1,"updatedAt":1,"newPerDay":1,"packs":[{"slug":"p","title":"Pack",$course
            "units":[{"id":"u","title":"Unit","steps":[{"id":"s","title":"Step",$step"cards":[]}]}]}]}""",
        ).packs.single()
        val original = decode()
        assertTrue(original.links.isEmpty())
        assertTrue(original.units.single().steps.single().links.isEmpty())
        val course = """"links":[{"url":"https://example.org"}],"""
        val step = """"links":[{"url":"https://example.org/s","label":"Guide"}],"""
        val linked = decode(course, step)
        assertEquals(listOf(DeckLink("https://example.org")), linked.links)
        assertEquals(listOf(DeckLink("https://example.org/s", "Guide")), linked.units.single().steps.single().links)
        assertEquals(linked, decode("""$course"future":true,""", """$step"other":42,"""))
    }

    @Test fun onlyUsableLinksReachNewAndDueCardsAndTheOutline()
    {
        val guide = DeckLink("HTTPS://example.org/guide", "Guide")
        val arrays = DeckLink("http://WwW.example.org:8080/arrays", " ")
        val longest = DeckLink("https://" + "x".repeat(1_992))
        val unsafe = listOf(
            "javascript:alert(1)", "file:///tmp/file", "intent://host", "", " ", " https://host",
            "https://host/a b", "https://host/\n", "https://host/\u0000", "http://host/\u007f", longest.url + "x",
        ).map { DeckLink(it) }
        val valid = listOf(guide, arrays, longest) + List(12) { DeckLink("https://example.org/$it") }
        val links = unsafe + valid
        val step = step("a", "1", "2").copy(links = links)
        val course = pack.copy(links = links, units = listOf(DeckUnit("u", "Unit", listOf(step))))
        val linked = deck.copy(packs = listOf(course))
        val events = listOf(answer("a", now - day, "missed"))
        val items = linked.review(events, now, zone).items
        assertEquals(listOf(false, true), items.map { it.isNew })
        for (item in items) {
            assertEquals(valid.take(13), item.links)
        }
        val outline = linked.outline(events, now, zone).single()
        assertEquals(valid.take(12), outline.links)
        assertEquals(valid.take(13), outline.units.single().steps.single().links)
        assertEquals("Guide", guide.title)
        assertEquals("example.org", arrays.title)
        assertEquals("https://bad[", DeckLink("https://bad[").title)
    }

    @Test fun outlineCountsOnlyCourseStepsAndFindsTheFirstUnfinishedAcrossUnits()
    {
        val events = listOf(
            stepEvent("1", "step-done", "a"), stepEvent("2", "step-done", "b"),
            stepEvent("3", "step-undone", "b"), stepEvent("4", "step-done", "missing"),
        )
        val (first, second) = deck.outline(events, now, zone)
        assertEquals(1, first.done)
        assertEquals(3, first.total)
        val steps = first.units.flatMap { it.steps }
        assertEquals(listOf("a"), steps.filter { it.done }.map { it.id })
        assertEquals("b", steps.single { it.current }.id)
        assertEquals(0, second.done)
        assertEquals("a", second.units.flatMap { it.steps }.single { it.current }.id)
        val finished = events + listOf(stepEvent("5", "step-done", "b"), stepEvent("6", "step-done", "c"))
        val complete = deck.outline(finished, now, zone).first()
        assertEquals(complete.total, complete.done)
        assertTrue(complete.units.flatMap { it.steps }.none { it.current })
    }

    @Test fun outlineFor400StepsAnd5000EventsTakesUnder50ms()
    {
        val steps = List(400) { step("s$it", "c$it").copy(links = listOf(DeckLink("https://example.org/$it"))) }
        val large = deck.copy(packs = listOf(pack.copy(units = listOf(DeckUnit("u", "Unit", steps)))))
        val events = List(5_000) { answer("e$it", now - it, card = "c${it % steps.size}") }
        assertEquals(400, large.outline(events, now, zone).single().total)
        val elapsed = measureNanoTime { large.outline(events, now, zone) }
        assertTrue("Outline took ${elapsed / 1_000_000.0} ms", elapsed < 50_000_000L)
    }

    @Test fun unionAndStagesAreIndependentOfArrivalOrder()
    {
        val first = answer("a", now)
        val second = answer("b", now + day)
        val third = answer("c", now + 2 * day)
        val missed = answer("d", now + 2 * day, "missed")
        assertEquals(listOf(first, second, third, missed), mergeEvents(listOf(missed, first), listOf(third, second, first)))
        fun state(vararg events: JsonObject) =
            deck.fold(events.toList(), now, zone).cards.getValue("p/1")
        assertEquals(CardState(1, now + 3 * day, 1), state(first, first))
        assertEquals(CardState(2, now + 8 * day, 2), state(second, first))
        assertEquals(CardState(3, Long.MAX_VALUE, 3), state(first, second, third))
        assertEquals(CardState(3, Long.MAX_VALUE, 4), state(first, second, third, answer("d", now + 3 * day)))
        assertEquals(CardState(0, now + 3 * day, 4), state(missed, first, second, third))
    }

    @Test fun dueFirstEvenWhenLockedThenDoneAndFirstUnfinishedPerPack()
    {
        val events = listOf(
            stepEvent("b", "step-undone", "a"), stepEvent("a", "step-done", "a"),
            stepEvent("c", "step-done", "c"),
            answer("1", now - day, "missed", "1"), answer("3", now - 5 * day, card = "3"),
        )
        val queue = deck.review(events, now, zone)
        assertEquals(listOf("p/3", "p/1", "p/2", "p/4", "q/1", "q/2"), queue.items.map { it.pack + "/" + it.card.id })
        assertEquals(listOf(false, false, true, true, true, true), queue.items.map { it.isNew })
        assertEquals(setOf("p/c"), deck.fold(events, now, zone).stepsDone)
        assertEquals(2, deck.copy(newPerDay = 0).review(events, now, zone).items.size)
    }

    @Test fun countsFirstAnswersByLocalDateAndReleasesNewCardsAtLocalMidnight()
    {
        val events = listOf(answer("a", now - 3_600_000), answer("b", now), answer("c", now, card = "2"))
        val limited = deck.copy(newPerDay = 1)
        assertEquals(1, limited.fold(events, now, zone).newToday)
        val queue = limited.review(events, now, zone)
        assertTrue(queue.items.isEmpty())
        val midnight = now + 22 * 3_600_000 + 45 * 60_000 // Daylight saving begins today.
        assertEquals(midnight, queue.nextDue)
        assertEquals("q", limited.review(events, midnight, zone).items.single().pack)
        assertEquals(now + 3 * day, limited.copy(packs = listOf(pack)).review(events, now, zone).nextDue)
    }

    @Test fun failureResetsLearnedAndUnseenCardsWithoutUsingTheDailyAllowance()
    {
        val events = listOf(
            answer("a", now - 12 * day), answer("b", now - 9 * day), answer("c", now - 2 * day),
            stepEvent("d", "exercise", "a"),
        )
        val progress = deck.fold(events, now, zone)
        assertEquals(CardState(0, now, 3, true), progress.cards["p/1"])
        assertEquals(CardState(0, now, 0, true), progress.cards["p/2"])
        assertEquals(0, progress.newToday)
        val due = deck.copy(newPerDay = 0).review(events, now, zone).items
        assertEquals(listOf("Try a", "Try a"), due.map { it.exerciseTitle })
        assertTrue(due.none { it.isNew })
        val later = deck.fold(events + answer("e", now, card = "2"), now, zone)
        assertEquals(CardState(1, now + 3 * day, 1), later.cards["p/2"])
        assertEquals(0, later.newToday)
    }
}
