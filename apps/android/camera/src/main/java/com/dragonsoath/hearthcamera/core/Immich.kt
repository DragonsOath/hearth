package com.dragonsoath.hearthcamera.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.Instant

/**
 * Something the app can say to the person, in plain words (never a server's raw answer).
 * [thisFileOnly]: only this file can't go now; the sync carries on with the rest.
 */
class HearthCameraError(message: String, val retry: Boolean = true, val thisFileOnly: Boolean = false) : IOException(message)

/** Who is inviting, shown before the person accepts. */
data class JoinInfo(val status: String, val owner: String, val person: String, val folder: String)

/** What accepting gives the app: the vault's address and a key for this person's own account. */
data class Joined(
    val server: String,
    val apiKey: String,
    /** The app's key for the invite page's folder routes (making a folder from the camera). */
    val appKey: String,
    /** The invite page's address, where those routes are. */
    val hearth: String,
    val userId: String,
    val name: String,
    val albumId: String,
    val folder: String,
)

object Joining {
    fun info(http: Http, invite: Invite): JoinInfo {
        val r = http.call("GET", invite.infoUrl)
        if (r.status == 404) throw HearthCameraError("This invite link doesn't work. Ask for a new one.", retry = false)
        if (r.status == 429) throw HearthCameraError("Too many tries just now. Wait a few minutes.")
        if (!r.ok) throw HearthCameraError("The invite couldn't be read just now. Try again in a minute.")
        val o = JSONObject(r.text)
        return JoinInfo(o.getString("status"), o.getString("owner"), o.getString("person"), o.getString("folder"))
    }

    fun accept(http: Http, invite: Invite, allowPlain: Boolean = false): Joined {
        val r = http.call("POST", invite.acceptUrl)
        val said = runCatching { JSONObject(r.text).optString("message") }.getOrNull().orEmpty()
        if (r.status == 404 || r.status == 409)
            throw HearthCameraError(said.ifBlank { "This invite link doesn't work any more." }, retry = false)
        if (r.status == 429) throw HearthCameraError("Too many tries just now. Wait a few minutes.")
        if (!r.ok) throw HearthCameraError(said.ifBlank { "Joining didn't work just now. Try again in a minute." })
        val o = JSONObject(r.text)
        val server = o.getString("server").trimEnd('/')
        if (!server.startsWith("https://") && !(allowPlain && server.startsWith("http://")))
            throw HearthCameraError("This vault isn't set up for sharing from outside yet. Ask the person who invited you.", retry = false)
        val folder = o.getJSONObject("folder")
        return Joined(
            server, o.getString("apiKey"), o.optString("appKey"), invite.origin,
            o.getString("userId"), o.getString("name"), folder.getString("albumId"), folder.getString("name"),
        )
    }
}

/** A photo or video in a shared folder, as the vault has it. */
data class RemoteAsset(
    val id: String,
    val ownerId: String,
    /** Base64 SHA-1 of the file: how the app knows a file it has, whatever it is called. */
    val checksum: String,
    val video: Boolean,
    val takenAt: Instant?,
    val name: String,
    /** When it arrived in the vault (for "12 new"). */
    val addedAt: Instant? = null,
    /** A video's length ("0:00:12.345000"), as Immich gives it. */
    val duration: String? = null,
)

/**
 * Immich, with the person's own key (only upload, view, download, delete their own, and add to
 * the folder). Calls follow Immich's API (v3.2 and later; older servers are asked the older way).
 */
class Immich(
    internal val server: String,
    private val key: String,
    internal val http: Http,
    /** Where a long video's upload address is kept, so a send that stopped picks up where it was. */
    private val resumes: Saved? = null,
    /** Bigger than this goes in pieces: Cloudflare's free tunnel takes at most 100 MB a request. */
    private val big: Long = BIG,
    private val piece: Long = PIECE,
) {
    internal val auth get() = mapOf("x-api-key" to key)
    internal val api get() = "$server/api"

    data class Uploaded(val id: String, val duplicate: Boolean)

    companion object {
        const val BIG = 90L * 1024 * 1024
        const val PIECE = 64L * 1024 * 1024
        /** Immich's feature level for resumable uploads (Immich 4.0, ServerFeatureLevel.ResumableUploads). */
        const val RESUMABLE = 5

        /** A string in an HTTP structured field (RFC 9651): plain when it can be, else a display string. */
        fun sfString(s: String): String =
            if (s.all { it.code in 0x20..0x7e }) "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
            else "%\"" + s.toByteArray(Charsets.UTF_8).joinToString("") { b ->
                val c = b.toInt() and 0xff
                if (c in 0x20..0x7e && c != '%'.code && c != '"'.code) c.toChar().toString() else "%" + "%02x".format(c)
            } + "\""
    }

    private var level: Int? = null

    /** Immich's feature level (0 when it doesn't say: before 4.0). */
    private fun featureLevel(): Int = level ?: run {
        val r = http.call("GET", "$api/server/version", auth)
        (if (r.ok) runCatching { JSONObject(r.text).optInt("featureLevel", 0) }.getOrDefault(0) else 0).also { level = it }
    }

    fun upload(file: File, checksum: String, name: String, mime: String, takenAt: Instant, modifiedAt: Instant): Uploaded {
        if (file.length() > big) {
            if (featureLevel() >= RESUMABLE) return uploadInPieces(file, checksum, name, takenAt, modifiedAt)
            throw HearthCameraError(
                "$name is too long to send through the vault's internet address. It waits on this phone and sends once the vault's Immich is updated to 4.0 or later.",
                thisFileOnly = true,
            )
        }
        val r = http.call(
            "POST",
            "$api/assets",
            auth + ("x-immich-checksum" to checksum),
            Body.Form(
                listOf("fileCreatedAt" to takenAt.toString(), "fileModifiedAt" to modifiedAt.toString(), "filename" to name),
                "assetData",
                file,
                name,
                mime,
            ),
        )
        check(r, "send a photo")
        val o = JSONObject(r.text)
        return Uploaded(o.getString("id"), o.optString("status") == "duplicate")
    }

    /**
     * Immich's resumable upload (RUFH, /api/uploads): an empty start, then pieces of at most
     * [piece] bytes, each under Cloudflare's limit. The upload's address is kept until it is done.
     * Immich answers a start with a 104 before its 201; either one carries the address.
     */
    private fun uploadInPieces(file: File, checksum: String, name: String, takenAt: Instant, modifiedAt: Instant): Uploaded {
        val total = file.length()
        val kept = resumes?.read()?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
        fun keep(location: String?) {
            if (location == null) kept.remove(checksum) else kept.put(checksum, location)
            resumes?.write(kept.toString())
        }
        var location = kept.optString(checksum).takeIf { it.isNotBlank() }
        var offset = 0L
        if (location != null) {
            val h = http.call("HEAD", absolute(location), auth)
            val at = h.header("Upload-Offset")?.toLongOrNull()
            // Gone (Immich clears unfinished uploads after a while) or already complete: start again;
            // a finished one answers the new start as a duplicate, with its id.
            if (h.status == 204 && at != null && h.header("Upload-Complete") != "?1") offset = at
            else { keep(null); location = null }
        }
        if (location == null) {
            val start = http.call(
                "POST", "$api/uploads",
                auth + mapOf(
                    "Upload-Complete" to "?0",
                    "Upload-Length" to total.toString(),
                    "Repr-Digest" to "sha=:$checksum:",
                    "x-immich-asset-data" to "original-file-name=${sfString(name)}, file-created-at=${sfString(takenAt.toString())}, file-modified-at=${sfString(modifiedAt.toString())}",
                    // The 104 may arrive alone: never reuse this connection for the next request.
                    "Connection" to "close",
                ),
                Body.Empty,
            )
            if (start.status == 200) return done(start)
            if (start.status == 409) throw HearthCameraError("$name is already being sent from another phone. It'll try again by itself.", thisFileOnly = true)
            if (start.status != 104) check(start, "send a video")
            location = start.header("Location") ?: throw HearthCameraError("Couldn't send $name just now. It'll try again by itself.", thisFileOnly = true)
            keep(location)
        }
        val url = absolute(location!!)
        var tries = 0
        while (true) {
            val length = minOf(piece, total - offset)
            val last = offset + length >= total
            val r = try {
                http.call(
                    "PATCH", url,
                    auth + mapOf("Upload-Offset" to offset.toString(), "Upload-Complete" to if (last) "?1" else "?0"),
                    Body.Part(file, offset, length, "application/partial-upload"),
                )
            } catch (e: IOException) {
                // The connection dropped mid-piece: ask how much arrived and carry on from there.
                if (++tries > 3) throw HearthCameraError("Couldn't finish sending $name just now. It'll carry on from where it stopped.", thisFileOnly = true)
                val h = runCatching { http.call("HEAD", url, auth) }.getOrNull()
                offset = h?.header("Upload-Offset")?.toLongOrNull() ?: offset
                continue
            }
            when {
                r.status == 200 -> { keep(null); return done(r) }
                r.status == 204 -> { offset = r.header("Upload-Offset")?.toLongOrNull() ?: (offset + length); tries = 0 }
                // Immich has a different amount than this phone thought: carry on from Immich's.
                r.status == 409 && r.header("Upload-Offset") != null && ++tries <= 3 -> offset = r.header("Upload-Offset")!!.toLong()
                r.status == 404 || r.status == 400 -> {
                    keep(null)
                    throw HearthCameraError("Sending $name has to start over. It'll try again by itself.", thisFileOnly = true)
                }
                r.status == 413 -> throw HearthCameraError("$name is too big for the vault.", retry = false, thisFileOnly = true)
                else -> { check(r, "send a video"); throw HearthCameraError("Couldn't send $name just now. It'll try again by itself.", thisFileOnly = true) }
            }
        }
    }

    private fun done(r: Response): Uploaded {
        val o = JSONObject(r.text)
        return Uploaded(o.getString("id"), o.optString("status") == "duplicate")
    }

    private fun absolute(location: String) =
        if (location.startsWith("https://") || location.startsWith("http://")) location else server + location

    fun addToFolder(albumId: String, ids: List<String>) {
        if (ids.isEmpty()) return
        val r = http.call("PUT", "$api/albums/$albumId/assets", auth, Body.Json(JSONObject().put("ids", JSONArray(ids)).toString()))
        check(r, "add to the folder")
    }

    /** Moved to the vault's trash, where the owner can still bring it back for a while. */
    fun delete(ids: List<String>) {
        if (ids.isEmpty()) return
        val r = http.call("DELETE", "$api/assets", auth, Body.Json(JSONObject().put("ids", JSONArray(ids)).put("force", false).toString()))
        check(r, "remove a photo")
    }

    /** Everything in a folder, from everyone (trashed items are not included). */
    fun folder(albumId: String): List<RemoteAsset> {
        val out = mutableListOf<RemoteAsset>()
        var cursor: String? = null
        var legacy = false
        var page = 1
        do {
            val q = JSONObject().put("size", 500)
            if (!legacy) {
                q.put("filter", JSONObject().put("albumIds", JSONObject().put("any", JSONArray(listOf(albumId)))))
                cursor?.let { q.put("cursor", it) }
            } else {
                q.put("albumIds", JSONArray(listOf(albumId))).put("page", page)
            }
            val r = http.call("POST", "$api/search/metadata", auth, Body.Json(q.toString()))
            // Before v3.2, Immich doesn't know "filter": ask the older way.
            if (r.status == 400 && !legacy && out.isEmpty()) {
                legacy = true
                continue
            }
            check(r, "read the folder")
            val assets = JSONObject(r.text).getJSONObject("assets")
            val items = assets.getJSONArray("items")
            for (i in 0 until items.length()) parse(items.getJSONObject(i))?.let(out::add)
            if (legacy) {
                val next = assets.optString("nextPage", "")
                if (next.isBlank() || next == "null") break
                page = next.toIntOrNull() ?: break
            } else {
                cursor = assets.optString("nextCursor", "").takeIf { it.isNotBlank() && it != "null" }
            }
        } while (legacy || cursor != null)
        return out
    }

    fun thumbnailUrl(id: String) = "$api/assets/$id/thumbnail?size=preview"
    fun thumbnail(id: String): ByteArray? = http.bytes(thumbnailUrl(id), auth)

    private fun parse(o: JSONObject): RemoteAsset? {
        if (o.optBoolean("isTrashed", false)) return null
        val taken = o.optString("fileCreatedAt", "").takeIf { it.isNotBlank() }?.let { runCatching { Instant.parse(it) }.getOrNull() }
        return RemoteAsset(
            id = o.getString("id"),
            ownerId = o.optString("ownerId"),
            checksum = o.optString("checksum"),
            video = o.optString("type") == "VIDEO",
            takenAt = taken,
            name = o.optString("originalFileName"),
            addedAt = o.optString("createdAt", "").takeIf { it.isNotBlank() }?.let { runCatching { Instant.parse(it) }.getOrNull() },
            duration = o.optString("duration", "").takeIf { it.isNotBlank() && it != "null" && !it.startsWith("0:00:00.000") },
        )
    }

    internal fun check(r: Response, doing: String) {
        if (r.ok) return
        when (r.status) {
            401 -> throw HearthCameraError("The vault doesn't recognise this phone any more. Ask for a new invite.", retry = false)
            403 -> throw HearthCameraError("The vault didn't allow this phone to $doing.", retry = false)
            413 -> throw HearthCameraError("That file is too big for the vault.", retry = false)
            else -> throw HearthCameraError("Couldn't $doing just now. It'll try again by itself.")
        }
    }
}
