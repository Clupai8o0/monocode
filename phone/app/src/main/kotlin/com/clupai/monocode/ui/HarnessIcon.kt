package com.clupai.monocode.ui

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import com.clupai.monocode.R
import com.clupai.monocode.core.HARNESS_LABELS

private val colored = mapOf(
    "claude" to R.drawable.harness_claude,
    "codex" to R.drawable.harness_codex,
    "antigravity" to R.drawable.harness_antigravity,
    "omp" to R.drawable.harness_omp,
)

private val plain = mapOf(
    "cursor" to R.drawable.harness_cursor,
    "grok" to R.drawable.harness_grok,
    "opencode" to R.drawable.harness_opencode,
    "pi" to R.drawable.harness_pi,
    "fx" to R.drawable.harness_fx,
    "hermes" to R.drawable.harness_hermes,
    "devin" to R.drawable.harness_devin,
)

/** The agent's mark, as on the Mac. Marks without their own colours take the text colour. */
@Composable
fun HarnessIcon(harness: String, size: Dp, modifier: Modifier = Modifier)
{
    val own = colored[harness]
    Icon(
        painterResource(own ?: plain[harness] ?: R.drawable.ic_terminal),
        contentDescription = null,
        modifier = modifier.size(size),
        tint = if (own != null) Color.Unspecified else Mono.Text,
    )
}

fun agentName(harness: String): String = HARNESS_LABELS[harness] ?: harness

fun effortName(value: String): String =
    if (value.lowercase() == "xhigh") "Extra high" else value.replaceFirstChar(Char::titlecase)
