package com.clupai.monocode.model

import com.clupai.monocode.core.GitPatch

enum class PatchMark
{
    SAME,
    ADDED,
    REMOVED,
    /** Lines that are left out here. */
    GAP,
}

/** [number] is the line's place in the new file, or in the old one for a removed line. */
data class PatchLine(val mark: PatchMark, val number: Int, val text: String)

/** What a folded-out file shows. Nothing of it is set while it is on its way. */
data class PatchView(
    val lines: List<PatchLine> = emptyList(),
    /** Said in place of the lines, or below them. */
    val note: String? = null,
)
{
    val loading: Boolean get() = lines.isEmpty() && note == null
}

/** More than anyone reads on a phone, and still quick to draw. */
private const val MAX_LINES = 3_000
/** A squeezed file has everything on one line. */
internal const val MAX_LINE_LENGTH = 600

private val HUNK = Regex("""^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@""")

/** A line of code as a phone shows it: narrow tabs, and no more of it than fits. */
internal fun shownLine(line: String): String
{
    // Cut before as well: replacing in a squeezed file's only line takes long.
    val text = line.take(MAX_LINE_LENGTH + 1).replace("\t", "    ")
    if (text.length <= MAX_LINE_LENGTH) {
        return text
    }
    // Never through one of the signs that take two places.
    val end = if (text[MAX_LINE_LENGTH - 1].isHighSurrogate()) MAX_LINE_LENGTH - 1 else MAX_LINE_LENGTH
    return text.take(end) + "…"
}

internal fun patchView(patch: GitPatch): PatchView
{
    if (patch.binary) {
        return PatchView(note = "This isn't a text file.")
    }
    if (patch.tooLarge) {
        return PatchView(note = "Too much changed here to show on a phone.")
    }
    val lines = mutableListOf<PatchLine>()
    var old = 0
    var new = 0
    var inside = false
    // Only here does git begin a new line. A lone "\r" is part of one.
    for (raw in patch.patch.split('\n')) {
        // A file that became a link comes as two patches, each with its own first lines.
        if (raw.startsWith("diff --git ")) {
            inside = false
            continue
        }
        val hunk = HUNK.find(raw)
        if (hunk != null) {
            if (lines.isNotEmpty()) {
                lines += PatchLine(PatchMark.GAP, 0, "")
            }
            inside = true
            old = hunk.groupValues[1].toInt()
            new = hunk.groupValues[2].toInt()
            continue
        }
        // Before the first part only git's own words, and "\ No newline at end of file" after some lines.
        if (!inside || raw.isEmpty() || raw[0] == '\\') {
            continue
        }
        if (lines.size >= MAX_LINES) {
            return PatchView(lines, "Only the first $MAX_LINES lines are shown here.")
        }
        val text = shownLine(raw.drop(1).removeSuffix("\r"))
        when (raw[0]) {
            '+' -> lines += PatchLine(PatchMark.ADDED, new++, text)
            '-' -> lines += PatchLine(PatchMark.REMOVED, old++, text)
            else -> {
                lines += PatchLine(PatchMark.SAME, new++, text)
                old++
            }
        }
    }
    return if (lines.isEmpty()) PatchView(note = "No lines changed, only the file itself.") else PatchView(lines)
}
