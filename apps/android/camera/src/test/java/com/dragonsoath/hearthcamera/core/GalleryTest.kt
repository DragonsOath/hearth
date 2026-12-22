package com.dragonsoath.hearthcamera.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale

class GalleryTest {
    private val vault = FakeVault()
    private val mindy = Immich("https://photos.example.com", "key-mindy", vault)
    private val viewer = Viewer(mindy)
    private val today = LocalDate.of(2026, 12, 21)
    private val utc = ZoneOffset.UTC

    private fun asset(id: String, owner: String, taken: String, video: Boolean = false, added: String = taken) =
        RemoteAsset(id, owner, "sum-$id", video, Instant.parse(taken), "$id.jpg", Instant.parse(added))

    @Test fun `groups everyone's photos by day, newest first, with plain day names`() {
        val days = Gallery.days(
            listOf(
                asset("a", "u-sam", "2026-12-21T09:00:00Z"),
                asset("b", "u-mindy", "2026-12-21T18:30:00Z"),
                asset("c", "u-sam", "2026-12-20T12:00:00Z"),
                asset("d", "u-alex", "2026-12-18T12:00:00Z"),
                asset("e", "u-alex", "2026-12-01T12:00:00Z"),
                asset("f", "u-alex", "2025-07-04T12:00:00Z"),
            ),
            today, utc, Locale.US,
        )
        assertEquals(listOf("Today", "Yesterday", "Friday", "Dec 1", "Jul 4, 2025"), days.map { it.label })
        assertEquals(listOf("b", "a"), days[0].items.map { it.id })
    }

    @Test fun `filters to everyone, only mine, one person, or videos`() {
        val all = listOf(
            asset("a", "u-sam", "2026-12-21T09:00:00Z"),
            asset("b", "u-mindy", "2026-12-21T10:00:00Z", video = true),
            asset("c", "u-sam", "2026-12-20T12:00:00Z", video = true),
        )
        assertEquals(3, Gallery.filter(all, Show.Everyone, "u-mindy").size)
        assertEquals(listOf("b"), Gallery.filter(all, Show.Mine, "u-mindy").map { it.id })
        assertEquals(listOf("a", "c"), Gallery.filter(all, Show.Person("u-sam"), "u-mindy").map { it.id })
        assertEquals(listOf("b", "c"), Gallery.filter(all, Show.Videos, "u-mindy").map { it.id })
        assertEquals("1 photo · 2 videos", Gallery.countWords(all))
        assertEquals("Nothing yet", Gallery.countWords(emptyList()))
    }

    @Test fun `new counts only what others added since the person last looked`() {
        val all = listOf(
            asset("a", "u-sam", "2026-12-20T09:00:00Z", added = "2026-12-21T09:00:00Z"),
            asset("b", "u-mindy", "2026-12-21T10:00:00Z"),
            asset("c", "u-alex", "2026-12-19T12:00:00Z"),
        )
        assertEquals(1, Gallery.newSince(all, Instant.parse("2026-12-20T00:00:00Z"), "u-mindy"))
        assertEquals(0, Gallery.newSince(all, null, "u-mindy"))
    }

    @Test fun `tells about new photos at most once an hour, and only others' since last time`() {
        val all = listOf(
            asset("a", "u-sam", "2026-12-21T09:00:00Z", added = "2026-12-21T09:00:00Z"),
            asset("b", "u-sam", "2026-12-21T09:10:00Z", video = true, added = "2026-12-21T09:10:00Z"),
            asset("c", "u-mindy", "2026-12-21T09:20:00Z", added = "2026-12-21T09:20:00Z"),
        )
        val looked = Instant.parse("2026-12-21T08:00:00Z")
        val now = Instant.parse("2026-12-21T10:00:00Z").toEpochMilli()
        assertEquals("2 new photos and videos in Beach day", Gallery.newNote(all, "Beach day", "u-mindy", looked, 0, now))
        // Told 20 minutes ago: nothing until the hour is up.
        assertEquals(null, Gallery.newNote(all, "Beach day", "u-mindy", looked, now - 20 * 60_000, now))
        // Told at 9:05, an hour and more ago: only what came after that.
        val told = Instant.parse("2026-12-21T09:05:00Z").toEpochMilli()
        assertEquals("1 new video in Beach day", Gallery.newNote(all, "Beach day", "u-mindy", looked, told, now + 3_600_000))
        // Never looked at it: nothing to compare with.
        assertEquals(null, Gallery.newNote(all, "Beach day", "u-mindy", null, 0, now))
    }

    @Test fun `says who shared it and when`() {
        val people = mapOf("u-sam" to "Sam")
        assertEquals("Shared by Sam, Today at 9:05 AM", Gallery.sharedBy(asset("a", "u-sam", "2026-12-21T09:05:00Z"), people, "u-mindy", today, utc, Locale.US))
        assertEquals("Shared by you, Dec 10 at 4:53 PM", Gallery.sharedBy(asset("b", "u-mindy", "2026-12-10T16:53:00Z"), people, "u-mindy", today, utc, Locale.US))
        assertEquals("SL", Gallery.initials("Sam  Lee"))
        assertEquals("?", Gallery.initials(" "))
    }

    @Test fun `reads the folder from Immich with the person's own key`() {
        vault.put("u-sam", "s1")
        val info = viewer.album(vault.albumId)
        assertEquals("Lake trip", info.name)
        assertEquals(1, info.count)
        assertEquals(listOf("Alex", "Mindy", "Sam"), info.people.values.toList())
        assertTrue(info.activity)
        val items = mindy.folder(vault.albumId)
        assertTrue(items.single().addedAt != null)
    }

    @Test fun `likes and comments go to the folder's activity, and a like is taken back`() {
        val photo = vault.put("u-sam", "s1")
        val like = viewer.like(vault.albumId, photo.id)
        // Liking twice keeps one like (Immich de-duplicates).
        assertEquals(like.id, viewer.like(vault.albumId, photo.id).id)
        viewer.comment(vault.albumId, photo.id, "  What a view!  ")
        val all = viewer.activity(vault.albumId, photo.id)
        assertEquals(2, all.size)
        assertEquals("What a view!", all.single { !it.like }.comment)
        assertEquals("Mindy", all.first().name)
        viewer.remove(like.id)
        assertEquals(1, viewer.activity(vault.albumId, photo.id).size)
        // Someone else's comment can't be removed from this phone (Immich refuses).
        val sams = Viewer(Immich("https://photos.example.com", "key-sam", vault)).comment(vault.albumId, photo.id, "Thanks")
        vault.activityAllowed = true
        assertTrue(runCatching { viewer.remove(sams.id) }.isFailure)
    }

    @Test fun `a phone from before likes and comments says a new invite turns them on`() {
        val photo = vault.put("u-sam", "s1")
        vault.activityAllowed = false
        val e = runCatching { viewer.like(vault.albumId, photo.id) }.exceptionOrNull()
        assertTrue(e is Viewer.NoActivity)
        assertEquals("Likes and comments need a new invite on this phone.", e!!.message)
    }

    @Test fun `saves the original as it was shared`() {
        val photo = vault.put("u-sam", "s1", name = "beach.jpg")
        val out = ByteArrayOutputStream()
        viewer.original(photo.id, out)
        assertEquals("original of beach.jpg", out.toString())
        assertFalse(runCatching { viewer.original("nope", ByteArrayOutputStream()) }.isSuccess)
    }
}
