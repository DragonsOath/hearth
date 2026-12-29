package com.dragonsoath.hearth.notices

import android.content.Context
import java.security.SecureRandom

/**
 * What notifications keep on the phone: whether they are on, this phone's key and id, the last
 * notification shown, and the categories as Hearth last named them. In the app's own private
 * storage, which no other app can read and which is neither backed up nor moved to a new phone
 * (res/xml/no_backup.xml). The key is never logged.
 */
class NoticeStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("notices", Context.MODE_PRIVATE)
    private val hearth = context.applicationContext.getSharedPreferences("hearth", Context.MODE_PRIVATE)

    /** Your Hearth's real address, as the app was connected to it. */
    val origin: String? get() = hearth.getString("hearth", null)

    val on: Boolean get() = prefs.getBoolean("on", false) && key != null

    val key: String? get() = prefs.getString("key", null)

    /** This phone's id in Hearth. Kept after turning off, so turning on again keeps its choices. */
    val id: String? get() = prefs.getString("id", null)

    /** The last notification shown: Hearth is asked for what came after it. */
    var cursor: Long
        get() = prefs.getLong("cursor", 0)
        set(value) = prefs.edit().putLong("cursor", value).apply()

    /** The categories as Hearth last named them ([NoticeProtocol.categoriesJson]). */
    var categories: List<NoticeProtocol.Category>
        get() = NoticeProtocol.categories(prefs.getString("categories", null)).ifEmpty { NoticeProtocol.DEFAULTS }
        set(value) = prefs.edit().putString("categories", NoticeProtocol.categoriesJson(value)).apply()

    /** Android was asked for its notification permission once already. */
    var asked: Boolean
        get() = prefs.getBoolean("asked", false)
        set(value) = prefs.edit().putBoolean("asked", value).apply()

    /**
     * A secret only this app knows, put in every notification's tap. Another app on the phone
     * cannot make Hearth open a page by starting it, because it does not know this.
     */
    val tapCode: String
        @Synchronized get() {
            prefs.getString("tap", null)?.let { return it }
            val code = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            prefs.edit().putString("tap", code).apply()
            return code
        }

    /** Turns notifications on with a new key. A new id starts from the beginning of its line. */
    fun start(key: String, id: String) {
        val same = this.id == id
        prefs.edit().putBoolean("on", true).putString("key", key).putString("id", id)
            .apply { if (!same) putLong("cursor", 0) }
            .apply()
    }

    /** Turns notifications off and forgets the key. The id stays, for turning on again. */
    fun stop() {
        prefs.edit().putBoolean("on", false).remove("key").apply()
    }

    /** Disconnected from this Hearth: everything is forgotten. */
    fun forget() {
        prefs.edit().clear().apply()
    }
}
