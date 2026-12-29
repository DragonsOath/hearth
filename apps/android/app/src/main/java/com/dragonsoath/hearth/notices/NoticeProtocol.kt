package com.dragonsoath.hearth.notices

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the phone and Hearth say to each other about notifications (Hearth's /api/app-notify
 * route), in plain JSON, so it is unit tested without a phone.
 *
 * - GET /api/app-notify/inbox?after=<last shown>&wait=50 answers
 *   { notices: [{ id, category, title, body, severity, path }], cursor, categories: [{ id, name,
 *   description, importance }] }.
 *
 * The phone asks for what came after the last notification it showed. Hearth removes everything
 * up to that one, so a notification is handed over once and never shown again.
 */
object NoticeProtocol {
    /** One notification from Hearth. [path]: the page in Hearth a tap opens. */
    data class Notice(
        val id: Long,
        val category: String,
        val title: String,
        val body: String,
        val severity: String,
        val path: String,
    )

    /**
     * One kind of message: a notification category of its own in Android's settings, under its
     * plain name. [importance]: "high", "default" or "low", until the owner changes it there.
     */
    data class Category(val id: String, val name: String, val description: String, val importance: String)

    const val OTHER = "other"

    /** Requests waiting for the owner: the category the Request line's approvals already use. */
    const val REQUESTS = "requests-waiting"

    /**
     * The categories as Hearth names them (packages/core/src/notify.ts), so they exist in
     * Android's settings from the moment notifications are turned on. Hearth's own list, sent
     * with every answer, replaces the names here when it differs or grows.
     */
    val DEFAULTS: List<Category> = listOf(
        Category("critical", "Systems down", "A machine offline, storage failing, or data at risk. Comes through at any hour.", "high"),
        Category("needs-you", "Needs your attention", "Something Hearth cannot sort out on its own, and when it is sorted.", "high"),
        Category("auto-repaired", "Fixed automatically", "What went wrong and what Hearth did about it.", "default"),
        Category("repair-failed", "Repair didn't hold", "Hearth tried a fix and it did not work.", "high"),
        Category("titles-grabbed", "Titles grabbed", "A movie or show someone asked for has started downloading.", "default"),
        Category("media-arrivals", "New in your library", "A movie or show is ready to watch.", "default"),
        Category(REQUESTS, "Requests waiting for you", "A movie or show someone asked for by text, waiting for your yes or no.", "high"),
        Category("hearth-updates", "Hearth updates", "A new version of Hearth is out.", "low"),
        Category("long-work", "Long work", "A long job stalled, failed, ran late, or finished.", "default"),
        Category("weekly", "Weekly summary", "One quiet note each Sunday morning.", "low"),
        Category("ember-done", "Ember finished a task", "Sent when you asked Ember to tell you once a task is done.", "high"),
        Category("releases", "Movie releases", "Release dates for movies you asked for: announced, moved, or out today.", "default"),
        Category("check-in", "A word from Hearth", "What changed, a real win, or one idea. At most once a day.", "low"),
        Category("agent-replies", "Answers from Ember", "An answer that took more than a moment is ready.", "default"),
        Category(OTHER, "Other messages", "Briefs, watches and test messages.", "default"),
    )

    /** The phone's key, as Hearth makes it. Anything else is not stored. */
    fun validKey(key: String): Boolean = Regex("^dcn_[A-Za-z0-9_-]{20,200}$").matches(key)

    /** This phone's id in Hearth, as Hearth makes it. */
    fun validId(id: String): Boolean = Regex("^app-[0-9a-f]{8}$").matches(id)

    /** The question: what came after [after], waiting up to [waitSeconds] for one to appear. */
    fun inboxPath(after: Long, waitSeconds: Int): String =
        "/api/app-notify/inbox?after=${after.coerceAtLeast(0)}&wait=${waitSeconds.coerceIn(0, 50)}"

    /**
     * The page a tap opens, only when it is a plain path of Hearth's own ("/incidents/abc").
     * Anything else (another site, a scheme, something odd) opens Home.
     */
    fun safePath(path: String?): String {
        if (path == null || path.length > 300) return "/"
        if (!path.startsWith("/") || path.startsWith("//")) return "/"
        if (path.any { it.isWhitespace() || it == '\\' || it.code < 0x20 }) return "/"
        return path
    }

    /** The kinds of message that are a problem: their notification has an "Ask Ember" button. */
    val ASKS_EMBER = setOf("critical", "needs-you", "repair-failed")

    /**
     * The page "Ask Ember" opens: the problem's own page, with Ember's box already holding a
     * question about it (owner 12-28: "Radarr is down, ask Ember?"). The question is only typed
     * in, never sent: the owner reads it and presses Send. Null for a kind that is not a problem.
     */
    fun askPath(n: Notice): String? {
        if (n.category !in ASKS_EMBER) return null
        val base = safePath(n.path)
        val sep = if (base.contains('?')) "&" else "?"
        var title = n.title.trim()
        while (true) {
            val question = "Hearth told me: \"$title\". What's wrong, and can you fix it?"
            val path = base + sep + "ask=" + java.net.URLEncoder.encode(question, "UTF-8")
            if (path.length <= 300) return path
            if (title.length <= 20) return safePath(base + sep + "ask=" +
                java.net.URLEncoder.encode("Hearth sent me an alert. What's wrong, and can you fix it?", "UTF-8"))
            title = title.take(title.length - 10).trimEnd() + "..."
        }
    }

    /** The Android notification channel of a category. The approvals' own channel is shared. */
    fun channelId(category: String): String = if (category == REQUESTS) REQUESTS else "notice-$category"

    /** The notifications in an answer, oldest first. One without an id or a title is skipped. */
    fun notices(answer: String): List<Notice> = try {
        val list = JSONObject(answer).optJSONArray("notices") ?: JSONArray()
        (0 until list.length()).mapNotNull { i ->
            val o = list.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optLong("id", -1)
            val title = o.optString("title").trim()
            val category = o.optString("category")
            if (id <= 0 || title.isEmpty() || !Regex("^[a-z0-9-]{1,40}$").matches(category)) null
            else Notice(
                id,
                category,
                title.take(160),
                o.optString("body").take(600),
                o.optString("severity").let { if (it == "critical" || it == "warning") it else "info" },
                safePath(o.optString("path")),
            )
        }.sortedBy { it.id }
    } catch (_: Exception) {
        emptyList()
    }

    /**
     * Where the phone asks from next time: Hearth's own word for it. An answer without one (or
     * nonsense) keeps the place the phone had, so nothing is skipped or asked for twice.
     */
    fun cursor(answer: String, was: Long): Long = try {
        val o = JSONObject(answer)
        if (!o.has("cursor")) was else o.optLong("cursor", was).let { if (it < 0) was else it }
    } catch (_: Exception) {
        was
    }

    private fun category(o: JSONObject?): Category? {
        if (o == null) return null
        val id = o.optString("id")
        val name = o.optString("name").trim()
        if (!Regex("^[a-z0-9-]{1,40}$").matches(id) || name.isEmpty()) return null
        val importance = o.optString("importance").let { if (it == "high" || it == "low") it else "default" }
        return Category(id, name.take(40), o.optString("description").take(300), importance)
    }

    /** The categories in an answer (or as saved); none when the answer has no list. */
    fun categories(answerOrSaved: String?): List<Category> = try {
        val list = JSONObject(answerOrSaved ?: "{}").optJSONArray("categories") ?: JSONArray()
        (0 until list.length()).mapNotNull { category(list.optJSONObject(it)) }
    } catch (_: Exception) {
        emptyList()
    }

    /** The categories to keep between restarts, in the same shape an answer has. */
    fun categoriesJson(list: List<Category>): String = JSONObject().put(
        "categories",
        JSONArray(list.map {
            JSONObject().put("id", it.id).put("name", it.name).put("description", it.description)
                .put("importance", it.importance)
        }),
    ).toString()

    /** A notification's category as the phone knows it: its own, or "Other messages". */
    fun known(category: String, categories: List<Category>): String =
        if (categories.any { it.id == category }) category else OTHER

    /** What the page is told ([com.dragonsoath.hearth.MainActivity]'s noticesStatus). */
    fun statusJson(
        supported: Boolean,
        on: Boolean,
        id: String?,
        permission: String,
        muted: List<String>,
        phone: String,
    ): String = JSONObject()
        .put("supported", supported)
        .put("on", on)
        .put("id", id ?: JSONObject.NULL)
        .put("permission", permission)
        .put("muted", JSONArray(muted))
        .put("phone", phone)
        .toString()
}
