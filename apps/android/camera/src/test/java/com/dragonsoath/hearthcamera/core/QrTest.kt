package com.dragonsoath.hearthcamera.core

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QrTest {
    /** A camera frame's brightness plane showing [text] as a QR code, rows padded to [stride]. */
    private fun frame(text: String, size: Int = 360, stride: Int = 384): ByteArray {
        val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
        val luma = ByteArray(stride * size) { 0xF0.toByte() }
        for (y in 0 until size) for (x in 0 until size) if (m[x, y]) luma[y * stride + x] = 0x10
        return luma
    }

    @Test fun `reads the invite in the invite page's QR code`() {
        val token = "T".repeat(43)
        val invite = Qr.invite(frame("https://join.example.com/join/$token"), 384, 360, 360)
        assertEquals(Invite("https://join.example.com", token), invite)
    }

    @Test fun `a QR code that isn't an invite, or no QR code, gives nothing`() {
        assertNull(Qr.invite(frame("https://example.com/menu"), 384, 360, 360))
        assertEquals("https://example.com/menu", Qr.read(frame("https://example.com/menu"), 384, 360, 360))
        assertNull(Qr.read(ByteArray(384 * 360) { 0x80.toByte() }, 384, 360, 360))
    }
}
