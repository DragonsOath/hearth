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
}
