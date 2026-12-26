package com.dragonsoath.hearth.requestline

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The live case this was written for: the owner's own Samsung phone (Samsung Messages as the
 * messaging app) and a spare phone on the list sending "Can you get the movie Paddington in
 * Peru?" over RCS from Google Messages. Each way Samsung Messages and Google Messages build that
 * notification, and the phone's short list of why a message was or was not passed on.
 */
class SawTest {
    private val samsung = "com.samsung.android.messaging"
    private val google = "com.google.android.apps.messaging"
    private val now = 1_800_000_000_000L
    private val ask = "Can you get the movie Paddington in Peru?"
    private val spare = Chat.Person("Spare phone", "+15550109876")
    private val hints = listOf("get", "add", "download", "request", "grab", "find", "put", "movie")

    private fun own(vararg people: Chat.Person = arrayOf(spare)) = Rules.Config(
        enabled = true,
        mode = "own",
        allowed = people.map { it.phone },
        hints = hints,
        people = people.toList(),
    )

    private val noContacts: (String) -> List<String> = { emptyList() }

    private fun review(
        note: Chat.Note,
        config: Rules.Config = own(),
        contacts: (String) -> List<String> = noContacts,
        seen: Chat.Seen = Chat.Seen(),
        since: Long = now - 3_600_000,
    ) = Chat.review(note, config, config.people, contacts, seen, now, since)

    /** Samsung Messages, one to one, "messaging style": the sender is the contact's name. */
    private fun samsungStyle(sender: String?, text: String = ask, time: Long = now - 1_000, uri: String? = null) =
        Chat.Note(
            pkg = samsung,
            key = "0|$samsung|1234|null|10123",
            conversation = "samsung-thread-17",
            messages = listOf(Chat.Line(sender, text, time, uri)),
            title = sender,
            text = text,
            time = now,
            canReply = true,
        )

    /** Samsung Messages without "messaging style": only the title (who) and the text (what). */
    private fun samsungPlain(title: String, text: String = ask, summary: Boolean = false) = Chat.Note(
        pkg = samsung,
        key = "0|$samsung|1234|null|10124",
        title = title,
        text = text,
        time = now,
        summary = summary,
        canReply = true,
    )

    /* ---------- the live case ---------- */

    @Test fun aContactNameThatIsNotTheNameOnTheListIsDroppedAndSaysWho() {
        // Samsung shows "Jon Spare" (the contact's name); the owner typed "Spare phone" on Hearth.
        val r = review(samsungStyle("Jon Spare"))
        assertTrue(r.forward.isEmpty())
        assertEquals(Chat.Outcome(Saw.SENDER, "Jon Spare"), r.outcome)
    }

    @Test fun withContactsTheSameMessageIsPassedOn() {
        val contacts: (String) -> List<String> = { if (it == "Jon Spare") listOf("(555) 010-9876") else emptyList() }
        val r = review(samsungStyle("Jon Spare"), contacts = contacts)
        assertEquals(listOf("+15550109876"), r.forward.map { it.from })
        assertEquals(ask, r.forward[0].body)
        assertEquals(Chat.Outcome(Saw.PASSED, "Jon Spare"), r.outcome)
    }

    @Test fun theContactLinkTheAppGivesIsLookedUpFirst() {
        val link = "content://com.android.contacts/contacts/lookup/0r7-2C46/7"
        val contacts: (String) -> List<String> = { if (it == link) listOf("+1 555 010 9876") else emptyList() }
        val r = review(samsungStyle("Jonny", uri = link), contacts = contacts)
        assertEquals(listOf("+15550109876"), r.forward.map { it.from })
    }

    @Test fun theNameOnTheListMatchesHoweverItIsWrittenOrSpaced() {
        for (shown in listOf("Spare phone", "SPARE PHONE", " spare  phone ", "Spare-Phone", "SparePhone", "Spare phone 📱")) {
            val r = review(samsungStyle(shown))
            assertEquals("shown as '$shown'", listOf("+15550109876"), r.forward.map { it.from })
        }
    }

    @Test fun aNumberNobodySavedIsMatchedAsSamsungWritesIt() {
        for (shown in listOf("+1 555-010-9876", "(555) 010-9876", "5550109876", "+15550109876")) {
            val r = review(samsungStyle(shown))
            assertEquals("shown as '$shown'", 1, r.forward.size)
        }
    }

    @Test fun aSenderTheAppGaveNoNameIsTheConversationsTitle() {
        // Samsung Messages one to one: the message's person has no name, the conversation does.
        assertEquals("Spare phone", Chat.senderOf(true, null, "Me", false, "Spare phone", "Spare phone"))
        assertEquals("Spare phone", Chat.senderOf(true, "", null, false, null, "Spare phone"))
        // In a group a nameless sender stays unknown: the title is the group, not the person.
        assertNull(Chat.senderOf(true, null, null, true, "Family", "Family"))
        // No person, or the phone's own user: the owner wrote it, never passed on.
        assertNull(Chat.senderOf(false, null, null, false, "Spare phone", "Spare phone"))
        assertNull(Chat.senderOf(true, "Jon", "Jon", false, "Spare phone", "Spare phone"))
        assertEquals("Mary", Chat.senderOf(true, "Mary", "Jon", false, "Mary", "Mary"))
    }

    @Test fun aPlainSamsungNotificationIsTitleAndText() {
        val r = review(samsungPlain("Spare phone"))
        assertEquals(1, r.forward.size)
        assertEquals("chat", r.forward[0].via)
    }

    @Test fun aSummaryPostedAloneIsReadWhenTheListenerMarksItNotASummary() {
        // A summary with nothing under it showing: ChatListener reads it as a plain notification.
        val alone = samsungPlain("Spare phone", summary = true)
        assertTrue(review(alone).forward.isEmpty())
        assertEquals(1, review(alone.copy(summary = false)).forward.size)
    }

    @Test fun aSummaryWithFoldedLinesIsRead() {
        val r = review(
            samsungPlain("Messages", text = "2 new messages", summary = true)
                .copy(lines = listOf(Chat.Line("Spare phone", ask), Chat.Line("Dana", "hi"))),
        )
        assertEquals(listOf("+15550109876"), r.forward.map { it.from })
    }

    @Test fun googleMessagesStyleWithTheNumberAsAddressIsPassedOn() {
        val note = Chat.Note(
            pkg = google,
            key = "0|$google|0|null|10200",
            conversation = "g-17",
            messages = listOf(Chat.Line("Jonny", ask, now - 500, "tel:+15550109876")),
            title = "Jonny",
            text = ask,
            time = now,
            canReply = true,
        )
        assertEquals(Chat.Outcome(Saw.PASSED, "Jonny"), review(note).outcome)
    }

    /* ---------- times ---------- */

    @Test fun aTimeInSecondsIsReadAsSeconds() {
        val r = review(samsungStyle("Spare phone", time = (now - 3_000) / 1000))
        assertEquals(1, r.forward.size)
        assertEquals(1_800_000L * 1_000_000, Chat.millis(1_800_000_000L))
        assertEquals(0L, Chat.millis(0))
    }

    @Test fun aTimeAheadOfThePhonesClockIsNow() {
        // The sender's clock a few minutes ahead: still news, never "too old" or lost.
        val r = review(samsungStyle("Spare phone", time = now + 4 * 60_000))
        assertEquals(1, r.forward.size)
        assertTrue(r.forward[0].ref.startsWith("chat-$now-"))
    }

    @Test fun anOldMessageSaysSo() {
        val r = review(samsungStyle("Spare phone", time = now - Chat.STALE_MS - 1))
        assertEquals(Chat.Outcome(Saw.OLD, "Spare phone"), r.outcome)
        val before = review(samsungStyle("Spare phone", time = now - 5_000), since = now - 1_000)
        assertEquals(Saw.OLD, before.outcome.reason)
    }

    /* ---------- every other reason ---------- */

    @Test fun eachReasonIsSaid() {
        assertEquals(Saw.OFF, review(samsungStyle("Spare phone"), config = own().copy(enabled = false)).outcome.reason)
        assertEquals(Saw.NO_WORDS, review(samsungStyle("Spare phone", text = "Photo")).outcome.reason)
        assertEquals(Saw.NO_WORDS, review(samsungStyle(null)).outcome.reason)
        // On the list, no request word in it.
        assertEquals(Saw.NOT_REQUEST, review(samsungStyle("Spare phone", text = "running late")).outcome.reason)
        assertEquals(
            Saw.BLOCKED,
            review(samsungStyle("Spare phone"), config = own().copy(blocked = listOf("5550109876"))).outcome.reason,
        )
        val seen = Chat.Seen()
        assertEquals(Saw.PASSED, review(samsungStyle("Spare phone"), seen = seen).outcome.reason)
        // Samsung posts the same notification again (marked read elsewhere, a reply added).
        assertEquals(Saw.REPEAT, review(samsungStyle("Spare phone"), seen = seen).outcome.reason)
    }

    @Test fun theNewestMessageDecidesWhatIsSaid() {
        val note = samsungStyle("Spare phone").copy(
            messages = listOf(
                Chat.Line("Spare phone", "old news", now - 2 * Chat.STALE_MS),
                Chat.Line("Spare phone", "running late", now - 1_000),
            ),
        )
        assertEquals(Saw.NOT_REQUEST, review(note).outcome.reason)
    }

    /* ---------- the list ---------- */

    @Test fun theListKeepsTheLastTenNewestLast() {
        var json: String? = null
        for (i in 1..14) json = Saw.add(json, Saw.Entry(now + i * 1_000_000, Saw.SENDER, "Person $i"))
        val all = Saw.list(json)
        assertEquals(10, all.size)
        assertEquals("Person 5", all.first().sender)
        assertEquals("Person 14", all.last().sender)
    }

    @Test fun theSameThingAgainIsCountedNotRepeated() {
        var json = Saw.add(null, Saw.Entry(now, Saw.SENDER, "Jon Spare"))
        json = Saw.add(json, Saw.Entry(now + 30_000, Saw.SENDER, "Jon Spare"))
        val all = Saw.list(json)
        assertEquals(1, all.size)
        assertEquals(2, all[0].count)
        assertEquals(now + 30_000, all[0].at)
    }

    @Test fun aRepeatOfSomethingJustPassedOnIsLeftOut() {
        var json = Saw.add(null, Saw.Entry(now, Saw.PASSED, "Spare phone"))
        json = Saw.add(json, Saw.Entry(now + 5_000, Saw.REPEAT, "Spare phone"))
        assertEquals(listOf(Saw.PASSED), Saw.list(json).map { it.reason })
        // A repeat with nothing before it is said: something is wrongly remembered.
        assertEquals(listOf(Saw.REPEAT), Saw.list(Saw.add(null, Saw.Entry(now, Saw.REPEAT, "Spare phone"))).map { it.reason })
    }

    @Test fun senderNamesAreShortAndClean() {
        val json = Saw.add(null, Saw.Entry(now, Saw.SENDER, "  Mom\u202E\n  ❤️ " + "x".repeat(80)))
        val s = Saw.list(json)[0].sender!!
        assertTrue(s.length <= 40)
        assertFalse(s.contains('\n'))
        assertFalse(s.contains('\u202E'))
        assertTrue(s.startsWith("Mom ❤️"))
    }

    @Test fun theReportCarriesNoWordsAndFitsInAnAddress() {
        var json: String? = null
        for (i in 1..10) json = Saw.add(json, Saw.Entry(now + i * 1_000_000, Saw.NOT_REQUEST, "Someone with a long name $i"))
        val report = Saw.report(json, listening = true, contacts = false)
        val o = JSONObject(report)
        assertTrue(o.getBoolean("l"))
        assertFalse(o.getBoolean("c"))
        assertEquals(10, o.getJSONArray("m").length())
        assertFalse(report.contains("Paddington"))
        // Never in the address (Hearth logs addresses): a header, base64url, that reads back.
        assertEquals("/api/text-relay/outbox?wait=50&paths=chat,sms", Protocol.outboxPath(50, listOf("chat", "sms")))
        assertEquals("/api/text-relay/outbox?wait=0", Protocol.outboxPath(0, emptyList()))
        val header = Protocol.sawHeader(report)!!
        assertTrue(Regex("^[A-Za-z0-9_-]+$").matches(header))
        assertTrue(header.length <= Protocol.SAW_MAX)
        assertEquals(report, String(java.util.Base64.getUrlDecoder().decode(header), Charsets.UTF_8))
        assertNull(Protocol.sawHeader(null))
        assertNull(Protocol.sawHeader("x".repeat(4000)))
    }

    @Test fun nonsenseIsAnEmptyList() {
        assertTrue(Saw.list("not json").isEmpty())
        assertTrue(Saw.list("[{\"t\":1}]").isEmpty())
    }
}
