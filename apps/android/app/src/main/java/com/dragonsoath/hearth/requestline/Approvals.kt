package com.dragonsoath.hearth.requestline

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.dragonsoath.hearth.MainActivity
import java.security.SecureRandom

/**
 * Requests waiting for the owner, as notifications with Approve and Decline (owner 12-27: "I should
 * be able to get a notification on the push notifications to accept or decline"). Only on the
 * owner's own phone: Hearth lists them with the Request line's outbox answer.
 *
 * A button opens Hearth, signed in as the owner, and the page records the decision there: the
 * phone's key never approves anything. Each notification carries a one-time code that only this
 * app knows, so another app on the phone cannot make Hearth approve by opening it.
 */
object Approvals {
    data class Waiting(val id: String, val words: String)

    private const val CHANNEL = "requests-waiting"
    private const val PREFS = "request-line-approvals"
    const val EXTRA_ID = "hearth.decide.id"
    const val EXTRA_DO = "hearth.decide.do"
    const val EXTRA_CODE = "hearth.decide.code"

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun tag(id: String) = "request-$id"

    /** Shows each waiting request once, and takes away the ones decided elsewhere. */
    fun show(context: Context, waiting: List<Waiting>) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val p = prefs(context)
        val known = p.all.keys.toSet()
        val now = waiting.map { it.id }.toSet()
        for (gone in known - now) {
            manager.cancel(tag(gone), 1)
            p.edit().remove(gone).apply()
        }
        if (waiting.isEmpty()) return
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Requests waiting for you", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "A movie or show someone asked for by text, with Approve and Decline."
            },
        )
        for (w in waiting) {
            if (w.id in known) continue
            val code = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            p.edit().putString(w.id, code).apply()
            fun open(what: String?, n: Int): PendingIntent = PendingIntent.getActivity(
                context,
                (w.id.hashCode() * 4) + n,
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra(EXTRA_ID, w.id)
                    .putExtra(EXTRA_CODE, code)
                    .apply { if (what != null) putExtra(EXTRA_DO, what) },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val n = NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(w.words)
                .setContentText("Approve or decline")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(open(null, 0))
                .addAction(0, "Approve", open("approve", 1))
                .addAction(0, "Decline", open("decline", 2))
                .build()
            manager.notify(tag(w.id), 1, n)
        }
    }

    /**
     * The decision a notification asked for, when its one-time code is the one this app gave it:
     * {"id": ..., "do": "approve" | "decline" | null}. Used once, then forgotten.
     */
    fun take(context: Context, intent: Intent?): String? {
        val id = intent?.getStringExtra(EXTRA_ID) ?: return null
        val code = intent.getStringExtra(EXTRA_CODE) ?: return null
        val p = prefs(context)
        if (p.getString(id, null) != code) return null
        p.edit().remove(id).apply()
        context.getSystemService(NotificationManager::class.java)?.cancel(tag(id), 1)
        val what = intent.getStringExtra(EXTRA_DO)?.takeIf { it == "approve" || it == "decline" }
        return org.json.JSONObject().put("id", id).put("do", what ?: org.json.JSONObject.NULL).toString()
    }
}
