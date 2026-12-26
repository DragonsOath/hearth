package com.dragonsoath.hearth.requestline

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * The phone's three calls to Hearth (its /api/text-relay routes), with the Request line's key.
 * The key opens those routes and nothing else on Hearth. Neither the key nor a text's words are
 * ever written to the log.
 */
class RelayClient(private val origin: String, private val key: String) {
    /** An answer from Hearth. 401 means the owner disconnected this phone. */
    data class Answer(val status: Int, val text: String) {
        val ok: Boolean get() = status in 200..299
        val disconnected: Boolean get() = status == 401
    }

    @Throws(IOException::class)
    private fun call(
        method: String,
        path: String,
        body: String?,
        readTimeoutMs: Int,
        headers: Map<String, String> = emptyMap(),
    ): Answer {
        val c = URL(origin.trimEnd('/') + path).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = 10_000
            c.readTimeout = readTimeoutMs
            c.setRequestProperty("Authorization", "Bearer $key")
            c.setRequestProperty("Accept", "application/json")
            for ((k, v) in headers) c.setRequestProperty(k, v)
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = c.responseCode
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            val text = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            return Answer(status, text)
        } finally {
            c.disconnect()
        }
    }

    /** Hands one incoming text to Hearth. */
    @Throws(IOException::class)
    fun incoming(text: Protocol.Incoming): Answer {
        val answer = call("POST", "/api/text-relay/incoming", Protocol.incomingBody(text), 20_000)
        // A Hearth from before chat messages refuses what it does not know: said again plainly.
        return if (answer.status == 400)
            call("POST", "/api/text-relay/incoming", Protocol.incomingBody(text, plain = true), 20_000)
        else answer
    }

    /**
     * Asks for texts to send, waiting up to [waitSeconds] for one to appear. [paths]: how this
     * phone is reading messages right now ("chat", "sms"), so Hearth's page can say so.
     * [saw]: the last message notifications the phone saw and why each was or was not passed
     * on ([Saw.report]), so the page can say why a message never arrived.
     */
    @Throws(IOException::class)
    fun outbox(waitSeconds: Int, paths: List<String> = emptyList(), saw: String? = null): Answer = call(
        "GET",
        Protocol.outboxPath(waitSeconds, paths),
        null,
        (waitSeconds + 15) * 1000,
        Protocol.sawHeader(saw)?.let { mapOf("X-Hearth-Saw" to it) } ?: emptyMap(),
    )

    /** Says what happened to a text Hearth asked this phone to send. */
    @Throws(IOException::class)
    fun sent(id: Long, ok: Boolean, error: String?, picture: Boolean? = null, via: String? = null): Answer {
        val answer = call("POST", "/api/text-relay/outbox/$id", Protocol.sentBody(ok, error, picture, via), 20_000)
        return if (answer.status == 400 && via != null)
            call("POST", "/api/text-relay/outbox/$id", Protocol.sentBody(ok, error, picture, via, plain = true), 20_000)
        else answer
    }

    /**
     * The picture that goes with a text: its bytes and kind, or null when there is none (or it is
     * larger than a picture message can be). Fetched from Hearth with the key, never from anywhere
     * else.
     */
    @Throws(IOException::class)
    fun picture(id: Long): Pair<ByteArray, String>? {
        val c = URL(origin.trimEnd('/') + "/api/text-relay/outbox/$id/picture").openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 10_000
            c.readTimeout = 30_000
            c.setRequestProperty("Authorization", "Bearer $key")
            c.setRequestProperty("Accept", "image/*")
            if (c.responseCode != 200) return null
            val type = c.contentType ?: "image/jpeg"
            if (!type.startsWith("image/")) return null
            val bytes = c.inputStream.use { it.readBytes() }
            return if (bytes.isEmpty() || bytes.size > MAX_PICTURE) null else bytes to type
        } finally {
            c.disconnect()
        }
    }

    companion object {
        /** Carriers refuse large picture messages; Hearth makes its pictures smaller than this. */
        const val MAX_PICTURE = 300_000
    }
}
