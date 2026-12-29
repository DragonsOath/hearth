package com.dragonsoath.hearth.notices

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.dragonsoath.hearth.MainActivity
import com.dragonsoath.hearth.requestline.LineStore
import com.dragonsoath.hearth.requestline.RequestLineService

/**
 * Hearth's notifications on this phone (owner 12-28: "notifications on fixes, notifications on
 * systems down, notifications when titles are grabbed or notified when they are in the library").
 * Off until the owner turns them on in Hearth (Notifications, This phone).
 *
 * No Google account and nothing outside the home network: the phone asks its own Hearth what is
 * new ([NoticePoller]) with a key that opens that one question and nothing else. Each kind of
 * message is a notification category of its own, so Android's "Notification categories" screen
 * has a switch and a sound for each. A tap opens Hearth on the page the notification is about.
 */
object Notices {
    private const val TAG = "HearthNotices"
    private const val SHOWN = "notice"
    const val EXTRA_OPEN = "hearth.open.path"
    const val EXTRA_OPEN_CODE = "hearth.open.code"

    private fun importance(c: NoticeProtocol.Category): Int = when (c.importance) {
        "high" -> NotificationManager.IMPORTANCE_HIGH
        "low" -> NotificationManager.IMPORTANCE_LOW
        else -> NotificationManager.IMPORTANCE_DEFAULT
    }

    /**
     * Makes every category exist in Android's settings, under its plain name. A category that
     * exists keeps whatever the owner chose for it there (its sound, or off); only its name and
     * description follow Hearth's.
     */
    fun ensureChannels(context: Context, categories: List<NoticeProtocol.Category>) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        for (c in categories) {
            manager.createNotificationChannel(
                NotificationChannel(NoticeProtocol.channelId(c.id), c.name, importance(c)).apply {
                    description = c.description
                },
            )
        }
    }

    /** Whether Android lets Hearth show notifications at all: "granted", "denied" or "ask". */
    fun permission(context: Context): String {
        val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        if (Build.VERSION.SDK_INT < 33) return if (enabled) "granted" else "denied"
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        return when {
            granted && enabled -> "granted"
            NoticeStore(context).asked -> "denied"
            else -> "ask"
        }
    }

    /** Categories the owner switched off in Android's own settings. */
    private fun muted(context: Context, categories: List<NoticeProtocol.Category>): List<String> {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return emptyList()
        return categories.filter {
            manager.getNotificationChannel(NoticeProtocol.channelId(it.id))?.importance ==
                NotificationManager.IMPORTANCE_NONE
        }.map { it.id }
    }

    /** What the page is told about this phone's notifications. Never the key. */
    fun status(context: Context, supported: Boolean): String {
        val store = NoticeStore(context)
        return NoticeProtocol.statusJson(
            supported = supported,
            on = store.on,
            id = store.id,
            permission = permission(context),
            muted = if (store.on) muted(context, store.categories) else emptyList(),
            phone = listOf(Build.MANUFACTURER, Build.MODEL).filter { it.isNotBlank() }
                .joinToString(" ").replaceFirstChar { it.uppercase() }.take(60),
        )
    }

    /**
     * Shows one notification from Hearth, under its category. A request waiting for the owner is
     * left to the Request line when that runs on this very phone: it shows the same request with
     * Approve and Decline, and one notification is enough.
     */
    fun show(context: Context, n: NoticeProtocol.Notice) {
        val store = NoticeStore(context)
        if (n.category == NoticeProtocol.REQUESTS) {
            val line = LineStore(context)
            if (line.on && line.config.mode == "own") return
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val categories = store.categories
        val category = NoticeProtocol.known(n.category, categories)
        // The category may be new since the channels were last made.
        categories.find { it.id == category }?.let { ensureChannels(context, listOf(it)) }
        val open = PendingIntent.getActivity(
            context,
            (n.id % Int.MAX_VALUE).toInt(),
            Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_OPEN, n.path)
                .putExtra(EXTRA_OPEN_CODE, store.tapCode),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = NotificationCompat.Builder(context, NoticeProtocol.channelId(category))
            .setSmallIcon(
                if (n.severity == "info") android.R.drawable.stat_notify_chat
                else android.R.drawable.stat_sys_warning,
            )
            .setContentTitle(n.title)
            .setContentText(n.body.lineSequence().firstOrNull { it.isNotBlank() } ?: "")
            .setStyle(NotificationCompat.BigTextStyle().bigText(n.body))
            .setCategory(
                if (n.severity == "critical") NotificationCompat.CATEGORY_ERROR
                else NotificationCompat.CATEGORY_STATUS,
            )
            .setAutoCancel(true)
            .setContentIntent(open)
        // A problem gets "Ask Ember": the same page, with Ember's box holding a question about it.
        NoticeProtocol.askPath(n)?.let { path ->
            val ask = PendingIntent.getActivity(
                context,
                -((n.id % Int.MAX_VALUE).toInt()) - 1,
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra(EXTRA_OPEN, path)
                    .putExtra(EXTRA_OPEN_CODE, store.tapCode),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(0, "Ask Ember", ask)
        }
        val built = builder.build()
        // Shown under Hearth's own number for it: the same one handed over twice shows once.
        manager.notify(SHOWN, (n.id % Int.MAX_VALUE).toInt(), built)
    }

    /**
     * The page a tapped notification opens, when the tap carries this app's own secret. Null for
     * anything else that started the app.
     */
    fun take(context: Context, intent: Intent?): String? {
        val path = intent?.getStringExtra(EXTRA_OPEN) ?: return null
        val code = intent.getStringExtra(EXTRA_OPEN_CODE) ?: return null
        if (code != NoticeStore(context).tapCode) return null
        // Used once: turning the screen does not open the page again.
        intent.removeExtra(EXTRA_OPEN)
        intent.removeExtra(EXTRA_OPEN_CODE)
        return NoticeProtocol.safePath(path)
    }

    /**
     * Starts or stops whatever keeps notifications arriving. While the Request line runs, its
     * service carries them too (one notification saying Hearth is listening, not two); otherwise
     * [NoticeService] does. Safe to call at any time.
     */
    fun ensure(context: Context) {
        val app = context.applicationContext
        val store = NoticeStore(app)
        if (!store.on || store.origin == null) {
            NoticePoller.stop()
            app.stopService(Intent(app, NoticeService::class.java))
            return
        }
        if (LineStore(app).on) {
            // The Request line's service picks notifications up when it is started again.
            RequestLineService.ensure(app)
            app.stopService(Intent(app, NoticeService::class.java))
            return
        }
        try {
            ContextCompat.startForegroundService(app, Intent(app, NoticeService::class.java))
        } catch (e: Exception) {
            // Android may refuse a start from the background; the next app open tries again.
            Log.w(TAG, "Notifications could not start now (${e.javaClass.simpleName})")
        }
    }

    /** Turns notifications on with the key Hearth made for this phone. */
    fun start(context: Context, key: String, id: String) {
        val store = NoticeStore(context)
        store.start(key, id)
        ensureChannels(context, store.categories)
        ensure(context)
    }

    /** Turns notifications off on this phone and forgets its key. */
    fun stop(context: Context) {
        NoticeStore(context).stop()
        ensure(context)
    }

    /** Hearth said this phone's notifications were turned off there: the phone follows. */
    fun turnedOff(context: Context) {
        NoticeStore(context).stop()
        NoticePoller.stop()
        context.applicationContext.stopService(Intent(context.applicationContext, NoticeService::class.java))
    }
}
