package com.dragonsoath.hearthcamera.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CameraOptionsTest {
    @Test fun `quick zoom buttons follow the phone's lenses`() {
        // Ultra-wide to 10x (a phone with three lenses behind one camera).
        assertEquals(listOf(0.5f, 1f, 2f, 3f, 5f), Lenses.buttons(0.5f, 10f))
        // One lens with digital zoom to 8x.
        assertEquals(listOf(1f, 2f, 3f, 5f), Lenses.buttons(1f, 8f))
        // Ultra-wide at 0.6x, zoom to 2x.
        assertEquals(listOf(0.6f, 1f, 2f), Lenses.buttons(0.6f, 2f))
        // A front camera that doesn't zoom.
        assertEquals(listOf(1f), Lenses.buttons(1f, 1f))
        assertEquals("0.5x", Lenses.label(0.5f))
        assertEquals("2x", Lenses.label(2.02f))
        assertEquals("2.5x", Lenses.label(2.5f))
        assertEquals(2f, Lenses.nearest(listOf(1f, 2f), 2.1f))
        assertNull(Lenses.nearest(listOf(1f, 2f), 1.5f))
    }

    @Test fun `settings are remembered, and anything unknown falls back to its default`() {
        val p = CameraPrefs(flash = Flash.ON, ratio = Ratio.SQUARE, filter = Filter.FILM, timer = Timer.TEN, grid = true, mirror = false, location = true, shoot = Shoot.NIGHT, quality = VideoQuality.UHD, fps60 = true, front = true)
        assertEquals(p, CameraPrefs.fromJson(p.toJson()))
        assertEquals(CameraPrefs(), CameraPrefs.fromJson(null))
        assertEquals(CameraPrefs(), CameraPrefs.fromJson("not json"))
        assertEquals(CameraPrefs(grid = true), CameraPrefs.fromJson("""{"grid":true,"flash":"LASER","shoot":"ASTRO"}"""))
    }

    @Test fun `filters change colour as their names say, and Natural changes nothing`() {
        val grey = Triple(120, 120, 120)
        assertEquals(grey, Filter.apply(Filter.NATURAL.matrix, 120, 120, 120))
        assertEquals(Triple(200, 100, 50), Filter.apply(Filter.NATURAL.matrix, 200, 100, 50))
        val (r, _, b) = Filter.apply(Filter.WARM.matrix, 120, 120, 120)
        assert(r > 120 && b < 120) { "Warm is redder and less blue" }
        val (cr, _, cb) = Filter.apply(Filter.COOL.matrix, 120, 120, 120)
        assert(cb > 120 && cr < 120) { "Cool is bluer" }
        val (mr, mg, mb) = Filter.apply(Filter.MONO.matrix, 200, 100, 50)
        assertEquals(mr, mg)
        assertEquals(mg, mb)
        val (vr, _, vb) = Filter.apply(Filter.VIVID.matrix, 200, 100, 50)
        assert(vr > 200 && vb < 50) { "Vivid spreads colours apart" }
        val (fr, _, _) = Filter.apply(Filter.FILM.matrix, 0, 0, 0)
        assert(fr > 0) { "Film lifts the blacks" }
        assertArrayEquals(Filter.identity(), Filter.saturation(1f), 0.0001f)
    }

    @Test fun `square photos are the centre of the frame, and the timer counts down`() {
        assertEquals(listOf(500, 0, 3000, 3000), Frame.square(4000, 3000).toList())
        assertEquals(listOf(0, 500, 3000, 3000), Frame.square(3000, 4000).toList())
        assertEquals(listOf("3", "2", "1"), Frame.countdown(Timer.THREE))
        assertEquals(emptyList<String>(), Frame.countdown(Timer.OFF))
    }

    @Test fun `the one zoom button steps through the lenses and comes back round`() {
        val lenses = listOf(0.6f, 1f, 2f, 3f, 5f)
        assertEquals(2f, Lenses.next(lenses, 1f))
        assertEquals(1f, Lenses.next(lenses, 0.6f))
        assertEquals(0.6f, Lenses.next(lenses, 5f))
        // Pinched to somewhere between two lenses: on to the next one up.
        assertEquals(3f, Lenses.next(lenses, 2.4f))
        assertEquals(0.6f, Lenses.next(lenses, 7.5f))
        assertEquals(1f, Lenses.next(listOf(1f), 1f))
    }

    @Test fun `the folder panel stays closed until opened, and is remembered either way`() {
        // Closed by default, so nothing covers the view; an older app's saved settings mean closed too.
        assertEquals(false, CameraPrefs().panel)
        assertEquals(false, CameraPrefs.fromJson("""{"grid":true}""").panel)
        val open = CameraPrefs(panel = true)
        assertEquals(true, CameraPrefs.fromJson(open.toJson()).panel)
        assertEquals(false, CameraPrefs.fromJson(open.copy(panel = false).toJson()).panel)
        // Nothing else is disturbed by it.
        assertEquals(open.copy(panel = false), CameraPrefs())
    }

    @Test fun `the folder chip flags anything that isn't sent, so closing the panel hides no problem`() {
        assertEquals(SyncFlag.FINE, Sync.flag("All sent"))
        assertEquals(SyncFlag.FINE, Sync.flag("Up to date"))
        assertEquals(SyncFlag.FINE, Sync.flag(""))
        assertEquals(SyncFlag.WAITING, Sync.flag("3 waiting to send"))
        assertEquals(SyncFlag.WAITING, Sync.flag("120 waiting to send"))
        assertEquals(SyncFlag.PROBLEM, Sync.flag("The vault doesn't recognise this phone any more. Ask for a new invite."))
        // One missed try isn't an alarm: it tries again by itself, and the quiet dot says something waits.
        assertEquals(SyncFlag.WAITING, Sync.flag(Sync.UNREACHABLE))
        assertEquals(SyncFlag.PROBLEM, Sync.flag("Hearth Camera needs to see your photos to share the folder. Open the app to allow it."))
    }

    @Test fun `the status line never says all sent over a problem`() {
        assertEquals("All sent", Sync.status(failed = false, said = null, waiting = 0, sent = 2))
        assertEquals("Up to date", Sync.status(failed = false, said = null, waiting = 0, sent = 0))
        assertEquals("3 waiting to send", Sync.status(failed = false, said = null, waiting = 3, sent = 1))
        // No signal: it says so, and the chip flags it.
        assertEquals(Sync.UNREACHABLE, Sync.status(failed = true, said = null, waiting = 2, sent = 0))
        assertEquals(SyncFlag.WAITING, Sync.flag(Sync.status(failed = true, said = null, waiting = 0, sent = 5)))
        // The vault said why (a key that stopped working is not retried, and is still a problem).
        val gone = "The vault doesn't recognise this phone any more. Ask for a new invite."
        assertEquals(gone, Sync.status(failed = false, said = gone, waiting = 0, sent = 0))
        assertEquals(SyncFlag.PROBLEM, Sync.flag(Sync.status(failed = false, said = gone, waiting = 0, sent = 3)))
    }

    @Test fun `a video without the microphone is known to have no sound, before and while it records`() {
        // Not allowed: nothing the recording says can make it have sound.
        assertEquals(Sound.NOT_ALLOWED, VideoSound.of(allowed = false))
        assertEquals(Sound.NOT_ALLOWED, VideoSound.of(allowed = false, mic = Mic.ACTIVE))
        // Allowed, and the recording hasn't said otherwise.
        assertEquals(Sound.ON, VideoSound.of(allowed = true))
        assertEquals(Sound.ON, VideoSound.of(allowed = true, mic = Mic.ACTIVE))
        // Allowed, but the phone gives it silence (its microphone switch is off, or a call has it).
        assertEquals(Sound.SILENCED, VideoSound.of(allowed = true, mic = Mic.SILENCED))
        // Allowed, but it never started.
        assertEquals(Sound.FAILED, VideoSound.of(allowed = true, mic = Mic.ERROR))
        assertEquals(Sound.FAILED, VideoSound.of(allowed = true, mic = Mic.OFF))
    }

    @Test fun `the microphone is asked for when Video is chosen without it, once each time the camera opens`() {
        // A phone that joined by scanning the invite was only ever asked for the camera.
        assertEquals(true, VideoSound.shouldAsk(video = true, allowed = false, askedThisTime = false))
        // Not again in the same visit, never in Photo, never when it is already allowed.
        assertEquals(false, VideoSound.shouldAsk(video = true, allowed = false, askedThisTime = true))
        assertEquals(false, VideoSound.shouldAsk(video = false, allowed = false, askedThisTime = false))
        assertEquals(false, VideoSound.shouldAsk(video = true, allowed = true, askedThisTime = false))
    }

    @Test fun `no sound is always said in one short line, and never when there is sound`() {
        assertNull(VideoSound.note(Sound.ON, recording = false))
        assertNull(VideoSound.note(Sound.ON, recording = true))
        // Before recording, the line is also the way to fix it.
        assertEquals("No sound: tap to allow the microphone", VideoSound.note(Sound.NOT_ALLOWED, recording = false))
        // While recording it can't be fixed for this video, so it only says why.
        assertEquals("No sound: the microphone isn't allowed", VideoSound.note(Sound.NOT_ALLOWED, recording = true))
        for (sound in Sound.entries.filter { it != Sound.ON }) for (rec in listOf(false, true)) {
            val line = VideoSound.note(sound, rec)!!
            assert(line.startsWith("No sound")) { line }
            assert(line.length <= 42) { "one line on a phone: $line" }
        }
    }
}
