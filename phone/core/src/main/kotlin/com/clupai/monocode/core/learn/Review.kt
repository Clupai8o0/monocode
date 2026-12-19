package com.clupai.monocode.core.learn

import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

@Serializable
data class LearnDeck(val schema: Int, val updatedAt: Long, val newPerDay: Int, val packs: List<DeckPack>) {
    init {
        require(schema == 1)
    }
}

@Serializable
data class DeckPack(val slug: String, val title: String, val units: List<DeckUnit>)

@Serializable
data class DeckUnit(val id: String, val title: String, val steps: List<DeckStep>)

@Serializable
data class DeckStep(val id: String, val title: String, val cards: List<Card>, val exercise: Exercise? = null)

@Serializable
data class Exercise(val title: String)

@Serializable
data class Card(
    val id: String,
    val kind: String,
    val prompt: String,
    val answer: String,
    val example: String? = null,
    val why: String? = null,
)

enum class CardResult(val wire: String) {
    Had("had"), Missed("missed"),
}

data class CardState(val stage: Int, val due: Long, val seen: Int, val fromExercise: Boolean = false)

data class Progress(val stepsDone: Set<String>, val cards: Map<String, CardState>, val newToday: Int)

data class ReviewItem(
    val pack: String,
    val card: Card,
    val stepTitle: String,
    val isNew: Boolean,
    val exerciseTitle: String? = null,
)

data class ReviewQueue(val items: List<ReviewItem>, val nextDue: Long? = null)

private const val DAY = 86_400_000L
private val intervals = listOf(DAY, 3 * DAY, 7 * DAY)

private fun JsonObject.string(key: String): String? =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

internal val JsonObject.eventId: String get() = requireNotNull(string("id")?.takeIf { it.isNotEmpty() })
private val JsonObject.at: Long get() = getValue("at").jsonPrimitive.long

/** Keep the original objects, including fields and kinds of events that only the laptop understands. */
fun mergeEvents(first: List<JsonObject>, second: List<JsonObject>): List<JsonObject>
{
    return (first + second).distinctBy { it.eventId }.sortedWith(compareBy({ it.at }, { it.eventId }))
}

fun LearnDeck.fold(events: List<JsonObject>, now: Long, zone: ZoneId = ZoneId.systemDefault()): Progress
{
    val steps = buildMap {
        for (pack in packs) {
            for (unit in pack.units) {
                for (step in unit.steps) {
                    put("${pack.slug}/${step.id}", step)
                }
            }
        }
    }
    val done = mutableSetOf<String>()
    val cards = mutableMapOf<String, CardState>()
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    var newToday = 0
    for (event in mergeEvents(events, emptyList())) {
        val pack = event.string("pack") ?: continue
        val step = "$pack/${event.string("step") ?: ""}"
        when (event.string("type")) {
            "step-done" -> done.add(step)
            "step-undone" -> done.remove(step)
            "exercise" -> if (event.string("result") == "failed") {
                for (card in steps[step]?.cards.orEmpty()) {
                    val key = "$pack/${card.id}"
                    cards[key] = CardState(0, event.at, cards[key]?.seen ?: 0, fromExercise = true)
                }
            }
            "card" -> {
                val key = "$pack/${event.string("card") ?: continue}"
                val before = cards[key]
                val stage = when (event.string("result")) {
                    "missed" -> 0
                    "had" -> minOf(3, (before?.stage ?: 0) + 1)
                    else -> continue
                }
                val at = event.at
                // An exercise can introduce a card as a review even with zero prior answers.
                if (before == null && Instant.ofEpochMilli(at).atZone(zone).toLocalDate() == today) {
                    newToday++
                }
                val due = if (stage == 3) Long.MAX_VALUE else at + intervals[stage]
                cards[key] = CardState(stage, due, (before?.seen ?: 0) + 1)
            }
        }
    }
    return Progress(done, cards, newToday)
}

/** A failed exercise can make even a locked step due. Only introductions follow the course path. */
fun LearnDeck.review(events: List<JsonObject>, now: Long, zone: ZoneId = ZoneId.systemDefault()): ReviewQueue
{
    val progress = fold(events, now, zone)
    val due = mutableListOf<Pair<Long, ReviewItem>>()
    val fresh = mutableListOf<ReviewItem>()
    val remaining = newPerDay - progress.newToday
    var next = Long.MAX_VALUE
    val tomorrow = Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1).atStartOfDay(zone)
    for (pack in packs) {
        var foundCurrent = false
        for (unit in pack.units) {
            for (step in unit.steps) {
                val done = "${pack.slug}/${step.id}" in progress.stepsDone
                val eligible = done || !foundCurrent
                if (!done) {
                    foundCurrent = true
                }
                for (card in step.cards) {
                    val state = progress.cards["${pack.slug}/${card.id}"]
                    if (state != null) {
                        if (state.stage < 3 && state.due <= now) {
                            val title = if (state.fromExercise) step.exercise?.title ?: step.title else null
                            due.add(state.due to ReviewItem(pack.slug, card, step.title, false, title))
                        } else {
                            next = minOf(next, state.due)
                        }
                    } else if (eligible && fresh.size < remaining) {
                        fresh.add(ReviewItem(pack.slug, card, step.title, true))
                    } else if (eligible && newPerDay > 0) {
                        next = minOf(next, tomorrow.toInstant().toEpochMilli())
                    }
                }
            }
        }
    }
    val items = due.sortedBy { it.first }.map { it.second } + fresh
    return ReviewQueue(items, next.takeUnless { it == Long.MAX_VALUE })
}
