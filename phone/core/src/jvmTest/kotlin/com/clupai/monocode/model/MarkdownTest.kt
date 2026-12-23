package com.clupai.monocode.model

import org.junit.Assert.assertEquals
import org.junit.Test

class MarkdownTest
{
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
