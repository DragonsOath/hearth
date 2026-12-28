package com.dragonsoath.hearth.requestline

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.telephony.SmsManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.dragonsoath.hearth.MainActivity
import com.dragonsoath.hearth.notices.NoticePoller
import com.dragonsoath.hearth.notices.NoticeStore
import com.dragonsoath.hearth.notices.Notices
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * The Request line while it is on (docs/design/TEXT_REQUESTS.md in the Hearth repository): one
 * quiet, always-visible notification, and one connection to the owner's Hearth that waits for
 * texts to send. Incoming texts are handed over by [SmsReceiver] and retried here if the network
 * was away. It sends only what Hearth asks it to, to the number Hearth names, and tells Hearth
 * what happened to each one. A text with a picture goes as a picture message when the phone and
 * the carrier can send one, and as its words alone when they cannot.
 *
 * When Hearth answers that this phone was disconnected, the line turns itself off and forgets
 * its key.
 */
class RequestLineService : Service() {
    @Volatile private var running = false
    private var worker: Thread? = null
    private lateinit var store: LineStore

    /** The phone's own report on a text it was asked to send. */
    private val sentReport = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val id = intent.getLongExtra(EXTRA_ID, -1)
            if (id <= 0) return
            val ok = resultCode == Activity.RESULT_OK
            val why = if (ok) null else when (resultCode) {
                SmsManager.RESULT_ERROR_NO_SERVICE -> "The phone has no signal."
                SmsManager.RESULT_ERROR_RADIO_OFF -> "The phone is in airplane mode."
                SmsManager.RESULT_ERROR_NULL_PDU -> "The phone could not build the text."
                else -> "The phone could not send it (code $resultCode)."
            }
            // The words of a text whose picture could not go: Hearth is told that too.
            report(id, ok, why, picture = if (withoutPicture.remove(id)) false else null)
        }
    }

    /** Android's report on a picture message it was asked to send. */
    private val mmsReport = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val id = intent.getLongExtra(EXTRA_ID, -1)
            if (id > 0) pictureDone(id, sent = resultCode == Activity.RESULT_OK)
        }
    }

    /** Picture messages handed to Android and not answered yet, and texts whose picture failed. */
    private val pictures = ConcurrentHashMap<Long, Protocol.Outgoing>()
    private val withoutPicture: MutableSet<Long> = ConcurrentHashMap.newKeySet()
    private val main = Handler(Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = LineStore(this)
        ContextCompat.registerReceiver(
            this, sentReport, IntentFilter(ACTION_SENT), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        ContextCompat.registerReceiver(
            this, mmsReport, IntentFilter(ACTION_MMS_SENT), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!store.on || store.origin == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            notification(),
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else 0,
        )
        if (!running) {
            running = true
            worker = thread(isDaemon = true, name = "hearth-request-line") { loop() }
        }
        // Hearth's notifications, when they are on, arrive through this service too: one line
        // saying Hearth is listening, not two (see Notices.ensure).
        if (NoticeStore(this).on) NoticePoller.hold(this, NOTICES) else NoticePoller.release(NOTICES)
        return START_STICKY
    }

    override fun onDestroy() {
        NoticePoller.release(NOTICES)
        running = false
        worker?.interrupt()
        try { unregisterReceiver(sentReport) } catch (_: Exception) {}
        try { unregisterReceiver(mmsReport) } catch (_: Exception) {}
        main.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun client(): RelayClient? {
        val origin = store.origin ?: return null
        val key = store.key ?: return null
        return RelayClient(origin, key)
    }

    /** Hand over what is waiting, then wait for texts to send. Again and again, slower after a failure. */
    private fun loop() {
        var wait = 2_000L
        // The first question is answered at once, so the phone knows who may text right away.
        var patience = 0
        while (running) {
            val c = client()
            if (c == null || !store.on) break
            try {
                if (!flush(this, store, c)) break
                ChatListener.wake(this)
                val answer = c.outbox(patience, paths(this), saw(this, store))
                patience = 50
                if (answer.disconnected) {
                    turnOff()
                    break
                }
                if (!answer.ok) throw java.io.IOException("Hearth answered ${answer.status}")
                Protocol.config(answer.text)?.let { store.config = it }
                for (m in Protocol.outgoing(answer.text)) send(m)
                Approvals.show(this, Protocol.approvals(answer.text))
                wait = 2_000L
            } catch (_: InterruptedException) {
                break
            } catch (e: Exception) {
                // Only that it failed and how: never an address with a key, never a text's words.
                Log.w(TAG, "Hearth is not reachable (${e.javaClass.simpleName}); trying again soon")
                try { Thread.sleep(wait) } catch (_: InterruptedException) { break }
                wait = (wait * 2).coerceAtMost(60_000L)
            }
        }
        running = false
        if (!store.on) stopSelf()
    }

    /**
     * Sends one text Hearth asked for. A text Hearth hands over twice is sent once. One with a
     * picture is tried as a picture message first; if the phone or the carrier cannot send that,
     * the words (with their links) go as an ordinary text instead, and Hearth is told the picture
     * did not go.
     */
    private fun send(m: Protocol.Outgoing) {
        // A picture message still on its way: its answer is coming, nothing to say yet.
        if (pictures.containsKey(m.id)) return
        if (store.alreadySent(m.id)) {
            // Its first report never reached Hearth: say again that it went, and send nothing.
            report(m.id, true, null)
            return
        }
        val canText =
            ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED
        // Remembered before sending: a crash in between must never send the same text twice.
        store.rememberSent(m.id)
        // A request that came in a chat (RCS) is answered in that chat, with the messaging app's
        // own Reply: the card first when the app takes a picture there, then the words. The words
        // never wait on the card: a carrier picture message goes outside the chat, and to a
        // friend's iPhone it showed "Not Sent" and never arrived (owner 12-27). When the chat
        // takes no picture, the card follows as a picture message after the words.
        if (m.thread != null && ChatListener.reply(this, m.thread, m.to, m.body)) {
            report(m.id, true, null, picture = if (m.picture) cardInChat(m) else null, via = "chat")
            return
        }
        // A picture goes as a picture message (the messaging app's Reply takes words only).
        if (m.picture && canText && sendPicture(m)) return
        // Words go back into the conversation they came from (the same chat, the same group),
        // with the messaging app's own Reply. When that is not there any more: an ordinary text.
        if (ChatListener.reply(this, m.thread, m.to, m.body)) {
            report(m.id, true, null, picture = if (m.picture) false else null, via = "chat")
            return
        }
        if (!canText) {
            report(m.id, false, "This phone no longer allows Hearth to send texts.")
            return
        }
        sendWords(m, pictureFailed = m.picture)
    }

    private fun smsManager(): SmsManager =
        if (Build.VERSION.SDK_INT >= 31) getSystemService(SmsManager::class.java)
        else @Suppress("DEPRECATION") SmsManager.getDefault()

    private fun sendWords(m: Protocol.Outgoing, pictureFailed: Boolean) {
        if (pictureFailed) withoutPicture.add(m.id)
        try {
            val sms = smsManager()
            val parts = sms.divideMessage(m.body)
            val done = PendingIntent.getBroadcast(
                this,
                (m.id % Int.MAX_VALUE).toInt(),
                Intent(ACTION_SENT).setPackage(packageName).putExtra(EXTRA_ID, m.id),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            // The report comes with the last part; the earlier parts carry none.
            val reports = ArrayList<PendingIntent?>(parts.size).apply {
                repeat(parts.size - 1) { add(null) }
                add(done)
            }
            sms.sendMultipartTextMessage(m.to, null, parts, reports, null)
        } catch (e: Exception) {
            report(m.id, false, "The phone could not send it (${e.javaClass.simpleName}).")
        }
    }

    /**
     * Starts a picture message: the picture is fetched from Hearth with the key, written into one
     * message file with the words, and handed to Android's messaging service. True when it was
     * handed over (the answer comes later, to [mmsReport]); false when it could not even start,
     * and the words should go on their own.
     */
    private fun sendPicture(m: Protocol.Outgoing): Boolean {
        val file = File(File(cacheDir, "request-line").apply { mkdirs() }, "${m.id}.mms")
        return try {
            val (bytes, type) = client()?.picture(m.id) ?: return false
            file.writeBytes(Mms.sendRequest(m.to, m.body, bytes, type, "hearth${m.id}"))
            val uri = FileProvider.getUriForFile(this, "$packageName.requestline", file)
            // Android's messaging service reads the file; nothing else is given the right to.
            for (pkg in listOf("com.android.phone", "com.android.mms.service"))
                try { grantUriPermission(pkg, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
            val done = PendingIntent.getBroadcast(
                this,
                (m.id % Int.MAX_VALUE).toInt(),
                Intent(ACTION_MMS_SENT).setPackage(packageName).putExtra(EXTRA_ID, m.id),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            pictures[m.id] = m
            smsManager().sendMultimediaMessage(this, uri, null, null, done)
            // A carrier that does not answer in time: the words go on their own. Shorter than the
            // 90 seconds after which Hearth hands a text over again.
            main.postDelayed({ pictureDone(m.id, sent = false) }, PICTURE_WAIT_MS)
            true
        } catch (e: Exception) {
            Log.w(TAG, "A picture message could not be started (${e.javaClass.simpleName}); sending the words")
            pictures.remove(m.id)
            file.delete()
            false
        }
    }

    /**
     * The card of a text whose words already went into the chat: into the chat too when the
     * messaging app takes a picture there (true); otherwise as a picture message of its own, the
     * card alone, whose outcome changes nothing (false: Hearth counts the words as the answer).
     */
    private fun cardInChat(m: Protocol.Outgoing): Boolean {
        val file = File(File(cacheDir, "request-line").apply { mkdirs() }, "${m.id}-card")
        return try {
            val (bytes, type) = client()?.picture(m.id) ?: return false
            file.writeBytes(bytes)
            val uri = FileProvider.getUriForFile(this, "$packageName.requestline", file)
            if (ChatListener.replyPicture(this, m.thread, m.to, uri, type)) {
                // The app reads it when it sends; it goes with the cache after a while.
                true
            } else {
                file.delete()
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) ==
                    PackageManager.PERMISSION_GRANTED
                ) sendCardAlone(m, bytes, type)
                false
            }
        } catch (e: Exception) {
            Log.w(TAG, "The card could not go (${e.javaClass.simpleName}); the words went")
            file.delete()
            false
        }
    }

    /** The card as a picture message with no words (they went into the chat already). */
    private fun sendCardAlone(m: Protocol.Outgoing, bytes: ByteArray, type: String) {
        val file = File(File(cacheDir, "request-line").apply { mkdirs() }, "${m.id}-alone.mms")
        try {
            file.writeBytes(Mms.sendRequest(m.to, "", bytes, type, "hearthcard${m.id}"))
            val uri = FileProvider.getUriForFile(this, "$packageName.requestline", file)
            for (pkg in listOf("com.android.phone", "com.android.mms.service"))
                try { grantUriPermission(pkg, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
            // No report: the answer was the words. The file goes with the cache.
            smsManager().sendMultimediaMessage(this, uri, null, null, null)
        } catch (e: Exception) {
            Log.w(TAG, "The card could not go as a picture message (${e.javaClass.simpleName})")
            file.delete()
        }
    }

    /** A picture message went, or did not (the words go on their own then). Once per text. */
    private fun pictureDone(id: Long, sent: Boolean) {
        val m = pictures.remove(id) ?: return
        File(File(cacheDir, "request-line"), "$id.mms").delete()
        if (sent) report(id, true, null, picture = true, via = "mms") else sendWords(m, pictureFailed = true)
    }

    private fun report(id: Long, ok: Boolean, why: String?, picture: Boolean? = null, via: String? = null) {
        val c = client() ?: return
        thread(isDaemon = true) {
            try { c.sent(id, ok, why, picture, via) } catch (_: Exception) { /* Hearth marks it failed after a while. */ }
        }
    }

    private fun turnOff() {
        store.stop()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
        // Notifications carry on by themselves when they are on.
        Notices.ensure(this)
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Request line", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shown while this phone passes text requests to your Hearth."
                    setShowBadge(false)
                },
            )
        }
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Request line is on")
            .setContentText("Texts that look like requests go to your Hearth.")
            .setOngoing(true)
            .setContentIntent(open)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val TAG = "HearthRequestLine"
        private const val CHANNEL = "request_line"
        private const val NOTIFICATION_ID = 7301
        private const val ACTION_SENT = "com.dragonsoath.hearth.REQUEST_LINE_SENT"
        private const val ACTION_MMS_SENT = "com.dragonsoath.hearth.REQUEST_LINE_PICTURE_SENT"
        private const val PICTURE_WAIT_MS = 75_000L
        private const val EXTRA_ID = "id"
        private const val NOTICES = "request-line"

        /** Starts the line's service if the line is on. Safe to call at any time. */
        fun ensure(context: Context) {
            if (!LineStore(context).on) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, RequestLineService::class.java))
            } catch (e: Exception) {
                // Android may refuse a start from the background; the next text or app open retries.
                Log.w(TAG, "The Request line could not start now (${e.javaClass.simpleName})")
            }
        }

        fun stop(context: Context) {
            LineStore(context).stop()
            context.stopService(Intent(context, RequestLineService::class.java))
            // Notifications carry on by themselves when they are on.
            Notices.ensure(context)
        }

        /**
         * Hands every waiting text to Hearth, oldest first. False when Hearth said this phone was
         * disconnected (the line is then off). A text stays waiting until Hearth has it.
         */
        @Throws(java.io.IOException::class)
        /**
         * How this phone is reading messages right now: "chat" (the messaging app's
         * notifications: every kind of message) and "sms" (plain texts, the backup).
         */
        fun paths(context: Context): List<String> = buildList {
            if (ChatListener.allowed(context)) add("chat")
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECEIVE_SMS) ==
                PackageManager.PERMISSION_GRANTED
            ) add("sms")
        }

        /** What the phone saw lately, for Hearth's page ([Saw.report]). */
        fun saw(context: Context, store: LineStore): String = Saw.report(
            store.sawJson(),
            listening = ChatListener.connected,
            contacts = ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) ==
                PackageManager.PERMISSION_GRANTED,
        )

        fun flush(context: Context, store: LineStore, client: RelayClient): Boolean {
            for (text in store.queue()) {
                val answer = client.incoming(text)
                if (answer.disconnected) {
                    stop(context)
                    return false
                }
                if (!answer.ok) throw java.io.IOException("Hearth answered ${answer.status}")
                Protocol.config(answer.text)?.let { store.config = it }
                store.handedOver(text.ref)
            }
            return true
        }
    }
}
