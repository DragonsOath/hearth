package com.dragonsoath.hearthcamera.core

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/**
 * An invite's QR code from a camera frame (12-21: a person who opened the invite by scanning its
 * QR code had no link anywhere to paste after installing the app).
 */
object Qr {
    private val hints = mapOf(
        DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
        DecodeHintType.TRY_HARDER to true,
    )

    /** The text in a QR code in a frame's brightness plane, or null when there isn't one. */
    fun read(luma: ByteArray, rowStride: Int, width: Int, height: Int): String? {
        val source = PlanarYUVLuminanceSource(luma, rowStride, height, 0, 0, width, height, false)
        return try {
            QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), hints).text
        } catch (_: NotFoundException) {
            null
        } catch (_: ReaderException) {
            null
        }
    }

    /** The invite in a QR code, or null when it holds something else. */
    fun invite(luma: ByteArray, rowStride: Int, width: Int, height: Int, allowPlain: Boolean = false): Invite? =
        read(luma, rowStride, width, height)?.let { Invites.parse(it, allowPlain) }
}
