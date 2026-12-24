package com.clupai.monocode.model

import com.clupai.monocode.core.HARNESS_LABELS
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
    return settings.entries.firstOrNull { it.key.lowercase() in EFFORT_IDS }?.value?.ifBlank { null }
}

private val EFFORT_IDS = setOf("effort", "reasoningeffort", "reasoning")

/** Same title rule as the Mac tab strip, then strip Markdown marks for phone rows. */
fun sessionDisplayTitle(title: String, harness: String): String
{
    // The Mac stores `codex · Title`, with the agent's id in front.
    var text = title.trim()
    if (text.equals(harness, ignoreCase = true) || text == HARNESS_LABELS[harness]) {
        return "New session"
    }
    if (text.startsWith("$harness · ", ignoreCase = true)) {
        text = text.drop(harness.length + 3)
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
