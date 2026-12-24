package com.clupai.monocode.model

import com.clupai.monocode.core.ModelCatalog

/** Display name from a catalog row, or a tidied id when the catalog is missing. */
fun modelDisplayName(catalog: ModelCatalog?, harness: String, modelId: String?): String
{
    val id = modelId?.trim().orEmpty()
    if (id.isEmpty()) {
        return ""
    }
    catalog?.models[harness]?.find { it.id == id }?.name?.let { return it }
    return tidyModelId(id, harness)
}

private fun tidyModelId(id: String, harness: String): String
{
    var rest = id
    for (prefix in listOf("$harness:", "$harness-")) {
        if (rest.startsWith(prefix, ignoreCase = true)) {
            rest = rest.drop(prefix.length)
        }
    }
    // `opus-5-5` is version 5.5.
    rest = rest.replace(Regex("(?<=\\b\\d)-(?=\\d\\b)"), ".").replace('-', ' ').replace('_', ' ')
    val words = rest.split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (words.isEmpty()) {
        return id
    }
    return words.joinToString(" ") { word ->
        if (word.lowercase() in ACRONYMS) word.uppercase() else word.replaceFirstChar(Char::titlecase)
    }
}

private val ACRONYMS = setOf("gpt", "glm", "oss")

/** The effort a session runs at, whatever its agent calls that setting. Null when it has none. */
fun sessionEffort(settings: Map<String, String>): String?
{
    val values = settings.entries.associate { it.key.lowercase() to it.value }
    return EFFORT_IDS.firstNotNullOfOrNull { id -> values[id]?.takeIf { it.isNotBlank() && it !in SWITCH_VALUES } }
}

/** `EFFORT_SETTING_IDS` in the Mac's `models.ts`: Pi and OMP say `thinking`, OpenCode says `variant`. */
private val EFFORT_IDS = listOf("effort", "reasoningeffort", "reasoning", "thinking", "variant")

/** Claude and Cursor also have an on/off setting called `thinking`, which is not an effort. */
private val SWITCH_VALUES = setOf("true", "false")

/** `HARNESS_TITLE` in the Mac's `session.ts`: the title of a chat nobody has named yet. */
private val HARNESS_TITLES = mapOf(
    "claude" to "Claude Code",
    "codex" to "Codex",
    "cursor" to "Cursor",
    "grok" to "Grok Build",
    "opencode" to "OpenCode",
    "pi" to "Pi",
    "omp" to "omp",
    "fx" to "fx",
    "hermes" to "Hermes Agent",
    "antigravity" to "Antigravity",
    "devin" to "Devin",
)

/** Same title rule as the Mac tab strip, then strip Markdown marks for phone rows. */
fun sessionDisplayTitle(title: String, harness: String): String
{
    // The Mac stores `codex · Title`, with the agent's id in front. A chat bar can open before it knows the agent.
    var text = title.trim()
    val id = harness.ifEmpty {
        HARNESS_TITLES.entries.firstOrNull { (id, name) -> text == id || text == name || text.startsWith("$id · ") }?.key
    }
    if (id != null) {
        if (text == id || text == HARNESS_TITLES[id]) {
            return "New session"
        }
        if (text.startsWith("$id · ", ignoreCase = true)) {
            text = text.drop(id.length + 3)
        }
    }
    text = stripMarkdownMarks(text).trim()
    return text.ifEmpty { "Untitled session" }
}

private fun stripMarkdownMarks(text: String): String
{
    var result = text
    result = result.replace(Regex("`+"), "")
    result = result.replace(Regex("\\*\\*"), "")
    result = result.replace(Regex("(?m)^#+\\s*"), "")
    result = result.replace(Regex("\\s+"), " ")
    return result.trim()
}
