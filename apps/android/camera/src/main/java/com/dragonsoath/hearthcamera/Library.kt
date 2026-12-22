package com.dragonsoath.hearthcamera

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import androidx.core.content.FileProvider
import com.dragonsoath.hearthcamera.core.AlbumInfo
import com.dragonsoath.hearthcamera.core.Gallery
import com.dragonsoath.hearthcamera.core.HearthCameraError
import com.dragonsoath.hearthcamera.core.PhoneFolders
import com.dragonsoath.hearthcamera.core.RemoteAsset
import com.dragonsoath.hearthcamera.core.Viewer
import com.dragonsoath.hearthcamera.ui.HomeFolder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import java.io.File

/**
 * The viewer's side of the app (round two): what's in each folder, read with the person's own
 * key, and the phone's part of Save, Share, Delete and Open in Immich.
 */
class Library(private val context: Context, private val store: Store) {
    /** The last answer per folder, so going back and forth is instant; refreshed on open. */
    private val cache = mutableMapOf<String, Pair<AlbumInfo?, List<RemoteAsset>?>>()

    fun cached(f: Folder): HomeFolder {
        val (info, items) = cache[f.albumId] ?: (null to null)
        return HomeFolder(f, info, items, items?.let { Gallery.newSince(it, store.lastLooked(f.albumId), f.userId) } ?: 0)
    }

    suspend fun load(f: Folder): HomeFolder = withContext(Dispatchers.IO) {
        val immich = store.immich(f) ?: return@withContext HomeFolder(f)
        val viewer = Viewer(immich)
        val info = runCatching { viewer.album(f.albumId) }.getOrNull() ?: cache[f.albumId]?.first
        val items = runCatching { immich.folder(f.albumId) }.getOrNull() ?: cache[f.albumId]?.second
        cache[f.albumId] = info to items
        // The first time, everything already there counts as seen.
        if (store.lastLooked(f.albumId) == null && items != null) store.looked(f.albumId)
        cached(f)
    }

    suspend fun loadAll(folders: List<Folder>): List<HomeFolder> = coroutineScope {
        folders.map { async { load(it) } }.awaitAll()
    }

    /** Save to my phone: the original, into Pictures/Hearth Camera (not Hearth Shared, so never sent again). */
    suspend fun save(f: Folder, a: RemoteAsset) = withContext(Dispatchers.IO) {
        val viewer = Viewer(store.immich(f) ?: throw HearthCameraError("This folder isn't on this phone any more."))
        val r = context.contentResolver
        val video = a.video
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, a.name.ifBlank { "${a.id}.${if (video) "mp4" else "jpg"}" })
            put(MediaStore.MediaColumns.MIME_TYPE, PhoneFolders.mime(a.name).takeIf { it != "application/octet-stream" } ?: if (video) "video/mp4" else "image/jpeg")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/$SAVED/")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val target = r.insert(collection, values) ?: throw HearthCameraError("Couldn't save it on this phone.")
        try {
            r.openOutputStream(target)!!.use { viewer.original(a.id, it) }
            r.update(target, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            r.delete(target, null, null)
            throw e
        }
    }

    /** Share: the original through Android's share sheet (from the app's cache, cleared each time). */
    suspend fun share(activity: Activity, f: Folder, a: RemoteAsset) {
        val file = withContext(Dispatchers.IO) {
            val viewer = Viewer(store.immich(f) ?: throw HearthCameraError("This folder isn't on this phone any more."))
            val dir = File(context.cacheDir, "share").apply { deleteRecursively(); mkdirs() }
            File(dir, a.name.ifBlank { "${a.id}.jpg" }.replace(Regex("[\\\\/:*?\"<>|]"), "_")).also { out ->
                out.outputStream().use { viewer.original(a.id, it) }
            }
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = if (a.video) "video/*" else "image/*"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(send, "Share"))
    }

    /** The phone's own copy of one of theirs, in the folder on this phone, when there is one. */
    fun phoneCopy(f: Folder, a: RemoteAsset): Uri? {
        val collection = if (a.video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        return context.contentResolver.query(
            collection, arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.DISPLAY_NAME}=?",
            arrayOf(PhoneFolders.relativePath(f.phoneName), a.name), null,
        )?.use { c -> if (c.moveToFirst()) android.content.ContentUris.withAppendedId(collection, c.getLong(0)) else null }
    }

    /**
     * Open in Immich, straight to the folder (immich://album?id=...), for people who have the app;
     * otherwise its store page.
     */
    fun openInImmich(activity: Activity, f: Folder) {
        val tries = listOf(
            Intent(Intent.ACTION_VIEW, Uri.parse("immich://album?id=${f.albumId}")),
            Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$IMMICH_PACKAGE")),
            Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$IMMICH_PACKAGE")),
        )
        for (i in tries) {
            try {
                activity.startActivity(i)
                return
            } catch (_: ActivityNotFoundException) {
                continue
            }
        }
    }

    companion object {
        const val SAVED = "Hearth Camera"
        const val IMMICH_PACKAGE = "app.alextran.immich"
    }
}
