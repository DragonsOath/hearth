package com.dragonsoath.hearth.requestline

import org.json.JSONArray
import org.json.JSONObject

/**
 * The phone's short list of the last message notifications it saw, and what it did with each:
 * passed on to Hearth, or why not. Sent to Hearth with each outbox question, so Settings, Request
 * line can say why a message never arrived instead of nothing happening. Holds who a message was
 * from as the notification names them, and never what anyone said.
 *
 * Plain Kotlin with no Android in it, so it is unit tested.
 */
object Saw {
    const val PASSED = "passed"
    /** The notification had no message in it that could be read (who and what). */
    const val NO_WORDS = "no_words"
    /** A message notification from an app that is not a messaging app. */
    const val OTHER_APP = "other_app"
    /** A notice from the messaging app that is not a message ("sending", "not sent"). */
    const val NOT_MESSAGE = "not_message"
    /** Nobody this phone can put a number to: a name not on the list, and no contacts to look in. */
    const val SENDER = "sender"
    /** From a number the owner blocked. */
    const val BLOCKED = "blocked"
    /** Not a request (the rules for the owner's own phone). */
    const val NOT_REQUEST = "not_request"
    /** From before the line was on, or from a while ago (the conversation's history). */
    const val OLD = "old"
    /** Already passed on (the app posted the same message again). */
    const val REPEAT = "repeat"
    /** The line is on but Hearth has not said yet who may text (or it is off on Hearth). */
    const val OFF = "off"

    data class Entry(
        val at: Long,
        val reason: String,
        val sender: String? = null,
        /** The app it came from, for [OTHER_APP]. */
        val app: String? = null,
        val count: Int = 1,
    )

    const val CAP = 10

    /** A repeat of a message just passed on (or just shown) is not news. */
    private const val SAME_MS = 10 * 60_000L

    private fun clean(s: String?, max: Int): String? =
        s?.replace(Regex("\\p{Cc}"), " ")?.replace(Regex("\\p{Cf}"), "")?.replace(Regex("\\s+"), " ")?.trim()?.take(max)?.ifEmpty { null }

    fun list(json: String?): List<Entry> = try {
        val a = JSONArray(json ?: "[]")
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val reason = o.optString("r").ifEmpty { return@mapNotNull null }
            Entry(
                at = o.optLong("t"),
                reason = reason,
                sender = o.optString("s").ifEmpty { null },
                app = o.optString("a").ifEmpty { null },
                count = o.optInt("n", 1).coerceAtLeast(1),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    private fun toJson(entries: List<Entry>): JSONArray = JSONArray(
        entries.map { e ->
            JSONObject().put("t", e.at).put("r", e.reason).apply {
                if (e.sender != null) put("s", e.sender)
                if (e.app != null) put("a", e.app)
                if (e.count > 1) put("n", e.count)
            }
        },
    )

    /**
     * Adds what happened to one notification, newest last. The same thing again (the app posting
     * the same notification over and over) is counted on the entry before, not added; a repeat of
     * something just passed on or just shown from the same sender is left out.
     */
    fun add(json: String?, entry: Entry, cap: Int = CAP): String {
        val e = entry.copy(sender = clean(entry.sender, 40), app = clean(entry.app, 60))
        val all = list(json).toMutableList()
        val sameSender = all.filter { it.sender == e.sender && it.app == e.app && e.at - it.at in 0..SAME_MS }
        if (e.reason == REPEAT && sameSender.isNotEmpty()) return toJson(all.takeLast(cap)).toString()
        val last = all.lastOrNull()
        if (last != null && last.reason == e.reason && last.sender == e.sender && last.app == e.app &&
            e.at - last.at in 0..SAME_MS
        ) {
            all[all.size - 1] = last.copy(at = e.at, count = last.count + 1)
        } else {
            all.add(e)
        }
        return toJson(all.takeLast(cap)).toString()
    }

    /**
     * What goes to Hearth with the outbox question: whether Android has the notification reader
     * running ([listening]), whether contacts may be read, and the list. Short enough for a URL.
     */
    fun report(json: String?, listening: Boolean, contacts: Boolean): String =
        JSONObject()
            .put("l", listening)
            .put("c", contacts)
            .put("m", toJson(list(json).takeLast(CAP)))
            .toString()
}
