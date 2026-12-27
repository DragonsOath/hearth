package com.dragonsoath.hearth.requestline

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the phone and Hearth say to each other (Hearth's /api/text-relay routes), and the two
 * small lists the phone keeps between restarts. Plain JSON in and out, so it is unit tested
 * without a phone.
 *
 * - POST /api/text-relay/incoming { from, body, ref, via?, thread?, group? } answers { ok, config }.
 * - GET /api/text-relay/outbox?wait=50&paths=chat,sms (header X-Hearth-Saw: [sawHeader]) answers
 *   { config, messages: [{ id, to, body, picture?, thread? }] }.
 * - GET /api/text-relay/outbox/<id>/picture answers the picture of a text that has one.
 * - POST /api/text-relay/outbox/<id> { ok, error?, picture?, via? } says what happened to one text.
 */
object Protocol {
    /**
     * A message waiting to be handed to Hearth (the network was away when it arrived). [via]:
     * "sms" from the text receiver, "chat" from the messaging app's notification. [thread]: the
     * conversation a reply goes back into (a chat message only). [group]: the group chat's name.
     */
    data class Incoming(
        val from: String,
        val body: String,
        val ref: String,
        val via: String = "sms",
        val thread: String? = null,
        val group: String? = null,
    )

    /**
     * A text Hearth asked this phone to send. [picture]: it comes with a picture, fetched from
     * /api/text-relay/outbox/<id>/picture and sent as a picture message when the phone can.
     */
    data class Outgoing(
        val id: Long,
        val to: String,
        val body: String,
        val picture: Boolean = false,
        /** The conversation the request came from: the reply goes back into it when it can. */
        val thread: String? = null,
    )

    /** The outbox question, with how the phone reads messages. */
    fun outboxPath(waitSeconds: Int, paths: List<String>): String =
        "/api/text-relay/outbox?wait=$waitSeconds" +
            (if (paths.isEmpty()) "" else "&paths=" + paths.joinToString(","))

    /**
     * What the phone saw lately ([Saw.report]) for the X-Hearth-Saw header: base64url JSON.
     * A header, never the address, because addresses are written to Hearth's log and this
     * holds people's names. Null when there is nothing or it is too long.
     */
    fun sawHeader(report: String?): String? {
        if (report.isNullOrEmpty()) return null
        val coded = java.util.Base64.getUrlEncoder().withoutPadding()
            .encodeToString(report.toByteArray(Charsets.UTF_8))
        return if (coded.length > SAW_MAX) null else coded
    }

    const val SAW_MAX = 4000

    /** The phone's key, as Hearth makes it. Anything else is not stored. */
    fun validKey(key: String): Boolean = Regex("^dcr_[A-Za-z0-9_-]{20,200}$").matches(key)

    private fun incomingJson(text: Incoming): JSONObject =
        JSONObject().put("from", text.from).put("body", text.body.take(2000)).put("ref", text.ref).apply {
            put("via", text.via)
            if (text.thread != null) put("thread", text.thread.take(300))
            if (text.group != null) put("group", text.group.take(80))
        }

    /**
     * [plain]: only what a Hearth from before chat messages takes (it refuses anything more), for
     * the one retry after such a Hearth answers "bad request".
     */
    fun incomingBody(text: Incoming, plain: Boolean = false): String =
        if (plain) JSONObject().put("from", text.from).put("body", text.body.take(2000)).put("ref", text.ref).toString()
        else incomingJson(text).toString()

    /**
     * [picture]: for a text with a picture, whether the picture went too (null: it had none).
     * [via]: how it went: "chat" (the messaging app's own Reply, into the same conversation),
     * "mms" (a picture message) or "sms".
     */
    fun sentBody(
        ok: Boolean,
        error: String?,
        picture: Boolean? = null,
        via: String? = null,
        plain: Boolean = false,
    ): String =
        JSONObject().put("ok", ok).apply {
            if (!ok && error != null) put("error", error.take(200))
            if (picture != null) put("picture", picture)
            if (via != null && !plain) put("via", via)
        }.toString()

    /** The people on Hearth's list, by name, for matching a notification's sender. */
    fun people(answerOrConfig: JSONObject?): List<Chat.Person> {
        val a = answerOrConfig?.optJSONArray("people") ?: return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val name = o.optString("name")
            val phone = o.optString("phone")
            if (name.isBlank() || !Rules.isPersonNumber(phone)) null else Chat.Person(name, phone)
        }
    }

    private fun strings(a: JSONArray?): List<String> =
        if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optString(it).takeIf { s -> s.isNotEmpty() } }

    /**
     * Requests waiting for the owner (only on the owner's own phone): [{id, words}] in the outbox
     * answer, shown as notifications with Approve and Decline ([Approvals]). None: an empty list.
     */
    fun approvals(answer: String): List<Approvals.Waiting> = try {
        val a = JSONObject(answer).optJSONArray("approvals") ?: JSONArray()
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id")
            val words = o.optString("words")
            if (id.isBlank() || words.isBlank() || id.length > 80) null else Approvals.Waiting(id, words.take(200))
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** The config in an answer, or null when the answer has none (the old one is kept then). */
    fun config(answer: String): Rules.Config? = try {
        val c = JSONObject(answer).optJSONObject("config")
        if (c == null) null
        else Rules.Config(
            enabled = c.optBoolean("enabled", false),
            mode = if (c.optString("mode") == "line") "line" else "own",
            allowed = strings(c.optJSONArray("allowed")),
            blocked = strings(c.optJSONArray("blocked")),
            hints = strings(c.optJSONArray("hints")),
            people = people(c),
            answering = strings(c.optJSONArray("answering")),
        )
    } catch (_: Exception) {
        null
    }

    fun configJson(c: Rules.Config): String = JSONObject()
        .put("enabled", c.enabled)
        .put("mode", c.mode)
        .put("allowed", JSONArray(c.allowed))
        .put("blocked", JSONArray(c.blocked))
        .put("hints", JSONArray(c.hints))
        .put("people", JSONArray(c.people.map { JSONObject().put("name", it.name).put("phone", it.phone) }))
        .put("answering", JSONArray(c.answering))
        .toString()

    /** A saved config; nothing saved (or nonsense) is "off", so nothing leaves the phone. */
    fun savedConfig(json: String?): Rules.Config =
        if (json.isNullOrBlank()) Rules.Config() else config("{\"config\":$json}") ?: Rules.Config()

    /** The texts to send in an outbox answer. One without an id, a number or words is skipped. */
    fun outgoing(answer: String): List<Outgoing> = try {
        val list = JSONObject(answer).optJSONArray("messages") ?: JSONArray()
        (0 until list.length()).mapNotNull { i ->
            val m = list.optJSONObject(i) ?: return@mapNotNull null
            val id = m.optLong("id", -1)
            val to = m.optString("to")
            val body = m.optString("body")
            if (id > 0 && Rules.isPersonNumber(to) && body.isNotBlank())
                Outgoing(
                    id, to, body, m.optBoolean("picture", false),
                    m.optString("thread").takeIf { it.isNotBlank() },
                )
            else null
        }
    } catch (_: Exception) {
        emptyList()
    }

    /* ---------- the two lists the phone keeps ---------- */

    /** Texts not handed over yet, oldest first. Past [cap], the oldest are dropped. */
    fun enqueue(queueJson: String?, text: Incoming, cap: Int = 50): String {
        val all = queue(queueJson).filter { it.ref != text.ref } + text
        return JSONArray(all.takeLast(cap).map(::incomingJson)).toString()
    }

    fun queue(queueJson: String?): List<Incoming> = try {
        val a = JSONArray(queueJson ?: "[]")
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val from = o.optString("from")
            val ref = o.optString("ref")
            if (from.isEmpty() || ref.isEmpty()) null
            else Incoming(
                from, o.optString("body"), ref,
                via = if (o.optString("via") == "chat") "chat" else "sms",
                thread = o.optString("thread").takeIf { it.isNotBlank() },
                group = o.optString("group").takeIf { it.isNotBlank() },
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    fun without(queueJson: String?, ref: String): String =
        JSONArray(queue(queueJson).filter { it.ref != ref }.map(::incomingJson)).toString()

    /** Ids of texts this phone already sent, so one handed over twice is sent once. */
    fun remember(sentJson: String?, id: Long, cap: Int = 200): String =
        JSONArray((sentIds(sentJson) + id).distinct().takeLast(cap)).toString()

    fun sentIds(sentJson: String?): List<Long> = try {
        val a = JSONArray(sentJson ?: "[]")
        (0 until a.length()).map { a.optLong(it, -1) }.filter { it > 0 }
    } catch (_: Exception) {
        emptyList()
    }
}
