package com.clupai.monocode.core.learn

import java.io.File
import java.net.URI
import java.time.ZoneId
import kotlinx.datetime.toKotlinTimeZone
import kotlinx.serialization.json.JsonObject

fun LearnStore(dir: File): LearnStore = LearnStore(dir.path)

internal actual fun linkHost(url: String): String?
{
    return try {
        URI.create(url).host
    } catch (_: IllegalArgumentException) {
        null
    }
}

fun LearnDeck.fold(events: List<JsonObject>, now: Long, zone: ZoneId): Progress =
    fold(events, now, zone.toKotlinTimeZone())

fun LearnDeck.outline(events: List<JsonObject>, now: Long, zone: ZoneId): List<CourseOutline> =
    outline(events, now, zone.toKotlinTimeZone())

fun LearnDeck.review(events: List<JsonObject>, now: Long, zone: ZoneId): ReviewQueue =
    review(events, now, zone.toKotlinTimeZone())

fun LearnDeck.review(progress: Progress, now: Long, zone: ZoneId): ReviewQueue =
    review(progress, now, zone.toKotlinTimeZone())
