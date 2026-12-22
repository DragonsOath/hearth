package com.dragonsoath.hearthcamera.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.Instant

class FolderSyncTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var vault: FakeVault
    private lateinit var dir: File
    private lateinit var state: File

    @Before fun setUp() {
        vault = FakeVault()
        dir = tmp.newFolder("Pictures", "Hearth Shared", "Lake trip")
        state = tmp.newFolder("state")
    }

    private fun sync(removeHeld: Boolean = false) = FolderSync(
        dir, vault.albumId, "u-mindy",
        Immich("https://photos.example.com", "key-mindy", vault),
        FileSaved(File(state, "ledger.json")), FileSaved(File(state, "hashes.json")),
        now = { Instant.now().plusSeconds(60) },
    ).run(removeHeld)

    private fun mine() = vault.assets.filter { it.owner == "u-mindy" && !it.trashed }
    private fun ledger() = Ledger.fromJson(File(state, "ledger.json").readText())

    @Test fun `photos and videos put in the folder are shared, once`() {
        FakeVault.file(dir, "cake.jpg", "cake")
        FakeVault.file(dir, "dance.mp4", "dance")
        FakeVault.file(dir, "notes.txt", "not media")
        FakeVault.file(dir, ".pending-1-clip.mp4", "still recording")
        val r = sync()
        assertEquals(2, r.sent)
        assertEquals(setOf("cake.jpg", "dance.mp4"), mine().map { it.name }.toSet())
        assertTrue(mine().all { it.id in vault.album })
        assertTrue(mine().first { it.name == "dance.mp4" }.video)
        // Nothing new: nothing sent again.
        val again = sync()
        assertEquals(0, again.sent)
        assertEquals(2, mine().size)
        assertEquals(2, again.shared)
    }

    @Test fun `a photo taken out of the phone's folder is removed from the vault for everyone`() {
        val cake = FakeVault.file(dir, "cake.jpg", "cake")
        FakeVault.file(dir, "lake.jpg", "lake")
        sync()
        assertTrue(cake.delete())
        val r = sync()
        assertEquals(1, r.removed)
        assertEquals(listOf("lake.jpg"), mine().map { it.name })
        assertEquals(1, ledger().entries.size)
    }

    @Test fun `an owner delete is one way, the phone copy stays and it is never sent again`() {
        val cake = FakeVault.file(dir, "cake.jpg", "cake")
        FakeVault.file(dir, "lake.jpg", "lake")
        FakeVault.file(dir, "swim.mp4", "swim")
        sync()
        // The owner frees up space: two of Mindy's things leave the vault.
        vault.ownerDeletes(vault.assets.first { it.name == "cake.jpg" }.id)
        vault.ownerDeletes(vault.assets.first { it.name == "swim.mp4" }.id)
        val r = sync()
        assertTrue(cake.exists())
        assertEquals(0, r.sent)
        assertEquals(
            "The vault owner removed 1 photo and 1 video to free up space. Your copies on this phone are safe.",
            Sync.ownerNote(r.removedByOwner),
        )
        // Never sent again, on any later sync, and the note isn't repeated.
        val later = sync()
        assertEquals(0, later.sent)
        assertTrue(later.removedByOwner.isEmpty())
        assertEquals(listOf("lake.jpg"), mine().map { it.name })
        assertEquals(3, ledger().entries.size)
    }

    @Test fun `an owner delete never deletes anything on the phone, even when the person later removes it`() {
        val cake = FakeVault.file(dir, "cake.jpg", "cake")
        sync()
        vault.ownerDeletes(vault.assets.single().id)
        sync()
        val calls = vault.calls.size
        assertTrue(cake.delete())
        val r = sync()
        assertEquals(0, r.removed)
        assertFalse(vault.calls.drop(calls).any { it.startsWith("DELETE") })
    }

    @Test fun `renaming a file on the phone never sends it again or removes it`() {
        val cake = FakeVault.file(dir, "cake.jpg", "cake")
        sync()
        val id = mine().single().id
        assertTrue(cake.renameTo(File(dir, "2026-12-15 Cutting the cake.jpg")))
        val r = sync()
        assertEquals(0, r.sent)
        assertEquals(0, r.removed)
        assertEquals(listOf(id), mine().map { it.id })
    }

    @Test fun `other people's photos in the folder are never removed by this phone`() {
        vault.put("u-alex", "alex-sum", "alex.jpg")
        FakeVault.file(dir, "cake.jpg", "cake")
        sync()
        File(dir, "cake.jpg").delete()
        sync()
        assertTrue(vault.assets.single { it.owner == "u-alex" }.let { !it.trashed && it.id in vault.album })
    }

    @Test fun `a folder that can't be read never removes anything`() {
        FakeVault.file(dir, "cake.jpg", "cake")
        sync()
        dir.listFiles()!!.forEach { it.delete() }
        assertTrue(dir.delete())
        val r = sync()
        assertEquals(0, r.removed)
        assertEquals(1, mine().size)
    }

    @Test fun `emptying the folder by mistake waits for the person before removing`() {
        repeat(30) { FakeVault.file(dir, "p$it.jpg", "photo $it") }
        sync()
        dir.listFiles()!!.forEach { it.delete() }
        val r = sync()
        assertEquals(30, r.held)
        assertEquals(30, mine().size)
        // The person says yes.
        val yes = sync(removeHeld = true)
        assertEquals(30, yes.removed)
        assertEquals(0, mine().size)
    }

    @Test fun `a send stopped halfway is finished, not sent twice`() {
        FakeVault.file(dir, "cake.jpg", "cake")
        // The upload works, adding it to the folder fails.
        val immich = Immich("https://photos.example.com", "key-mindy", object : Http by vault {
            var n = 0
            override fun call(method: String, url: String, headers: Map<String, String>, body: Body?): Response =
                if (method == "PUT" && n++ == 0) Response(502, "{}") else vault.call(method, url, headers, body)
        })
        val first = FolderSync(dir, vault.albumId, "u-mindy", immich, FileSaved(File(state, "ledger.json")), FileSaved(File(state, "hashes.json")), now = { Instant.now().plusSeconds(60) }).run()
        assertTrue(first.error!!.contains("try again"))
        assertEquals(Kept.SENT, ledger().entries.values.single().kept)
        val second = sync()
        assertEquals(0, second.sent)
        assertEquals(1, vault.assets.size)
        assertTrue(vault.assets.single().id in vault.album)
        assertEquals(Kept.SHARED, ledger().entries.values.single().kept)
    }

    @Test fun `a photo this person already shared from another phone is recognised, not sent twice`() {
        FakeVault.file(dir, "cake.jpg", "cake")
        val sum = File(dir, "cake.jpg").inputStream().use(Checksums::sha1)
        vault.put("u-mindy", sum, "cake.jpg")
        val r = sync()
        assertEquals(0, r.sent)
        assertEquals(1, vault.assets.size)
    }

    @Test fun `leaving removes everything this person shared, and nothing of anyone else's`() {
        vault.put("u-alex", "alex-sum", "alex.jpg")
        FakeVault.file(dir, "cake.jpg", "cake")
        FakeVault.file(dir, "lake.jpg", "lake")
        sync()
        FolderSync(dir, vault.albumId, "u-mindy", Immich("https://photos.example.com", "key-mindy", vault), FileSaved(File(state, "ledger.json")), FileSaved(File(state, "hashes.json"))).leave()
        assertEquals(0, mine().size)
        assertEquals(1, vault.assets.count { !it.trashed })
        assertTrue(File(dir, "cake.jpg").exists())
    }

    @Test fun `reads a big folder page by page, on old and new Immich`() {
        repeat(1_200) { vault.put("u-alex", "s$it") }
        val immich = Immich("https://photos.example.com", "key-mindy", vault)
        assertEquals(1_200, immich.folder(vault.albumId).size)
        vault.legacySearch = true
        assertEquals(1_200, immich.folder(vault.albumId).size)
    }

    @Test fun `a key the vault no longer accepts says so plainly`() {
        FakeVault.file(dir, "cake.jpg", "cake")
        vault.keys.clear()
        val e = runCatching { sync() }.exceptionOrNull()
        assertTrue(e is HearthCameraError)
        assertEquals("The vault doesn't recognise this phone any more. Ask for a new invite.", e!!.message)
        assertNull(File(state, "ledger.json").takeIf { it.exists() })
    }
}
