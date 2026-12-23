package com.clupai.monocode.model

import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.ProjectMachine
import kotlin.time.Instant
import kotlinx.datetime.TimeZone
import kotlinx.datetime.TimeZoneContext
import kotlinx.datetime.toLocalDateTime

fun ProjectMachine.offlineMessage(zone: TimeZone = TimeZoneContext.System.currentTimeZone()): String?
{
    if (online) {
        return null
    }
    if (lastSeenAt <= 0) {
        return "$name offline"
    }
    val seen = Instant.fromEpochMilliseconds(lastSeenAt).toLocalDateTime(zone)
    val time = "${seen.hour.toString().padStart(2, '0')}:${seen.minute.toString().padStart(2, '0')}"
    return "$name offline since $time"
}

fun HostProject.machineLabel(hostName: String): String =
    machine?.offlineMessage() ?: machine?.name ?: hostName
