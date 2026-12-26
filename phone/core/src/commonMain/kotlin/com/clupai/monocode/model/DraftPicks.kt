package com.clupai.monocode.model

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

fun pickKey(blockId: String, index: Int, pick: String): String = "$blockId#$index $pick"

/** Ticks live with the chat. Only a line inserted by a tick belongs to its boxes. */
class DraftPicks
{
    private class Line(val keys: MutableSet<String>, var addedBreak: Boolean)

    private val owners = mutableMapOf<String, Line>()
    private val changes = MutableStateFlow<Map<String, Boolean>>(emptyMap())
    val ticked: StateFlow<Map<String, Boolean>> = changes.asStateFlow()

    fun update(draft: String)
    {
        if (owners.isNotEmpty()) {
            owners.keys.retainAll(draft.lineSequence().toSet())
        }
    }

    fun pick(key: String, text: String, ticked: Boolean, draft: String): String
    {
        update(draft)
        changes.value = changes.value + (key to ticked)
        val label = text.trim()
        val line = owners[label]
        if (ticked) {
            if (line != null) {
                line.keys.add(key)
                return draft
            }
            if (label.isEmpty() || draft.lineSequence().any { it.trim() == label }) {
                return draft
            }
            val separate = draft.isNotEmpty() && !draft.endsWith('\n')
            owners[label] = Line(mutableSetOf(key), separate)
            return if (separate) "$draft\n$label" else draft + label
        }
        if (line == null || !line.keys.remove(key) || line.keys.isNotEmpty()) {
            return draft
        }
        owners.remove(label)
        val lines = draft.split('\n').toMutableList()
        // A pick goes in at the end, so of two equal lines the first is the one the person wrote.
        val index = lines.indexOfLast { it.removeSuffix("\r") == label }
        if (index == -1) {
            return draft
        }
        // Keep a trailing newline the person typed, even when picks are removed out of order.
        if (!line.addedBreak && index == lines.lastIndex) {
            lines[index] = ""
        } else {
            lines.removeAt(index)
            if (!line.addedBreak) {
                owners[lines[index].removeSuffix("\r")]?.addedBreak = false
            }
        }
        return lines.joinToString("\n")
    }
}
