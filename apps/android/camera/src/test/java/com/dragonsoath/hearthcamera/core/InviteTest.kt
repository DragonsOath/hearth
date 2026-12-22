package com.dragonsoath.hearthcamera.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class InviteTest {
    private val token = "Ab3_-" + "x".repeat(38)

    @Test fun `reads the invite page's button, a pasted link, and the whole invite message`() {
        val want = Invite("https://join.example.com", token)
        assertEquals(want, Invites.parse("hearthcamera://join.example.com/join/$token"))
        assertEquals(want, Invites.parse("https://join.example.com/join/$token"))
        assertEquals(want, Invites.parse("  HTTPS://Join.Example.com/join/$token/ "))
        assertEquals(want, Invites.parse("Alex invited you to Lake trip. Tap to join: https://join.example.com/join/$token"))
        assertEquals("https://join.example.com/join/$token/accept", want.acceptUrl)
    }

    @Test fun `anything else is not an invite`() {
        for (bad in listOf(
            "http://join.example.com/join/$token",
            "https://join.example.com/join/short",
            "https://join.example.com/join/$token/accept",
            "https://join.example.com/other/$token",
            "javascript:alert(1)",
            "hearthcamera://join/$token",
            "https://user@evil.example.net@join.example.com/join/${token}x",
            "ftp://join.example.com/join/$token",
            "",
        )) assertNull(bad, Invites.parse(bad))
    }

    @Test fun `a development build may use a test server on the home network`() {
        assertEquals(Invite("http://192.168.1.20:7461", token), Invites.parse("http://192.168.1.20:7461/join/$token", allowPlain = true))
        assertNull(Invites.parse("http://192.168.1.20:7461/join/$token"))
    }

    @Test fun `joining shows who invited, accepts once, and refuses a used invite in plain words`() {
        val vault = FakeVault()
        val invite = Invite("https://join.example.com", vault.token)
        assertEquals(JoinInfo("ready", "Alex", "Mindy", "Lake trip"), Joining.info(vault, invite))
        val joined = Joining.accept(vault, invite)
        assertEquals("https://photos.example.com", joined.server)
        assertEquals(vault.albumId, joined.albumId)
        assertEquals("Lake trip", joined.folder)
        val again = runCatching { Joining.accept(vault, invite) }.exceptionOrNull() as HearthCameraError
        assertEquals("This invite was already used.", again.message)
        assertFalse(again.retry)
    }

    @Test fun `a vault without an https address is refused, so the key never travels in the clear`() {
        val plain = object : Http by FakeVault() {
            override fun call(method: String, url: String, headers: Map<String, String>, body: Body?) =
                Response(200, """{"server":"http://photos.example.com","apiKey":"k","userId":"u","name":"Mindy","folder":{"albumId":"a","name":"Lake trip"}}""")
        }
        val e = runCatching { Joining.accept(plain, Invite("https://join.example.com", token)) }.exceptionOrNull()
        assertTrue(e is HearthCameraError)
    }

    @Test fun `folder names are safe on the phone`() {
        assertEquals("Lake trip", PhoneFolders.dirName("Lake trip"))
        assertEquals("Mum Dad s 40th", PhoneFolders.dirName("Mum/Dad's 40th".replace("'", " ")))
        assertEquals("a b", PhoneFolders.dirName("..a:*b.."))
        assertEquals("Shared", PhoneFolders.dirName("///"))
        assertEquals("Pictures/Hearth Shared/Lake trip/", PhoneFolders.relativePath("Lake trip"))
        assertTrue(PhoneFolders.isMedia("IMG_1.HEIC"))
        assertFalse(PhoneFolders.isMedia("notes.pdf"))
    }

    @Test fun `the folder label pulses once on a new day, and done is suggested after a quiet week`() {
        val d = LocalDate.of(2026, 12, 20)
        assertTrue(Days.pulse(d, d.minusDays(1), inEvent = true))
        assertFalse(Days.pulse(d, d, inEvent = true))
        assertFalse(Days.pulse(d, d.minusDays(1), inEvent = false))
        assertTrue(Days.suggestDone(d, d.minusDays(7)))
        assertFalse(Days.suggestDone(d, d.minusDays(6)))
    }

    @Test fun `the update check finds a newer release`() {
        val withApp = """{"tag_name":"v0.118.0","assets":[{"name":"hearth-camera.apk"}]}"""
        assertEquals("0.118.0", Updates.newer("0.117.2", withApp))
        assertNull(Updates.newer("0.118.0", withApp))
        // A release without the camera app: nothing to download, so no update is offered.
        assertNull(Updates.newer("0.117.2", """{"tag_name":"v0.118.0","assets":[{"name":"hearth-0.118.0-android.apk"}]}"""))
        assertEquals(
            "https://github.com/DragonsOath/hearth/releases/download/v0.118.0/hearth-camera.apk",
            Updates.download("0.118.0"),
        )
        assertNull(Updates.newer("0.118.0", "not json"))
        assertTrue(Updates.compare("1.0.10", "1.0.9") > 0)
    }
}
