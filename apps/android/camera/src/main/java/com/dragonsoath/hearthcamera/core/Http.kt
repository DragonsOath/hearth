package com.dragonsoath.hearthcamera.core

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/** What the app sends: JSON, a file in a multipart form, part of a file, an empty body, or nothing. */
sealed interface Body {
    data class Json(val text: String) : Body
    data class Form(val fields: List<Pair<String, String>>, val fileField: String, val file: File, val fileName: String, val mime: String) : Body
    /** [length] bytes of [file] from [offset], as they are (a piece of a long video). */
    data class Part(val file: File, val offset: Long, val length: Long, val contentType: String) : Body
    /** A body of no bytes (Content-Length: 0). */
    data object Empty : Body
}

/** [headers] by lower-case name (only the ones a caller reads; never logged). */
data class Response(val status: Int, val text: String, val headers: Map<String, String> = emptyMap()) {
    val ok: Boolean get() = status in 200..299
    fun header(name: String): String? = headers[name.lowercase()]
}

/** The network, swappable in tests. Never logs a header (the key travels in one). */
interface Http {
    @Throws(IOException::class)
    fun call(method: String, url: String, headers: Map<String, String> = emptyMap(), body: Body? = null): Response

    /** A file's bytes (thumbnails), or null when the answer isn't 200. */
    @Throws(IOException::class)
    fun bytes(url: String, headers: Map<String, String> = emptyMap()): ByteArray?

    /** A file streamed into [sink] (originals can be big videos); returns the status. */
    @Throws(IOException::class)
    fun download(url: String, headers: Map<String, String>, sink: (InputStream) -> Unit): Int {
        val b = bytes(url, headers) ?: return 404
        sink(b.inputStream())
        return 200
    }
}

/** The real network, through HttpURLConnection: no extra library, streams big videos. */
class UrlHttp(private val connectMs: Int = 15_000, private val readMs: Int = 120_000) : Http {
    override fun call(method: String, url: String, headers: Map<String, String>, body: Body?): Response {
        val c = open(url, headers)
        try {
            c.requestMethod = method
            when (body) {
                is Body.Json -> {
                    c.doOutput = true
                    c.setRequestProperty("Content-Type", "application/json")
                    val bytes = body.text.toByteArray()
                    c.setFixedLengthStreamingMode(bytes.size)
                    c.outputStream.use { it.write(bytes) }
                }
                is Body.Form -> {
                    val form = Multipart(body)
                    c.doOutput = true
                    c.setRequestProperty("Content-Type", form.contentType)
                    c.setFixedLengthStreamingMode(form.length)
                    c.outputStream.use { form.writeTo(it) }
                }
                is Body.Part -> {
                    c.doOutput = true
                    c.setRequestProperty("Content-Type", body.contentType)
                    c.setFixedLengthStreamingMode(body.length)
                    c.outputStream.use { out ->
                        java.io.RandomAccessFile(body.file, "r").use { f ->
                            f.seek(body.offset)
                            val buf = ByteArray(64 * 1024)
                            var left = body.length
                            while (left > 0) {
                                val n = f.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                                if (n < 0) throw IOException("The file got shorter while it was being sent.")
                                out.write(buf, 0, n)
                                left -= n
                            }
                        }
                    }
                }
                Body.Empty -> {
                    c.doOutput = true
                    c.setFixedLengthStreamingMode(0)
                    c.outputStream.close()
                }
                null -> Unit
            }
            val status = c.responseCode
            // A 1xx (Immich's 104 when an upload can be resumed) has no body.
            val stream: InputStream? = when {
                status < 200 || method == "HEAD" -> null
                status >= 400 -> c.errorStream
                else -> c.inputStream
            }
            val text = stream?.use { it.readBytes().decodeToString() } ?: ""
            val headers = c.headerFields.orEmpty().mapNotNull { (k, v) -> k?.let { it.lowercase() to v.lastOrNull().orEmpty() } }.toMap()
            return Response(status, text, headers)
        } finally {
            c.disconnect()
        }
    }

    override fun bytes(url: String, headers: Map<String, String>): ByteArray? {
        val c = open(url, headers)
        try {
            if (c.responseCode != 200) return null
            return c.inputStream.use { it.readBytes() }
        } finally {
            c.disconnect()
        }
    }

    override fun download(url: String, headers: Map<String, String>, sink: (InputStream) -> Unit): Int {
        val c = open(url, headers)
        try {
            val status = c.responseCode
            if (status in 200..299) c.inputStream.use(sink)
            return status
        } finally {
            c.disconnect()
        }
    }

    private fun open(url: String, headers: Map<String, String>): HttpURLConnection {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = connectMs
        c.readTimeout = readMs
        c.instanceFollowRedirects = false
        c.setRequestProperty("Accept", "application/json")
        c.setRequestProperty("User-Agent", "HearthCamera")
        for ((k, v) in headers) c.setRequestProperty(k, v)
        return c
    }
}

/** A multipart form with one file, written as a stream with a known length (videos are big). */
class Multipart(private val form: Body.Form, boundary: String = "hearth-" + UUID.randomUUID()) {
    val contentType = "multipart/form-data; boundary=$boundary"
    private val head: ByteArray
    private val tail: ByteArray

    init {
        val sb = StringBuilder()
        for ((name, value) in form.fields) {
            sb.append("--").append(boundary).append("\r\n")
            sb.append("Content-Disposition: form-data; name=\"").append(quote(name)).append("\"\r\n\r\n")
            sb.append(value).append("\r\n")
        }
        sb.append("--").append(boundary).append("\r\n")
        sb.append("Content-Disposition: form-data; name=\"").append(quote(form.fileField))
            .append("\"; filename=\"").append(quote(form.fileName)).append("\"\r\n")
        sb.append("Content-Type: ").append(form.mime).append("\r\n\r\n")
        head = sb.toString().toByteArray()
        tail = "\r\n--$boundary--\r\n".toByteArray()
    }

    val length: Long get() = head.size + form.file.length() + tail.size

    fun writeTo(out: OutputStream) {
        out.write(head)
        form.file.inputStream().use { it.copyTo(out, 64 * 1024) }
        out.write(tail)
    }

    private fun quote(s: String) = s.replace("\\", "_").replace("\"", "'").replace("\r", " ").replace("\n", " ")
}
