package com.clupai.monocode.core.learn

import java.net.URI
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
data class DeckLink(val url: String, val label: String? = null) {
    val title: String
        get() {
            if (!label.isNullOrBlank()) {
                return label
            }
            val host = try {
                URI.create(url).host
            } catch (_: IllegalArgumentException) {
                null
            }
            return host?.lowercase()?.removePrefix("www.")?.ifEmpty { url } ?: url
        }
}

private fun List<DeckLink>.usable(limit: Int): List<DeckLink>
{
    if (isEmpty()) {
        return emptyList()
    }
    return asSequence().filter { (url) ->
        url.length <= 2_000 &&
            (url.startsWith("https://", ignoreCase = true) || url.startsWith("http://", ignoreCase = true)) &&
            url.none { it.isWhitespace() || it.isISOControl() }
    }.take(limit).toList()
}

@Serializable
data class DeckPack(
    val slug: String,
    val title: String,
    val units: List<DeckUnit>,
    val links: List<DeckLink> = emptyList(),
)

@Serializable
data class DeckUnit(val id: String, val title: String, val steps: List<DeckStep>)

@Serializable
data class DeckStep(
    val id: String,
    val title: String,
    val cards: List<Card>,
    val exercise: Exercise? = null,
    val links: List<DeckLink> = emptyList(),
) {
    val usableLinks: List<DeckLink> get() = links.usable(13)
}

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
    val links: List<DeckLink> = emptyList(),
)

data class ReviewQueue(val items: List<ReviewItem>, val nextDue: Long? = null)

data class CourseOutline(
    val slug: String,
    val title: String,
    val links: List<DeckLink>,
    val units: List<UnitOutline>,
    val done: Int,
    val total: Int,
)

data class UnitOutline(val id: String, val title: String, val steps: List<StepOutline>)

data class StepOutline(
    val id: String,
    val title: String,
    val done: Boolean,
    val current: Boolean,
    val links: List<DeckLink>,
)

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

private fun DeckPack.currentStep(progress: Progress): DeckStep? = units.firstNotNullOfOrNull { unit ->
    unit.steps.firstOrNull { "$slug/${it.id}" !in progress.stepsDone }
}

fun LearnDeck.outline(events: List<JsonObject>, now: Long, zone: ZoneId = ZoneId.systemDefault()): List<CourseOutline> =
    outline(fold(events, now, zone))

fun LearnDeck.outline(progress: Progress): List<CourseOutline> = packs.map { pack ->
    val current = pack.currentStep(progress)
    var done = 0
    var total = 0
    val units = pack.units.map { unit ->
        val steps = unit.steps.map { step ->
            val completed = "${pack.slug}/${step.id}" in progress.stepsDone
            if (completed) {
                done++
            }
            total++
            StepOutline(step.id, step.title, completed, step === current, step.usableLinks)
        }
        UnitOutline(unit.id, unit.title, steps)
    }
    CourseOutline(pack.slug, pack.title, pack.links.usable(12), units, done, total)
}

/** A failed exercise can make even a locked step due. Only introductions follow the course path. */
fun LearnDeck.review(events: List<JsonObject>, now: Long, zone: ZoneId = ZoneId.systemDefault()): ReviewQueue =
    review(fold(events, now, zone), now, zone)

fun LearnDeck.review(progress: Progress, now: Long, zone: ZoneId): ReviewQueue
{
    val due = mutableListOf<Pair<Long, ReviewItem>>()
    val fresh = mutableListOf<ReviewItem>()
    val remaining = newPerDay - progress.newToday
    var next = Long.MAX_VALUE
    val tomorrow = Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1).atStartOfDay(zone)
    for (pack in packs) {
        val current = pack.currentStep(progress)
        for (unit in pack.units) {
            for (step in unit.steps) {
                val eligible = step === current || "${pack.slug}/${step.id}" in progress.stepsDone
                val links = step.usableLinks
                for (card in step.cards) {
                    val state = progress.cards["${pack.slug}/${card.id}"]
                    if (state != null) {
                        if (state.stage < 3 && state.due <= now) {
                            val title = if (state.fromExercise) step.exercise?.title ?: step.title else null
                            due.add(state.due to ReviewItem(pack.slug, card, step.title, false, title, links))
                        } else {
                            next = minOf(next, state.due)
                        }
                    } else if (eligible && fresh.size < remaining) {
                        fresh.add(ReviewItem(pack.slug, card, step.title, true, links = links))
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
