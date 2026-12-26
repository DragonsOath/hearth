package com.dragonsoath.hearth.requestline

import android.content.Context

/**
 * What the Request line keeps on the phone: whether it is on, its key, what Hearth last said
 * about who may text, and two short lists (texts not handed over yet, texts already sent). In
 * the app's own private storage, which no other app can read and which is neither backed up nor
 * moved to a new phone (res/xml/no_backup.xml). The key is never logged.
 */
class LineStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("request_line", Context.MODE_PRIVATE)
    private val hearth = context.applicationContext.getSharedPreferences("hearth", Context.MODE_PRIVATE)

    /** Your Hearth's real address, as the app was connected to it. */
    val origin: String? get() = hearth.getString("hearth", null)

    val on: Boolean get() = prefs.getBoolean("on", false) && key != null

    val key: String? get() = prefs.getString("key", null)

    var config: Rules.Config
        get() = Protocol.savedConfig(prefs.getString("config", null))
        set(value) = prefs.edit().putString("config", Protocol.configJson(value)).apply()

    /** Turns the line on with a new key. Nothing leaves the phone until Hearth says who may text. */
    fun start(key: String) {
        prefs.edit().putBoolean("on", true).putString("key", key).remove("config")
            .putLong("since", System.currentTimeMillis()).apply()
    }

    /** When the line was turned on: nothing said before that is ever passed on. */
    val since: Long get() = prefs.getLong("since", 0)

    /**
     * Whether a message is new, across both ways of seeing one (the messaging app's notification
     * and the text receiver): the first sight passes it on, a repeat does not. Remembered
     * between restarts.
     */
    @Synchronized
    fun firstSight(number: String, text: String, time: Long): Boolean {
        val seen = Chat.Seen(prefs.getString("seen", null))
        val fresh = seen.isNew(number, text, time)
        if (fresh) prefs.edit().putString("seen", seen.toJson()).apply()
        return fresh
    }

    /** The same memory, for reading a whole notification at once. */
    @Synchronized
    fun <T> withSeen(work: (Chat.Seen) -> T): T {
        val seen = Chat.Seen(prefs.getString("seen", null))
        val out = work(seen)
        prefs.edit().putString("seen", seen.toJson()).apply()
        return out
    }

    /** What happened to the last message notifications the phone saw ([Saw]): never their words. */
    @Synchronized
    fun saw(entry: Saw.Entry) {
        prefs.edit().putString("saw", Saw.add(prefs.getString("saw", null), entry)).apply()
    }

    @Synchronized
    fun sawJson(): String? = prefs.getString("saw", null)

    /** Turns the line off and forgets the key and everything waiting. */
    fun stop() {
        prefs.edit().clear().apply()
    }

    @Synchronized
    fun enqueue(text: Protocol.Incoming) {
        prefs.edit().putString("queue", Protocol.enqueue(prefs.getString("queue", null), text)).apply()
    }

    @Synchronized
    fun queue(): List<Protocol.Incoming> = Protocol.queue(prefs.getString("queue", null))

    @Synchronized
    fun handedOver(ref: String) {
        prefs.edit().putString("queue", Protocol.without(prefs.getString("queue", null), ref)).apply()
    }

    @Synchronized
    fun alreadySent(id: Long): Boolean = id in Protocol.sentIds(prefs.getString("sent", null))

    @Synchronized
    fun rememberSent(id: Long) {
        prefs.edit().putString("sent", Protocol.remember(prefs.getString("sent", null), id)).apply()
    }
}
