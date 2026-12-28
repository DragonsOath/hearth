package com.dragonsoath.hearth.requestline

import java.io.ByteArrayOutputStream

/**
 * A picture message as a phone hands it to its carrier: one M-Send.req (OMA MMS Encapsulation
 * 1.2) holding a picture and the words under it, as a WSP multipart. Android has no public
 * writer for this, so the few fields a send needs are written here, by the book. Plain Kotlin,
 * so the bytes are unit tested.
 *
 * Android's own SmsManager.sendMultimediaMessage sends it; this only makes the message.
 */
object Mms {
    // Header fields (the field's number with the top bit set).
    private const val MESSAGE_TYPE = 0x8C
    private const val TRANSACTION_ID = 0x98
    private const val VERSION = 0x8D
    private const val FROM = 0x89
    private const val TO = 0x97
    private const val MESSAGE_CLASS = 0x8A
    private const val PRIORITY = 0x8F
    private const val DELIVERY_REPORT = 0x86
    private const val READ_REPORT = 0x90
    private const val CONTENT_TYPE = 0x84
    private const val CONTENT_LOCATION = 0x8E

    private const val SEND_REQ = 0x80
    private const val VERSION_1_2 = 0x92
    private const val INSERT_ADDRESS = 0x81
    private const val PERSONAL = 0x80
    private const val NORMAL = 0x81
    private const val NO = 0x81
    private const val MULTIPART_MIXED = 0xA3
    private const val TEXT_PLAIN = 0x83
    private const val CHARSET = 0x81
    private const val UTF_8 = 0xEA
    private const val IMAGE_JPEG = 0x9E
    private const val IMAGE_PNG = 0xA0

    /** A number as WSP writes any length: seven bits a byte, the top bit on all but the last. */
    fun uintvar(value: Int): ByteArray {
        require(value >= 0)
        val out = ArrayDeque<Byte>()
        var v = value
        out.addFirst((v and 0x7F).toByte())
        v = v ushr 7
        while (v > 0) {
            out.addFirst(((v and 0x7F) or 0x80).toByte())
            v = v ushr 7
        }
        return out.toByteArray()
    }

    /** Text ending in a zero byte. Text starting with a high byte is quoted first, as WSP asks. */
    private fun text(s: String): ByteArray {
        val bytes = s.toByteArray(Charsets.UTF_8)
        val quote = bytes.isNotEmpty() && (bytes[0].toInt() and 0x80) != 0
        return (if (quote) byteArrayOf(0x7F) else byteArrayOf()) + bytes + byteArrayOf(0)
    }

    private fun ByteArrayOutputStream.put(vararg values: Int) = values.forEach { write(it) }

    /** One part: how long its headers and its data are, then both. */
    private fun part(contentType: ByteArray, name: String, data: ByteArray): ByteArray {
        val headers = contentType + byteArrayOf(CONTENT_LOCATION.toByte()) + text(name)
        return uintvar(headers.size) + uintvar(data.size) + headers + data
    }

    /**
     * The message: [picture] (a JPEG or PNG) first, then [words] under it, to [to]. The carrier
     * fills in who it is from. [transactionId] is any short id of the phone's own.
     */
    fun sendRequest(
        to: String,
        words: String,
        picture: ByteArray,
        pictureType: String,
        transactionId: String,
    ): ByteArray {
        val out = ByteArrayOutputStream()
        // These three come first, in this order.
        out.put(MESSAGE_TYPE, SEND_REQ)
        out.put(TRANSACTION_ID)
        out.write(text(transactionId.filter { it.isLetterOrDigit() }.take(24).ifEmpty { "hearth" }))
        out.put(VERSION, VERSION_1_2)
        // From: one byte of length, then "the carrier puts my number here".
        out.put(FROM, 0x01, INSERT_ADDRESS)
        out.put(TO)
        out.write(text(to.filter { it.isDigit() || it == '+' } + "/TYPE=PLMN"))
        out.put(MESSAGE_CLASS, PERSONAL)
        out.put(PRIORITY, NORMAL)
        out.put(DELIVERY_REPORT, NO)
        out.put(READ_REPORT, NO)
        // The content type is the last header; the parts follow it directly.
        out.put(CONTENT_TYPE, MULTIPART_MIXED)
        out.write(uintvar(if (words.isEmpty()) 1 else 2))
        val isPng = pictureType.lowercase().contains("png")
        out.write(
            part(
                byteArrayOf((if (isPng) IMAGE_PNG else IMAGE_JPEG).toByte()),
                if (isPng) "picture.png" else "picture.jpg",
                picture,
            ),
        )
        // text/plain; charset=utf-8, written as: three bytes follow, text/plain, charset, UTF-8.
        // A card alone (its words went into the chat already) has no text part.
        if (words.isNotEmpty()) out.write(
            part(
                byteArrayOf(0x03, TEXT_PLAIN.toByte(), CHARSET.toByte(), UTF_8.toByte()),
                "text.txt",
                words.toByteArray(Charsets.UTF_8),
            ),
        )
        return out.toByteArray()
    }
}
