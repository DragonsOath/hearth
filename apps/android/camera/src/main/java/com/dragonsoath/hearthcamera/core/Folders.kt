package com.dragonsoath.hearthcamera.core

import org.json.JSONArray
import org.json.JSONObject

/** A folder as Hearth lists it for this person (apps/server/src/vault/join-server.ts). */
data class AppFolder(
    val albumId: String,
    val name: String,
    val color: String,
    val done: Boolean,
    val isDefault: Boolean,
    /** This person made it from the camera, so they choose who sees it. */
    val mine: Boolean,
)

data class AppPerson(val userId: String, val name: String)

/**
 * "Who can see this": who is in the folder, and who else they could add. [fixed] are in it but not
 * in Shared Vault (the owner added them in Immich): shown, never changed from the phone.
 */
data class AppPeople(val members: List<AppPerson>, val others: List<AppPerson>, val fixed: List<AppPerson> = emptyList())

/**
 * Hearth's folder routes on the invite page, with the app's own key: the person's folders, a new
 * one from the camera's +, and who can see a folder they made. Never the Immich key.
 */
class HearthFolders(private val hearth: String, private val appKey: String, private val http: Http) {
    private val auth get() = mapOf("Authorization" to "Bearer $appKey")

    fun list(): List<AppFolder> {
        val r = http.call("GET", "$hearth/vault/folders", auth)
        check(r)
        val a = JSONObject(r.text).getJSONArray("folders")
        return (0 until a.length()).map { folder(a.getJSONObject(it)) }
    }

    /** A new folder with the same people as [from]; the same name again gives that folder back. */
    fun make(name: String, from: String): AppFolder {
        val body = JSONObject().put("name", name).put("from", from).toString()
        val r = http.call("POST", "$hearth/vault/folders", auth, Body.Json(body))
        check(r)
        return folder(JSONObject(r.text))
    }

    fun people(albumId: String): AppPeople {
        val r = http.call("GET", "$hearth/vault/folders/$albumId/people", auth)
        check(r)
        return people(JSONObject(r.text))
    }

    fun setPeople(albumId: String, userIds: List<String>): AppPeople {
        val body = JSONObject().put("userIds", JSONArray(userIds)).toString()
        val r = http.call("PUT", "$hearth/vault/folders/$albumId/people", auth, Body.Json(body))
        check(r)
        return people(JSONObject(r.text))
    }

    private fun check(r: Response) {
        if (r.ok) return
        val said = runCatching { JSONObject(r.text).optString("message") }.getOrNull().orEmpty()
        when (r.status) {
            401 -> throw HearthCameraError(said.ifBlank { "This phone isn't in the vault any more." }, retry = false)
            400, 403, 404, 409 -> throw HearthCameraError(said.ifBlank { "That didn't work." }, retry = false)
            429 -> throw HearthCameraError(said.ifBlank { "Too many tries just now. Wait a few minutes." })
            else -> throw HearthCameraError("Hearth didn't answer just now. Try again in a minute.")
        }
    }

    private fun folder(o: JSONObject) = AppFolder(
        o.getString("albumId"), o.getString("name"), o.optString("color", "plain"),
        o.optBoolean("done"), o.optBoolean("isDefault"), o.optBoolean("mine"),
    )

    private fun people(o: JSONObject): AppPeople {
        fun list(a: JSONArray) = (0 until a.length()).map { a.getJSONObject(it) }.map { AppPerson(it.getString("userId"), it.getString("name")) }
        return AppPeople(
            list(o.getJSONArray("members")),
            list(o.getJSONArray("others")),
            o.optJSONArray("fixed")?.let(::list) ?: emptyList(),
        )
    }
}

/** What the phone knows about one folder, for [FolderLists.merge]. */
data class KnownFolder(
    val albumId: String,
    val name: String,
    /** The folder's name on the phone (Pictures/Hearth Shared/<this>): never changes, so a rename in Hearth never moves files. */
    val phoneName: String,
    val isDefault: Boolean,
    val done: Boolean,
    val color: String = "plain",
    val mine: Boolean = false,
)

object FolderLists {
    /**
     * Where the camera saves when it is opened from a folder's photos: that folder, when the
     * camera can save there (the everyday folder, or an event that isn't finished); a finished
     * event leaves the camera where it last saved ([current]).
     */
    fun cameraTarget(viewing: KnownFolder, current: KnownFolder): KnownFolder =
        if (viewing.isDefault || !viewing.done) viewing else current

    data class Merged(val folders: List<KnownFolder>, val added: List<KnownFolder>, val gone: List<KnownFolder>)

    /**
     * Hearth's list for this person, merged into the phone's. New folders (someone made one and
     * shared it with them) are added; a rename or a finished event from the owner is taken over;
     * a folder they are no longer in leaves the app (nothing is deleted, on the phone or in the
     * vault). Marking an event done on this phone sticks.
     */
    fun merge(local: List<KnownFolder>, remote: List<AppFolder>): Merged {
        val byId = remote.associateBy { it.albumId }
        val kept = local.mapNotNull { k ->
            val r = byId[k.albumId] ?: return@mapNotNull null
            k.copy(name = r.name, done = k.done || r.done, color = r.color, mine = r.mine)
        }
        val gone = local.filter { it.albumId !in byId }
        val have = kept.map { it.albumId }.toSet()
        val added = remote.filter { it.albumId !in have }.map {
            KnownFolder(it.albumId, it.name, uniquePhoneName(it.name, kept), isDefault = false, done = it.done, color = it.color, mine = it.mine)
        }
        var all = kept + added
        // There is always one default: the first folder left, when the default went.
        if (all.isNotEmpty() && all.none { it.isDefault }) all = listOf(all.first().copy(isDefault = true, done = false)) + all.drop(1)
        return Merged(all, added, gone)
    }

    /** Two folders never share a phone folder (a second "Beach day" gets "Beach day 2"). */
    fun uniquePhoneName(name: String, others: List<KnownFolder>): String {
        val taken = others.map { PhoneFolders.dirName(it.phoneName).lowercase() }.toSet()
        if (PhoneFolders.dirName(name).lowercase() !in taken) return name
        var n = 2
        while (PhoneFolders.dirName("$name $n").lowercase() in taken) n++
        return "$name $n"
    }
}
