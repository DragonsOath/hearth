package com.dragonsoath.hearthcamera.core

import org.json.JSONObject
import java.security.MessageDigest
import java.time.LocalDate
import java.util.Base64

/** Pictures/Hearth Shared/<folder>: the folder's name, made safe for a phone's storage. */
object PhoneFolders {
    const val ROOT = "Hearth Shared"

    fun dirName(folder: String): String {
        val clean = folder
            .replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .trim('.', ' ')
            .take(60)
            .trim()
        return clean.ifEmpty { "Shared" }
    }

    /** Pictures/Hearth Shared/<folder>/, as MediaStore's RELATIVE_PATH wants it. */
    fun relativePath(folder: String) = "Pictures/$ROOT/${dirName(folder)}/"

    private val MEDIA = Regex("\\.(jpe?g|png|heic|heif|webp|gif|dng|mp4|mov|3gp|webm|mkv)$", RegexOption.IGNORE_CASE)
    private val VIDEO = Regex("\\.(mp4|mov|3gp|webm|mkv)$", RegexOption.IGNORE_CASE)

    /** Only photos and videos are shared: a stray document in the folder stays on the phone. */
    fun isMedia(name: String) = MEDIA.containsMatchIn(name) && !name.startsWith(".")
    fun isVideo(name: String) = VIDEO.containsMatchIn(name)

    fun mime(name: String): String = when (name.substringAfterLast('.').lowercase()) {
        "jpg", "jpeg" -> "image/jpeg"
        "png" -> "image/png"
        "heic" -> "image/heic"
        "heif" -> "image/heif"
        "webp" -> "image/webp"
        "gif" -> "image/gif"
        "dng" -> "image/x-adobe-dng"
        "mp4" -> "video/mp4"
        "mov" -> "video/quicktime"
        "3gp" -> "video/3gpp"
        "webm" -> "video/webm"
        "mkv" -> "video/x-matroska"
        else -> "application/octet-stream"
    }
}

object Checksums {
    /** Base64 SHA-1 of a stream, the way Immich keeps it. */
    fun sha1(input: java.io.InputStream): String {
        val md = MessageDigest.getInstance("SHA-1")
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
        }
        return Base64.getEncoder().encodeToString(md.digest())
    }
}

/** The camera's folder label and when it pulses. */
object Days {
    /**
     * Pulse the "Saving to" label once on the first open of a new day while still in an event
     * folder (no pop-up). Returns whether to pulse now.
     */
    fun pulse(today: LocalDate, lastOpened: LocalDate?, inEvent: Boolean): Boolean =
        inEvent && lastOpened != null && today.isAfter(lastOpened)

    /** "Done with <folder>?" is suggested after a week with no new photos. */
    fun suggestDone(today: LocalDate, lastPhoto: LocalDate?): Boolean =
        lastPhoto != null && !today.isBefore(lastPhoto.plusDays(7))
}

/** The in-app update check: Hearth Camera ships with each Hearth release on GitHub. */
object Updates {
    const val LATEST = "https://api.github.com/repos/DragonsOath/hearth/releases/latest"

    /**
     * That version's own camera app. Never .../latest/download/...: a release without the app
     * there answers 404 (12-21).
     */
    fun download(version: String) =
        "https://github.com/DragonsOath/hearth/releases/download/v$version/hearth-camera.apk"

    /**
     * The newer version from GitHub's latest-release answer, or null when this one is current or
     * that release doesn't carry the camera app (nothing to download yet).
     */
    fun newer(current: String, latestJson: String): String? {
        val o = runCatching { JSONObject(latestJson) }.getOrNull() ?: return null
        val tag = o.optString("tag_name").takeIf { it.isNotBlank() } ?: return null
        val assets = o.optJSONArray("assets") ?: return null
        val hasApp = (0 until assets.length()).any { assets.optJSONObject(it)?.optString("name") == "hearth-camera.apk" }
        val latest = tag.removePrefix("v")
        return if (hasApp && compare(latest, current) > 0) latest else null
    }

    fun compare(a: String, b: String): Int {
        val x = a.split('.', '-').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.', '-').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = (x.getOrElse(i) { 0 }).compareTo(y.getOrElse(i) { 0 })
            if (d != 0) return d
        }
        return 0
    }
}
