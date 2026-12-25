package com.clupai.monocode.ui

import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ChatTextTest
{
    private val minute = 60_000L
    private val now = Instant.parse("2026-12-26T12:00:00Z").toEpochMilli()
    private val before = Locale.getDefault()

    @Before
    fun english()
    {
        Locale.setDefault(Locale.US)
    }

    @After
    fun back()
    {
        Locale.setDefault(before)
    }

    private fun age(minutes: Long, extra: Long = 0) = chatAge(now - minutes * minute - extra, now, ZoneOffset.UTC)

    @Test
    fun ageIsMissingWithoutATime()
    {
        assertNull(chatAge(0, now, ZoneOffset.UTC))
        assertNull(chatAge(-5, now, ZoneOffset.UTC))
    }

    @Test
    fun ageCountsMinutesThenHours()
    {
        assertEquals("now", age(0))
        assertEquals("now", age(0, 59_999))
        assertEquals("1m", age(1))
        assertEquals("59m", age(59, 59_999))
        assertEquals("1h", age(60))
        assertEquals("23h", age(1_439))
    }

    @Test
    fun ageBecomesAWeekdayThenADate()
    {
        // 26 Dec 2026 is a Saturday.
        assertEquals("Fri", age(1_440))
        assertEquals("Sun", age(8_639))
        assertEquals("20 Dec", age(8_640))
    }

    @Test
    fun aTimeAheadOfTheClockIsNow()
    {
        assertEquals("now", chatAge(now + 10 * minute, now, ZoneOffset.UTC))
    }

    @Test
    fun aWaitingRowShowsItsQuestionThenItsTitle()
    {
        val asked = request(title = "Run it", question = question(prompt = "Which one?"))
        assertEquals("Which one?", rowLine(chat(row(needsInput = true, line = "x", request = asked)), true))
        val blank = request(title = "Run it", question = question(prompt = "  "))
        assertEquals("Run it", rowLine(chat(row(needsInput = true, request = blank)), true))
        assertEquals("Needs you", rowLine(chat(row(needsInput = true, request = request())), true))
        assertEquals("Needs you", rowLine(chat(row(needsInput = true)), true))
    }

    @Test
    fun aRowPrefersItsLineThenDraftThenStopped()
    {
        assertEquals("Reading", rowLine(chat(row(line = "Reading", draft = true, status = "interrupted")), true))
        assertEquals("Draft", rowLine(chat(row(line = " ", draft = true, status = "interrupted")), true))
        assertEquals("Stopped", rowLine(chat(row(status = "interrupted")), true))
    }

    @Test
    fun aQuietRowSaysWhereOrWhoRunsIt()
    {
        assertEquals("monocode · Mac", rowLine(chat(row()), true))
        assertEquals("Claude", rowLine(chat(row()), false))
        assertEquals("mystery", rowLine(chat(row(harness = "mystery")), false))
    }

    @Test
    fun aChatThatRanOnAMachineThatIsOffSaysSo()
    {
        val ran = chat(row(status = "running", line = "Reading"))
        assertTrue(ran.working)
        assertEquals("Reading", rowLine(ran, true))
        val away = ran.copy(offline = true)
        assertFalse(away.working)
        assertEquals("Mac can't be reached", rowLine(away, true))
        assertEquals("Done", rowLine(chat(row(line = "Done")).copy(offline = true), true))
        assertEquals("Needs you", rowLine(chat(row(status = "running", needsInput = true)).copy(offline = true), true))
    }

    @Test
    fun placeSkipsWhatIsMissing()
    {
        assertEquals("Mac", chat(row(), project = null).place)
        assertEquals("monocode", chat(row(), machine = " ").place)
        assertEquals("", chat(row(), project = null, machine = "").place)
        assertEquals("/work/x", project(name = "  ", cwd = "/work/x").displayName)
    }

    @Test
    fun activityCountsWaitingBeforeWorking()
    {
        assertEquals("Quiet", activityText(0, 0))
        assertEquals("1 working", activityText(0, 1))
        assertEquals("12 working", activityText(0, 12))
        assertEquals("1 needs you", activityText(1, 5))
        assertEquals("2 need you", activityText(2, 0))
    }

    @Test
    fun moreTextForQuestions()
    {
        assertNull(moreText(request()))
        assertNull(moreText(request(cut = true)))
        assertEquals("3 questions", moreText(request(count = 3)))
    }

    @Test
    fun moreTextForApprovals()
    {
        assertNull(moreText(request(kind = "approval")))
        assertEquals("1 more after this", moreText(request(kind = "approval", count = 2)))
        assertEquals(
            "There is more to it than fits here. Open the chat to see all of it.",
            moreText(request(kind = "approval", cut = true, count = 4)),
        )
    }

    @Test
    fun onlyOneWholeSingleChoiceQuestionGoesOnTheCard()
    {
        val asked = question()
        assertSame(asked, cardQuestion(request(question = asked)))
        assertNull(cardQuestion(null))
        assertNull(cardQuestion(request()))
        assertNull(cardQuestion(request(question = asked, cut = true)))
        assertNull(cardQuestion(request(question = asked, count = 2)))
        assertNull(cardQuestion(request(question = asked, count = 0)))
        assertNull(cardQuestion(request(question = question(multi = true))))
    }
}
