package com.dragonsoath.hearthcamera

import android.content.Context
import android.os.Environment
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.dragonsoath.hearthcamera.core.AppFolder
import com.dragonsoath.hearthcamera.core.FileSaved
import com.dragonsoath.hearthcamera.core.FolderLists
import com.dragonsoath.hearthcamera.core.HearthFolders
import com.dragonsoath.hearthcamera.core.Immich
import com.dragonsoath.hearthcamera.core.Joined
import com.dragonsoath.hearthcamera.core.KnownFolder
import com.dragonsoath.hearthcamera.core.PhoneFolders
import com.dragonsoath.hearthcamera.core.UrlHttp
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.time.LocalDate
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** A shared folder this phone is in. The first one joined is the default; later ones are events. */
data class Folder(
    val albumId: String,
    val name: String,
    val server: String,
    val userId: String,
    val person: String,
    val isDefault: Boolean,
    val done: Boolean = false,
    val lastPhoto: String? = null,
    /** The folder on the phone: set when it arrives and never changed, so a rename in Hearth moves nothing. */
    val phoneName: String = name,
    val color: String = "plain",
    /** They made it from the camera, so they choose who sees it. */
    val mine: Boolean = false,
    /** The invite page's address, where Hearth's folder routes are ("" before this app had them). */
    val hearth: String = "",
) {
    val dir: File
        get() = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
            "${PhoneFolders.ROOT}/${PhoneFolders.dirName(phoneName)}",
        )

    fun known() = KnownFolder(albumId, name, phoneName, isDefault, done, color, mine)

    fun toJson(): JSONObject = JSONObject().put("albumId", albumId).put("name", name).put("server", server)
        .put("userId", userId).put("person", person).put("isDefault", isDefault).put("done", done)
        .put("lastPhoto", lastPhoto ?: JSONObject.NULL).put("phoneName", phoneName).put("color", color)
        .put("mine", mine).put("hearth", hearth)

    companion object {
        fun from(o: JSONObject): Folder {
            val name = o.getString("name")
            return Folder(
                o.getString("albumId"), name, o.getString("server"), o.getString("userId"),
                o.optString("person"), o.optBoolean("isDefault"), o.optBoolean("done"),
                o.optString("lastPhoto").takeIf { it.isNotBlank() && it != "null" },
                o.optString("phoneName").ifBlank { name }, o.optString("color", "plain"),
                o.optBoolean("mine"), o.optString("hearth"),
            )
        }
    }
}

/**
 * What the app keeps: the folders, which one the camera saves to, and each vault's key. The key
 * is encrypted with a key in the phone's keystore that never leaves it, and is never logged.
 */
class Store(private val context: Context) {
    private val prefs = context.getSharedPreferences("hearth-camera", Context.MODE_PRIVATE)

    fun folders(): List<Folder> {
        val arr = JSONArray(prefs.getString("folders", "[]"))
        return (0 until arr.length()).map { Folder.from(arr.getJSONObject(it)) }
    }

    private fun save(folders: List<Folder>) {
        prefs.edit().putString("folders", JSONArray(folders.map { it.toJson() }).toString()).apply()
    }

    fun defaultFolder(): Folder? = folders().firstOrNull { it.isDefault } ?: folders().firstOrNull()

    /** Where the camera saves: stays put until switched back. */
    fun current(): Folder? {
        val id = prefs.getString("current", null)
        return folders().firstOrNull { it.albumId == id && !it.done } ?: defaultFolder()
    }

    fun setCurrent(albumId: String) = prefs.edit().putString("current", albumId).apply()

    /** The picker: the default plus events not marked done. */
    fun active(): List<Folder> = folders().filter { it.isDefault || !it.done }.sortedBy { !it.isDefault }

    fun finished(): List<Folder> = folders().filter { !it.isDefault && it.done }

    fun markDone(albumId: String, done: Boolean = true) {
        save(folders().map { if (it.albumId == albumId && !it.isDefault) it.copy(done = done) else it })
        if (done && prefs.getString("current", null) == albumId) prefs.edit().remove("current").apply()
    }

    fun tookPhoto(albumId: String, day: LocalDate = LocalDate.now()) {
        save(folders().map { if (it.albumId == albumId) it.copy(lastPhoto = day.toString()) else it })
    }

    /** A new folder joined (one tap for a second invite: no new install, the same app). */
    fun join(j: Joined): Folder {
        val all = folders()
        val existing = all.firstOrNull { it.albumId == j.albumId && it.server == j.server }
        val others = all.filterNot { it.albumId == j.albumId && it.server == j.server }
        val folder = Folder(
            j.albumId, j.folder, j.server, j.userId, j.name,
            isDefault = all.none { it.isDefault } || existing?.isDefault == true,
            phoneName = existing?.phoneName ?: FolderLists.uniquePhoneName(j.folder, others.map { it.known() }),
            hearth = j.hearth,
        )
        save(others + folder)
        putKey("key:${j.server}:${j.userId}", j.apiKey)
        if (j.appKey.isNotBlank()) putKey("app:${j.hearth}:${j.userId}", j.appKey)
        folder.dir.mkdirs()
        return folder
    }

    /** Hearth's folder routes for the vault this folder is in, or null before this app had them. */
    fun hearth(folder: Folder): HearthFolders? {
        if (folder.hearth.isBlank()) return null
        val key = key("app:${folder.hearth}:${folder.userId}") ?: return null
        return HearthFolders(folder.hearth, key, UrlHttp())
    }

    /**
     * Hearth's list of this person's folders, merged in (folders others made and shared with them,
     * renames, finished events). Returns the folders that left the app; their files stay put.
     */
    fun refresh(): List<Folder> {
        val all = folders()
        val gone = mutableListOf<Folder>()
        var out = all
        for ((_, group) in all.filter { it.hearth.isNotBlank() }.groupBy { it.hearth to it.userId }) {
            val first = group.first()
            val remote = hearth(first)?.list() ?: continue
            val merged = FolderLists.merge(group.map { it.known() }, remote)
            val byId = group.associateBy { it.albumId }
            val updated = merged.folders.map { k ->
                byId[k.albumId]?.copy(name = k.name, done = k.done, color = k.color, mine = k.mine, isDefault = k.isDefault)
                    ?: first.copy(albumId = k.albumId, name = k.name, phoneName = k.phoneName, isDefault = k.isDefault, done = k.done, color = k.color, mine = k.mine, lastPhoto = null)
            }
            gone += group.filter { g -> merged.gone.any { it.albumId == g.albumId } }
            out = out.filterNot { it in group } + updated
        }
        // One default across everything.
        if (out.count { it.isDefault } > 1) {
            val keep = out.first { it.isDefault }
            out = out.map { if (it.isDefault && it != keep) it.copy(isDefault = false) else it }
        }
        save(out)
        for (f in gone) forget(f)
        for (f in out) if (all.none { it.albumId == f.albumId }) runCatching { f.dir.mkdirs() }
        return gone
    }

    /** The camera's +: a folder Hearth just made, shared like [from], now where the camera saves. */
    fun made(a: AppFolder, from: Folder): Folder {
        val all = folders()
        all.firstOrNull { it.albumId == a.albumId }?.let { setCurrent(it.albumId); return it }
        val folder = from.copy(
            albumId = a.albumId, name = a.name, isDefault = false, done = false, lastPhoto = null,
            phoneName = FolderLists.uniquePhoneName(a.name, all.map { it.known() }), color = a.color, mine = a.mine,
        )
        save(all + folder)
        folder.dir.mkdirs()
        setCurrent(folder.albumId)
        return folder
    }

    private fun forget(folder: Folder) {
        ledgerFile(folder).delete()
        hashFile(folder).delete()
        if (prefs.getString("current", null) == folder.albumId) prefs.edit().remove("current").apply()
    }

    fun leave(folder: Folder) {
        val rest = folders().filterNot { it.albumId == folder.albumId && it.server == folder.server }
        val promoted = if (folder.isDefault && rest.isNotEmpty() && rest.none { it.isDefault })
            listOf(rest.first().copy(isDefault = true, done = false)) + rest.drop(1) else rest
        save(promoted)
        forget(folder)
    }

    fun immich(folder: Folder): Immich? {
        val key = key("key:${folder.server}:${folder.userId}") ?: return null
        return Immich(folder.server, key, UrlHttp(), FileSaved(File(context.filesDir, "sync/uploads.json")))
    }

    fun ledger(folder: Folder) = FileSaved(ledgerFile(folder))
    fun hashes(folder: Folder) = FileSaved(hashFile(folder))
    private fun ledgerFile(f: Folder) = File(context.filesDir, "sync/${f.albumId}.ledger.json")
    private fun hashFile(f: Folder) = File(context.filesDir, "sync/${f.albumId}.hashes.json")

    var lastOpened: LocalDate?
        get() = prefs.getString("lastOpened", null)?.let(LocalDate::parse)
        set(v) = prefs.edit().putString("lastOpened", v?.toString()).apply()

    /** Notes still to show ("The vault owner removed..."). */
    var notes: List<String>
        get() = JSONArray(prefs.getString("notes", "[]")).let { a -> (0 until a.length()).map(a::getString) }
        set(v) = prefs.edit().putString("notes", JSONArray(v).toString()).apply()

    /** Folders whose mass removal waits for the person's yes. */
    fun held(): Map<String, Int> {
        val o = JSONObject(prefs.getString("held", "{}") ?: "{}")
        return o.keys().asSequence().associateWith { o.getInt(it) }
    }

    fun setHeld(albumId: String, n: Int) {
        val o = JSONObject(prefs.getString("held", "{}") ?: "{}")
        if (n > 0) o.put(albumId, n) else o.remove(albumId)
        prefs.edit().putString("held", o.toString()).apply()
    }

    var allowRemove: Set<String>
        get() = prefs.getStringSet("allowRemove", emptySet()) ?: emptySet()
        set(v) = prefs.edit().putStringSet("allowRemove", v).apply()

    var status: String
        get() = prefs.getString("status", "") ?: ""
        set(v) = prefs.edit().putString("status", v).apply()

    /** When the person last looked at a folder in the viewer ("12 new" counts from here). */
    fun lastLooked(albumId: String): java.time.Instant? =
        prefs.getString("looked.$albumId", null)?.let { runCatching { java.time.Instant.parse(it) }.getOrNull() }
    fun looked(albumId: String, at: java.time.Instant = java.time.Instant.now()) =
        prefs.edit().putString("looked.$albumId", at.toString()).apply()

    /** The camera's settings, remembered between uses. */
    var cameraPrefs: com.dragonsoath.hearthcamera.core.CameraPrefs
        get() = com.dragonsoath.hearthcamera.core.CameraPrefs.fromJson(prefs.getString("camera", null))
        set(v) = prefs.edit().putString("camera", v.toJson()).apply()

    /** "3 new photos in Beach day": off unless the person turns it on (at most one per folder an hour). */
    var notifyNew: Boolean
        get() = prefs.getBoolean("notifyNew", false)
        set(v) = prefs.edit().putBoolean("notifyNew", v).apply()
    fun lastNotified(albumId: String): Long = prefs.getLong("notified.$albumId", 0)
    fun notified(albumId: String, at: Long = System.currentTimeMillis()) = prefs.edit().putLong("notified.$albumId", at).apply()

    /* ---------- vault keys, encrypted with the phone's keystore ---------- */

    private fun putKey(name: String, key: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, secret())
        val sealed = c.iv + c.doFinal(key.toByteArray())
        prefs.edit().putString(name, Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
    }

    private fun key(name: String): String? {
        val raw = prefs.getString(name, null) ?: return null
        return runCatching {
            val b = Base64.decode(raw, Base64.NO_WRAP)
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, b, 0, 12))
            String(c.doFinal(b, 12, b.size - 12))
        }.getOrNull()
    }

    private fun secret(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return g.generateKey()
    }

    private companion object {
        const val ALIAS = "hearth-camera-vault-keys"
    }
}
