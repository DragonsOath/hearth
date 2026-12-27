package com.dragonsoath.hearth

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Updating this app from inside it (owner 12-27: "it needs to be easy to update the app"). Hearth's
 * page sees the app is older than Hearth and offers Update; the app downloads the new version
 * from Hearth's own release on GitHub and hands it to Android, which shows its usual Update
 * screen. Android only installs it over this app when it is signed with the same key, so a file
 * from anywhere else could never replace it.
 */
object AppUpdate {
    /** Only Hearth's own phone app, from Hearth's own releases. */
    private val ALLOWED = Regex(
        "^https://github\\.com/DragonsOath/hearth/releases/download/v(\\d+\\.\\d+\\.\\d+)/hearth-\\1-android\\.apk$",
    )

    /** The largest phone app Hearth would ever ship; anything bigger is not it. */
    private const val MAX_BYTES = 150L * 1024 * 1024

    fun allowed(url: String): Boolean = ALLOWED.matches(url)

    /** The address waiting for "Install unknown apps" to be allowed, tried again on return. */
    var waiting: String? = null
        private set

    private var busy = false

    /** Starts the update: asks for install permission once, then downloads and installs. */
    fun start(activity: Activity, url: String) {
        if (!allowed(url)) {
            Toast.makeText(activity, "That is not a Hearth app update.", Toast.LENGTH_LONG).show()
            return
        }
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
            waiting = url
            AlertDialog.Builder(activity)
                .setTitle("One-time step")
                .setMessage(
                    "So Hearth can update itself, Android needs you to allow it once.\n\n" +
                        "On the next screen, turn on \"Allow from this source\", then press back.",
                )
                .setPositiveButton("Continue") { _, _ ->
                    try {
                        activity.startActivity(
                            Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:${activity.packageName}"),
                            ),
                        )
                    } catch (_: Exception) {
                        waiting = null
                        Toast.makeText(
                            activity,
                            "Open Settings, Apps, Hearth, Install unknown apps, and allow it.",
                            Toast.LENGTH_LONG,
                        ).show()
                    }
                }
                .setNegativeButton("Not now") { _, _ -> waiting = null }
                .show()
            return
        }
        download(activity, url)
    }

    /** Back from Android's settings: carries on if the owner allowed it. */
    fun resume(activity: Activity) {
        val url = waiting ?: return
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) return
        waiting = null
        download(activity, url)
    }

    private fun download(activity: Activity, url: String) {
        if (busy) return
        busy = true
        Toast.makeText(activity, "Downloading the new Hearth app…", Toast.LENGTH_LONG).show()
        thread(name = "hearth-app-update") {
            val file = try {
                fetch(activity, url)
            } catch (_: Exception) {
                null
            }
            activity.runOnUiThread {
                busy = false
                if (file == null) {
                    Toast.makeText(
                        activity,
                        "The update could not be downloaded. Check the connection and try again.",
                        Toast.LENGTH_LONG,
                    ).show()
                    return@runOnUiThread
                }
                install(activity, file)
            }
        }
    }

    private fun fetch(activity: Activity, url: String): File? {
        val dir = File(activity.cacheDir, "update").apply { mkdirs() }
        val out = File(dir, "hearth.apk")
        out.delete()
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 15_000
            c.readTimeout = 60_000
            c.instanceFollowRedirects = true
            if (c.responseCode != 200) return null
            // GitHub hands the file over from its own download address, always over https.
            if (c.url.protocol != "https") return null
            var total = 0L
            c.inputStream.use { input ->
                out.outputStream().use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_BYTES) return null
                        output.write(buf, 0, n)
                    }
                }
            }
            return if (total > 0) out else null
        } finally {
            c.disconnect()
        }
    }

    private fun install(activity: Activity, file: File) {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.requestline", file)
        try {
            activity.startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
            )
        } catch (_: Exception) {
            Toast.makeText(activity, "Android could not open the update.", Toast.LENGTH_LONG).show()
        }
    }
}
