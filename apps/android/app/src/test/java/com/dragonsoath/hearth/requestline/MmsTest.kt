package com.dragonsoath.hearth.requestline

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The picture message, read back the way a carrier's server reads it. */
class MmsTest {
    private val picture = ByteArray(5000) { (it % 251).toByte() }
    private val words =
        "New on The Den: Tracker (2024), your request. Watch the trailer: https://www.youtube.com/watch?v=abcdefghijk"
    private val pdu = Mms.sendRequest("+1 (555) 010-2233", words, picture, "image/jpeg", "hearth 42!")

    /** Reads forward through the message. */
    private class Reader(val b: ByteArray, var at: Int = 0) {
        fun byte(): Int = b[at++].toInt() and 0xFF
        fun uintvar(): Int {
            var v = 0
            while (true) {
                val x = byte()
                v = (v shl 7) or (x and 0x7F)
                if (x and 0x80 == 0) return v
            }
        }
        fun text(): String {
            val start = at
            while (b[at].toInt() != 0) at++
            return String(b, start, at++ - start, Charsets.UTF_8)
        }
        fun bytes(n: Int): ByteArray = b.copyOfRange(at, at + n).also { at += n }
    }

    @Test fun writesNumbersTheWayWspDoes() {
        assertArrayEquals(byteArrayOf(0x00), Mms.uintvar(0))
        assertArrayEquals(byteArrayOf(0x7F), Mms.uintvar(127))
        assertArrayEquals(byteArrayOf(0x81.toByte(), 0x00), Mms.uintvar(128))
        assertArrayEquals(byteArrayOf(0xA7.toByte(), 0x08), Mms.uintvar(5000))
    }

    @Test fun startsWithTheThreeHeadersEverySendNeedsInOrder() {
        val r = Reader(pdu)
        assertEquals(0x8C, r.byte()) // message type
        assertEquals(0x80, r.byte()) // m-send-req
        assertEquals(0x98, r.byte()) // transaction id
        assertEquals("hearth42", r.text())
        assertEquals(0x8D, r.byte()) // version
        assertEquals(0x92, r.byte()) // 1.2
    }

    @Test fun letsTheCarrierFillInWhoItIsFromAndNamesWhoItIsTo() {
        val r = Reader(pdu)
        repeat(3) { r.byte() }
        r.text()
        repeat(2) { r.byte() }
        assertEquals(0x89, r.byte()) // from
        assertEquals(1, r.byte()) // one byte follows
        assertEquals(0x81, r.byte()) // insert-address-token
        assertEquals(0x97, r.byte()) // to
        assertEquals("+15550102233/TYPE=PLMN", r.text())
    }

    @Test fun carriesThePictureThenTheWordsAndNothingElse() {
        val r = Reader(pdu)
        repeat(3) { r.byte() }
        r.text()
        repeat(5) { r.byte() }
        r.text()
        // class, priority, delivery report, read report: a field and a value each.
        assertEquals(listOf(0x8A, 0x80, 0x8F, 0x81, 0x86, 0x81, 0x90, 0x81), List(8) { r.byte() })
        assertEquals(0x84, r.byte()) // content type, the last header
        assertEquals(0xA3, r.byte()) // application/vnd.wap.multipart.mixed
        assertEquals(2, r.uintvar())

        // The picture.
        var headers = r.uintvar()
        var data = r.uintvar()
        var end = r.at + headers
        assertEquals(0x9E, r.byte()) // image/jpeg
        assertEquals(0x8E, r.byte()) // content location
        assertEquals("picture.jpg", r.text())
        assertEquals(end, r.at)
        assertEquals(picture.size, data)
        assertArrayEquals(picture, r.bytes(data))

        // The words, as UTF-8 text.
        headers = r.uintvar()
        data = r.uintvar()
        end = r.at + headers
        assertEquals(listOf(0x03, 0x83, 0x81, 0xEA), List(4) { r.byte() })
        assertEquals(0x8E, r.byte())
        assertEquals("text.txt", r.text())
        assertEquals(end, r.at)
        assertEquals(words, String(r.bytes(data), Charsets.UTF_8))
        assertEquals(pdu.size, r.at)
    }

    @Test fun aCardAloneHasOnlyThePicture() {
        // Its words went into the chat already (owner 12-27): no empty text part.
        val card = Mms.sendRequest("+15550102233", "", ByteArray(10), "image/png", "t2")
        assertTrue(String(card, Charsets.ISO_8859_1).contains("picture.png"))
        assertFalse(String(card, Charsets.ISO_8859_1).contains("text.txt"))
        assertTrue(String(pdu, Charsets.ISO_8859_1).contains("text.txt"))
    }

    @Test fun marksAPngAsOne() {
        val png = Mms.sendRequest("+15550102233", "hi", ByteArray(10), "image/png", "t1")
        assertTrue(String(png, Charsets.ISO_8859_1).contains("picture.png"))
    }
}
