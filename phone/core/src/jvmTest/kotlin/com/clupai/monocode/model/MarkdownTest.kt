package com.clupai.monocode.model

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest
{
    @Test
    fun linkMatchesAgreeWithOriginalAtEveryOpener()
    {
        val random = Random(34567)
        val alphabet = "[]()*\n abc"
        repeat(5_000) {
            val text = buildString {
                repeat(random.nextInt(100)) { append(alphabet.random(random)) }
            }
            val links = LinkMatcher(text)
            for (start in text.indices) {
                if (text[start] == '[') {
                    assertEquals("index $start in $text", originalLink(text, start), links.matchLink(start))
                }
            }
        }
    }

    // Reference implementation from before parenthesis matching was shared across the paragraph.
    private fun originalLink(text: String, start: Int): LinkMatch?
    {
        var closeBracket = -1
        for (idx in (start + 1) until text.length) {
            val ch = text[idx]
            if (ch == '\n' || ch == '[') {
                return null
            }
            if (ch == ']') {
                closeBracket = idx
                break
            }
        }
        if (closeBracket <= start + 1) {
            return null
        }
        if (closeBracket + 1 >= text.length || text[closeBracket + 1] != '(') {
            return null
        }
        var depth = 0
        var closeParen = -1
        for (idx in (closeBracket + 2) until text.length) {
            val ch = text[idx]
            if (ch == '\n') {
                return null
            }
            if (ch == '(') {
                depth++
            } else if (ch == ')') {
                if (depth == 0) {
                    closeParen = idx
                    break
                }
                depth--
            }
        }
        if (closeParen <= closeBracket + 2) {
            return null
        }
        val label = text.substring(start + 1, closeBracket)
        val url = text.substring(closeBracket + 2, closeParen).trim()
        if (url.isEmpty()) {
            return null
        }
        return LinkMatch(label = label, url = url, endIndex = closeParen + 1)
    }

    @Test
    fun malformedLinksStayLinearAndAllowLaterMatches()
    {
        for (prefix in listOf("[x](".repeat(20_000), "[".repeat(80_000), "[x]((".repeat(60_000))) {
            val start = System.nanoTime()
            assertEquals(listOf(MdSpan.Plain(prefix), MdSpan.Link("ok", "a(b)")), parseInline(prefix + "[ok](a(b))"))
            assertTrue(System.nanoTime() - start < 500_000_000L)
        }
    }

    @Test
    fun bigChatStreamsOneGrowingParagraphThenOneGrowingCodeBlock()
    {
        val demo = FakePhoneModel()
        val original = demo.session.value
        demo.advanceBigChat()
        assertEquals(original, demo.session.value)
        demo.enableBigChat()
        demo.openSession(demo.sessions.value!!.first())
        fun text() = demo.session.value!!.blocks.last().text
        val first = text()
        while (!text().contains("```")) {
            val previous = text()
            demo.advanceBigChat()
            assertTrue(text().startsWith(previous) && text().length in (previous.length + 1)..1_000)
        }
        assertTrue(text().substringBefore("```").trim().length in 300..650)
        for (count in 1..300) {
            val blocks = parseMarkdown(text())
            assertEquals(2, blocks.size)
            assertEquals(count, (blocks.last() as MdBlock.Code).text.lines().size)
            demo.advanceBigChat()
        }
        assertEquals(first, text())
    }

    @Test
    fun unmatchedGlobMarkersStayLinear()
    {
        val text = "*.kt ".repeat(20_000)
        val start = System.nanoTime()
        assertEquals(listOf(MdBlock.Paragraph(listOf(MdSpan.Plain(text)))), parseMarkdown(text))
        assertTrue(System.nanoTime() - start < 500_000_000L)
    }

    @Test
    fun invalidOpenersDoNotSuppressLaterEmphasis()
    {
        assertEquals(listOf(MdSpan.Plain("** "), MdSpan.Bold("b"), MdSpan.Plain(" _ "), MdSpan.Italic("i")),
            parseInline("** **b** _ _i_"))
    }

    @Test
    fun parsesHeadings()
    {
        val blocks = parseMarkdown("# Title\n## Sub **bold**\n### Three ###")
        assertEquals(
            listOf(
                MdBlock.Heading(1, listOf(MdSpan.Plain("Title"))),
                MdBlock.Heading(2, listOf(MdSpan.Plain("Sub "), MdSpan.Bold("bold"))),
                MdBlock.Heading(3, listOf(MdSpan.Plain("Three"))),
            ),
            blocks,
        )
    }

    @Test
    fun parsesBulletsWithDepth()
    {
        val blocks = parseMarkdown("- first\n  - nested\n    * deep\n+ sibling")
        assertEquals(
            listOf(
                MdBlock.Bullet(0, listOf(MdSpan.Plain("first"))),
                MdBlock.Bullet(1, listOf(MdSpan.Plain("nested"))),
                MdBlock.Bullet(2, listOf(MdSpan.Plain("deep"))),
                MdBlock.Bullet(0, listOf(MdSpan.Plain("sibling"))),
            ),
            blocks,
        )
    }

    @Test
    fun parsesNumberedList()
    {
        val blocks = parseMarkdown("1. one\n2. two\n10. ten")
        assertEquals(
            listOf(
                MdBlock.Numbered(1, listOf(MdSpan.Plain("one"))),
                MdBlock.Numbered(2, listOf(MdSpan.Plain("two"))),
                MdBlock.Numbered(10, listOf(MdSpan.Plain("ten"))),
            ),
            blocks,
        )
    }

    @Test
    fun taskMarkersNeedAListItemAndAChoice()
    {
        val tasks = parseMarkdown("- [ ] One\n  * [x]\tTwo\n3. [X] Three")
        assertEquals(listOf(
            MdBlock.Task(0, listOf(MdSpan.Plain("One")), false, "One"),
            MdBlock.Task(1, listOf(MdSpan.Plain("Two")), true, "One: Two"),
            MdBlock.Task(0, listOf(MdSpan.Plain("Three")), true, "Three"),
        ), tasks)
        assertEquals(MdBlock.Bullet(0, listOf(MdSpan.Link("x", "url"))), parseMarkdown("- [x](url)").single())
        for (line in listOf("[ ] One", "- [ ]", "- [x]  ", "- [X]no", "- [o] What", "~~~\n- [x] code\n~~~")) {
            assertTrue(parseMarkdown(line).none { it is MdBlock.Task })
        }
        val stream = "- **Decision for you** (Mac):\n  1. [ ] [Read](docs) (recommended)"
        for (end in stream.indices) {
            parseMarkdown(stream.take(end))
        }
    }

    @Test
    fun choicesCarryOnlyTheirOwnQuestion()
    {
        val blocks = parseMarkdown("""
            - **Decisions for you:**
              - **First screen?**
                - [ ] Cards (recommended): answer right there
                - [ ] Leave it
              - Dot bug on Android:.
                - [ ] Leave it
            - **Decision for you** (Mac):
              - [ ] Run `install(recommended)`
            - Decisions for you:
              - [ ] [Read](docs)   the *report* (RECOMMENDED) (recommended)
            - Decisions for you (Mac): First screen?
              - [ ] (recommended)
        """.trimIndent())
        assertEquals(listOf(
            "First screen? Cards: answer right there", "First screen? Leave it", "Dot bug on Android: Leave it",
            "Mac: Run install(recommended)", "Read the report (recommended)", "Mac: First screen? (recommended)",
        ), blocks.filterIsInstance<MdBlock.Task>().map { it.pick })
    }

    @Test
    fun continuationsBelongToTheNearestItemEvenWithOddIndentation()
    {
        val blocks = parseMarkdown("1. Which\n[view](url)?\n\n 1. [ ] Use\n   **cards**\n\n   - [x] Yes\n - [ ] No")
        assertEquals(listOf(
            MdBlock.Numbered(1, listOf(MdSpan.Plain("Which"))),
            MdBlock.Paragraph(listOf(MdSpan.Link("view", "url"), MdSpan.Plain("?"))),
            MdBlock.Task(0, listOf(MdSpan.Plain("Use "), MdSpan.Bold("cards")), false, "Which view? Use cards"),
            MdBlock.Task(1, listOf(MdSpan.Plain("Yes")), true, "Use cards: Yes"),
            MdBlock.Task(0, listOf(MdSpan.Plain("No")), false, "Which view? No"),
        ), blocks)
        val wrapped = parseMarkdown("- Pick\n\n  a   colour.\n  - [ ] Dark\nblue\n\n    today")
        assertEquals(MdBlock.Task(1, listOf(MdSpan.Plain("Dark blue today")), false, "Pick a colour: Dark blue today"),
            wrapped.last())
    }

    @Test
    fun textAfterCodeInAChoiceIsNotPartOfIt()
    {
        val blocks = parseMarkdown("- [ ] Ship\n  ~~~\n  cmd\n  ~~~\nDo not ship yet.\n- [ ] Wait")
        assertEquals(listOf("Ship", "Wait"), blocks.filterIsInstance<MdBlock.Task>().map { it.pick })
        assertEquals(MdBlock.Paragraph(listOf(MdSpan.Plain("Do not ship yet."))), blocks[2])
        val inside = parseMarkdown("- [ ] Ship\n  ~~~\n  cmd\n  ~~~\n  after that")
        assertEquals("Ship", (inside.first() as MdBlock.Task).pick)
        assertEquals(MdBlock.Paragraph(listOf(MdSpan.Plain("  after that"))), inside.last())
    }

    @Test
    fun codeDeepInAListKeepsItsBoxesAsCode()
    {
        val blocks = parseMarkdown("1. Write it like\n   - this\n     ```md\n     - [ ] Box\n       deeper\n     ```\n- [ ] Real")
        assertEquals(MdBlock.Code("md", "- [ ] Box\n  deeper"), blocks[2])
        assertEquals(listOf("Real"), blocks.filterIsInstance<MdBlock.Task>().map { it.pick })
        assertEquals(listOf(MdBlock.Paragraph(listOf(MdSpan.Plain("    ```")))), parseMarkdown("    ```"))
    }

    @Test
    fun numberedQuestionsKeepTheirIndentationAcrossSiblings()
    {
        val blocks = parseMarkdown("- Outer?\n  1. Inner?\n    - [ ] Yes\n  2. [ ] No")
        assertEquals(listOf("Inner? Yes", "Outer? No"), blocks.filterIsInstance<MdBlock.Task>().map { it.pick })
    }

    @Test
    fun aNewBlockAfterABlankLineEndsTheList()
    {
        for (separate in listOf("# Title", "> Reply", "~~~\n- [ ] code\n~~~", "New paragraph")) {
            val blocks = parseMarkdown("- Old question?\n\n$separate\n  - [ ] New")
            assertEquals("New", blocks.filterIsInstance<MdBlock.Task>().single().pick)
        }
    }

    @Test
    fun parsesQuotes()
    {
        val blocks = parseMarkdown("> first line\n> second *line*")
        assertEquals(
            listOf(
                MdBlock.Quote(
                    listOf(
                        MdSpan.Plain("first line\nsecond "),
                        MdSpan.Italic("line"),
                    ),
                ),
            ),
            blocks,
        )
    }

    @Test
    fun parsesFencedCodeWithLanguage()
    {
        val input = "```kotlin\nval x = 1 * 2\nprintln(x)\n```"
        val blocks = parseMarkdown(input)
        assertEquals(
            listOf(MdBlock.Code(lang = "kotlin", text = "val x = 1 * 2\nprintln(x)")),
            blocks,
        )
    }

    @Test
    fun parsesUnclosedFenceWhileStreaming()
    {
        val input = "Here is code:\n```sh\necho hello\n"
        val blocks = parseMarkdown(input)
        assertEquals(
            listOf(
                MdBlock.Paragraph(listOf(MdSpan.Plain("Here is code:"))),
                MdBlock.Code(lang = "sh", text = "echo hello\n"),
            ),
            blocks,
        )
    }

    @Test
    fun parsesInlineBoldItalicCodeAndLink()
    {
        val input = "Use **bold**, *star*, _under_, `raw *code*`, and [Mono](https://example.com/a(b))."
        val blocks = parseMarkdown(input)
        assertEquals(
            listOf(
                MdBlock.Paragraph(
                    listOf(
                        MdSpan.Plain("Use "),
                        MdSpan.Bold("bold"),
                        MdSpan.Plain(", "),
                        MdSpan.Italic("star"),
                        MdSpan.Plain(", "),
                        MdSpan.Italic("under"),
                        MdSpan.Plain(", "),
                        MdSpan.Code("raw *code*"),
                        MdSpan.Plain(", and "),
                        MdSpan.Link(label = "Mono", url = "https://example.com/a(b)"),
                        MdSpan.Plain("."),
                    ),
                ),
            ),
            blocks,
        )
    }

    @Test
    fun leavesNonEmphasisStarsAndUnderscoresPlain()
    {
        val input = "Compute 2 * 3 * 4 and keep foo_bar_baz intact."
        val blocks = parseMarkdown(input)
        assertEquals(
            listOf(
                MdBlock.Paragraph(
                    listOf(MdSpan.Plain("Compute 2 * 3 * 4 and keep foo_bar_baz intact.")),
                ),
            ),
            blocks,
        )
    }
}
