package com.dragonsoath.hearth.requestline

import org.json.JSONArray
import org.json.JSONObject

/**
 * Messages as the phone's messaging app announces them (docs/design/TEXT_REQUESTS.md in the
 * Hearth repository). Most texts today are chat messages (RCS), and picture messages (MMS) and
 * group chats never reach an app as "a text arrived": the only place Android shows them to
 * another app is the messaging app's notification. So the notification is the first place the
 * Request line looks, for every kind of message: SMS, MMS, RCS, one to one or a group, from an
 * Android phone or an iPhone. The text receiver is the backup, and a message seen both ways is
 * passed on once.
 *
 * Plain Kotlin with no Android in it: [Note] is what a notification says, copied out of it by
 * ChatReader, so everything decided here is unit tested.
 */
object Chat {
    /** One message in a messaging notification. [sender] null: the phone's own user wrote it. */
    data class Line(
        val sender: String?,
        val text: String,
        /** When it arrived, if the notification says (0: it does not). */
        val time: Long = 0,
        /** The sender's own address when the app gives one ("tel:+15550102233"). */
        val senderUri: String? = null,
    )

    /** What one notification from a messaging app says. */
    data class Note(
        val pkg: String,
        /** Android's own key for the notification: the same conversation keeps the same key. */
        val key: String,
        /** The conversation's lasting id when the app gives one (its shortcut). */
        val conversation: String? = null,
        /** The messages, when the app lists them one by one (a "messaging style" notification). */
        val messages: List<Line> = emptyList(),
        /** The group chat's name, when it is one. */
        val groupTitle: String? = null,
        val isGroup: Boolean = false,
        /** The notification's own title and text, for apps that do not list messages. */
        val title: String? = null,
        val text: String? = null,
        /** Several messages folded into one notification: one line each ("Mary: can you get Dune"). */
        val lines: List<Line> = emptyList(),
        /** When the notification says it happened. */
        val time: Long = 0,
        /** It only stands for a stack of other notifications (each of those is read on its own). */
        val summary: Boolean = false,
        /** Something still going on (sending, downloading), not a message. */
        val ongoing: Boolean = false,
        /** The messaging app offers "Reply" on it. */
        val canReply: Boolean = false,
    )

    /** One message that arrived, from someone else. */
    data class Arrived(
        val sender: String,
        val senderUri: String?,
        val text: String,
        val time: Long,
        /** Where a reply goes: this conversation in the messaging app. */
        val thread: String,
        /** The group chat it was said in, if any. */
        val group: String?,
        /** The messaging app gave this message its own time (not the notification's). */
        val exact: Boolean = false,
    )

    /**
     * A time in milliseconds. Some apps give a message's time in seconds: anything before
     * 1973 in milliseconds is read as seconds.
     */
    fun millis(t: Long): Long = if (t in 1 until 100_000_000_000L) t * 1000 else t

    /** The messaging apps whose notifications are read. Nothing else on the phone ever is. */
    val MESSAGING_APPS = setOf(
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
        "com.android.mms",
        "com.android.messaging",
        "com.oneplus.mms",
        "com.motorola.messaging",
    )

    /** Whether a notification comes from the phone's messaging app (its default one, or a known one). */
    fun fromMessagingApp(pkg: String, defaultSmsApp: String?): Boolean =
        pkg == defaultSmsApp || pkg in MESSAGING_APPS

    /** Where replies to a notification's conversation go. Lasts as long as the conversation. */
    fun threadOf(note: Note): String = "${note.pkg}|${note.conversation ?: note.key}"

    private fun squash(s: String): String = s.replace(Regex("\\s+"), " ").trim()

    /**
     * Words a messaging app shows in place of a message that has no words of its own: a picture
     * with no caption, a voice note, a sticker. There is nothing to read in those.
     */
    private val NO_WORDS = Regex(
        "^(\\p{So}|\\p{Sk}|\\s)*(photo|picture|image|video|gif|sticker|audio|voice message|file|" +
            "attachment|location|contact card|multimedia message|mms)s?(\\p{So}|\\s)*$",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Who wrote one message of a "messaging style" notification. No sender at all, or the phone's
     * own user: the owner wrote it (null). A sender the app gave no name (Samsung Messages does
     * this in a one-to-one chat): the conversation is named after them, so its title.
     */
    fun senderOf(
        hasPerson: Boolean,
        name: String?,
        me: String?,
        isGroup: Boolean,
        conversationTitle: String?,
        title: String?,
    ): String? {
        if (!hasPerson) return null
        if (me != null && name == me) return null
        return name?.takeIf { it.isNotBlank() }
            ?: if (isGroup) null else (conversationTitle?.takeIf { it.isNotBlank() } ?: title?.takeIf { it.isNotBlank() })
    }

    /**
     * A folded line as the app wrote it: "Mary: can you get Dune" or "Mary  can you get Dune".
     * The reader passes the sender separately when the app marks it; this is for when it does not.
     */
    fun splitLine(raw: String): Line? {
        val s = raw.trim()
        val m = Regex("^([^:\\n]{1,40}?)(?::\\s+|\\s{2,})(.+)$", RegexOption.DOT_MATCHES_ALL).find(s)
            ?: return null
        val sender = m.groupValues[1].trim()
        val text = m.groupValues[2].trim()
        return if (sender.isEmpty() || text.isEmpty()) null else Line(sender, text)
    }

    /**
     * The messages in a notification that someone else sent, oldest first. The phone's own
     * messages, a stack's summary, anything still in progress and messages with no words are
     * left out. Every message the notification lists is returned each time: [Seen] is what
     * makes sure each one is passed on once, however often the app posts the notification again.
     */
    fun arrived(note: Note): List<Arrived> {
        if (note.ongoing) return emptyList()
        val thread = threadOf(note)
        val group = if (note.isGroup) squash(note.groupTitle ?: note.title ?: "Group chat").take(80) else null
        fun make(l: Line, fallbackTime: Long): Arrived? {
            val sender = squash(l.sender ?: return null)
            val text = l.text.trim()
            if (sender.isEmpty() || text.isEmpty() || NO_WORDS.matches(text)) return null
            val own = millis(l.time).takeIf { it > 0 }
            val time = own ?: millis(fallbackTime)
            return Arrived(sender, l.senderUri, text.take(2000), time, thread, group, exact = own != null)
        }
        // The app lists the messages one by one: the best case, with who said each and when.
        if (note.messages.isNotEmpty()) return note.messages.mapNotNull { make(it, note.time) }
        // A stack's summary only repeats its children, unless it carries the lines itself.
        if (note.lines.isNotEmpty()) return note.lines.mapNotNull { make(it, note.time) }
        if (note.summary) return emptyList()
        // A plain notification: the title is who, the text is what they said.
        val title = note.title?.let(::squash).orEmpty()
        val text = note.text?.trim().orEmpty()
        if (title.isEmpty() || text.isEmpty()) return emptyList()
        // "Family: Mary" style titles for a group, or the text itself starting with the sender.
        if (note.isGroup) {
            val inText = splitLine(text)
            if (inText != null) return listOfNotNull(make(inText, note.time))
            return emptyList()
        }
        return listOfNotNull(make(Line(title, text), note.time))
    }

    /* ---------- who sent it ---------- */

    /** Someone on Hearth's list, by the name the owner gave them. */
    data class Person(val name: String, val phone: String)

    private fun nameKey(s: String): String =
        squash(s.lowercase().replace(Regex("[^\\p{L}\\p{N} ]"), " "))

    /** The same name however it is spaced or punctuated: "Jon-Spare", "jon spare", "JonSpare". */
    private fun tightKey(s: String): String = nameKey(s).replace(" ", "")

    /** A number written as a notification writes it: "+1 (555) 010-2233", or a "tel:" address. */
    fun numberIn(text: String?): String? {
        val t = text?.removePrefix("tel:")?.trim() ?: return null
        if (t.any { it.isLetter() }) return null
        return if (Rules.isPersonNumber(t)) (if (t.startsWith("+")) "+" else "") + Rules.digits(t) else null
    }

    /**
     * The number a message came from. A notification usually shows a contact's name, not a
     * number, so, in this order: the address the app gave; a number shown as the name (nobody
     * saved it as a contact); someone on Hearth's list with that name; the phone's contacts
     * ([contacts], empty when the owner did not allow reading them), preferring a number that is
     * on the list. Null: nobody this phone can put a number to, so the message stays on the phone.
     */
    fun numberOf(
        sender: String,
        senderUri: String?,
        people: List<Person>,
        allowed: List<String>,
        contacts: (String) -> List<String>,
    ): String? {
        numberIn(senderUri)?.let { return it }
        numberIn(sender)?.let { return it }
        val want = nameKey(sender)
        if (want.isEmpty()) return null
        val byName = people.filter { tightKey(it.name) == tightKey(sender) }
        if (byName.size == 1) return byName[0].phone
        fun look(q: String): List<String> = try { contacts(q) } catch (_: Exception) { emptyList() }
        // The app's own link to the contact ("content://com.android.contacts/..."), then the name.
        val byUri = if (senderUri?.startsWith("content://") == true) look(senderUri) else emptyList()
        val found = (byUri + look(sender)).mapNotNull { numberIn(it) }
        // A number on the list, as the list writes it.
        found.firstNotNullOfOrNull { n -> allowed.firstOrNull { Rules.samePhone(it, n) } }?.let { return it }
        if (found.isNotEmpty()) return found[0]
        // The owner calls them "Mary" and the phone calls them "Mary Smith": one such person only.
        val first = people.filter { nameKey(it.name).split(" ")[0] == want.split(" ")[0] }
        return if (first.size == 1 && byName.isEmpty()) first[0].phone else null
    }

    /* ---------- once each ---------- */

    /**
     * What has been passed on lately, so a message is passed on once: however often the app
     * posts its notification again, when the same message is in a folded notification and in its
     * own, and when it arrived as a plain text too (the text receiver saw it as well).
     *
     * Two arrivals are the same message when the same number said the same words within two
     * minutes of each other. The same words said again later are a new message. When the
     * messaging app gave both arrivals their own time ([exact]), only the same time is the same
     * message: someone answering "yes" twice in a minute said it twice (owner 12-27: a friend's
     * second "yes" was taken for the first one and never reached Hearth).
     */
    class Seen(json: String? = null, private val cap: Int = 300) {
        private data class Mark(val who: String, val words: String, val time: Long, val exact: Boolean = false)

        private val marks = ArrayList<Mark>()

        init {
            try {
                val a = JSONArray(json ?: "[]")
                for (i in 0 until a.length()) {
                    val o = a.optJSONObject(i) ?: continue
                    marks.add(Mark(o.optString("w"), o.optString("t"), o.optLong("at"), o.optBoolean("x")))
                }
            } catch (_: Exception) {
                marks.clear()
            }
        }

        private fun who(number: String): String = Rules.digits(number).takeLast(10)
        private fun words(text: String): String = squash(text).lowercase().take(200)

        /** True the first time this message is seen (and remembers it); false for a repeat. */
        @Synchronized
        fun isNew(number: String, text: String, time: Long, exact: Boolean = false): Boolean {
            val w = who(number)
            val t = words(text)
            val same = marks.any {
                it.who == w && it.words == t &&
                    kotlin.math.abs(it.time - time) <= (if (exact && it.exact) SAME_TIME_MS else WINDOW_MS)
            }
            if (same) return false
            marks.add(Mark(w, t, time, exact))
            while (marks.size > cap) marks.removeAt(0)
            return true
        }

        @Synchronized
        fun toJson(): String = JSONArray(
            marks.map { JSONObject().put("w", it.who).put("t", it.words).put("at", it.time).put("x", it.exact) },
        ).toString()

        companion object {
            const val WINDOW_MS = 120_000L

            /** Two exact times this close are the same message posted again. */
            const val SAME_TIME_MS = 1_000L
        }
    }

    /** A message this old in a notification is the conversation's history, not news. */
    const val STALE_MS = 15 * 60_000L

    /** A lasting name for one message, for Hearth's own "seen this one" check. */
    fun refOf(number: String, a: Arrived): String =
        "chat-${a.time}-${(Rules.digits(number).takeLast(10) + "|" + squash(a.text)).hashCode()}"

    /**
     * Everything in a notification that goes to Hearth: who (as a number), what, and where a
     * reply goes. The same rules as a plain text decide ([Rules.shouldForward]), here on the
     * phone: on the owner's own phone, a message from someone not on the list, or one that is
     * not a request, never leaves it. A group chat is no different: a request from someone on
     * the list is a request, and the rest of the conversation stays on the phone.
     */
    fun toForward(
        note: Note,
        config: Rules.Config,
        people: List<Person>,
        contacts: (String) -> List<String>,
        seen: Seen,
        now: Long,
        /** When the Request line was turned on: nothing said before that is passed on. */
        since: Long = 0,
    ): List<Protocol.Incoming> = review(note, config, people, contacts, seen, now, since).forward

    /**
     * What happened to one notification, for the phone's short "last messages seen" list: why
     * its newest message was not passed on, or that one was. Never what anyone said.
     * [sender]: who it was from, as the notification names them.
     */
    data class Outcome(val reason: String, val sender: String? = null)

    /** What goes to Hearth from one notification, and what happened to it ([Outcome]). */
    data class Review(val forward: List<Protocol.Incoming>, val outcome: Outcome)

    /** Like [toForward], and says why when nothing goes. */
    fun review(
        note: Note,
        config: Rules.Config,
        people: List<Person>,
        contacts: (String) -> List<String>,
        seen: Seen,
        now: Long,
        since: Long = 0,
    ): Review {
        if (!config.enabled) return Review(emptyList(), Outcome(Saw.OFF))
        val all = arrived(note)
        if (all.isEmpty()) return Review(emptyList(), Outcome(Saw.NO_WORDS, note.title?.let(::squash)?.take(40)))
        val out = ArrayList<Protocol.Incoming>()
        var newest: Outcome? = null
        var passedFrom: Outcome? = null
        for (a in all) {
            fun why(reason: String) = Outcome(reason, a.sender.take(40)).also { newest = it }
            // A notification repeats the conversation's earlier messages: only what just arrived
            // counts, never something from before the line was on or from a while ago. A time a
            // little ahead of this phone's clock (the sender's clock) is now.
            val at = if (a.time > now) now else a.time
            if (at > 0 && (at < since || at < now - STALE_MS)) { why(Saw.OLD); continue }
            val number = numberOf(a.sender, a.senderUri, people, config.allowed, contacts)
            if (number == null) { why(Saw.SENDER); continue }
            if (config.blocked.any { Rules.samePhone(it, number) }) { why(Saw.BLOCKED); continue }
            if (!Rules.shouldForward(number, a.text, config)) { why(Saw.NOT_REQUEST); continue }
            val time = if (at > 0) at else now
            if (!seen.isNew(number, a.text, time, exact = a.exact && at == a.time)) { why(Saw.REPEAT); continue }
            passedFrom = why(Saw.PASSED)
            out.add(
                Protocol.Incoming(
                    from = number,
                    body = a.text,
                    ref = refOf(number, a.copy(time = time)),
                    via = "chat",
                    thread = a.thread,
                    group = a.group,
                ),
            )
        }
        return Review(out, passedFrom ?: newest ?: Outcome(Saw.NO_WORDS))
    }
}
