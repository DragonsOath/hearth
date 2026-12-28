package com.dragonsoath.hearth.requestline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Every kind of message the phone's messaging app can announce, as its notification says it:
 * SMS, MMS, RCS one to one, RCS groups, messages from iPhones, several folded into one
 * notification, and the same message seen twice. What goes to Hearth, and what never leaves.
 */
class ChatTest {
    private val google = "com.google.android.apps.messaging"
    private val samsung = "com.samsung.android.messaging"
    private val now = 1_800_000_000_000L
    private val mary = Chat.Person("Mary", "+15550102233")
    private val sam = Chat.Person("Sam", "+15550104455")
    private val hints = listOf("get", "add", "movie", "show", "season", "watch", "have", "download")

    private fun own(vararg people: Chat.Person = arrayOf(mary, sam)) = Rules.Config(
        enabled = true,
        mode = "own",
        allowed = people.map { it.phone },
        hints = hints,
        people = people.toList(),
    )

    private fun spare(vararg people: Chat.Person = arrayOf(mary, sam)) = own(*people).copy(mode = "line")

    private val noContacts: (String) -> List<String> = { emptyList() }

    private fun forward(
        note: Chat.Note,
        config: Rules.Config = own(),
        seen: Chat.Seen = Chat.Seen(),
        contacts: (String) -> List<String> = noContacts,
        at: Long = now,
        since: Long = 0,
    ) = Chat.toForward(note, config, config.people, contacts, seen, at, since)

    /** One conversation's notification, the way Google Messages and Samsung Messages build it. */
    private fun chat(vararg lines: Chat.Line, pkg: String = google, key: String = "0|msg|1", group: String? = null) =
        Chat.Note(
            pkg = pkg,
            key = key,
            conversation = "conv-$key",
            messages = lines.toList(),
            groupTitle = group,
            isGroup = group != null,
            title = group ?: lines.lastOrNull()?.sender,
            text = lines.lastOrNull()?.text,
            time = now,
            canReply = true,
        )

    /* ---------- the matrix: each kind of message ---------- */

    @Test fun rcsOneToOneFromAContactIsPassedOnWithWhereTheReplyGoes() {
        val out = forward(chat(Chat.Line("Mary", "Can you get the movie Dune?", now - 2_000)))
        assertEquals(1, out.size)
        assertEquals("+15550102233", out[0].from)
        assertEquals("Can you get the movie Dune?", out[0].body)
        assertEquals("chat", out[0].via)
        assertEquals("$google|conv-0|msg|1", out[0].thread)
        assertNull(out[0].group)
        assertTrue(out[0].ref.startsWith("chat-"))
    }

    @Test fun smsOneToOneLooksTheSameInANotification() {
        // A plain text and a chat message are announced the same way: nothing here depends on which.
        val sms = forward(chat(Chat.Line("Mary", "can you add Dune", now - 1_000), pkg = samsung))
        assertEquals(listOf("+15550102233"), sms.map { it.from })
    }

    @Test fun aNumberNobodySavedIsItsOwnSender() {
        // An iPhone or anyone else not in contacts shows as the number itself.
        val out = forward(
            chat(Chat.Line("+1 (555) 010-9999", "can you get the movie Dune", now)),
            config = spare(),
        )
        assertEquals("+15550109999", out[0].from)
        // On the owner's own phone, a stranger's plain ask for something to watch still goes
        // (Hearth shows it once, as an unknown number), and their small talk never does.
        assertEquals(1, forward(chat(Chat.Line("(555) 010-9999", "can you get the movie Dune", now))).size)
        assertEquals(0, forward(chat(Chat.Line("(555) 010-9999", "running late, see you at 6", now))).size)
    }

    @Test fun mmsWithWordsIsReadAndAPictureWithNoWordsIsNot() {
        val withCaption = forward(chat(Chat.Line("Mary", "can we watch this? get Dune please", now)))
        assertEquals(1, withCaption.size)
        for (empty in listOf("Photo", "📷 Photo", "Picture", "GIF", "Video", "Sticker", "Voice message", "🎤 Audio", "Multimedia message"))
            assertEquals(empty, 0, forward(chat(Chat.Line("Mary", empty, now)), config = spare()).size)
    }

    @Test fun aGroupChatRequestFromSomeoneOnTheListIsARequestAndTheRestStays() {
        val note = chat(
            Chat.Line("Sam", "who's bringing snacks", now - 60_000),
            Chat.Line("Dana", "me", now - 50_000),
            Chat.Line("Mary", "can you get season 3 of Tracker", now - 5_000),
            Chat.Line(null, "sure", now - 1_000), // the owner's own reply
            key = "0|msg|group7",
            group = "Family",
        )
        val out = forward(note)
        // Only Mary's request: Sam's and Dana's chatter, and the owner's own words, never leave.
        assertEquals(1, out.size)
        assertEquals("+15550102233", out[0].from)
        assertEquals("can you get season 3 of Tracker", out[0].body)
        assertEquals("Family", out[0].group)
        // The reply goes back to the group's own conversation.
        assertEquals("$google|conv-0|msg|group7", out[0].thread)
    }

    @Test fun aGroupChatOnASparePhonePassesOnEveryPersonButNeverTheOwner() {
        val note = chat(
            Chat.Line("Sam", "get Dune", now - 3_000),
            Chat.Line(null, "ok", now - 2_000),
            Chat.Line("Mary", "and Tracker", now - 1_000),
            group = "Movie night",
        )
        assertEquals(listOf("get Dune", "and Tracker"), forward(note, config = spare()).map { it.body })
    }

    @Test fun aPlainGroupNotificationWithTheSenderInTheTextIsRead() {
        // Older apps: no list of messages, the title is the group and the text starts with who.
        val note = Chat.Note(
            pkg = samsung, key = "k", title = "Family", text = "Mary: can you get the movie Dune",
            isGroup = true, time = now,
        )
        val out = forward(note)
        assertEquals("can you get the movie Dune", out.single().body)
        assertEquals("Family", out.single().group)
    }

    @Test fun aPlainOneToOneNotificationIsTitleAndText() {
        val note = Chat.Note(pkg = samsung, key = "k", title = "Mary", text = "can you get Dune", time = now)
        assertEquals("+15550102233", forward(note).single().from)
    }

    /* ---------- several messages in one notification ---------- */

    @Test fun eachNewMessageInAGrowingNotificationIsPassedOnOnce() {
        val seen = Chat.Seen()
        val first = chat(Chat.Line("Mary", "can you get Dune", now - 30_000))
        assertEquals(1, forward(first, seen = seen).size)
        // The app posts the notification again with the history and one more message.
        val second = chat(
            Chat.Line("Mary", "can you get Dune", now - 30_000),
            Chat.Line("Mary", "and add Tracker too", now - 1_000),
        )
        assertEquals(listOf("and add Tracker too"), forward(second, seen = seen).map { it.body })
        // And again unchanged (a ring, a light, an update): nothing.
        assertEquals(0, forward(second, seen = seen).size)
    }

    @Test fun foldedLinesFromSeveralPeopleAreEachReadOnce() {
        val seen = Chat.Seen()
        val folded = Chat.Note(
            pkg = samsung, key = "0|summary", summary = true, time = now,
            lines = listOf(
                Chat.Line("Mary", "can you get Dune"),
                Chat.Line("Sam", "do you have the show Tracker"),
                Chat.Line("Dana", "call me"),
            ),
        )
        assertEquals(
            listOf("+15550102233" to "can you get Dune", "+15550104455" to "do you have the show Tracker"),
            forward(folded, seen = seen).map { it.from to it.body },
        )
        // The same two also have notifications of their own: not passed on a second time.
        assertEquals(0, forward(chat(Chat.Line("Mary", "can you get Dune", now)), seen = seen).size)
        assertEquals(0, forward(chat(Chat.Line("Sam", "do you have the show Tracker", now), key = "2"), seen = seen).size)
        // One more line appears in the folded notification: only that one.
        val more = folded.copy(lines = folded.lines + Chat.Line("Mary", "please add season 2 as well"))
        assertEquals(listOf("please add season 2 as well"), forward(more, seen = seen).map { it.body })
    }

    @Test fun aStacksSummaryWithNoLinesOfItsOwnIsLeftToItsChildren() {
        val summary = Chat.Note(pkg = google, key = "s", title = "2 new messages", text = "Mary, Sam", summary = true, time = now)
        assertEquals(0, forward(summary, config = spare()).size)
    }

    @Test fun writtenLinesAreSplitIntoWhoAndWhat() {
        assertEquals(Chat.Line("Mary", "can you get Dune"), Chat.splitLine("Mary: can you get Dune"))
        assertEquals(Chat.Line("Mary Smith", "get Dune: Part Two"), Chat.splitLine("Mary Smith  get Dune: Part Two"))
        assertNull(Chat.splitLine("just some words with no sender"))
    }

    /* ---------- seen twice ---------- */

    @Test fun aTextSeenAsANotificationAndByTheTextReceiverIsPassedOnOnce() {
        val seen = Chat.Seen()
        // The notification got there first, with the contact's name.
        assertEquals(1, forward(chat(Chat.Line("Mary", "Can you get  Dune?", now)), seen = seen).size)
        // Then the text receiver, with the number as the carrier writes it, a second later.
        assertFalse(seen.isNew("15550102233", "can you get dune?", now + 1_500))
        // The other way round: the receiver first, then the notification.
        val other = Chat.Seen()
        assertTrue(other.isNew("+15550104455", "add Tracker", now))
        assertEquals(0, forward(chat(Chat.Line("Sam", "add Tracker", now + 900)), seen = other).size)
    }

    @Test fun theSameWordsAgainLaterAreANewMessage() {
        val seen = Chat.Seen()
        assertTrue(seen.isNew("+15550102233", "get Dune", now))
        assertFalse(seen.isNew("+15550102233", "get Dune", now + 60_000))
        assertTrue(seen.isNew("+15550102233", "get Dune", now + Chat.Seen.WINDOW_MS + 1))
        // Someone else saying the same thing is someone else.
        assertTrue(seen.isNew("+15550104455", "get Dune", now))
    }

    @Test fun yesTwiceInAMinuteIsTwoAnswers() {
        // Owner 12-27: "Yes" to one question, then "yes" to the next a minute later. Each has
        // its own time in the messaging app, so the second is a new message, not a repeat.
        val seen = Chat.Seen()
        val asked = own().copy(answering = listOf(mary.phone))
        assertEquals(1, forward(chat(Chat.Line("Mary", "Yes", now - 60_000)), asked, seen).size)
        val both = chat(Chat.Line("Mary", "Yes", now - 60_000), Chat.Line("Mary", "yes", now))
        assertEquals(1, forward(both, asked, seen).size)
        // The app posting the same notification again is still the same two messages.
        assertEquals(0, forward(both, asked, seen).size)
        // The text receiver seeing the second one too is still one message.
        assertFalse(seen.isNew("15550102233", "yes", now + 2_000))
    }

    @Test fun whatWasSeenIsRememberedBetweenRestarts() {
        val seen = Chat.Seen()
        seen.isNew("+15550102233", "get Dune", now)
        val again = Chat.Seen(seen.toJson())
        assertFalse(again.isNew("5550102233", "Get Dune", now + 10))
        assertTrue(Chat.Seen("not json").isNew("+15550102233", "get Dune", now))
    }

    /* ---------- what never leaves the phone ---------- */

    @Test fun onTheOwnersOwnPhoneOnlyRequestsFromPeopleOnTheListLeave() {
        val config = own()
        // On the list, but not a request.
        assertEquals(0, forward(chat(Chat.Line("Mary", "happy birthday!! see you saturday", now)), config).size)
        // Not on the list, in contacts, and not asking for anything to watch.
        val contacts: (String) -> List<String> = { if (it == "Dana") listOf("(555) 010-7777") else emptyList() }
        assertEquals(0, forward(chat(Chat.Line("Dana", "can you call me back", now)), config, contacts = contacts).size)
        // A bank, a sign-in code, a shop: a name with no number behind it, or a short code.
        assertEquals(0, forward(chat(Chat.Line("MyBank", "Your code is 482913", now)), spare()).size)
        assertEquals(0, forward(chat(Chat.Line("72727", "get 20% off movies", now)), spare()).size)
        // A blocked number.
        val blocked = spare().copy(blocked = listOf("+15550104455"))
        assertEquals(0, forward(chat(Chat.Line("Sam", "get Dune", now)), blocked).size)
    }

    @Test fun nothingLeavesWhileItIsOffOrFromAnotherApp() {
        assertEquals(0, forward(chat(Chat.Line("Mary", "get Dune", now)), own().copy(enabled = false)).size)
        assertTrue(Chat.fromMessagingApp(google, null))
        assertTrue(Chat.fromMessagingApp(samsung, google))
        assertTrue(Chat.fromMessagingApp("org.example.sms", "org.example.sms"))
        for (other in listOf("com.whatsapp", "com.facebook.orca", "org.telegram.messenger", "com.google.android.gm"))
            assertFalse(other, Chat.fromMessagingApp(other, google))
    }

    @Test fun oldMessagesAndThingsStillInProgressAreNotNews() {
        // History from before the line was turned on, repeated in a new notification.
        val note = chat(
            Chat.Line("Mary", "get Dune", now - 3 * 3_600_000),
            Chat.Line("Mary", "get Tracker", now - 1_000),
        )
        assertEquals(listOf("get Tracker"), forward(note, spare()).map { it.body })
        assertEquals(0, forward(chat(Chat.Line("Mary", "get Dune", now - 5_000)), spare(), since = now - 1_000).size)
        // "Sending..." and the like.
        assertEquals(0, forward(chat(Chat.Line("Mary", "get Dune", now)).copy(ongoing = true), spare()).size)
    }

    /* ---------- who sent it ---------- */

    @Test fun aNameIsMatchedToANumberInOrder() {
        val allowed = listOf(mary.phone, sam.phone)
        val people = listOf(mary, sam)
        // The app's own address for the sender wins.
        assertEquals("+15550108888", Chat.numberOf("Mary", "tel:+15550108888", people, allowed, noContacts))
        // The name the owner gave on Hearth, whatever the capitals.
        assertEquals("+15550102233", Chat.numberOf("mary", null, people, allowed, noContacts))
        // The phone calls her "Mary Smith": one Mary on the list, so it is her.
        assertEquals("+15550102233", Chat.numberOf("Mary Smith", null, people, allowed, noContacts))
        // Contacts, preferring the number that is on the list.
        val contacts: (String) -> List<String> = { listOf("(555) 010-0000", "+1 555-010-4455") }
        assertEquals("+15550104455", Chat.numberOf("Samuel Work", null, listOf(mary), allowed, contacts))
        // In contacts, not on the list: their first number (Hearth shows an unknown number once).
        assertEquals("5550100000", Chat.numberOf("Dana", null, people, allowed) { listOf("(555) 010-0000") })
        // Nobody this phone can put a number to: it stays on the phone.
        assertNull(Chat.numberOf("Dana", null, people, allowed, noContacts))
        assertNull(Chat.numberOf("MyBank", null, people, allowed, noContacts))
        // Two people with the same name: not guessed between.
        val twoSams = listOf(sam, Chat.Person("Sam", "+15550106666"))
        assertNull(Chat.numberOf("Sam", null, twoSams, allowed, noContacts))
    }

    @Test fun numbersAreReadAsNotificationsWriteThem() {
        assertEquals("+15550102233", Chat.numberIn("+1 (555) 010-2233"))
        assertEquals("5550102233", Chat.numberIn("555-010-2233"))
        assertEquals("+15550102233", Chat.numberIn("tel:+15550102233"))
        assertNull(Chat.numberIn("Mary"))
        assertNull(Chat.numberIn("72727"))
        assertNull(Chat.numberIn(null))
    }

    @Test fun repliesGoBackToTheSameConversation() {
        val one = chat(Chat.Line("Mary", "get Dune", now), key = "0|a")
        val two = chat(Chat.Line("Mary", "get Dune", now), key = "0|b")
        assertEquals("$google|conv-0|a", Chat.threadOf(one))
        assertFalse(Chat.threadOf(one) == Chat.threadOf(two))
        // No lasting id from the app: Android's own key for the notification stands in.
        assertEquals("$samsung|0|x", Chat.threadOf(Chat.Note(pkg = samsung, key = "0|x")))
    }
}
