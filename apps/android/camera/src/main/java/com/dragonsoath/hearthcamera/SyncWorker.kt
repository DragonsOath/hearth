package com.dragonsoath.hearthcamera

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.dragonsoath.hearthcamera.core.FolderSync
import com.dragonsoath.hearthcamera.core.Gallery
import com.dragonsoath.hearthcamera.core.HearthCameraError
import com.dragonsoath.hearthcamera.core.Sync
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/**
 * Sends what is put in the folders, and removes what is taken out, in the background: every 15
 * minutes, whenever photos change on the phone, and right after the camera takes one.
 */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val store = Store(applicationContext)
        if (!Permissions.canReadPhotos(applicationContext)) {
            store.status = "Hearth Camera needs to see your photos to share the folder. Open the app to allow it."
            watchForChanges(applicationContext)
            return@withContext Result.success()
        }
        // Folders others made and shared with this person arrive here too; a failure waits for next time.
        runCatching { store.refresh() }
        var failed = false
        var said: String? = null
        var sent = 0
        var waiting = 0
        val allow = store.allowRemove
        for (folder in store.folders()) {
            val immich = store.immich(folder) ?: continue
            try {
                val r = FolderSync(folder.dir, folder.albumId, folder.userId, immich, store.ledger(folder), store.hashes(folder))
                    .run(removeHeld = folder.albumId in allow)
                if (folder.albumId in allow) store.allowRemove = store.allowRemove - folder.albumId
                store.setHeld(folder.albumId, r.held)
                Sync.ownerNote(r.removedByOwner)?.let { note ->
                    store.notes = store.notes + note
                    notify(applicationContext, folder.albumId.hashCode(), "Your photos are safe", note)
                }
                if (r.held > 0) notify(
                    applicationContext, folder.albumId.hashCode() + 1, "Remove ${r.held} from ${folder.name}?",
                    "They left the folder on your phone. Open Hearth Camera to remove them from the vault too, or put them back.",
                )
                sent += r.sent
                waiting += r.waiting
                // "3 new photos in Beach day": only when the person turned it on.
                if (store.notifyNew) runCatching {
                    val now = System.currentTimeMillis()
                    Gallery.newNote(immich.folder(folder.albumId), folder.name, folder.userId, store.lastLooked(folder.albumId), store.lastNotified(folder.albumId), now)
                }.getOrNull()?.let { note ->
                    store.notified(folder.albumId)
                    notify(applicationContext, folder.albumId.hashCode() + 2, folder.name, note)
                }
                if (r.error != null) {
                    failed = true
                    said = said ?: r.error
                }
            } catch (e: HearthCameraError) {
                said = said ?: e.message
                if (e.retry) failed = true
            } catch (e: java.io.IOException) {
                failed = true
            }
        }
        // What went wrong stays on the status line (the camera's folder chip flags it) until a sync works.
        store.status = Sync.status(failed, said, waiting, sent)
        watchForChanges(applicationContext)
        if (failed) Result.retry() else Result.success()
    }

    companion object {
        private const val PERIODIC = "hearth-camera-sync"
        private const val NOW = "hearth-camera-sync-now"
        private const val CHANGES = "hearth-camera-sync-changes"
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun schedule(context: Context) {
            val wm = WorkManager.getInstance(context)
            wm.enqueueUniquePeriodicWork(
                PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(online).build(),
            )
            watchForChanges(context)
        }

        fun now(context: Context) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                NOW,
                ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).build(),
            )
        }

        /** Runs again whenever photos or videos change on the phone (a photo moved into the folder). */
        private fun watchForChanges(context: Context) {
            val c = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
                .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
                .setTriggerContentUpdateDelay(5, TimeUnit.SECONDS)
                .setTriggerContentMaxDelay(60, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                CHANGES,
                ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(c).build(),
            )
        }

        private const val CHANNEL = "notes"

        fun notify(context: Context, id: Int, title: String, text: String) {
            if (Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) return
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Shared folder notes", NotificationManager.IMPORTANCE_DEFAULT))
            val open = PendingIntent.getActivity(
                context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val n = NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setContentIntent(open)
                .setAutoCancel(true)
                .build()
            runCatching { NotificationManagerCompat.from(context).notify(id, n) }
        }
    }
}
