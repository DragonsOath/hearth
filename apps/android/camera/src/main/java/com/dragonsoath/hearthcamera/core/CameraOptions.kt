package com.dragonsoath.hearthcamera.core

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Hearth Camera's camera settings (round two, part D: "all the options the standard phone camera
 * has"). Pure, so they're tested on the computer; the screen shows each one only where the phone
 * supports it.
 */

enum class Flash(val label: String) { OFF("Flash off"), AUTO("Flash auto"), ON("Flash on") }

enum class Ratio(val label: String) { FOUR_THREE("4:3"), SIXTEEN_NINE("16:9"), SQUARE("1:1"), FULL("Full") }

/** Photo and Video always; the others through the maker's camera extensions, where it offers them. */
enum class Shoot(val label: String, val photo: Boolean = true) {
    PHOTO("Photo"), VIDEO("Video", photo = false), NIGHT("Night"), PORTRAIT("Portrait"), HDR("HDR"), RETOUCH("Retouch"),
}

enum class Timer(val seconds: Int, val label: String) { OFF(0, "Timer off"), THREE(3, "3 s"), TEN(10, "10 s") }

enum class VideoQuality(val label: String) { HD("720p"), FHD("1080p"), UHD("4K") }

/**
 * A handful of looks, chosen before taking. The saved photo gets the same look; with Natural it is
 * the photo as the camera took it.
 */
enum class Filter(val label: String) {
    NATURAL("Natural"), WARM("Warm"), COOL("Cool"), VIVID("Vivid"), MONO("Mono"), FILM("Film");

    /** Android's 4x5 colour matrix (R, G, B, A rows; the last column adds 0..255). */
    val matrix: FloatArray
        get() = when (this) {
            NATURAL -> identity()
            WARM -> floatArrayOf(1.08f, 0f, 0f, 0f, 8f, 0f, 1.0f, 0f, 0f, 2f, 0f, 0f, 0.88f, 0f, -6f, 0f, 0f, 0f, 1f, 0f)
            COOL -> floatArrayOf(0.9f, 0f, 0f, 0f, -4f, 0f, 1.0f, 0f, 0f, 2f, 0f, 0f, 1.1f, 0f, 10f, 0f, 0f, 0f, 1f, 0f)
            VIVID -> saturation(1.35f)
            MONO -> saturation(0f)
            // Soft contrast, lifted blacks, a little warmth and less colour.
            FILM -> {
                val s = saturation(0.8f)
                val c = 0.9f
                val lift = 18f
                floatArrayOf(
                    s[0] * c * 1.03f, s[1] * c, s[2] * c, 0f, lift + 4f,
                    s[5] * c, s[6] * c, s[7] * c, 0f, lift,
                    s[10] * c, s[11] * c, s[12] * c * 0.95f, 0f, lift - 2f,
                    0f, 0f, 0f, 1f, 0f,
                )
            }
        }

    companion object {
        fun identity() = floatArrayOf(1f, 0f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 0f, 1f, 0f)

        /** Rec. 709 luminance weights. */
        fun saturation(s: Float): FloatArray {
            val r = 0.2126f * (1 - s)
            val g = 0.7152f * (1 - s)
            val b = 0.0722f * (1 - s)
            return floatArrayOf(r + s, g, b, 0f, 0f, r, g + s, b, 0f, 0f, r, g, b + s, 0f, 0f, 0f, 0f, 0f, 1f, 0f)
        }

        /** One pixel through a matrix, for tests (0..255 per channel). */
        fun apply(m: FloatArray, r: Int, g: Int, b: Int): Triple<Int, Int, Int> {
            fun ch(row: Int) = (m[row * 5] * r + m[row * 5 + 1] * g + m[row * 5 + 2] * b + m[row * 5 + 4]).roundToInt().coerceIn(0, 255)
            return Triple(ch(0), ch(1), ch(2))
        }
    }
}

/** Everything the person chose, remembered between uses. */
data class CameraPrefs(
    val flash: Flash = Flash.AUTO,
    val ratio: Ratio = Ratio.FOUR_THREE,
    val filter: Filter = Filter.NATURAL,
    val timer: Timer = Timer.OFF,
    val grid: Boolean = false,
    /** Selfies saved as the screen showed them (mirrored), as most phones do. */
    val mirror: Boolean = true,
    val location: Boolean = false,
    val shoot: Shoot = Shoot.PHOTO,
    val quality: VideoQuality = VideoQuality.FHD,
    val fps60: Boolean = false,
    val stabilise: Boolean = true,
    val front: Boolean = false,
    val volumeShutter: Boolean = true,
    /** The camera's folder panel (where it saves, who sees it, what's sent) is open. Closed keeps the view clear. */
    val panel: Boolean = false,
) {
    fun toJson(): String = JSONObject()
        .put("flash", flash.name).put("ratio", ratio.name).put("filter", filter.name).put("timer", timer.name)
        .put("grid", grid).put("mirror", mirror).put("location", location).put("shoot", shoot.name)
        .put("quality", quality.name).put("fps60", fps60).put("stabilise", stabilise).put("front", front)
        .put("volumeShutter", volumeShutter).put("panel", panel)
        .toString()

    companion object {
        private inline fun <reified T : Enum<T>> JSONObject.enum(key: String, fallback: T): T =
            runCatching { enumValueOf<T>(getString(key)) }.getOrDefault(fallback)

        /** What was saved; anything unknown (an older or newer app) falls back to its default. */
        fun fromJson(text: String?): CameraPrefs {
            val d = CameraPrefs()
            val o = runCatching { JSONObject(text ?: return d) }.getOrNull() ?: return d
            return CameraPrefs(
                o.enum("flash", d.flash), o.enum("ratio", d.ratio), o.enum("filter", d.filter), o.enum("timer", d.timer),
                o.optBoolean("grid", d.grid), o.optBoolean("mirror", d.mirror), o.optBoolean("location", d.location),
                o.enum("shoot", d.shoot), o.enum("quality", d.quality), o.optBoolean("fps60", d.fps60),
                o.optBoolean("stabilise", d.stabilise), o.optBoolean("front", d.front), o.optBoolean("volumeShutter", d.volumeShutter),
                o.optBoolean("panel", d.panel),
            )
        }
    }
}

/** What the microphone is doing during a recording, as the camera reports it. */
enum class Mic { ACTIVE, OFF, SILENCED, ERROR }

/** Whether a video gets its sound. */
enum class Sound {
    ON,
    /** Android's microphone permission isn't given to this app: the video is recorded with no sound at all. */
    NOT_ALLOWED,
    /** Allowed, but the phone gives it silence (the phone's microphone switch is off, or another app has it). */
    SILENCED,
    /** Allowed, but the microphone or its encoder didn't start. */
    FAILED,
}

/**
 * A video's sound is never missing by surprise (12-23: every video from a phone was silent, with
 * nothing on screen to say so). The microphone is asked for when Video is chosen, and a line on
 * the camera says when a video has, or will have, no sound.
 */
object VideoSound {
    /** [allowed] is the microphone permission; [mic] is what the recording itself reports, once it does. */
    fun of(allowed: Boolean, mic: Mic? = null): Sound = when {
        !allowed -> Sound.NOT_ALLOWED
        mic == null || mic == Mic.ACTIVE -> Sound.ON
        mic == Mic.SILENCED -> Sound.SILENCED
        else -> Sound.FAILED
    }

    /**
     * Ask for the microphone as soon as Video is chosen without it, once each time the camera is
     * opened. (Android itself stops showing the question after it is refused twice; the line on
     * the camera then leads to the phone's settings.)
     */
    fun shouldAsk(video: Boolean, allowed: Boolean, askedThisTime: Boolean): Boolean = video && !allowed && !askedThisTime

    /** The one line the camera shows, or null when sound is fine. Short enough for one line on a phone. */
    fun note(sound: Sound, recording: Boolean): String? = when (sound) {
        Sound.ON -> null
        Sound.NOT_ALLOWED -> if (recording) "No sound: the microphone isn't allowed" else "No sound: tap to allow the microphone"
        Sound.SILENCED -> "No sound: the microphone is off or in use"
        Sound.FAILED -> "No sound: the microphone didn't start"
    }
}

object Lenses {
    /**
     * The quick zoom buttons for a camera's zoom range: its widest (0.5x on a phone that switches to
     * the ultra-wide below 1x), 1x, then 2x, 3x, 5x, 10x as far as it reaches. At most five.
     */
    fun buttons(min: Float, max: Float): List<Float> {
        val out = mutableListOf<Float>()
        if (min < 0.95f) out += (min * 10).roundToInt() / 10f
        out += 1f
        for (z in listOf(2f, 3f, 5f, 10f)) if (max >= z - 0.01f) out += z
        return out.take(5)
    }

    /** The lens after the current zoom, for the one zoom button that steps through them (round to the widest after the longest). */
    fun next(buttons: List<Float>, zoom: Float): Float = buttons.firstOrNull { it > zoom + 0.05f } ?: buttons.firstOrNull() ?: 1f

    /** "0.5x", "1x", "2.5x". */
    fun label(z: Float): String {
        val r = (z * 10).roundToInt() / 10f
        return if (abs(r - r.roundToInt()) < 0.05f) "${r.roundToInt()}x" else "${r}x"
    }

    /** Which quick button is lit for the current zoom. */
    fun nearest(buttons: List<Float>, zoom: Float): Float? = buttons.minByOrNull { abs(it - zoom) }?.takeIf { abs(it - zoom) < 0.15f }
}

object Frame {
    /** The centre square of a picture (the 1:1 shape is taken 4:3 and cut). */
    fun square(width: Int, height: Int): IntArray {
        val side = minOf(width, height)
        return intArrayOf((width - side) / 2, (height - side) / 2, side, side)
    }

    /** Countdown labels for the timer: "3", "2", "1". */
    fun countdown(t: Timer): List<String> = (t.seconds downTo 1).map { it.toString() }
}
