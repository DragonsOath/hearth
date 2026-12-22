package com.dragonsoath.hearthcamera

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat

/**
 * One photo permission ("Allow all"). Hearth Camera reads only Pictures/Hearth Shared, but Android
 * has no permission that narrow, so the app itself never looks anywhere else (core/FolderSync.kt).
 */
object Permissions {
    fun photos(): Array<String> = when {
        Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        Build.VERSION.SDK_INT == 29 -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE)
        else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }

    private fun granted(context: Context, p: String) =
        ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED

    fun canReadPhotos(context: Context) = photos().all { granted(context, it) }

    /** Android 14's "Select photos" instead of "Allow all": the folder can't be seen whole. */
    fun onlySome(context: Context) = Build.VERSION.SDK_INT >= 34 &&
        granted(context, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) && !canReadPhotos(context)

    fun camera(context: Context) = granted(context, Manifest.permission.CAMERA)
    fun microphone(context: Context) = granted(context, Manifest.permission.RECORD_AUDIO)

    /** The location tag (asked only when the person turns it on in the camera's settings). */
    fun location(context: Context) =
        granted(context, Manifest.permission.ACCESS_FINE_LOCATION) || granted(context, Manifest.permission.ACCESS_COARSE_LOCATION)
    val locationAsk = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
}
