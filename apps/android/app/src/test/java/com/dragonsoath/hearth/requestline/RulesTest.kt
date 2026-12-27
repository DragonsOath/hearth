package com.dragonsoath.hearth.requestline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which texts leave the phone, and which never do. */
class RulesTest {
    private val mary = "+15550102233"
    private val hints = listOf("get", "add", "download", "movie", "show", "season", "plex", "watch")
    private fun line(enabled: Boolean = true) =
        Rules.Config(enabled = enabled, mode = "line", allowed = listOf(mary), hints = hints)
    private fun own(blocked: List<String> = emptyList()) =
        Rules.Config(enabled = true, mode = "own", allowed = listOf(mary), blocked = blocked, hints = hints)

    @Test fun nothingLeavesWhileTheLineIsOff() {
        assertFalse(Rules.shouldForward(mary, "can you get the movie Dune", line(enabled = false)))
        assertFalse(Rules.shouldForward(mary, "can you get the movie Dune", Rules.Config()))
    }

    @Test fun shortCodesAndNamedSendersNeverLeave() {
        for (from in listOf("72645", "VERIZON", "AMAZON", "", "123456"))
            assertFalse(from, Rules.shouldForward(from, "Your code is 482913", line()))
        assertFalse(Rules.shouldForward("72645", "can you get the movie Dune", own()))
    }

    @Test fun onTheOwnersPhoneTheAnswerToEmbersQuestionLeaves() {
        // "3" has no request word: it stays on the phone, unless Ember is waiting on that number.
        assertFalse(Rules.shouldForward(mary, "3", own()))
        val asked = own().copy(answering = listOf("5550102233"))
        assertTrue(Rules.shouldForward(mary, "3", asked))
        assertTrue(Rules.shouldForward(mary, "the 2021 one", asked))
        // A long private message from them still stays; so does anyone else's reply.
        assertFalse(Rules.shouldForward(mary, "x".repeat(Rules.ANSWER_MAX + 1), asked))
        assertFalse(Rules.shouldForward("+15550104455", "3", asked))
        // Off and blocked still win.
        assertFalse(Rules.shouldForward(mary, "3", asked.copy(enabled = false)))
        assertFalse(Rules.shouldForward(mary, "3", asked.copy(blocked = listOf(mary))))
    }

    @Test fun aPhoneJustForRequestsPassesEveryPersonsText() {
        assertTrue(Rules.shouldForward(mary, "Dune part two", line()))
        assertTrue(Rules.shouldForward("+15550109999", "hello?", line()))
        assertFalse(Rules.shouldForward(mary, "   ", line()))
    }

    @Test fun onTheOwnersPhoneOnlyTextsWithARequestWordLeave() {
        assertTrue(Rules.shouldForward(mary, "Can you get Dune?", own()))
        assertTrue(Rules.shouldForward("5550102233", "is the new season on Plex yet", own()))
        for (private in listOf(
            "running late, see you at 6",
            "the doctor said everything looks fine",
            "happy birthday!!",
            // "forget" and "showed" hold request words inside them; whole words only.
            "don't forget the tickets, she showed up early",
        )) assertFalse(private, Rules.shouldForward(mary, private, own()))
    }

    @Test fun aStrangerOnTheOwnersPhoneNeedsAPlainAskForSomethingToWatch() {
        val stranger = "+15550109999"
        assertTrue(Rules.shouldForward(stranger, "hey can you add the show Tracker?", own()))
        assertTrue(Rules.shouldForward(stranger, "do you have the movie Dune", own()))
        assertFalse(Rules.shouldForward(stranger, "can you get milk", own()))
        assertFalse(Rules.shouldForward(stranger, "great movie last night", own()))
        assertFalse(Rules.shouldForward(stranger, "Your package will get there Monday", own()))
        assertFalse(Rules.shouldForward(stranger, "can you get the movie " + "x".repeat(300), own()))
    }

    @Test fun aBlockedNumberNeverLeavesInEitherMode() {
        val blocked = listOf("5550102233")
        assertFalse(Rules.shouldForward(mary, "can you get the movie Dune", own(blocked)))
        assertFalse(
            Rules.shouldForward(mary, "can you get the movie Dune", line().copy(blocked = blocked)),
        )
    }

    @Test fun numbersCompareWithOrWithoutTheCountryCode() {
        assertTrue(Rules.samePhone("+1 (555) 010-2233", "5550102233"))
        assertTrue(Rules.samePhone("15550102233", "+15550102233"))
        assertFalse(Rules.samePhone("5550102233", "5550102234"))
        assertFalse(Rules.samePhone("72645", "5550172645"))
        assertFalse(Rules.samePhone("", ""))
        assertEquals("15550102233", Rules.digits("+1 (555) 010-2233"))
        assertTrue(Rules.isPersonNumber("555 010 2233"))
        assertFalse(Rules.isPersonNumber("1234567890123456"))
    }
}
