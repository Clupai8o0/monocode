package com.clupai.monocode.core.learn

import com.clupai.monocode.core.HostJson
import java.time.ZoneId
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test

// learn-vectors.json is a copy of the laptop's src/features/learning/model/__fixtures__/learn-vectors.json.
// Update both together so the phone and the laptop fold the same log the same way.
class VectorsTest
{
    private val cases = HostJson.parseToJsonElement(
        javaClass.getResource("/learn-vectors.json")!!.readText(),
    ).jsonArray.map { it.jsonObject }

    private fun expectedCards(expect: JsonObject): Map<String, Triple<Int, Long, Int>> =
        expect.getValue("cards").jsonObject.mapValues { (_, value) ->
            val card = value.jsonObject
            val due = card.getValue("due").jsonPrimitive
            Triple(
                card.getValue("stage").jsonPrimitive.int,
                if (due.isString) Long.MAX_VALUE else due.long,
                card.getValue("seen").jsonPrimitive.int,
            )
        }

    @Test fun phoneFoldsTheLaptopVectorsInAnyZone()
    {
        assertEquals(11, cases.size)
        for (zone in listOf(ZoneId.of("Australia/Melbourne"), ZoneId.of("America/Los_Angeles"), ZoneId.of("UTC"))) {
            for (case in cases) {
                val name = "${case.getValue("name").jsonPrimitive.content} ($zone)"
                val packs = HostJson.decodeFromJsonElement<List<DeckPack>>(case.getValue("packs"))
                val deck = LearnDeck(1, 0, case.getValue("newPerDay").jsonPrimitive.int, packs)
                val events = case.getValue("events").jsonArray.map { it.jsonObject }
                val now = case.getValue("now").jsonPrimitive.long
                val expect = case.getValue("expect").jsonObject
                val progress = deck.fold(events, now, zone)
                assertEquals(name, expect.getValue("stepsDone").jsonArray.map { it.jsonPrimitive.content }.toSet(), progress.stepsDone)
                assertEquals(name, expect.getValue("newToday").jsonPrimitive.int, progress.newToday)
                assertEquals(name, expectedCards(expect), progress.cards.mapValues { (_, s) -> Triple(s.stage, s.due, s.seen) })
                assertEquals(
                    name,
                    expect.getValue("queue").jsonArray.map { (it as JsonPrimitive).content },
                    deck.review(events, now, zone).items.map { "${it.pack}/${it.card.id}" },
                )
            }
        }
    }
}
