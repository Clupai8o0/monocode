package com.clupai.monocode.model

import com.clupai.monocode.core.GitPatch
import org.junit.Assert.*
import org.junit.Test

class PatchTest
{
    private fun view(patch: String) = patchView(GitPatch("a.kt", patch))

    private fun line(mark: PatchMark, number: Int, text: String) = PatchLine(mark, number, text)

    @Test fun addedRemovedAndSameLinesAreNumberedAndHunksAreSetApart()
    {
        val view = view("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -5,3 +7,3 @@ fun x\n one\n-two\n+deux\n three\n@@ -20 +22,2 @@\n four\n+five\n")
        assertEquals(
            listOf(
                line(PatchMark.SAME, 7, "one"),
                line(PatchMark.REMOVED, 6, "two"),
                line(PatchMark.ADDED, 8, "deux"),
                line(PatchMark.SAME, 9, "three"),
                line(PatchMark.GAP, 0, ""),
                line(PatchMark.SAME, 22, "four"),
                line(PatchMark.ADDED, 23, "five"),
            ),
            view.lines,
        )
        assertNull(view.note)
        assertFalse(view.loading)
    }

    @Test fun theMissingNewlineNoteIsSkippedAndCarriageReturnsAreStripped()
    {
        val view = view("@@ -1 +1 @@\n-a\r\n\\ No newline at end of file\n+b\r\n\\ No newline at end of file")
        assertEquals(listOf(line(PatchMark.REMOVED, 1, "a"), line(PatchMark.ADDED, 1, "b")), view.lines)
    }

    @Test fun linesThatLookLikeFileHeadersInsideAHunkCount()
    {
        val view = view("@@ -3,1 +3,1 @@\n--- a comment\n+++i")
        assertEquals(listOf(line(PatchMark.REMOVED, 3, "-- a comment"), line(PatchMark.ADDED, 3, "++i")), view.lines)
    }

    @Test fun longLinesAreCut()
    {
        assertEquals("x".repeat(600), shownLine("x".repeat(600)))
        assertEquals("x".repeat(600) + "…", shownLine("x".repeat(601)))
        assertEquals("x".repeat(600) + "…", view("@@ -0,0 +1 @@\n+" + "x".repeat(5_000)).lines.single().text)
    }

    @Test fun aCutLineNeverEndsInHalfASign()
    {
        assertEquals("x".repeat(599) + "…", shownLine("x".repeat(599) + "😀" + "y"))
    }

    @Test fun tabsAreNarrow()
    {
        assertEquals("    a    b", shownLine("\ta\tb"))
    }

    @Test fun aFileThatBecameALinkShowsBothParts()
    {
        val view = view("diff --git a/a b/a\ndeleted file mode 100644\n--- a/a\n+++ /dev/null\n@@ -1 +0,0 @@\n-one\n" +
            "diff --git a/a b/a\nnew file mode 120000\n--- /dev/null\n+++ b/a\n@@ -0,0 +1 @@\n+two\n")
        assertEquals(
            listOf(line(PatchMark.REMOVED, 1, "one"), line(PatchMark.GAP, 0, ""), line(PatchMark.ADDED, 1, "two")),
            view.lines,
        )
    }

    @Test fun aLoneCarriageReturnIsNoNewLine()
    {
        assertEquals(
            listOf(line(PatchMark.ADDED, 1, "10%\r20%"), line(PatchMark.ADDED, 2, "done")),
            view("@@ -0,0 +1,2 @@\n+10%\r20%\n+done\r\n").lines,
        )
    }

    @Test fun aVeryLongPatchStopsWithANote()
    {
        val exact = view("@@ -0,0 +1,3000 @@\n" + "+x\n".repeat(3_000))
        assertEquals(3_000, exact.lines.size)
        assertNull(exact.note)
        val more = view("@@ -0,0 +1,3001 @@\n" + "+x\n".repeat(3_001))
        assertEquals(3_000, more.lines.size)
        assertEquals("Only the first 3000 lines are shown here.", more.note)
    }

    @Test fun whatCannotBeShownHasANote()
    {
        assertEquals(PatchView(note = "This isn't a text file."), patchView(GitPatch("a", binary = true)))
        assertEquals(
            PatchView(note = "Too much changed here to show on a phone."),
            patchView(GitPatch("a", tooLarge = true)),
        )
        assertEquals(
            PatchView(note = "No lines changed, only the file itself."),
            view("diff --git a/a b/a\nold mode 100644\nnew mode 100755\n"),
        )
    }
}
