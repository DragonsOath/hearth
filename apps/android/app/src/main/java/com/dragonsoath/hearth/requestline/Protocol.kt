package com.dragonsoath.hearth.requestline

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the phone and Hearth say to each other (Hearth's /api/text-relay routes), and the two
 * small lists the phone keeps between restarts. Plain JSON in and out, so it is unit tested
 * without a phone.
 *
 * - POST /api/text-relay/incoming { from, body, ref } answers { ok, config }.
 * - GET /api/text-relay/outbox?wait=50 answers { config, messages: [{ id, to, body }] }.
 * - GET /api/text-relay/outbox/<id>/picture answers the picture of a text that has one.
 * - POST /api/text-relay/outbox/<id> { ok, error?, picture? } says what happened to one text.
 */
object Protocol {
    /** A text waiting to be handed to Hearth (the network was away when it arrived). */
    data class Incoming(val from: String, val body: String, val ref: String)

    /**
     * A text Hearth asked this phone to send. [picture]: it comes with a picture, fetched from
     * /api/text-relay/outbox/<id>/picture and sent as a picture message when the phone can.
     */
    data class Outgoing(val id: Long, val to: String, val body: String, val picture: Boolean = false)

    /** The phone's key, as Hearth makes it. Anything else is not stored. */
    fun validKey(key: String): Boolean = Regex("^dcr_[A-Za-z0-9_-]{20,200}$").matches(key)

    fun incomingBody(text: Incoming): String =
        JSONObject().put("from", text.from).put("body", text.body.take(2000)).put("ref", text.ref).toString()

    /** [picture]: for a text with a picture, whether the picture went too (null: it had none). */
    fun sentBody(ok: Boolean, error: String?, picture: Boolean? = null): String =
        JSONObject().put("ok", ok).apply {
            if (!ok && error != null) put("error", error.take(200))
            if (picture != null) put("picture", picture)
        }.toString()

    private fun strings(a: JSONArray?): List<String> =
        if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optString(it).takeIf { s -> s.isNotEmpty() } }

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
                Outgoing(id, to, body, m.optBoolean("picture", false))
            else null
        }
    } catch (_: Exception) {
        emptyList()
    }

    /* ---------- the two lists the phone keeps ---------- */

    /** Texts not handed over yet, oldest first. Past [cap], the oldest are dropped. */
    fun enqueue(queueJson: String?, text: Incoming, cap: Int = 50): String {
        val all = queue(queueJson).filter { it.ref != text.ref } + text
        return JSONArray(all.takeLast(cap).map { JSONObject().put("from", it.from).put("body", it.body).put("ref", it.ref) }).toString()
    }

    fun queue(queueJson: String?): List<Incoming> = try {
        val a = JSONArray(queueJson ?: "[]")
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val from = o.optString("from")
            val ref = o.optString("ref")
            if (from.isEmpty() || ref.isEmpty()) null else Incoming(from, o.optString("body"), ref)
        }
    } catch (_: Exception) {
        emptyList()
    }

    fun without(queueJson: String?, ref: String): String =
        JSONArray(queue(queueJson).filter { it.ref != ref }.map { JSONObject().put("from", it.from).put("body", it.body).put("ref", it.ref) }).toString()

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
