package com.dragonsoath.hearthcamera.core

import org.json.JSONObject
import java.io.File
import java.time.Instant

/** Where a folder's memory is kept between syncs (a file in the app's own storage). */
interface Saved {
    fun read(): String?
    fun write(text: String)
}

class FileSaved(private val file: File) : Saved {
    override fun read(): String? = if (file.exists()) file.readText() else null
    override fun write(text: String) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) {
            file.delete()
            tmp.renameTo(file)
        }
    }
}

/** What one folder's sync did, for the app's status line and the owner's note. */
data class SyncResult(
    val sent: Int,
    val removed: Int,
    val held: Int,
    val removedByOwner: List<Entry>,
    val shared: Int,
    val waiting: Int,
    val error: String? = null,
)

/**
 * One folder's sync: read the phone's folder, read the vault's folder, then send, add, and
 * remove as [Sync.plan] says, saving the ledger after every step so a sync stopped halfway (no
 * signal, the phone asleep) picks up where it left off. Never writes, moves or deletes a file on
 * the phone. Never reads anything outside [dir].
 */
class FolderSync(
    private val dir: File,
    private val albumId: String,
    private val me: String,
    private val immich: Immich,
    private val ledgerStore: Saved,
    private val hashStore: Saved,
    private val now: () -> Instant = Instant::now,
) {
    fun run(removeHeld: Boolean = false): SyncResult {
        val readable = dir.isDirectory && dir.canRead()
        val local = if (readable) scan() else emptyList()
        var ledger = Ledger.fromJson(ledgerStore.read())
        val remote = immich.folder(albumId)
        val plan = Sync.plan(local, ledger, remote, me, readable, removeHeld)

        // What the plan already decided without the network (owner removals, files found in the
        // vault): kept first, so they hold even if a send below fails.
        val decided = ledger.entries.toMutableMap()
        for ((sum, e) in plan.ledger.entries) {
            val before = ledger.entries[sum]
            if (before == null || before.kept == Kept.SHARED && e.kept == Kept.REMOVED_BY_OWNER) decided[sum] = e
        }
        ledger = Ledger(decided)
        ledgerStore.write(ledger.toJson())

        var error: String? = null
        var sent = 0
        try {
            for (file in plan.send) {
                val f = File(file.path)
                val taken = Instant.ofEpochMilli(file.modifiedMs)
                // One file that can't go now (a long video on an older vault) never holds up the rest.
                val up = try {
                    immich.upload(f, file.checksum, file.name, PhoneFolders.mime(file.name), taken, taken)
                } catch (e: HearthCameraError) {
                    if (!e.thisFileOnly) throw e
                    error = error ?: e.message
                    continue
                }
                ledger = ledger.with(file.checksum, Entry(up.id, Kept.SENT, file.video))
                ledgerStore.write(ledger.toJson())
                immich.addToFolder(albumId, listOf(up.id))
                ledger = ledger.with(file.checksum, Entry(up.id, Kept.SHARED, file.video))
                ledgerStore.write(ledger.toJson())
                sent++
            }
            if (plan.addToFolder.isNotEmpty()) {
                immich.addToFolder(albumId, plan.addToFolder)
                ledger = Ledger(ledger.entries.mapValues { (_, e) -> if (e.assetId in plan.addToFolder) e.copy(kept = Kept.SHARED) else e })
                ledgerStore.write(ledger.toJson())
            }
            if (plan.remove.isNotEmpty()) {
                for (batch in plan.remove.chunked(100)) immich.delete(batch)
                ledger = Ledger(ledger.entries.filterValues { it.assetId !in plan.remove })
                ledgerStore.write(ledger.toJson())
            }
        } catch (e: HearthCameraError) {
            error = e.message
        }
        val shared = ledger.entries.values.count { it.kept == Kept.SHARED }
        val waiting = local.count { ledger.entries[it.checksum] == null }
        return SyncResult(sent, if (error == null) plan.remove.size else 0, plan.held.size, plan.removedByOwner, shared, waiting, error)
    }

    /** The folder's photos and videos, with checksums (only new or changed files are read again). */
    fun scan(): List<LocalFile> {
        val cache = runCatching { JSONObject(hashStore.read() ?: "{}") }.getOrElse { JSONObject() }
        val fresh = JSONObject()
        val out = mutableListOf<LocalFile>()
        for (f in dir.listFiles().orEmpty().sortedBy { it.name }) {
            if (!f.isFile || !PhoneFolders.isMedia(f.name)) continue
            // A file still being written is left for the next sync (MediaStore also hides a
            // recording in progress as .pending-..., which isMedia skips).
            if (now().toEpochMilli() - f.lastModified() < 3_000) continue
            val key = f.name
            val seen = cache.optJSONObject(key)
            val sum = if (seen != null && seen.optLong("size") == f.length() && seen.optLong("mtime") == f.lastModified()) {
                seen.getString("sha1")
            } else {
                f.inputStream().use(Checksums::sha1)
            }
            fresh.put(key, JSONObject().put("size", f.length()).put("mtime", f.lastModified()).put("sha1", sum))
            out += LocalFile(f.absolutePath, f.name, f.length(), f.lastModified(), sum, PhoneFolders.isVideo(f.name))
        }
        hashStore.write(fresh.toString())
        return out
    }

    /**
     * Delete in the viewer, for one of their own that has no copy in this phone's folder (shared
     * from another phone): removed from the vault for everyone, and never sent again from here.
     * With a copy here, the app asks Android to delete that copy instead and the next sync removes
     * it, the same as taking it out of the folder.
     */
    fun forget(assetId: String) {
        immich.delete(listOf(assetId))
        val ledger = Ledger.fromJson(ledgerStore.read())
        ledgerStore.write(Ledger(ledger.entries.mapValues { (_, e) -> if (e.assetId == assetId) e.copy(kept = Kept.REMOVED_BY_OWNER) else e }).toJson())
    }

    /** Leaving the folder: everything this person shared there is removed from the vault. */
    fun leave() {
        val ledger = Ledger.fromJson(ledgerStore.read())
        val mine = immich.folder(albumId).filter { it.ownerId == me }.map { it.id }
        val sentOnly = ledger.entries.values.filter { it.kept == Kept.SENT }.map { it.assetId }
        for (batch in (mine + sentOnly).distinct().chunked(100)) immich.delete(batch)
        ledgerStore.write(Ledger().toJson())
    }
}

private fun Ledger.with(sum: String, e: Entry) = Ledger(entries + (sum to e))
