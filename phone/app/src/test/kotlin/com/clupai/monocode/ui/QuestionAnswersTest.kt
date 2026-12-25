package com.clupai.monocode.ui

import androidx.compose.runtime.saveable.SaverScope
import com.clupai.monocode.core.QuestionPrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QuestionAnswersTest
{
    private val one = question("one")
    private val many = question("many", multi = true)

    @Test
    fun oneChoiceReplacesTheLast()
    {
        val picked = QuestionAnswers().pick("a", one).pick("b", one)
        assertEquals(mapOf("one" to listOf("b")), picked.picks)
        assertEquals(mapOf("one" to listOf("b")), picked.pick("b", one).picks)
    }

    @Test
    fun manyChoicesToggleAndLeaveNoEmptyEntry()
    {
        val both = QuestionAnswers().pick("a", many).pick("b", many)
        assertEquals(mapOf("many" to listOf("a", "b")), both.picks)
        assertEquals(mapOf("many" to listOf("b")), both.pick("a", many).picks)
        assertEquals(emptyMap<String, List<String>>(), both.pick("a", many).pick("b", many).picks)
    }

    @Test
    fun customAnswersAreTrimmedAndBlanksDropped()
    {
        val typed = QuestionAnswers().type("  hello \n", one).type("   ", many)
        assertEquals(mapOf("one" to "hello"), typed.custom)
        assertEquals("  hello \n", typed.typed["one"])
        assertEquals(emptyMap<String, String>(), typed.type("", one).custom)
    }

    @Test
    fun answersSurviveSaving()
    {
        val answers = QuestionAnswers().pick("a", many).type("x", one)
        val saved = with(QuestionAnswers.Saver) { SaverScope { true }.save(answers) }
        assertEquals(answers, QuestionAnswers.Saver.restore(saved!!))
    }

    @Test
    fun titleComesFromThePromptThenTheFirstHeader()
    {
        val headed = question(header = "Header")
        assertEquals("Title", questionTitle(QuestionPrompt(1, "Title", listOf(headed))))
        assertEquals("Header", questionTitle(QuestionPrompt(1, " ", listOf(headed))))
        assertNull(questionTitle(QuestionPrompt(1, null, listOf(question(header = "")))))
        assertNull(questionTitle(QuestionPrompt(1)))
    }
}
