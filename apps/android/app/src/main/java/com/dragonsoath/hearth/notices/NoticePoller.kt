package com.dragonsoath.hearth.notices

import android.content.Context
import android.util.Log
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * The one connection that fetches Hearth's notifications: it asks the owner's Hearth what came
 * after the last notification shown and waits up to 50 seconds for an answer, again and again, so
 * a notification arrives within seconds without the phone asking every second. Slower after a
 * failure (Hearth away, the phone off the home network), and it carries on by itself.
 *
 * It lives in whichever service is running ([NoticeService], or the Request line's when that is
 * on): each holds it by name, and it stops when nobody holds it. When Hearth answers that this
 * phone's notifications were turned off, the phone turns them off too and forgets its key.
 */
object NoticePoller {
    private const val TAG = "HearthNotices"
    private val holders = HashSet<String>()

    /** Counts up whenever the connection should end: a loop from before stops by itself. */
    @Volatile private var run = 0
    private var worker: Thread? = null

    /** Keeps notifications arriving for as long as [holder] holds it. Safe to call again. */
    @Synchronized
    fun hold(context: Context, holder: String) {
        holders.add(holder)
        if (worker?.isAlive == true) return
        val app = context.applicationContext
        val mine = ++run
        worker = thread(isDaemon = true, name = "hearth-notices") { loop(app, mine) }
    }

    /** [holder] no longer needs it; the connection ends when nobody does. */
    @Synchronized
    fun release(holder: String) {
        holders.remove(holder)
        if (holders.isEmpty()) end()
    }

    /** Ends the connection whoever holds it (notifications were turned off). */
    @Synchronized
    fun stop() {
        holders.clear()
        end()
    }

    private fun end() {
        run++
        worker?.interrupt()
        worker = null
    }

    private data class Answer(val status: Int, val text: String)

    /** One question to Hearth, with this phone's key. Neither the key nor an answer is logged. */
    @Throws(IOException::class)
    private fun ask(origin: String, key: String, path: String, readTimeoutMs: Int): Answer {
        val c = URL(origin.trimEnd('/') + path).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "GET"
            c.connectTimeout = 10_000
            c.readTimeout = readTimeoutMs
            c.setRequestProperty("Authorization", "Bearer $key")
            c.setRequestProperty("Accept", "application/json")
            val status = c.responseCode
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            return Answer(status, stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: "")
        } finally {
            c.disconnect()
        }
    }

    private fun loop(context: Context, mine: Int) {
        val store = NoticeStore(context)
        var wait = 2_000L
        // The first question is answered at once, so what waited while the phone was off shows now.
        var patience = 0
        while (mine == run) {
            val origin = store.origin
            val key = store.key
            if (!store.on || origin == null || key == null) break
            try {
                val answer = ask(origin, key, NoticeProtocol.inboxPath(store.cursor, patience), (patience + 15) * 1000)
                // Stopped while waiting: this answer belongs to nobody, and nothing was confirmed.
                if (mine != run) break
                patience = 50
                if (answer.status == 401) {
                    Notices.turnedOff(context)
                    break
                }
                if (answer.status !in 200..299) throw IOException("Hearth answered ${answer.status}")
                val categories = NoticeProtocol.categories(answer.text)
                if (categories.isNotEmpty() && categories != store.categories) {
                    store.categories = categories
                    Notices.ensureChannels(context, categories)
                }
                for (n in NoticeProtocol.notices(answer.text)) Notices.show(context, n)
                // Only now is the place moved on: a crash before this shows them again under the
                // same numbers (which replaces, never doubles), and never loses one.
                store.cursor = NoticeProtocol.cursor(answer.text, store.cursor)
                wait = 2_000L
            } catch (_: InterruptedException) {
                break
            } catch (e: Exception) {
                if (mine != run) break
                // Only that it failed and how: never an address with a key, never a notification's words.
                Log.w(TAG, "Hearth is not reachable (${e.javaClass.simpleName}); trying again soon")
                try { Thread.sleep(wait) } catch (_: InterruptedException) { break }
                wait = (wait * 2).coerceAtMost(60_000L)
            }
        }
    }
}
