package com.dragonsoath.hearth.notices

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.dragonsoath.hearth.MainActivity
import com.dragonsoath.hearth.requestline.LineStore

/**
 * Keeps Hearth's notifications arriving while they are on and the Request line is not (the
 * Request line's own service carries them when it runs). One quiet, always-visible line saying
 * Hearth is listening, which is what lets Android keep the connection open; it can be hidden in
 * Android's settings without stopping anything. Nothing runs unless the owner turned
 * notifications on in Hearth.
 */
class NoticeService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android expects the line to be shown as soon as the service is asked for.
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            notification(),
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else 0,
        )
        val store = NoticeStore(this)
        if (!store.on || store.origin == null || LineStore(this).on) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        NoticePoller.hold(this, HOLDER)
        return START_STICKY
    }

    override fun onDestroy() {
        NoticePoller.release(HOLDER)
        super.onDestroy()
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Hearth is listening", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shown while this phone waits for notifications from your Hearth. Hiding it stops nothing."
                    setShowBadge(false)
                },
            )
        }
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Hearth notifications are on")
            .setContentText("This phone hears from your Hearth within seconds.")
            .setOngoing(true)
            .setContentIntent(open)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val CHANNEL = "notices_service"
        private const val NOTIFICATION_ID = 7302
        private const val HOLDER = "notices"
    }
}
