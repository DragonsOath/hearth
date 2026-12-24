package com.dragonsoath.hearthcamera.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class FoldersTest {
    private val join = "https://join.example.com"

    @Test fun `accepting an invite gives the app its own key for Hearth, and where Hearth is`() {
        val v = FakeVault()
        val j = Joining.accept(v, Invite(join, v.token))
        assertEquals(FakeVault.APP_KEY, j.appKey)
        assertEquals(join, j.hearth)
    }

    @Test fun `the + makes a folder shared like the one they were in, and the same name gives it back`() {
        val v = FakeVault()
        val h = HearthFolders(join, FakeVault.APP_KEY, v)
        val beach = h.make("Beach day", v.albumId)
        assertTrue(beach.mine)
        assertEquals("sky", beach.color)
        assertEquals(setOf("u-sam"), v.hearthFolders.last().members)
        assertEquals(beach, h.make("beach DAY", v.albumId))
        assertEquals(listOf("Lake trip", "Beach day"), h.list().map { it.name })
        // Only the app key opens these routes, never the Immich key.
        assertTrue(v.calls.none { it.contains("/api/") })
    }

    @Test fun `who can see this lists people by name and saves the choice`() {
        val v = FakeVault()
        val h = HearthFolders(join, FakeVault.APP_KEY, v)
        val beach = h.make("Beach day", v.albumId)
        assertEquals(listOf(AppPerson("u-sam", "Sam")), h.people(beach.albumId).members)
        val after = h.setPeople(beach.albumId, emptyList())
        assertEquals(emptyList<AppPerson>(), after.members)
        assertEquals(listOf(AppPerson("u-sam", "Sam")), after.others)
    }

    @Test fun `someone the owner added in Immich is shown as fixed, and an older Hearth has none`() {
        val v = FakeVault()
        val h = HearthFolders(join, FakeVault.APP_KEY, v)
        val beach = h.make("Beach day", v.albumId)
        assertEquals(emptyList<AppPerson>(), h.people(beach.albumId).fixed)
        v.fixedPeople["u-kim"] = "Kim"
        assertEquals(listOf(AppPerson("u-kim", "Kim")), h.people(beach.albumId).fixed)
    }

    @Test fun `Hearth's own words come through, and a removed phone is told plainly`() {
        val v = FakeVault()
        try {
            HearthFolders(join, FakeVault.APP_KEY, v).setPeople(v.albumId, emptyList())
            fail()
        } catch (e: HearthCameraError) {
            assertEquals("Only the person who made a folder chooses who sees it.", e.message)
            assertFalse(e.retry)
        }
        try {
            HearthFolders(join, "B".repeat(43), v).list()
            fail()
        } catch (e: HearthCameraError) {
            assertEquals("This phone isn't in the vault any more.", e.message)
        }
    }

    private fun known(id: String, name: String, default: Boolean = false, done: Boolean = false) =
        KnownFolder(id, name, name, default, done)

    private fun remote(id: String, name: String, done: Boolean = false, color: String = "plain", mine: Boolean = false) =
        AppFolder(id, name, color, done, false, mine)

    @Test fun `new folders arrive, renames and finished events are taken over, and the phone folder never moves`() {
        val local = listOf(known("a", "Everyday", default = true), known("b", "Lake trip"))
        val m = FolderLists.merge(local, listOf(remote("a", "Everyday"), remote("b", "Lake trip 2026", done = true, color = "sky"), remote("c", "Beach day", mine = true)))
        val b = m.folders.first { it.albumId == "b" }
        assertEquals("Lake trip 2026", b.name)
        assertEquals("Lake trip", b.phoneName)
        assertTrue(b.done)
        assertEquals("sky", b.color)
        assertEquals(listOf("c"), m.added.map { it.albumId })
        assertFalse(m.added.single().isDefault)
        assertTrue(m.added.single().mine)
        assertTrue(m.gone.isEmpty())
    }

    @Test fun `marking an event done on this phone sticks`() {
        val m = FolderLists.merge(listOf(known("a", "Everyday", default = true), known("b", "Lake trip", done = true)), listOf(remote("a", "Everyday"), remote("b", "Lake trip")))
        assertTrue(m.folders.first { it.albumId == "b" }.done)
    }

    @Test fun `a folder they're no longer in leaves the app, and the default passes on`() {
        val m = FolderLists.merge(listOf(known("a", "Everyday", default = true), known("b", "Lake trip", done = true)), listOf(remote("b", "Lake trip")))
        assertEquals(listOf("a"), m.gone.map { it.albumId })
        assertEquals(listOf(known("b", "Lake trip", default = true, done = false)), m.folders)
    }

    @Test fun `two folders with the same name get two phone folders`() {
        val have = listOf(known("a", "Beach day"), known("b", "Beach day 2"))
        assertEquals("beach day 3", FolderLists.uniquePhoneName("beach day", have))
        assertEquals("Lake trip", FolderLists.uniquePhoneName("Lake trip", have))
    }

    @Test fun `the camera button opens the camera on the folder being looked at`() {
        val family = KnownFolder("a", "Family Vault", "Family Vault", isDefault = true, done = false)
        val birthday = KnownFolder("b", "Birthday", "Birthday", isDefault = false, done = false)
        // From an event's photos while the camera was last saving to the everyday folder: the event.
        assertEquals(birthday, FolderLists.cameraTarget(viewing = birthday, current = family))
        // And back the other way.
        assertEquals(family, FolderLists.cameraTarget(viewing = family, current = birthday))
        // The everyday folder is always somewhere the camera can save.
        assertEquals("a", FolderLists.cameraTarget(viewing = family.copy(done = true), current = birthday).albumId)
    }

    @Test fun `from a finished event the camera stays where it last saved`() {
        val family = KnownFolder("a", "Family Vault", "Family Vault", isDefault = true, done = false)
        val finished = KnownFolder("c", "Lake trip", "Lake trip", isDefault = false, done = true)
        assertEquals(family, FolderLists.cameraTarget(viewing = finished, current = family))
    }
}
