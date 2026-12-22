package com.dragonsoath.hearthcamera.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.OutputStream
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * Hearth Camera as the viewer (12-21, round two: "Hearth Camera shares your photos and shows
 * everyone's"). Everything is read with the person's own key, so Immich shows them only the
 * folders they are in. Pure logic here; the screens are in ui/.
 */

/** A folder as Immich has it: its name, how much is in it, its cover, and who is in it. */
data class AlbumInfo(
    val id: String,
    val name: String,
    val count: Int,
    val coverId: String?,
    /** userId to name, owner first. */
    val people: Map<String, String>,
    /** Likes and comments are on (Immich's activity feed for the album). */
    val activity: Boolean,
)

/** A like or a comment on a photo in a folder. */
data class Activity(
    val id: String,
    val userId: String,
    val name: String,
    val like: Boolean,
    val comment: String?,
    val at: Instant?,
)

/** One day's photos in a folder: "Today", "Saturday", "Dec 15". */
data class Day(val label: String, val date: LocalDate, val items: List<RemoteAsset>)

/** Who to show in a folder. */
sealed interface Show {
    data object Everyone : Show
    data object Mine : Show
    data object Videos : Show
    data class Person(val userId: String) : Show
}

object Gallery {
    /** Newest first, grouped by the day each was taken (or arrived, when the phone didn't say). */
    fun days(items: List<RemoteAsset>, today: LocalDate, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): List<Day> =
        items
            .sortedByDescending { it.takenAt ?: it.addedAt ?: Instant.EPOCH }
            .groupBy { (it.takenAt ?: it.addedAt ?: Instant.EPOCH).atZone(zone).toLocalDate() }
            .map { (date, list) -> Day(dayLabel(date, today, locale), date, list) }

    fun dayLabel(date: LocalDate, today: LocalDate, locale: Locale = Locale.getDefault()): String {
        val ago = ChronoUnit.DAYS.between(date, today)
        return when {
            ago == 0L -> "Today"
            ago == 1L -> "Yesterday"
            ago in 2..6 -> date.dayOfWeek.getDisplayName(TextStyle.FULL, locale)
            date.year == today.year -> date.format(DateTimeFormatter.ofPattern("MMM d", locale))
            else -> date.format(DateTimeFormatter.ofPattern("MMM d, yyyy", locale))
        }
    }

    fun filter(items: List<RemoteAsset>, show: Show, me: String): List<RemoteAsset> = when (show) {
        Show.Everyone -> items
        Show.Mine -> items.filter { it.ownerId == me }
        Show.Videos -> items.filter { it.video }
        is Show.Person -> items.filter { it.ownerId == show.userId }
    }

    /** What others added since the person last looked ("12 new"); never their own. */
    fun newSince(items: List<RemoteAsset>, lastLooked: Instant?, me: String): Int =
        if (lastLooked == null) 0 else items.count { it.ownerId != me && (it.addedAt ?: Instant.EPOCH).isAfter(lastLooked) }

    /**
     * "3 new photos in Beach day", for the optional notification: what others added since the
     * person last looked or was last told, whichever is later; never more than once an hour.
     */
    fun newNote(items: List<RemoteAsset>, folder: String, me: String, lastLooked: Instant?, lastToldMs: Long, nowMs: Long): String? {
        if (nowMs - lastToldMs < 3_600_000L) return null
        val since = listOfNotNull(lastLooked, if (lastToldMs > 0) Instant.ofEpochMilli(lastToldMs) else null).maxOrNull() ?: return null
        val fresh = items.filter { it.ownerId != me && (it.addedAt ?: Instant.EPOCH).isAfter(since) }
        if (fresh.isEmpty()) return null
        val videos = fresh.count { it.video }
        val what = when {
            videos == 0 -> if (fresh.size == 1) "1 new photo" else "${fresh.size} new photos"
            videos == fresh.size -> if (videos == 1) "1 new video" else "$videos new videos"
            else -> "${fresh.size} new photos and videos"
        }
        return "$what in $folder"
    }

    /** "12 photos · 2 videos", or "Nothing yet". */
    fun countWords(items: List<RemoteAsset>): String {
        val videos = items.count { it.video }
        val photos = items.size - videos
        val parts = listOfNotNull(
            if (photos > 0) "$photos ${if (photos == 1) "photo" else "photos"}" else null,
            if (videos > 0) "$videos ${if (videos == 1) "video" else "videos"}" else null,
        )
        return if (parts.isEmpty()) "Nothing yet" else parts.joinToString(" · ")
    }

    /** "Shared by Sam, Dec 15 at 4:53 PM", or "Shared by you, Today at 9:05 AM". */
    fun sharedBy(asset: RemoteAsset, people: Map<String, String>, me: String, today: LocalDate, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
        val who = if (asset.ownerId == me) "you" else people[asset.ownerId] ?: "someone in the folder"
        val at = (asset.takenAt ?: asset.addedAt)?.atZone(zone) ?: return "Shared by $who"
        val time = at.format(DateTimeFormatter.ofPattern("h:mm a", locale))
        return "Shared by $who, ${dayLabel(at.toLocalDate(), today, locale)} at $time"
    }

    /** Initials for someone without a picture ("Sam Lee" to "SL"). */
    fun initials(name: String): String =
        name.split(Regex("\\s+")).filter { it.isNotBlank() }.take(2).joinToString("") { it.first().uppercase() }.ifEmpty { "?" }
}

/** The viewer's calls to Immich, with the person's own key. */
class Viewer(private val immich: Immich) {
    private val http get() = immich.http
    private val auth get() = immich.auth
    private val api get() = immich.api

    fun album(albumId: String): AlbumInfo {
        val r = http.call("GET", "$api/albums/$albumId", auth)
        immich.check(r, "read the folder")
        val o = JSONObject(r.text)
        val people = linkedMapOf<String, String>()
        o.optJSONObject("owner")?.let { people[it.optString("id")] = it.optString("name") }
        val users = o.optJSONArray("albumUsers") ?: JSONArray()
        for (i in 0 until users.length()) {
            val u = users.optJSONObject(i)?.optJSONObject("user") ?: continue
            people.putIfAbsent(u.optString("id"), u.optString("name"))
        }
        return AlbumInfo(
            id = o.getString("id"),
            name = o.optString("albumName"),
            count = o.optInt("assetCount", 0),
            coverId = o.optString("albumThumbnailAssetId", "").takeIf { it.isNotBlank() && it != "null" },
            people = people.filterKeys { it.isNotBlank() },
            activity = o.optBoolean("isActivityEnabled", true),
        )
    }

    fun thumbnailUrl(id: String, preview: Boolean = false) = "$api/assets/$id/thumbnail?size=${if (preview) "preview" else "thumbnail"}"
    fun thumbnail(id: String, preview: Boolean = false): ByteArray? = http.bytes(thumbnailUrl(id, preview), auth)
    fun videoUrl(id: String) = "$api/assets/$id/video/playback"
    fun headers() = auth
    fun avatar(userId: String): ByteArray? = http.bytes("$api/users/$userId/profile-image", auth)

    /** The original file, as it was shared, into [out] (Save to my phone). */
    fun original(id: String, out: OutputStream) {
        val status = http.download("$api/assets/$id/original", auth) { it.copyTo(out, 64 * 1024) }
        if (status !in 200..299) when (status) {
            401 -> throw HearthCameraError("The vault doesn't recognise this phone any more. Ask for a new invite.", retry = false)
            403 -> throw HearthCameraError("This phone can't save from the vault. Ask for a new invite to turn it on.", retry = false)
            else -> throw HearthCameraError("Couldn't save it just now. Try again in a minute.")
        }
    }

    /** Likes and comments on one photo (or the whole folder when [assetId] is null). */
    fun activity(albumId: String, assetId: String?): List<Activity> {
        val q = "albumId=$albumId" + (assetId?.let { "&assetId=$it" } ?: "")
        val r = http.call("GET", "$api/activities?$q", auth)
        if (r.status == 403) throw NoActivity()
        immich.check(r, "read the comments")
        val a = JSONArray(r.text)
        return (0 until a.length()).map { i ->
            val o = a.getJSONObject(i)
            val u = o.optJSONObject("user")
            Activity(
                id = o.getString("id"),
                userId = u?.optString("id").orEmpty(),
                name = u?.optString("name").orEmpty().ifBlank { "Someone" },
                like = o.optString("type") == "like",
                comment = o.optString("comment", "").takeIf { it.isNotBlank() && it != "null" },
                at = o.optString("createdAt", "").takeIf { it.isNotBlank() }?.let { runCatching { Instant.parse(it) }.getOrNull() },
            )
        }
    }

    fun like(albumId: String, assetId: String): Activity = add(albumId, assetId, null)
    fun comment(albumId: String, assetId: String, text: String): Activity {
        val clean = text.trim()
        require(clean.isNotEmpty())
        return add(albumId, assetId, clean.take(1000))
    }

    private fun add(albumId: String, assetId: String, comment: String?): Activity {
        val body = JSONObject().put("albumId", albumId).put("assetId", assetId).put("type", if (comment == null) "like" else "comment")
        comment?.let { body.put("comment", it) }
        val r = http.call("POST", "$api/activities", auth, Body.Json(body.toString()))
        if (r.status == 403) throw NoActivity()
        immich.check(r, if (comment == null) "like it" else "send the comment")
        val o = JSONObject(r.text)
        val u = o.optJSONObject("user")
        return Activity(o.getString("id"), u?.optString("id").orEmpty(), u?.optString("name").orEmpty(), comment == null, comment, Instant.now())
    }

    /** Takes back a like, or removes the person's own comment. */
    fun remove(activityId: String) {
        val r = http.call("DELETE", "$api/activities/$activityId", auth)
        if (r.status == 403) throw NoActivity()
        immich.check(r, "take it back")
    }

    /** A key from before likes and comments (joined before round two): a new invite turns them on. */
    class NoActivity : IOException("Likes and comments need a new invite on this phone.")
}
