package com.clupai.monocode.model

import com.clupai.monocode.core.ProjectMachine
import java.time.ZoneId
import kotlinx.datetime.toKotlinTimeZone

internal fun ProjectMachine.offlineMessage(zone: ZoneId): String? = offlineMessage(zone.toKotlinTimeZone())
