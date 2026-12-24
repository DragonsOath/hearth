package com.dragonsoath.hearthcamera.core

import org.json.JSONObject

/** A photo or video in the phone's folder (Pictures/Hearth Shared/<folder>). */
data class LocalFile(
    val path: String,
    val name: String,
    val size: Long,
    val modifiedMs: Long,
    /** Base64 SHA-1, as Immich keeps it: files are matched by content, never by name. */
    val checksum: String,
    val video: Boolean,
)

/** What the app remembers about one file it shared, by content. */
enum class Kept {
    /** Sent to the vault, not yet in the folder (adding it is retried). */
    SENT,
    /** In the shared folder. */
    SHARED,
    /** The vault's owner removed it: it is never sent again, and the phone's copy is never touched. */
    REMOVED_BY_OWNER,
}

data class Entry(val assetId: String, val kept: Kept, val video: Boolean)

/** One folder's memory: content checksum to what happened to it. Saved as JSON. */
data class Ledger(val entries: Map<String, Entry> = emptyMap()) {
    fun toJson(): String {
        val o = JSONObject()
        for ((sum, e) in entries) o.put(sum, JSONObject().put("id", e.assetId).put("kept", e.kept.name).put("video", e.video))
        return JSONObject().put("v", 1).put("entries", o).toString()
    }

    companion object {
        fun fromJson(text: String?): Ledger {
            if (text.isNullOrBlank()) return Ledger()
            val o = JSONObject(text).optJSONObject("entries") ?: return Ledger()
            val out = mutableMapOf<String, Entry>()
            for (sum in o.keys()) {
                val e = o.getJSONObject(sum)
                val kept = runCatching { Kept.valueOf(e.getString("kept")) }.getOrNull() ?: continue
                out[sum] = Entry(e.getString("id"), kept, e.optBoolean("video", false))
            }
            return Ledger(out)
        }
    }
}

/** What one sync does. Nothing in it ever touches a file on the phone. */
data class Plan(
    /** New files to send. */
    val send: List<LocalFile>,
    /** Sent but not yet added to the folder (a send that stopped halfway). */
    val addToFolder: List<String>,
    /** Taken out of the phone's folder by the person: removed from the vault for everyone. */
    val remove: List<String>,
    /** So many left at once that the person is asked first (a folder emptied by mistake). */
    val held: List<String>,
    /** The vault's owner removed these: remembered, never sent again. Shown as a short note. */
    val removedByOwner: List<Entry>,
    /** The ledger after this sync, assuming every step works (each step also saves as it goes). */
    val ledger: Ledger,
)

/** What the sync's status line means for the camera's folder chip: quiet, still sending, or a problem to look at. */
enum class SyncFlag { FINE, WAITING, PROBLEM }

object Sync {
    const val ALL_SENT = "All sent"
    const val UP_TO_DATE = "Up to date"
    const val UNREACHABLE = "Couldn't reach the vault just now. It'll try again by itself."
    private val WAITING = Regex("^\\d+ waiting to send$")

    /**
     * The status line after a sync. Something that went wrong is said in its own words ([said]:
     * the vault's answer in plain words, or the one file that couldn't go), and a run that failed
     * without any says the vault couldn't be reached. It never keeps saying "All sent" over a
     * problem.
     */
    fun status(failed: Boolean, said: String?, waiting: Int, sent: Int): String = when {
        !said.isNullOrBlank() -> said
        failed -> UNREACHABLE
        waiting > 0 -> "$waiting waiting to send"
        sent > 0 -> ALL_SENT
        else -> UP_TO_DATE
    }

    /**
     * Whether the camera's folder chip shows a dot while its panel is closed: nothing when all is
     * sent; a quiet one while files wait or the vault couldn't be reached (it tries again by
     * itself, so one missed try is not an alarm); and a stronger one for anything else the status
     * line says (every other line is a problem in plain words that needs the person).
     */
    fun flag(status: String): SyncFlag = when {
        status.isBlank() || status == ALL_SENT || status == UP_TO_DATE -> SyncFlag.FINE
        WAITING.matches(status) || status == UNREACHABLE -> SyncFlag.WAITING
        else -> SyncFlag.PROBLEM
    }

    /** Removing more than this many, and more than half of what was shared, waits for the person. */
    const val HOLD_OVER = 20

    /**
     * What to do for one folder.
     *
     * [remote] is the whole folder as the vault has it now, from everyone; [me] is this person's
     * account. [folderReadable] is false when the phone's folder can't be read (no permission, the
     * storage is missing): then nothing is ever removed, because an unreadable folder looks empty.
     * [removeHeld] is the person's yes to removing what was [Plan.held] last time.
     */
    fun plan(
        local: List<LocalFile>,
        ledger: Ledger,
        remote: List<RemoteAsset>,
        me: String,
        folderReadable: Boolean,
        removeHeld: Boolean = false,
    ): Plan {
        val inVault = remote.associateBy { it.id }
        val mineByChecksum = remote.filter { it.ownerId == me }.associateBy { it.checksum }
        val onPhone = local.associateBy { it.checksum }
        val next = ledger.entries.toMutableMap()
        val send = mutableListOf<LocalFile>()
        val add = mutableListOf<String>()
        val removedByOwner = mutableListOf<Entry>()

        for ((sum, file) in onPhone) {
            val e = next[sum]
            when {
                e == null -> {
                    val there = mineByChecksum[sum]
                    // Already in the folder from this person (sent before the app forgot, or by
                    // another of their phones): remembered, not sent twice.
                    if (there != null) next[sum] = Entry(there.id, Kept.SHARED, file.video)
                    else send += file
                }
                e.kept == Kept.REMOVED_BY_OWNER -> Unit
                e.kept == Kept.SENT -> {
                    add += e.assetId
                    next[sum] = e.copy(kept = Kept.SHARED)
                }
                e.kept == Kept.SHARED && e.assetId !in inVault -> {
                    // Shared, still on the phone, gone from the vault: the owner removed it.
                    val gone = e.copy(kept = Kept.REMOVED_BY_OWNER)
                    next[sum] = gone
                    removedByOwner += gone
                }
            }
        }

        val leaving = next.filter { (sum, e) -> sum !in onPhone && e.kept != Kept.REMOVED_BY_OWNER }
        var remove = emptyList<String>()
        var held = emptyList<String>()
        if (folderReadable && leaving.isNotEmpty()) {
            // In the folder, or sent but never added to it (only this person's library has it).
            val stillThere = leaving.filter { (_, e) -> e.assetId in inVault || e.kept == Kept.SENT }
            val shared = next.values.count { it.kept != Kept.REMOVED_BY_OWNER }
            val tooMany = stillThere.size > HOLD_OVER && stillThere.size * 2 > shared
            if (tooMany && !removeHeld) held = stillThere.values.map { it.assetId }
            else {
                remove = stillThere.values.map { it.assetId }
                for (sum in leaving.keys) next.remove(sum)
            }
        }
        return Plan(send, add, remove, held, removedByOwner, Ledger(next))
    }

    /** "The vault owner removed 12 photos to free up space. Your copies on this phone are safe." */
    fun ownerNote(removed: List<Entry>): String? {
        if (removed.isEmpty()) return null
        val videos = removed.count { it.video }
        val photos = removed.size - videos
        val what = listOfNotNull(
            if (photos > 0) "$photos ${if (photos == 1) "photo" else "photos"}" else null,
            if (videos > 0) "$videos ${if (videos == 1) "video" else "videos"}" else null,
        ).joinToString(" and ")
        return "The vault owner removed $what to free up space. Your copies on this phone are safe."
    }
}
