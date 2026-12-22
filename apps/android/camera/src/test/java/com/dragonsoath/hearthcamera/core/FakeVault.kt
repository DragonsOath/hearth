package com.dragonsoath.hearthcamera.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * A stand-in for the invite page and Immich (v4 API: POST /api/assets with x-immich-checksum,
 * PUT /api/albums/{id}/assets, DELETE /api/assets, POST /api/search/metadata with filter and
 * cursor). Keys belong to users; a user deletes only their own assets, as Immich enforces.
 * [legacySearch] behaves like Immich before v3.2 (no "filter", page numbers).
 */
class FakeVault(var legacySearch: Boolean = false) : Http {
    data class Asset(
        val id: String,
        val owner: String,
        val checksum: String,
        val name: String,
        val video: Boolean,
        var trashed: Boolean = false,
        val takenAt: String = "2026-12-15T16:53:00.000Z",
        val addedAt: String = java.time.Instant.now().toString(),
    )

    val keys = mutableMapOf("key-mindy" to "u-mindy", "key-alex" to "u-alex", "key-sam" to "u-sam")
    /** Everyone's names in Immich (the album and activity answers). */
    val immichNames = mapOf("u-mindy" to "Mindy", "u-alex" to "Alex", "u-sam" to "Sam")

    /** Album activity (likes and comments), as Immich's /api/activities keeps it. */
    data class Act(val id: String, val user: String, val assetId: String?, val type: String, val comment: String?)
    val activities = mutableListOf<Act>()
    /** A key made before likes and comments (no activity.* permissions): Immich answers 403. */
    var activityAllowed = true
    val assets = mutableListOf<Asset>()
    val album = mutableSetOf<String>()
    val albumId = "a1b2c3d4-0000-4000-8000-000000000001"
    val calls = mutableListOf<String>()
    var failNext: Int? = null
    private var seq = 0

    /** Immich's feature level (/api/server/version): 5 and up has resumable uploads (Immich 4.0). */
    var featureLevel = 5
    /** Like Cloudflare's free tunnel: a request body bigger than this is refused with 413. */
    var tunnelLimit: Long? = null
    /** Answer a resumable start with the 104 alone (as a client that stops at the interim answer sees it). */
    var only104 = false
    /** Drop the connection during this many PATCHes, after half the piece arrived. */
    var dropPatches = 0

    /** Resumable uploads in progress (Immich's asset_upload table). */
    class Upload(val user: String, val total: Long, val digest: String, val name: String, val data: java.io.ByteArrayOutputStream = java.io.ByteArrayOutputStream())
    val uploads = mutableMapOf<String, Upload>()

    private fun bodySize(body: Body?): Long = when (body) {
        is Body.Form -> Multipart(body).length
        is Body.Part -> body.length
        is Body.Json -> body.text.length.toLong()
        else -> 0
    }

    /** The owner (or another member) adds something to the folder. */
    fun put(
        owner: String,
        checksum: String,
        name: String = "$checksum.jpg",
        video: Boolean = false,
        takenAt: String = "2026-12-15T16:53:00.000Z",
        addedAt: String = java.time.Instant.now().toString(),
    ): Asset {
        val a = Asset("asset-${++seq}", owner, checksum, name, video, takenAt = takenAt, addedAt = addedAt)
        assets += a
        album += a.id
        return a
    }

    /** The owner deletes from the vault (Free up space): gone from the folder for everyone. */
    fun ownerDeletes(id: String) {
        assets.first { it.id == id }.trashed = true
    }

    override fun call(method: String, url: String, headers: Map<String, String>, body: Body?): Response {
        val path = url.substringAfter("://").substringAfter('/').let { "/$it" }
        calls += "$method $path"
        failNext?.let { failNext = null; return Response(it, "{\"message\":\"Internal server error\"}") }
        if (path.startsWith("/join/")) return join(method, path)
        if (path.startsWith("/vault/")) return hearthFolders(method, path, headers, body)
        tunnelLimit?.let { if (bodySize(body) > it) return Response(413, "<html>413 Request Entity Too Large</html>") }
        val user = keys[headers["x-api-key"]] ?: return Response(401, "{\"message\":\"Invalid API key\"}")
        return when {
            method == "GET" && path == "/api/albums/$albumId" -> Response(
                200,
                JSONObject().put("id", albumId).put("albumName", "Lake trip")
                    .put("assetCount", assets.count { it.id in album })
                    .put("albumThumbnailAssetId", assets.lastOrNull { it.id in album && !it.trashed }?.id ?: JSONObject.NULL)
                    .put("owner", JSONObject().put("id", "u-alex").put("name", "Alex"))
                    .put("albumUsers", JSONArray().put(JSONObject().put("role", "editor").put("user", JSONObject().put("id", "u-mindy").put("name", "Mindy")))
                        .put(JSONObject().put("role", "editor").put("user", JSONObject().put("id", "u-sam").put("name", "Sam"))))
                    .put("isActivityEnabled", true)
                    .toString(),
            )
            path.startsWith("/api/activities") -> activity(method, user, path, body)
            method == "GET" && path == "/api/server/version" ->
                Response(200, JSONObject().put("major", 4).put("minor", 0).put("patch", 0).apply { if (featureLevel > 0) put("featureLevel", featureLevel) }.toString())
            method == "POST" && path == "/api/uploads" && featureLevel >= 5 -> startUpload(user, headers, body)
            path.startsWith("/api/uploads/") && featureLevel >= 5 -> continueUpload(method, user, path.removePrefix("/api/uploads/"), headers, body)
            method == "POST" && path == "/api/assets" -> upload(user, headers, body as Body.Form)
            method == "PUT" && path == "/api/albums/$albumId/assets" -> {
                val ids = JSONObject((body as Body.Json).text).getJSONArray("ids")
                val out = JSONArray()
                for (i in 0 until ids.length()) {
                    val id = ids.getString(i)
                    val ok = assets.any { it.id == id && !it.trashed }
                    if (ok) album += id
                    out.put(JSONObject().put("id", id).put("success", ok))
                }
                Response(200, out.toString())
            }
            method == "DELETE" && path == "/api/assets" -> {
                val o = JSONObject((body as Body.Json).text)
                val ids = o.getJSONArray("ids")
                for (i in 0 until ids.length()) {
                    val a = assets.firstOrNull { it.id == ids.getString(i) }
                        ?: return Response(400, "{\"message\":\"Not found or no asset.delete access\"}")
                    if (a.owner != user) return Response(400, "{\"message\":\"Not found or no asset.delete access\"}")
                }
                for (i in 0 until ids.length()) assets.first { it.id == ids.getString(i) }.trashed = true
                Response(204, "")
            }
            method == "POST" && path == "/api/search/metadata" -> search(JSONObject((body as Body.Json).text))
            else -> Response(404, "{\"message\":\"Cannot $method $path\"}")
        }
    }

    override fun bytes(url: String, headers: Map<String, String>): ByteArray? {
        if (keys[headers["x-api-key"]] == null) return null
        val id = Regex("/api/assets/([^/]+)/original$").find(url)?.groupValues?.get(1)
        if (id != null) return assets.firstOrNull { it.id == id && !it.trashed }?.let { "original of ${it.name}".toByteArray() }
        return byteArrayOf(1, 2, 3)
    }

    private fun upload(user: String, headers: Map<String, String>, form: Body.Form): Response {
        require(form.fileField == "assetData")
        val fields = form.fields.toMap()
        require(fields.containsKey("fileCreatedAt") && fields.containsKey("fileModifiedAt"))
        val sum = headers["x-immich-checksum"] ?: form.file.inputStream().use(Checksums::sha1)
        assets.firstOrNull { it.owner == user && it.checksum == sum && !it.trashed }?.let {
            return Response(200, JSONObject().put("id", it.id).put("status", "duplicate").toString())
        }
        val a = Asset("asset-${++seq}", user, sum, form.fileName, PhoneFolders.isVideo(form.fileName))
        assets += a
        return Response(201, JSONObject().put("id", a.id).put("status", "created").toString())
    }

    private fun activity(method: String, user: String, path: String, body: Body?): Response {
        if (!activityAllowed) return Response(403, "{\"message\":\"Missing required permission: activity.read\"}")
        fun json(a: Act) = JSONObject().put("id", a.id).put("type", a.type).put("assetId", a.assetId ?: JSONObject.NULL)
            .put("comment", a.comment ?: JSONObject.NULL).put("createdAt", "2026-12-21T10:00:00.000Z")
            .put("user", JSONObject().put("id", a.user).put("name", immichNames[a.user] ?: "Someone"))
        return when (method) {
            "GET" -> {
                val q = path.substringAfter('?', "").split('&').associate { it.substringBefore('=') to it.substringAfter('=') }
                require(q["albumId"] == albumId)
                Response(200, JSONArray(activities.filter { q["assetId"] == null || it.assetId == q["assetId"] }.map(::json)).toString())
            }
            "POST" -> {
                val o = JSONObject((body as Body.Json).text)
                val type = o.getString("type")
                require(o.getString("albumId") == albumId)
                if (type == "comment") require(o.optString("comment").isNotBlank()) else require(!o.has("comment"))
                val asset = o.optString("assetId").ifBlank { null }
                activities.firstOrNull { type == "like" && it.type == "like" && it.user == user && it.assetId == asset }?.let { return Response(200, json(it).toString()) }
                val a = Act("act-${++seq}", user, asset, type, o.optString("comment").ifBlank { null })
                activities += a
                Response(201, json(a).toString())
            }
            "DELETE" -> {
                val id = path.substringAfterLast('/')
                val a = activities.firstOrNull { it.id == id } ?: return Response(404, "{}")
                if (a.user != user) return Response(403, "{\"message\":\"Not found or no activity.delete access\"}")
                activities.remove(a)
                Response(204, "")
            }
            else -> Response(404, "{}")
        }
    }

    // Immich 4.0's resumable uploads, as server/src/services/asset-upload.service.ts answers them.
    private fun startUpload(user: String, headers: Map<String, String>, body: Body?): Response {
        val digest = Regex("^sha=:([A-Za-z0-9+/=]+):$").find(headers["Repr-Digest"].orEmpty())?.groupValues?.get(1)
            ?: return Response(400, "{\"message\":\"Invalid Repr-Digest header\"}")
        val data = headers["x-immich-asset-data"].orEmpty()
        val name = Regex("original-file-name=(%?)\"((?:[^\"\\\\]|\\\\.)*)\"").find(data)?.let { m ->
            if (m.groupValues[1] == "%") java.net.URLDecoder.decode(m.groupValues[2].replace("+", "%2b"), "UTF-8") else m.groupValues[2].replace("\\\"", "\"").replace("\\\\", "\\")
        } ?: return Response(400, "{\"message\":\"x-immich-asset-data: original-file-name is required\"}")
        require(data.contains("file-created-at=\"") && data.contains("file-modified-at=\""))
        val complete = headers["Upload-Complete"] ?: error("a conventional upload: this app always resumes")
        require(complete == "?0" && body == Body.Empty)
        val total = headers["Upload-Length"]!!.toLong()
        assets.firstOrNull { it.owner == user && it.checksum == digest && !it.trashed }?.let {
            return Response(200, JSONObject().put("id", it.id).put("status", "duplicate").toString())
        }
        if (uploads.values.any { it.user == user && it.digest == digest }) return Response(409, "{\"message\":\"An upload of this file is already in progress\"}")
        val id = "up-${++seq}"
        uploads[id] = Upload(user, total, digest, name)
        val location = "/api/uploads/$id"
        val h = mapOf("location" to location, "upload-complete" to "?0", "upload-limit" to "min-size=1")
        return if (only104) Response(104, "", h) else Response(201, "", h)
    }

    private fun continueUpload(method: String, user: String, id: String, headers: Map<String, String>, body: Body?): Response {
        val up = uploads[id]?.takeIf { it.user == user } ?: return Response(404, "{\"message\":\"Upload not found\"}")
        val offset = up.data.size().toLong()
        return when (method) {
            "HEAD", "GET" -> Response(204, "", mapOf("upload-offset" to "$offset", "upload-complete" to "?0", "upload-length" to "${up.total}"))
            "PATCH" -> {
                val part = body as Body.Part
                require(part.contentType == "application/partial-upload")
                val at = headers["Upload-Offset"]!!.toLong()
                if (at != offset) return Response(409, "{\"type\":\"https://iana.org/assignments/http-problem-types#mismatching-upload-offset\"}", mapOf("upload-offset" to "$offset"))
                val bytes = java.io.RandomAccessFile(part.file, "r").use { f -> f.seek(part.offset); ByteArray(part.length.toInt()).also { f.readFully(it) } }
                if (dropPatches > 0) {
                    dropPatches--
                    up.data.write(bytes, 0, bytes.size / 2)
                    throw java.io.IOException("connection reset")
                }
                up.data.write(bytes)
                val now = up.data.size().toLong()
                if (headers["Upload-Complete"] != "?1") return Response(204, "", mapOf("upload-offset" to "$now", "upload-complete" to "?0"))
                require(now == up.total)
                val sum = java.util.Base64.getEncoder().encodeToString(java.security.MessageDigest.getInstance("SHA-1").digest(up.data.toByteArray()))
                uploads.remove(id)
                if (sum != up.digest) return Response(400, "{\"message\":\"File on server does not match provided checksum\"}")
                val a = Asset("asset-${++seq}", user, sum, up.name, PhoneFolders.isVideo(up.name))
                assets += a
                Response(200, JSONObject().put("id", a.id).put("status", "created").toString())
            }
            else -> Response(404, "{}")
        }
    }

    private fun search(q: JSONObject): Response {
        val size = q.optInt("size", 250)
        val inAlbum: Boolean
        val start: Int
        if (legacySearch) {
            if (q.has("filter")) return Response(400, "{\"message\":[\"property filter should not exist\"]}")
            inAlbum = q.optJSONArray("albumIds")?.let { (0 until it.length()).any { i -> it.getString(i) == albumId } } == true
            start = (q.optInt("page", 1) - 1) * size
        } else {
            val any = q.optJSONObject("filter")?.optJSONObject("albumIds")?.optJSONArray("any")
            inAlbum = any != null && (0 until any.length()).any { any.getString(it) == albumId }
            start = q.optString("cursor", "0").toIntOrNull() ?: 0
        }
        val all = if (inAlbum) assets.filter { it.id in album && !it.trashed } else emptyList()
        val page = all.drop(start).take(size)
        val more = start + size < all.size
        val items = JSONArray()
        for (a in page) items.put(
            JSONObject().put("id", a.id).put("ownerId", a.owner).put("checksum", a.checksum)
                .put("type", if (a.video) "VIDEO" else "IMAGE").put("isTrashed", a.trashed)
                .put("originalFileName", a.name).put("fileCreatedAt", a.takenAt).put("createdAt", a.addedAt),
        )
        val assetsObj = JSONObject().put("count", page.size).put("items", items)
        if (legacySearch) assetsObj.put("nextPage", if (more) (start / size + 2).toString() else JSONObject.NULL).put("nextCursor", JSONObject.NULL)
        else assetsObj.put("nextCursor", if (more) (start + size).toString() else JSONObject.NULL).put("nextPage", JSONObject.NULL)
        return Response(200, JSONObject().put("assets", assetsObj).toString())
    }

    // The invite page's two routes (apps/server/src/vault/join-server.ts).
    var inviteUsed = false
    val token = "T".repeat(43)

    private fun join(method: String, path: String): Response {
        if (path == "/join/$token" && method == "GET")
            return Response(200, JSONObject().put("status", if (inviteUsed) "used" else "ready").put("owner", "Alex").put("person", "Mindy").put("folder", "Lake trip").toString())
        if (path == "/join/$token/accept" && method == "POST") {
            if (inviteUsed) return Response(409, "{\"message\":\"This invite was already used.\"}")
            inviteUsed = true
            return Response(200, JSONObject().put("server", "https://photos.example.com").put("apiKey", "key-mindy").put("appKey", APP_KEY).put("userId", "u-mindy").put("name", "Mindy")
                .put("folder", JSONObject().put("albumId", albumId).put("name", "Lake trip")).toString())
        }
        return Response(404, "Not found")
    }

    // Hearth Camera's folder routes on the invite page (the app key, never the Immich key).
    data class HFolder(val albumId: String, var name: String, val color: String, var done: Boolean, val mine: Boolean, val members: MutableSet<String>)
    val hearthFolders = mutableListOf(HFolder(albumId, "Lake trip", "plain", false, false, mutableSetOf("u-sam")))
    val names = mapOf("u-sam" to "Sam", "u-jordan" to "Jordan")
    /** People the owner added in Immich (not in Shared Vault); sent only when there are some, like an older Hearth. */
    val fixedPeople = mutableMapOf<String, String>()

    private fun hearthFolders(method: String, path: String, headers: Map<String, String>, body: Body?): Response {
        if (headers["Authorization"] != "Bearer $APP_KEY") return Response(401, "{\"message\":\"This phone isn't in the vault any more.\"}")
        fun json(f: HFolder) = JSONObject().put("albumId", f.albumId).put("name", f.name).put("color", f.color).put("done", f.done).put("isDefault", false).put("mine", f.mine)
        fun people(f: HFolder): Response {
            fun arr(ids: Collection<String>) = JSONArray(ids.sorted().map { JSONObject().put("userId", it).put("name", names[it]) })
            val o = JSONObject().put("members", arr(f.members)).put("others", arr(names.keys - f.members - "u-jordan"))
            if (fixedPeople.isNotEmpty()) o.put("fixed", JSONArray(fixedPeople.map { (id, n) -> JSONObject().put("userId", id).put("name", n) }))
            return Response(200, o.toString())
        }
        if (path == "/vault/folders" && method == "GET")
            return Response(200, JSONObject().put("folders", JSONArray(hearthFolders.map(::json))).toString())
        if (path == "/vault/folders" && method == "POST") {
            val o = JSONObject((body as Body.Json).text)
            val name = o.getString("name").trim()
            hearthFolders.firstOrNull { it.name.equals(name, true) }?.let { return Response(200, json(it).toString()) }
            val from = hearthFolders.firstOrNull { it.albumId == o.getString("from") } ?: return Response(403, "{\"message\":\"Start from a folder you're in.\"}")
            val f = HFolder("a1b2c3d4-0000-4000-8000-00000000000${hearthFolders.size + 1}", name, "sky", false, true, from.members.toMutableSet())
            hearthFolders += f
            return Response(200, json(f).toString())
        }
        val m = Regex("^/vault/folders/([^/]+)/people$").find(path) ?: return Response(404, "Not found")
        val f = hearthFolders.firstOrNull { it.albumId == m.groupValues[1] } ?: return Response(404, "{}")
        if (!f.mine) return Response(403, "{\"message\":\"Only the person who made a folder chooses who sees it.\"}")
        if (method == "PUT") {
            val ids = JSONObject((body as Body.Json).text).getJSONArray("userIds")
            f.members.clear()
            for (i in 0 until ids.length()) f.members += ids.getString(i)
        }
        return people(f)
    }

    companion object {
        val APP_KEY = "A".repeat(43)

        fun file(dir: File, name: String, content: String): File = File(dir, name).apply { writeText(content) }
    }
}
