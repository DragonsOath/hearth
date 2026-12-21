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
    data class Asset(val id: String, val owner: String, val checksum: String, val name: String, val video: Boolean, var trashed: Boolean = false)

    val keys = mutableMapOf("key-mindy" to "u-mindy", "key-alex" to "u-alex")
    val assets = mutableListOf<Asset>()
    val album = mutableSetOf<String>()
    val albumId = "a1b2c3d4-0000-4000-8000-000000000001"
    val calls = mutableListOf<String>()
    var failNext: Int? = null
    private var seq = 0

    /** The owner (or another member) adds something to the folder. */
    fun put(owner: String, checksum: String, name: String = "$checksum.jpg", video: Boolean = false): Asset {
        val a = Asset("asset-${++seq}", owner, checksum, name, video)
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
        val user = keys[headers["x-api-key"]] ?: return Response(401, "{\"message\":\"Invalid API key\"}")
        return when {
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

    override fun bytes(url: String, headers: Map<String, String>): ByteArray? =
        if (keys[headers["x-api-key"]] != null) byteArrayOf(1, 2, 3) else null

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
                .put("originalFileName", a.name).put("fileCreatedAt", "2026-12-15T16:53:00.000Z"),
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
            return Response(200, JSONObject().put("server", "https://photos.example.com").put("apiKey", "key-mindy").put("userId", "u-mindy").put("name", "Mindy")
                .put("folder", JSONObject().put("albumId", albumId).put("name", "Lake trip")).toString())
        }
        return Response(404, "Not found")
    }

    companion object {
        fun file(dir: File, name: String, content: String): File = File(dir, name).apply { writeText(content) }
    }
}
